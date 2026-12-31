import { and, eq, sql } from "drizzle-orm";
import { db } from "@repo/db";
import { follows, users } from "@repo/db/schema";
import { requireUser } from "@/lib/auth";
import { BadRequest, ok, toErrorResponse } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * 关注 / 取消关注（一个接口切换）。
 *
 * 关注不是互评：不给积分也不占推荐位，它只决定「关注的作者」那一页里出现谁。
 */
export async function POST(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    const me = await requireUser();
    const { id } = await ctx.params;
    if (id === me.id) throw new BadRequest("不能关注自己");

    const exists = await db.select({ id: users.id }).from(users).where(eq(users.id, id)).limit(1);
    if (!exists[0]) return Response.json({ ok: false, error: "这位同学不存在" }, { status: 404 });

    const had = await db
      .select({ followerId: follows.followerId })
      .from(follows)
      .where(and(eq(follows.followerId, me.id), eq(follows.followeeId, id)))
      .limit(1);

    if (had.length) {
      await db.delete(follows).where(and(eq(follows.followerId, me.id), eq(follows.followeeId, id)));
    } else {
      await db.insert(follows).values({ followerId: me.id, followeeId: id }).onConflictDoNothing();
    }

    const cnt = await db
      .select({ n: sql<number>`count(*)::int` })
      .from(follows)
      .where(eq(follows.followeeId, id));

    return ok({ following: had.length === 0, followers: Number(cnt[0]?.n ?? 0) });
  } catch (err) {
    return toErrorResponse(err);
  }
}
