// POST /api/admin/logout：清掉管理員 cookie
import { handle } from "@/lib/server/api";
import { adminCookieHeader, requireSameOrigin } from "@/lib/server/adminSession";

export const POST = handle(async (req: Request) => {
  requireSameOrigin(req);
  return Response.json({ ok: true }, { headers: { "Set-Cookie": adminCookieHeader("", 0) } });
});
