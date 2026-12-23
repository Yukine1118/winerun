// GET /api/admin/me：這支手機現在是不是管理員（{ admin: boolean }）
import { connection } from "next/server";
import { handle } from "@/lib/server/api";
import { ADMIN_COOKIE, readCookie, verifyAdminSession } from "@/lib/server/adminSession";

export const GET = handle(async (req: Request) => {
  await connection(); // 每次都重新判斷，不要用編譯時的結果
  const value = readCookie(req, ADMIN_COOKIE);
  const secret = process.env.APP_SECRET?.trim() ?? "";
  // 缺 APP_SECRET 時一律不是管理員（不放行）
  const admin = !!value && !!secret && verifyAdminSession(value, secret);
  return Response.json({ admin }, { headers: { "Cache-Control": "no-store" } });
});
