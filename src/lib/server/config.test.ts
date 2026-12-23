import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, describeServerError } from "./api";
import { isMissingSchemaError, migrationRequired, photoCleanupEnabled, requireEnv, throwDbError } from "./config";

afterEach(() => vi.unstubAllEnvs());

describe("requireEnv", () => {
  for (const name of ["APP_SECRET", "CRON_SECRET", "RECIPE_ADMIN_PASSWORD"] as const) {
    it(`缺少 ${name} → 503，訊息看得懂`, () => {
      vi.stubEnv(name, "");
      try {
        requireEnv(name);
        expect.unreachable();
      } catch (e) {
        expect(e).toBeInstanceOf(ApiError);
        expect((e as ApiError).status).toBe(503);
        expect((e as ApiError).message).toContain(`伺服器設定不完整：缺少 ${name}`);
      }
    });
  }

  it("只有空白也算沒設定；有值就回傳（去頭尾空白）", () => {
    vi.stubEnv("APP_SECRET", "   ");
    expect(() => requireEnv("APP_SECRET")).toThrow(ApiError);
    vi.stubEnv("APP_SECRET", "  test-value  ");
    expect(requireEnv("APP_SECRET")).toBe("test-value");
  });
});

describe("PHOTO_CLEANUP_ENABLED", () => {
  it("只有 true 才開啟", () => {
    vi.stubEnv("PHOTO_CLEANUP_ENABLED", "");
    expect(photoCleanupEnabled()).toBe(false);
    vi.stubEnv("PHOTO_CLEANUP_ENABLED", "1");
    expect(photoCleanupEnabled()).toBe(false);
    vi.stubEnv("PHOTO_CLEANUP_ENABLED", "true");
    expect(photoCleanupEnabled()).toBe(true);
  });
});

describe("migration 還沒跑", () => {
  it("認得表／欄位／函式不存在的錯誤代號", () => {
    for (const code of ["42P01", "PGRST205", "42703", "PGRST202", "42883", "PGRST204"]) {
      expect(isMissingSchemaError({ code })).toBe(true);
    }
    expect(isMissingSchemaError({ code: "23505" })).toBe(false);
    expect(isMissingSchemaError(null)).toBe(false);
  });

  it("throwDbError：結構不存在 → 503 提示執行 002；其他錯誤原樣丟出", () => {
    try {
      throwDbError({ code: "PGRST202", message: "no function" });
    } catch (e) {
      expect((e as ApiError).status).toBe(503);
      expect((e as ApiError).message).toContain("002_recipe_photo_protection.sql");
      expect((e as ApiError).code).toBe("migration_required");
    }
    const other = { code: "23505", message: "dup" };
    expect(() => throwDbError(other)).toThrow();
    expect(migrationRequired().status).toBe(503);
  });

  it("describeServerError 能分辨 001 和 002 的資料表", () => {
    expect(describeServerError({ code: "42P01", message: 'relation "rooms" does not exist' })).toContain("001_init.sql");
    expect(
      describeServerError({ code: "PGRST205", message: "Could not find the table 'public.photo_uploads'" }),
    ).toContain("002_recipe_photo_protection.sql");
    expect(describeServerError({ code: "42703", message: "column recipes.deleted_at does not exist" })).toContain(
      "002_recipe_photo_protection.sql",
    );
    expect(describeServerError({ code: "PGRST202", message: "function public.winerun_rate_take" })).toContain(
      "002_recipe_photo_protection.sql",
    );
  });
});
