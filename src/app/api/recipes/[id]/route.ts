// PATCH  /api/recipes/<id>：修改酒譜（建立者的 x-recipe-token 或管理員）
// DELETE /api/recipes/<id>：軟刪除酒譜（30 天內管理員可以救回；照片保留）
import { getAdminSupabase } from "@/lib/supabase/server";
import { ApiError, handle, readJson } from "@/lib/server/api";
import { throwDbError } from "@/lib/server/config";
import { requireRecipeEditor } from "@/lib/server/recipeAuth";
import { bindPhoto, releaseOldPhoto, requireRecipeInput, unbindPhoto } from "@/lib/server/recipes";
import { isUuid } from "@/lib/uuid";

type Ctx = RouteContext<"/api/recipes/[id]">;

export const PATCH = handle(async (req: Request, ctx: Ctx) => {
  const { id } = await ctx.params;
  if (!isUuid(id)) throw new ApiError(404, "找不到這份酒譜");
  const { recipe: before } = await requireRecipeEditor(req, id);
  const input = requireRecipeInput(await readJson(req));
  const db = getAdminSupabase();

  // 先綁照片（不能用別份酒譜的照片），再更新內容
  const bound = input.photo_url ? await bindPhoto(input.photo_url, id) : null;

  // 建立者保持原樣，不因為別人編輯而改變
  const { created_by: _ignored, ...changes } = input;
  void _ignored;
  const { data, error } = await db
    .from("recipes")
    .update(changes)
    .eq("id", id)
    .is("deleted_at", null)
    .select()
    .maybeSingle();
  if (error || !data) {
    if (bound?.newlyBound) await unbindPhoto(bound.path, id);
    if (error) throwDbError(error);
    throw new ApiError(404, "找不到這份酒譜");
  }

  if (before.photo_url && before.photo_url !== input.photo_url) await releaseOldPhoto(before.photo_url, id);
  return { recipe: data };
});

export const DELETE = handle(async (req: Request, ctx: Ctx) => {
  const { id } = await ctx.params;
  if (!isUuid(id)) throw new ApiError(404, "找不到這份酒譜");
  await requireRecipeEditor(req, id);
  const { data, error } = await getAdminSupabase()
    .from("recipes")
    .update({ deleted_at: new Date().toISOString() })
    .eq("id", id)
    .is("deleted_at", null)
    .select("id");
  if (error) throwDbError(error);
  if (!data || data.length === 0) throw new ApiError(404, "找不到這份酒譜");
  return { ok: true };
});
