// POST /api/admin/recipes/<id>/restore：救回軟刪除的酒譜（只有管理員）
import { getAdminSupabase } from "@/lib/supabase/server";
import { ApiError, handle } from "@/lib/server/api";
import { requireAdmin } from "@/lib/server/adminSession";
import { throwDbError } from "@/lib/server/config";
import { isUuid } from "@/lib/uuid";

type Ctx = RouteContext<"/api/admin/recipes/[id]/restore">;

export const POST = handle(async (req: Request, ctx: Ctx) => {
  const { id } = await ctx.params;
  requireAdmin(req, { mutating: true });
  if (!isUuid(id)) throw new ApiError(404, "找不到這份酒譜");
  const { data, error } = await getAdminSupabase()
    .from("recipes")
    .update({ deleted_at: null })
    .eq("id", id)
    .not("deleted_at", "is", null)
    .select()
    .maybeSingle();
  if (error) throwDbError(error);
  if (!data) throw new ApiError(404, "找不到這份已刪除的酒譜（可能已經救回或超過 30 天）");
  return { recipe: data };
});
