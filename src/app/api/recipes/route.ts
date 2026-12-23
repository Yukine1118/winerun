// POST /api/recipes：新增酒譜（任何人都可以，但每個 IP 每小時有上限）
// 回傳 { recipe, editToken }：editToken 只給建立者，之後修改／刪除要帶在 x-recipe-token。
import { getAdminSupabase } from "@/lib/supabase/server";
import { handle, hashToken, newHostToken, readJson } from "@/lib/server/api";
import { ipHash } from "@/lib/server/clientIp";
import { throwDbError } from "@/lib/server/config";
import { takeRate } from "@/lib/server/rateLimit";
import { bindPhoto, requireRecipeInput } from "@/lib/server/recipes";

export const POST = handle(async (req: Request) => {
  const input = requireRecipeInput(await readJson(req));
  await takeRate("recipe_create", ipHash(req));

  const db = getAdminSupabase();
  const { data: recipe, error } = await db.from("recipes").insert(input).select().single();
  if (error) throw error;

  // 之後任何一步失敗，就把剛建的酒譜刪掉再丟錯（recipe_secrets 會跟著 cascade 刪除）
  const rollback = async () => {
    const { error: delErr } = await db.from("recipes").delete().eq("id", recipe.id);
    if (delErr) console.error("新增失敗後刪除酒譜也失敗", delErr);
  };

  const editToken = newHostToken();
  try {
    const { error: secretErr } = await db
      .from("recipe_secrets")
      .insert({ recipe_id: recipe.id, edit_token_hash: hashToken(editToken) });
    if (secretErr) throwDbError(secretErr);
    if (input.photo_url) await bindPhoto(input.photo_url, recipe.id);
  } catch (err) {
    await rollback();
    throw err;
  }

  return { recipe, editToken };
});
