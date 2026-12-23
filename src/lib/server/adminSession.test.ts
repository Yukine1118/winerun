import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ADMIN_COOKIE,
  adminCookieHeader,
  checkAdminPassword,
  isAdminRequest,
  readCookie,
  requireSameOrigin,
  signAdminSession,
  verifyAdminSession,
} from "./adminSession";
import { ApiError } from "./api";

const SECRET = "test-app-secret-not-real";

afterEach(() => vi.unstubAllEnvs());

describe("管理員 cookie", () => {
  it("簽發後可以驗證；過期、改值、換密鑰都不行", () => {
    const now = 1_700_000_000_000;
    const value = signAdminSession(now + 1000, SECRET);
    expect(value.startsWith(`${now + 1000}.`)).toBe(true);
    expect(verifyAdminSession(value, SECRET, now)).toBe(true);
    expect(verifyAdminSession(value, SECRET, now + 1000)).toBe(false); // 到期
    expect(verifyAdminSession(value, "other-secret", now)).toBe(false);
    const [exp, sig] = value.split(".");
    expect(verifyAdminSession(`${Number(exp) + 999999}.${sig}`, SECRET, now)).toBe(false); // 竄改到期時間
    expect(verifyAdminSession(`${exp}.${sig}x`, SECRET, now)).toBe(false);
    expect(verifyAdminSession("garbage", SECRET, now)).toBe(false);
    expect(verifyAdminSession("", SECRET, now)).toBe(false);
    expect(verifyAdminSession(value, "", now)).toBe(false);
  });

  it("Set-Cookie 有 HttpOnly、Secure、SameSite=Strict", () => {
    const header = adminCookieHeader("abc", 60);
    expect(header).toContain(`${ADMIN_COOKIE}=abc`);
    expect(header).toContain("HttpOnly");
    expect(header).toContain("Secure");
    expect(header).toContain("SameSite=Strict");
    expect(header).toContain("Max-Age=60");
    expect(header).toContain("Path=/");
  });

  it("readCookie 從多個 cookie 裡找到對的那個", () => {
    const req = new Request("http://x/", { headers: { cookie: `a=1; ${ADMIN_COOKIE}=v%2E1; b=2` } });
    expect(readCookie(req, ADMIN_COOKIE)).toBe("v.1");
    expect(readCookie(req, "none")).toBeNull();
  });

  it("isAdminRequest：缺 APP_SECRET 時拒絕（503），不會放行", () => {
    vi.stubEnv("APP_SECRET", "");
    const req = new Request("http://x/", { headers: { cookie: `${ADMIN_COOKIE}=${signAdminSession(Date.now() + 1e6, SECRET)}` } });
    const err = (() => {
      try {
        isAdminRequest(req);
      } catch (e) {
        return e;
      }
    })() as ApiError;
    expect(err).toBeInstanceOf(ApiError);
    expect(err.status).toBe(503);
    expect(err.message).toContain("缺少 APP_SECRET");
  });
});

describe("管理員密碼比對", () => {
  it("只有完全相同才通過", () => {
    expect(checkAdminPassword("correct horse", "correct horse")).toBe(true);
    expect(checkAdminPassword("correct hors", "correct horse")).toBe(false);
    expect(checkAdminPassword("", "correct horse")).toBe(false);
    expect(checkAdminPassword(undefined, "correct horse")).toBe(false);
    expect(checkAdminPassword("x", "")).toBe(false);
  });
});

describe("requireSameOrigin（CSRF）", () => {
  const call = (headers: Record<string, string>) => () =>
    requireSameOrigin(new Request("https://app.example/api/x", { method: "POST", headers }));

  it("同源通過", () => {
    expect(call({ origin: "https://app.example", host: "app.example" })).not.toThrow();
    expect(call({ origin: "https://app.example", "x-forwarded-host": "app.example", host: "internal" })).not.toThrow();
  });

  it("不同來源、沒有 Origin 都擋下（403）", () => {
    expect(call({ origin: "https://evil.example", host: "app.example" })).toThrow(ApiError);
    expect(call({ host: "app.example" })).toThrow(ApiError);
    expect(call({ origin: "null", host: "app.example" })).toThrow(ApiError);
  });

  it("只接受 http: / https: 協定", () => {
    expect(call({ origin: "ftp://app.example", host: "app.example" })).toThrow(ApiError);
    expect(call({ origin: "ws://app.example", host: "app.example" })).toThrow(ApiError);
    expect(call({ origin: "chrome-extension://app.example", host: "app.example" })).toThrow(ApiError);
    expect(call({ origin: "http://app.example", host: "app.example" })).not.toThrow();
  });

  it("host 大小寫不同也算同源", () => {
    expect(call({ origin: "https://App.Example", host: "app.example" })).not.toThrow();
    expect(call({ origin: "https://app.example", host: "APP.EXAMPLE" })).not.toThrow();
    expect(call({ origin: "https://app.example", "x-forwarded-host": "App.Example, internal", host: "x" })).not.toThrow();
  });

  it("有 x-forwarded-proto 時協定要一致", () => {
    expect(call({ origin: "https://app.example", host: "app.example", "x-forwarded-proto": "https" })).not.toThrow();
    expect(call({ origin: "https://app.example", host: "app.example", "x-forwarded-proto": "HTTPS, http" })).not.toThrow();
    expect(call({ origin: "http://app.example", host: "app.example", "x-forwarded-proto": "https" })).toThrow(ApiError);
    expect(call({ origin: "https://app.example", host: "app.example", "x-forwarded-proto": "http" })).toThrow(ApiError);
  });

  it("本機開發 http://localhost 可以用", () => {
    expect(call({ origin: "http://localhost:3000", host: "localhost:3000" })).not.toThrow();
    expect(call({ origin: "http://localhost:3000", host: "localhost:3000", "x-forwarded-proto": "http" })).not.toThrow();
    expect(call({ origin: "http://localhost:3001", host: "localhost:3000" })).toThrow(ApiError);
  });
});
