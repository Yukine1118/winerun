// POST /api/admin/login：用管理員密碼登入，成功後發 HttpOnly cookie（30 天）
// 每個 IP 15 分鐘最多嘗試 5 次（登入成功的那次會退回，不算失敗）
import { ApiError, handle, readJson } from "@/lib/server/api";
import {
  ADMIN_SESSION_MS,
  adminCookieHeader,
  checkAdminPassword,
  requireSameOrigin,
  signAdminSession,
} from "@/lib/server/adminSession";
import { ipHash } from "@/lib/server/clientIp";
import { requireEnv } from "@/lib/server/config";
import { releaseRateEvent, takeRate } from "@/lib/server/rateLimit";

export const POST = handle(async (req: Request) => {
  requireSameOrigin(req);
  const secret = requireEnv("APP_SECRET");
  const password = requireEnv("RECIPE_ADMIN_PASSWORD");
  const body = await readJson(req);

  // 先記一次「嘗試」（同時送出也會依序計數），成功再退回
  const eventId = await takeRate("admin_login", ipHash(req));
  if (!checkAdminPassword(body.password, password)) {
    throw new ApiError(401, "密碼不正確", "bad_password");
  }
  await releaseRateEvent(eventId);

  const expiresAt = Date.now() + ADMIN_SESSION_MS;
  return Response.json(
    { ok: true, expiresAt },
    { headers: { "Set-Cookie": adminCookieHeader(signAdminSession(expiresAt, secret), ADMIN_SESSION_MS / 1000) } },
  );
});
