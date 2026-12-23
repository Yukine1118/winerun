// 取得用戶端 IP 的雜湊（只在伺服器端執行）。資料庫只存雜湊，不存原始 IP。
import { createHmac } from "node:crypto";
import { requireEnv } from "./config";

/** Vercel 會把真正的用戶端 IP 放在 x-forwarded-for 的第一個值 */
export function clientIp(req: Request): string {
  const forwarded = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  if (forwarded) return forwarded;
  const real = req.headers.get("x-real-ip")?.trim();
  return real || "unknown";
}

/** HMAC-SHA256(IP, APP_SECRET)。沒有 APP_SECRET 就丟錯（不能放行） */
export function ipHash(req: Request): string {
  const secret = requireEnv("APP_SECRET");
  return createHmac("sha256", secret).update(`ip:${clientIp(req)}`).digest("hex");
}
