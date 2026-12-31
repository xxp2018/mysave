import { and, eq, sql } from "drizzle-orm";
import { db } from "@repo/db";
import { clips as clipsTable, videos } from "@repo/db/schema";
import { requireUser } from "@/lib/auth";
import { ok, toErrorResponse } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * 取自己某条片子的分镜稿，用来在创作台「按这份稿补交」时预填。
 *
 * 只给作者本人：分镜稿是别人没看过的规划，不该从接口漏出去（播放页另有一份展示口径）。
 */
export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    const user = await requireUser();
    const { id } = await ctx.params;

    const rows = await db
      .select({ title: videos.title, shotPlan: videos.shotPlan })
      .from(videos)
      .where(and(eq(videos.id, id), eq(videos.authorId, user.id)))
      .limit(1);

    const row = rows[0];
    if (!row) return Response.json({ ok: false, error: "没有这条片子" }, { status: 404 });

    const clipRows = await db
      .select({ n: sql<number>`count(*)::int` })
      .from(clipsTable)
      .where(eq(clipsTable.videoId, id));

    const plan = Array.isArray(row.shotPlan) ? row.shotPlan : [];
    return ok({ title: row.title, plan, clips: Number(clipRows[0]?.n ?? 0) });
  } catch (err) {
    return toErrorResponse(err);
  }
}
