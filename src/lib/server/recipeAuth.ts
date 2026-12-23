// 酒譜修改／刪除的授權（只在伺服器端執行）
// 通過條件（滿足一個即可）：
//   1) x-recipe-token 的雜湊和 recipe_secrets 裡的一樣（建立這份酒譜的手機）
//   2) 有效的管理員 cookie（另外檢查 Origin 防 CSRF）
import { timingSafeEqual } from "node:crypto";
import { getAdminSupabase } from "@/lib/supabase/server";
import { ApiError, hashToken } from "./api";
import { isAdminRequest, hasAdminCookie, requireSameOrigin } from "./adminSession";
import { throwDbError } from "./config";

export interface EditableRecipe {
  id: string;
  photo_url: string | null;
}

export function tokenMatches(token: string, expectedHash: string | null | undefined): boolean {
  if (!token || !expectedHash) return false;
  const expected = Buffer.from(expectedHash, "hex");
  const actual = Buffer.from(hashToken(token), "hex");
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

/** 找出「還沒被刪除」的酒譜並確認有權限修改；沒權限丟 403，找不到丟 404 */
export async function requireRecipeEditor(
  req: Request,
  id: string,
): Promise<{ recipe: EditableRecipe; via: "token" | "admin" }> {
  const db = getAdminSupabase();
  const { data: recipe, error } = await db
    .from("recipes")
    .select("id, photo_url, deleted_at")
    .eq("id", id)
    .maybeSingle();
  if (error) throwDbError(error); // deleted_at 欄位不存在 → 請執行 002
  if (!recipe || recipe.deleted_at) throw new ApiError(404, "找不到這份酒譜");

  const { data: secret, error: secretErr } = await db
    .from("recipe_secrets")
    .select("edit_token_hash")
    .eq("recipe_id", id)
    .maybeSingle();
  if (secretErr) throwDbError(secretErr);

  const editable = { id: recipe.id as string, photo_url: (recipe.photo_url as string | null) ?? null };
  const token = req.headers.get("x-recipe-token") ?? "";
  if (tokenMatches(token, secret?.edit_token_hash)) return { recipe: editable, via: "token" };

  if (hasAdminCookie(req)) {
    requireSameOrigin(req);
    if (isAdminRequest(req)) return { recipe: editable, via: "admin" };
  }

  if (!secret) throw new ApiError(403, "舊酒譜請找主持人修改", "legacy_recipe");
  throw new ApiError(403, "只有建立這份酒譜的手機可以修改", "not_recipe_owner");
}
