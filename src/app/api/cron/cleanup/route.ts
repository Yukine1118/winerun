// GET /api/cron/cleanup：每日清理（Vercel Cron 每天 UTC 19:00 呼叫，帶 Authorization: Bearer <CRON_SECRET>）
// 預設只 dry-run；環境變數 PHOTO_CLEANUP_ENABLED=true 才會真的刪。?dryRun=1 一律 dry-run。
import { connection } from "next/server";
import { handle } from "@/lib/server/api";
import { isDryRun, requireCronSecret, runCleanup } from "@/lib/server/cleanup";

export const GET = handle(async (req: Request) => {
  await connection();
  requireCronSecret(req);
  const report = await runCleanup(isDryRun(new URL(req.url)));
  return Response.json(report, { headers: { "Cache-Control": "no-store" } });
});
