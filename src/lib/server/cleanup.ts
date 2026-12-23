// 每日清理（只在伺服器端執行）。預設 dry-run：只數、不刪。
//  1) 孤兒照片：帳本 recipe_id 為 null、status = ready、超過 24 小時
//  2) 殘留佔位：status = pending 超過 1 小時（上傳到一半程式中斷）
//  3) 軟刪除超過 30 天的酒譜 → 硬刪（帳本 recipe_id 自動變 null，下一次排程當孤兒清掉）
//  4) 7 天前的 rate_events
// Storage 檔案一律用 Storage API remove() 刪（直接刪 storage.objects 只會刪紀錄，檔案還在）。
import { createHash, timingSafeEqual } from "node:crypto";
import { getAdminSupabase } from "@/lib/supabase/server";
import { RECIPE_PHOTO_BUCKET } from "@/lib/recipe";
import { ApiError } from "./api";
import { photoCleanupEnabled, requireEnv, throwDbError } from "./config";
import { photoUrlFromPath } from "./recipes";

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
export const ORPHAN_AGE_MS = DAY;
export const PENDING_AGE_MS = HOUR;
export const SOFT_DELETE_KEEP_MS = 30 * DAY;
export const RATE_EVENT_KEEP_MS = 7 * DAY;
/** 每次最多處理幾筆（免費方案函式執行時間有限，剩下的隔天繼續） */
export const BATCH = 500;

/** Authorization: Bearer <CRON_SECRET>；沒設定 CRON_SECRET 丟 503，不對丟 401 */
export function requireCronSecret(req: Request) {
  const secret = requireEnv("CRON_SECRET");
  const header = req.headers.get("authorization") ?? "";
  const expected = createHash("sha256").update(`Bearer ${secret}`).digest();
  const actual = createHash("sha256").update(header).digest();
  if (!timingSafeEqual(expected, actual)) throw new ApiError(401, "排程密鑰不正確", "bad_cron_secret");
}

export function isDryRun(url: URL): boolean {
  const q = url.searchParams.get("dryRun");
  if (q === "1" || q === "true") return true;
  return !photoCleanupEnabled();
}

interface LedgerRow {
  path: string;
  bytes: number;
  ip_hash: string;
  recipe_id: string | null;
  status: string;
  created_at: string;
}

export interface CleanupReport {
  dryRun: boolean;
  orphanPhotos: { found: number; stillUsed: number; deleted: number; bytes: number };
  stalePending: { found: number; deleted: number };
  expiredRecipes: { found: number; deleted: number };
  oldRateEvents: { found: number; deleted: number };
  errors: string[];
}

/** `.in(...)` 一次最多放幾個值（值都放在網址查詢字串裡，太多會 414 URI Too Long） */
export const IN_CHUNK = 40;

/** 把陣列切成每塊最多 size 個 */
export function chunks<T>(items: readonly T[], size = IN_CHUNK): T[][] {
  if (size < 1) throw new Error("chunk size 要 ≥ 1");
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

/** 刪 Storage 檔案（用 Storage API），一次最多 100 個 */
async function removeFiles(paths: string[]) {
  const storage = getAdminSupabase().storage.from(RECIPE_PHOTO_BUCKET);
  for (let i = 0; i < paths.length; i += 100) {
    const { error } = await storage.remove(paths.slice(i, i + 100));
    if (error) throw error;
  }
}

/**
 * 刪一塊照片（最多 IN_CHUNK 個）：先從帳本刪（只刪仍符合條件的列，避免刪到剛被綁定的照片），
 * 再用 Storage API 刪檔；刪檔失敗就把帳本列補回去，下次再試。
 */
async function deletePhotoChunk(paths: string[], kind: "orphan" | "pending"): Promise<number> {
  const db = getAdminSupabase();
  let q = db.from("photo_uploads").delete().in("path", paths);
  q = kind === "orphan" ? q.is("recipe_id", null).eq("status", "ready") : q.eq("status", "pending");
  const { data, error } = await q.select("*");
  if (error) throwDbError(error);
  const rows = (data ?? []) as LedgerRow[];
  if (rows.length === 0) return 0;
  try {
    await removeFiles(rows.map((r) => r.path));
  } catch (err) {
    const { error: restoreErr } = await db.from("photo_uploads").insert(rows);
    if (restoreErr) console.error("刪檔失敗後補回帳本也失敗", restoreErr);
    throw err;
  }
  return rows.length;
}

/**
 * 分塊刪照片。每一塊自己是完整的（帳本和檔案一起刪、或一起保留）；
 * 某一塊失敗就停下來，回傳已經刪掉的數量和錯誤（後面的塊留到下次排程）。
 */
async function deletePhotoRows(
  paths: string[],
  kind: "orphan" | "pending",
): Promise<{ deleted: number; error: unknown }> {
  let deleted = 0;
  for (const part of chunks(paths)) {
    try {
      deleted += await deletePhotoChunk(part, kind);
    } catch (err) {
      return { deleted, error: err };
    }
  }
  return { deleted, error: null };
}

const errMessage = (err: unknown) => (err instanceof Error ? err.message : String((err as { message?: unknown })?.message ?? err));

export async function runCleanup(dryRun: boolean, now = Date.now()): Promise<CleanupReport> {
  const db = getAdminSupabase();
  const iso = (ms: number) => new Date(now - ms).toISOString();
  const report: CleanupReport = {
    dryRun,
    orphanPhotos: { found: 0, stillUsed: 0, deleted: 0, bytes: 0 },
    stalePending: { found: 0, deleted: 0 },
    expiredRecipes: { found: 0, deleted: 0 },
    oldRateEvents: { found: 0, deleted: 0 },
    errors: [],
  };

  // ---------- 1) 孤兒照片 ----------
  const { data: orphanData, error: orphanErr } = await db
    .from("photo_uploads")
    .select("*")
    .is("recipe_id", null)
    .eq("status", "ready")
    .lt("created_at", iso(ORPHAN_AGE_MS))
    .order("created_at", { ascending: true })
    .limit(BATCH);
  if (orphanErr) throwDbError(orphanErr);
  const orphans = (orphanData ?? []) as LedgerRow[];
  report.orphanPhotos.found = orphans.length;

  // 保險：帳本說是孤兒，但其實還有酒譜（包含軟刪除的）的 photo_url 指到它 → 不刪，改成綁上
  const urlToPath = new Map(orphans.map((r) => [photoUrlFromPath(r.path), r.path]));
  const stillUsed = new Map<string, string>();
  // 分塊查；任何一塊失敗就整個中止（不知道誰還在用，就不能刪）
  for (const urls of chunks([...urlToPath.keys()])) {
    const { data: users, error: usersErr } = await db.from("recipes").select("id, photo_url").in("photo_url", urls);
    if (usersErr) throwDbError(usersErr);
    for (const u of users ?? []) {
      const path = urlToPath.get(u.photo_url as string);
      if (path && !stillUsed.has(path)) stillUsed.set(path, u.id as string);
    }
  }
  report.orphanPhotos.stillUsed = stillUsed.size;
  const toDelete = orphans.filter((r) => !stillUsed.has(r.path));
  report.orphanPhotos.bytes = toDelete.reduce((sum, r) => sum + Number(r.bytes), 0);

  if (!dryRun) {
    for (const [path, recipeId] of stillUsed) {
      const { error } = await db.from("photo_uploads").update({ recipe_id: recipeId }).eq("path", path).is("recipe_id", null);
      if (error) report.errors.push(`補綁照片失敗：${error.message}`);
    }
    const { deleted, error } = await deletePhotoRows(toDelete.map((r) => r.path), "orphan");
    report.orphanPhotos.deleted = deleted;
    if (error) report.errors.push(`刪孤兒照片失敗：${errMessage(error)}`);
  }

  // ---------- 2) 殘留佔位 ----------
  const { data: pendingData, error: pendingErr } = await db
    .from("photo_uploads")
    .select("path")
    .eq("status", "pending")
    .lt("created_at", iso(PENDING_AGE_MS))
    .limit(BATCH);
  if (pendingErr) throwDbError(pendingErr);
  const pending = (pendingData ?? []).map((r) => r.path as string);
  report.stalePending.found = pending.length;
  if (!dryRun) {
    // 檔案可能已經傳上去了（程式在記帳前中斷），一起用 remove() 刪；不存在也沒關係
    const { deleted, error } = await deletePhotoRows(pending, "pending");
    report.stalePending.deleted = deleted;
    if (error) report.errors.push(`清殘留佔位失敗：${errMessage(error)}`);
  }

  // ---------- 3) 軟刪除超過 30 天的酒譜 ----------
  const cutoff = iso(SOFT_DELETE_KEEP_MS);
  const { data: expiredData, error: expiredErr } = await db
    .from("recipes")
    .select("id")
    .not("deleted_at", "is", null)
    .lt("deleted_at", cutoff)
    .limit(BATCH);
  if (expiredErr) throwDbError(expiredErr);
  const expired = (expiredData ?? []).map((r) => r.id as string);
  report.expiredRecipes.found = expired.length;
  if (!dryRun) {
    // 分塊刪；條件再檢查一次 deleted_at，避免刪到剛被救回的酒譜。某一塊失敗就停（剩下的隔天再刪）
    for (const ids of chunks(expired)) {
      const { data, error } = await db.from("recipes").delete().in("id", ids).lt("deleted_at", cutoff).select("id");
      if (error) {
        report.errors.push(`硬刪酒譜失敗：${error.message}`);
        break;
      }
      report.expiredRecipes.deleted += data?.length ?? 0;
    }
  }

  // ---------- 4) 舊的速率事件 ----------
  const rateCutoff = iso(RATE_EVENT_KEEP_MS);
  const { count, error: countErr } = await db
    .from("rate_events")
    .select("id", { count: "exact", head: true })
    .lt("created_at", rateCutoff);
  if (countErr) throwDbError(countErr);
  report.oldRateEvents.found = count ?? 0;
  if (!dryRun && (count ?? 0) > 0) {
    const { error, count: deleted } = await db
      .from("rate_events")
      .delete({ count: "exact" })
      .lt("created_at", rateCutoff);
    if (error) report.errors.push(`清速率事件失敗：${error.message}`);
    else report.oldRateEvents.deleted = deleted ?? 0;
  }

  return report;
}
