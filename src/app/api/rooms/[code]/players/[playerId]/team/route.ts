// POST /api/rooms/ABCD/players/<id>/team：主持人把某個人移到某一組（teamId 為 null = 未分組）
import { getAdminSupabase } from "@/lib/supabase/server";
import { ApiError, handle, readJson, requireHost } from "@/lib/server/api";
import { isUuid } from "@/lib/uuid";

export const POST = handle(
  async (req: Request, ctx: RouteContext<"/api/rooms/[code]/players/[playerId]/team">) => {
    const { code, playerId } = await ctx.params;
    const room = await requireHost(req, code);
    if (!isUuid(playerId)) throw new ApiError(404, "找不到這位成員");
    const body = await readJson(req);
    // 空值 = 移到「未分組」；有值但格式不對就當作找不到這一組
    const teamId = body.teamId ? body.teamId : null;
    if (teamId !== null && !isUuid(teamId)) throw new ApiError(404, "找不到這一組");
    const db = getAdminSupabase();

    if (teamId) {
      const { data: team, error } = await db
        .from("teams")
        .select("id")
        .eq("id", teamId)
        .eq("room_id", room.id)
        .maybeSingle();
      if (error) throw error;
      if (!team) throw new ApiError(404, "找不到這一組");
    }

    const { data, error } = await db
      .from("players")
      .update({ team_id: teamId })
      .eq("id", playerId)
      .eq("room_id", room.id)
      .select();
    if (error) throw error;
    if (data.length === 0) throw new ApiError(404, "找不到這位成員");
    return { ok: true };
  },
);
