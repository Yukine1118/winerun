// 管理員登入狀態（只在伺服器端執行）
// cookie 值 = 到期時間(ms).HMAC-SHA256(到期時間, APP_SECRET)，不含密碼本身。
import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { ApiError } from "./api";
import { requireEnv } from "./config";

export const ADMIN_COOKIE = "winerun_admin";
export const ADMIN_SESSION_MS = 30 * 24 * 60 * 60 * 1000;

function hmac(data: string, secret: string): string {
  return createHmac("sha256", secret).update(`admin:${data}`).digest("base64url");
}

function safeEqual(a: string, b: string): boolean {
  // 先各自雜湊成固定長度，長度不同也不會提早結束
  const x = createHash("sha256").update(a).digest();
  const y = createHash("sha256").update(b).digest();
  return timingSafeEqual(x, y) && a.length === b.length;
}

export function signAdminSession(expiresAt: number, secret: string): string {
  return `${expiresAt}.${hmac(String(expiresAt), secret)}`;
}

/** 檢查 cookie 值：格式正確、簽章正確、還沒過期 */
export function verifyAdminSession(value: string | null | undefined, secret: string, now = Date.now()): boolean {
  if (!value || !secret) return false;
  const dot = value.indexOf(".");
  if (dot <= 0) return false;
  const exp = value.slice(0, dot);
  const sig = value.slice(dot + 1);
  if (!/^\d{1,16}$/.test(exp)) return false;
  if (!safeEqual(sig, hmac(exp, secret))) return false;
  return Number(exp) > now;
}

/** 比對管理員密碼（固定時間比較） */
export function checkAdminPassword(input: unknown, expected: string): boolean {
  if (typeof input !== "string" || !input || !expected) return false;
  return safeEqual(input, expected);
}

export function readCookie(req: Request, name: string): string | null {
  const header = req.headers.get("cookie");
  if (!header) return null;
  for (const part of header.split(";")) {
    const eq = part.indexOf("=");
    if (eq < 0) continue;
    if (part.slice(0, eq).trim() === name) {
      const raw = part.slice(eq + 1).trim();
      try {
        return decodeURIComponent(raw);
      } catch {
        return raw;
      }
    }
  }
  return null;
}

export function adminCookieHeader(value: string, maxAgeSeconds: number): string {
  return `${ADMIN_COOKIE}=${value}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${maxAgeSeconds}`;
}

/** 請求有沒有帶管理員 cookie（不驗證，只看有沒有） */
export function hasAdminCookie(req: Request): boolean {
  return !!readCookie(req, ADMIN_COOKIE);
}

/**
 * 這個請求是不是有效的管理員。沒有 cookie → false；
 * 有 cookie 但伺服器缺 APP_SECRET → 丟 503（不能放行，也讓人知道是設定問題）。
 */
export function isAdminRequest(req: Request, now = Date.now()): boolean {
  const value = readCookie(req, ADMIN_COOKIE);
  if (!value) return false;
  return verifyAdminSession(value, requireEnv("APP_SECRET"), now);
}

/**
 * 防 CSRF：靠 cookie 授權的變更操作，Origin 必須和自己的網址相同。
 * （cookie 已經是 SameSite=Strict，這是第二層。）
 * - Origin 協定只接受 http: / https:（本機開發 http://localhost 也能用）
 * - host 兩邊都轉小寫再比對
 * - 有 x-forwarded-proto（例如 Vercel）時，Origin 的協定要和它一致
 */
export function requireSameOrigin(req: Request) {
  if (!isSameOrigin(req)) throw new ApiError(403, "請從 App 頁面操作（來源檢查失敗）", "bad_origin");
}

/** 代理標頭可能是 "a, b"，取第一個值 */
const firstValue = (v: string | null) => (v ?? "").split(",")[0].trim().toLowerCase();

function isSameOrigin(req: Request): boolean {
  const origin = req.headers.get("origin");
  const host = firstValue(req.headers.get("x-forwarded-host") ?? req.headers.get("host"));
  if (!origin || !host) return false;
  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    return false;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return false;
  if (url.host.toLowerCase() !== host) return false;
  const proto = firstValue(req.headers.get("x-forwarded-proto"));
  if (proto && url.protocol !== `${proto}:`) return false;
  return true;
}

/** 管理員專用 API：Origin 檢查（變更操作）＋ cookie 驗證 */
export function requireAdmin(req: Request, { mutating }: { mutating: boolean }) {
  if (mutating) requireSameOrigin(req);
  if (!isAdminRequest(req)) throw new ApiError(401, "請先用管理員密碼登入", "admin_required");
}
