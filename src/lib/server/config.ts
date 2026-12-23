// 伺服器環境變數與「資料庫還沒更新」的共用處理（只在伺服器端執行）
import { ApiError } from "./api";

export type SecretEnvName = "APP_SECRET" | "CRON_SECRET" | "RECIPE_ADMIN_PASSWORD";

/** 必要的環境變數：沒有設定就拒絕（503），絕對不放行 */
export function requireEnv(name: SecretEnvName): string {
  const value = process.env[name]?.trim();
  if (!value) {
    throw new ApiError(
      503,
      `伺服器設定不完整：缺少 ${name}（Vercel 要到 Settings → Environment Variables 設定，改完要 Redeploy）`,
      "config_missing",
    );
  }
  return value;
}

/** 真的刪除照片／酒譜的排程開關；沒設定或不是 "true" 一律只 dry-run */
export function photoCleanupEnabled(): boolean {
  return process.env.PHOTO_CLEANUP_ENABLED?.trim() === "true";
}

/**
 * 資料表／欄位／函式不存在的錯誤代號：
 * 42P01 表不存在、42703 欄位不存在、42883 函式不存在（PostgreSQL），
 * PGRST205 表不在 schema cache、PGRST204 欄位不在 schema cache、PGRST202 函式不在 schema cache（PostgREST）
 */
const MISSING_SCHEMA_CODES = new Set(["42P01", "42703", "42883", "PGRST202", "PGRST204", "PGRST205"]);

export function isMissingSchemaError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  return MISSING_SCHEMA_CODES.has(String((err as { code?: unknown }).code ?? ""));
}

export const MIGRATION_002_MESSAGE =
  "資料庫還沒更新：請在 Supabase 的 SQL Editor 執行 supabase/migrations/002_recipe_photo_protection.sql 後再試";

export function migrationRequired(): ApiError {
  return new ApiError(503, MIGRATION_002_MESSAGE, "migration_required");
}

/**
 * 用到 002 新增的表／欄位／函式時，錯誤一律經過這裡：
 * 結構不存在 → 503「請執行 002」；其他錯誤照原樣丟出。
 */
export function throwDbError(err: unknown): never {
  if (isMissingSchemaError(err)) throw migrationRequired();
  throw err;
}
