import { eq, sql } from "drizzle-orm";
import { db } from "@repo/db";
import { comments, videos } from "@repo/db/schema";
import { requireUser } from "@/lib/auth";
import { ok, toErrorResponse } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** 删除自己的评论（管理员可删任意一条）；计数回退由事务保证 */
export async function DELETE(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    const user = await requireUser();
    const { id } = await ctx.params;

    const rows = await db
      .select({ id: comments.id, userId: comments.userId, videoId: comments.videoId })
      .from(comments)
      .where(eq(comments.id, id))
      .limit(1);
    const row = rows[0];
    if (!row) return Response.json({ ok: false, error: "评论不存在" }, { status: 404 });
    if (row.userId !== user.id && user.role !== "admin" && user.role !== "moderator") {
      return Response.json({ ok: false, error: "只能删除自己的评论" }, { status: 403 });
    }

    await db.transaction(async (tx) => {
      await tx.delete(comments).where(eq(comments.id, id));
      await tx
        .update(videos)
        .set({ commentCount: sql`greatest(${videos.commentCount} - 1, 0)` })
        .where(eq(videos.id, row.videoId));
    });

    return ok({ deleted: id });
  } catch (err) {
    return toErrorResponse(err);
  }
}
