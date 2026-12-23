// 速率限制與照片配額（只在伺服器端執行）
// 「檢查＋記帳」都在資料庫函式裡用 advisory lock 一次做完，同時送出也不會超額。
// 函式不存在（還沒執行 002）一律拒絕，不會放行。
import { getAdminSupabase } from "@/lib/supabase/server";
import { ApiError } from "./api";
import { throwDbError } from "./config";

export const QUOTA = {
  photoPerIpHour: 15,
  photoPerIpDay: 40,
  siteDayBytes: 150 * 1024 * 1024,
  siteTotalBytes: 800 * 1024 * 1024,
  recipeCreatePerIpHour: 20,
  adminLoginPerIp15Min: 5,
} as const;

export type RateKind = "recipe_create" | "admin_login";

const RATE_RULES: Record<RateKind, { windowSeconds: number; limit: number; message: string }> = {
  recipe_create: {
    windowSeconds: 60 * 60,
    limit: QUOTA.recipeCreatePerIpHour,
    message: "新增太頻繁了，休息一下再試",
  },
  admin_login: {
    windowSeconds: 15 * 60,
    limit: QUOTA.adminLoginPerIp15Min,
    message: "嘗試太多次，請稍後再試",
  },
};

/**
 * 記一次事件；超過上限丟 429。回傳事件 id（例如登入成功後可以用 releaseRateEvent 把這次退回）。
 */
export async function takeRate(kind: RateKind, keyHash: string): Promise<number> {
  const rule = RATE_RULES[kind];
  const { data, error } = await getAdminSupabase().rpc("winerun_rate_take", {
    p_kind: kind,
    p_key_hash: keyHash,
    p_window_seconds: rule.windowSeconds,
    p_limit: rule.limit,
  });
  if (error) throwDbError(error);
  if (data === null || data === undefined) throw new ApiError(429, rule.message, "rate_limited");
  return Number(data);
}

/** 把一次事件退回（例如管理員登入成功，不算失敗次數） */
export async function releaseRateEvent(id: number) {
  const { error } = await getAdminSupabase().from("rate_events").delete().eq("id", id);
  if (error) console.error("退回速率事件失敗", error);
}

export const PHOTO_QUOTA_MESSAGES: Record<string, { status: number; message: string }> = {
  ip_hour: { status: 429, message: "上傳太頻繁了，休息一下再試" },
  ip_day: { status: 429, message: "上傳太頻繁了，休息一下再試" },
  site_day: { status: 429, message: "今天的照片空間用完了，明天再試" },
  site_total: { status: 507, message: "照片空間快滿了，請通知主持人" },
};

/** 照片配額：通過就在帳本佔一筆 pending（以 reserveBytes 計），不通過丟 429／507 */
export async function reservePhoto(path: string, ipHashValue: string, reserveBytes: number) {
  const { data, error } = await getAdminSupabase().rpc("winerun_photo_reserve", {
    p_path: path,
    p_ip_hash: ipHashValue,
    p_reserve_bytes: reserveBytes,
    p_ip_hour_limit: QUOTA.photoPerIpHour,
    p_ip_day_limit: QUOTA.photoPerIpDay,
    p_site_day_bytes: QUOTA.siteDayBytes,
    p_site_total_bytes: QUOTA.siteTotalBytes,
  });
  if (error) throwDbError(error);
  if (data === "ok") return;
  const reason = PHOTO_QUOTA_MESSAGES[String(data)];
  if (reason) throw new ApiError(reason.status, reason.message, "photo_quota");
  throw new Error(`winerun_photo_reserve 回傳了看不懂的結果：${String(data)}`);
}

/** 上傳成功：把佔位改成實際存檔大小 */
export async function finalizePhoto(path: string, bytes: number) {
  const { data, error } = await getAdminSupabase()
    .from("photo_uploads")
    .update({ bytes, status: "ready" })
    .eq("path", path)
    .eq("status", "pending")
    .select("path");
  if (error) throwDbError(error);
  if (!data || data.length === 0) throw new Error("照片帳本的佔位不見了");
}

/** 上傳失敗：釋放佔位（失敗只記錄；殘留的佔位會被每日排程清掉） */
export async function releasePhotoReservation(path: string) {
  const { error } = await getAdminSupabase()
    .from("photo_uploads")
    .delete()
    .eq("path", path)
    .eq("status", "pending");
  if (error) console.error("釋放照片佔位失敗", error);
}
