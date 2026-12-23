// 酒譜 API 共用（只在伺服器端執行）
import { getAdminSupabase } from "@/lib/supabase/server";
import { RECIPE_PHOTO_BUCKET, parseRecipeInput, type RecipeInput } from "@/lib/recipe";
import { ApiError } from "./api";
import { throwDbError } from "./config";

/** 我們自己 Storage 裡公開照片的網址開頭 */
export function photoUrlPrefix(): string {
  const base = (process.env.NEXT_PUBLIC_SUPABASE_URL ?? "").trim().replace(/\/$/, "");
  return `${base}/storage/v1/object/public/${RECIPE_PHOTO_BUCKET}/`;
}

export function requireRecipeInput(body: Record<string, unknown>): RecipeInput {
  const result = parseRecipeInput(body, photoUrlPrefix());
  if (!result.ok) throw new ApiError(400, result.error);
  return result.value;
}

/** 從照片網址取出它在 bucket 裡的檔名（不是我們的照片就回傳 null） */
export function photoPathFromUrl(url: string | null): string | null {
  const prefix = photoUrlPrefix();
  if (!url || !url.startsWith(prefix)) return null;
  const path = url.slice(prefix.length);
  return /^[\w.-]+$/.test(path) && !path.startsWith(".") ? path : null;
}

export function photoUrlFromPath(path: string): string {
  return photoUrlPrefix() + path;
}

type BindResult = "ok" | "same" | "missing" | "pending" | "taken";

async function callBind(path: string, recipeId: string, legacyBytes: number | null): Promise<BindResult> {
  const { data, error } = await getAdminSupabase().rpc("winerun_photo_bind", {
    p_path: path,
    p_recipe_id: recipeId,
    p_legacy_bytes: legacyBytes,
  });
  if (error) throwDbError(error);
  return data as BindResult;
}

/** Storage 裡有沒有這個檔案；有就回傳大小（不知道大小時回傳 1） */
async function storageFileSize(path: string): Promise<number | null> {
  const { data, error } = await getAdminSupabase().storage.from(RECIPE_PHOTO_BUCKET).info(path);
  if (error || !data) return null; // 查不到一律當作沒有（拒絕綁定，不放行）
  return typeof data.size === "number" && data.size > 0 ? data.size : 1;
}

/**
 * 把照片綁到酒譜上（修 W-L14：一張照片只能給一份酒譜用）。
 * - 帳本裡未綁定、或本來就綁在這份酒譜 → 綁上
 * - 帳本沒有、但 Storage 確實有這個檔（002 之後舊程式上傳的）→ 補登為 legacy 再綁上；
 *   若已經有別份酒譜在用就拒絕
 * - 其他情況 → 400
 * 回傳 newlyBound：這次才綁上的（之後若酒譜沒存成功要解除）。
 */
export async function bindPhoto(url: string, recipeId: string): Promise<{ path: string; newlyBound: boolean }> {
  const path = photoPathFromUrl(url);
  if (!path) throw new ApiError(400, "照片網址不正確");

  let result = await callBind(path, recipeId, null);
  if (result === "missing") {
    const size = await storageFileSize(path);
    if (size !== null) result = await callBind(path, recipeId, size);
  }
  switch (result) {
    case "ok":
      return { path, newlyBound: true };
    case "same":
      return { path, newlyBound: false };
    case "pending":
      throw new ApiError(400, "照片還在上傳中，請稍等一下再儲存", "photo_pending");
    case "taken":
      throw new ApiError(400, "這張照片已經是別份酒譜的照片，請重新上傳一張", "photo_taken");
    case "missing":
      throw new ApiError(400, "找不到這張照片，請重新上傳", "photo_missing");
    default:
      throw new Error(`winerun_photo_bind 回傳了看不懂的結果：${String(result)}`);
  }
}

/** 酒譜沒存成功時，把剛剛綁上的照片解除綁定（之後由排程當孤兒清掉） */
export async function unbindPhoto(path: string, recipeId: string) {
  const { error } = await getAdminSupabase()
    .from("photo_uploads")
    .update({ recipe_id: null })
    .eq("path", path)
    .eq("recipe_id", recipeId);
  if (error) console.error("解除照片綁定失敗", error);
}

/**
 * 換照片／移除照片後，處理「舊照片」：
 * 只有確定這張照片沒人在用（帳本沒有綁到別人、也沒有任何酒譜——包含自己——的 photo_url 是它）才刪掉。
 * 先刪 Storage 檔案再刪帳本（刪檔失敗就只解除綁定，留給排程重試）。
 * 失敗不影響主要操作，只記錄。
 */
export async function releaseOldPhoto(oldUrl: string, recipeId: string) {
  const path = photoPathFromUrl(oldUrl);
  if (!path) return;
  const db = getAdminSupabase();
  try {
    const { data: row, error: rowErr } = await db
      .from("photo_uploads")
      .select("recipe_id, status")
      .eq("path", path)
      .maybeSingle();
    if (rowErr) throwDbError(rowErr);
    if (row && (row.status !== "ready" || (row.recipe_id && row.recipe_id !== recipeId))) return;

    // 還有任何酒譜（包含自己這份、包含已軟刪除的）目前的 photo_url 是它 → 不刪。
    // 會查到自己：同一份酒譜同時被 PATCH 兩次，另一個請求剛把照片改回舊的。
    // 自己還在用 → 帳本維持綁在自己；只有別份在用 → 帳本改綁到那份。
    const { data: users, error: usersErr } = await db
      .from("recipes")
      .select("id")
      .eq("photo_url", oldUrl)
      .limit(100);
    if (usersErr) throw usersErr;
    if (users && users.length > 0) {
      const owner = users.some((u) => u.id === recipeId) ? recipeId : (users[0].id as string);
      if (row && row.recipe_id !== owner) {
        const { error } = await db.from("photo_uploads").update({ recipe_id: owner }).eq("path", path);
        if (error) console.error("舊照片改綁定失敗", error);
      }
      return;
    }

    const { error: removeErr } = await db.storage.from(RECIPE_PHOTO_BUCKET).remove([path]);
    if (removeErr) {
      console.error("刪除舊照片失敗，留給排程清理", removeErr);
      if (row) await unbindPhoto(path, recipeId);
      return;
    }
    if (row) {
      const { error: delErr } = await db.from("photo_uploads").delete().eq("path", path);
      if (delErr) console.error("刪除照片帳本失敗", delErr);
    }
  } catch (err) {
    console.error("處理舊照片失敗", err);
  }
}
