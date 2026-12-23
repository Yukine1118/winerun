// GET /api/admin/recipes：列出已刪除（30 天內可救回）的酒譜，只有管理員可以看
import { connection } from "next/server";
import { getAdminSupabase } from "@/lib/supabase/server";
import { handle } from "@/lib/server/api";
import { requireAdmin } from "@/lib/server/adminSession";
import { throwDbError } from "@/lib/server/config";

export const GET = handle(async (req: Request) => {
  await connection();
  requireAdmin(req, { mutating: false });
  const { data, error } = await getAdminSupabase()
    .from("recipes")
    .select("id, name, base_spirit, created_by, photo_url, deleted_at")
    .not("deleted_at", "is", null)
    .order("deleted_at", { ascending: false })
    .limit(200);
  if (error) throwDbError(error);
  return Response.json({ recipes: data ?? [] }, { headers: { "Cache-Control": "no-store" } });
});
