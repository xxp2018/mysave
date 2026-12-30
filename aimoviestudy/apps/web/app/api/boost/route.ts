import { and, eq, gt, sql } from "drizzle-orm";
import { db } from "@repo/db";
import { users, videos } from "@repo/db/schema";
import { requireUser } from "@/lib/auth";
import { BadRequest, ok, readJson, toErrorResponse } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** 兑换规则：3 积分 → 自己一条已发布成片进「互评推荐」24 小时 */
const BOOST_COST = 3;
const BOOST_HOURS = 24;

export async function POST(req: Request) {
  try {
    const user = await requireUser();
    const body = await readJson<{ videoId?: string }>(req);
    const videoId = (body.videoId ?? "").trim();
    if (!videoId) throw new BadRequest("缺少 videoId");

    const rows = await db
      .select({ id: videos.id, authorId: videos.authorId, status: videos.status, boostUntil: videos.boostUntil })
      .from(videos)
      .where(eq(videos.id, videoId))
      .limit(1);
    const video = rows[0];
    if (!video) return Response.json({ ok: false, error: "成片不存在" }, { status: 404 });
    if (video.authorId !== user.id) return Response.json({ ok: false, error: "只能推荐自己的作品" }, { status: 403 });
    if (video.status !== "published") throw new BadRequest("成片还没渲染完，不能推荐");
    if (video.boostUntil && video.boostUntil.getTime() > Date.now()) {
      throw new BadRequest("这条作品还在推荐位有效期内，过期后再兑换");
    }

    // 用带条件的 UPDATE 保证并发下不会把积分扣成负数
    const deducted = await db
      .update(users)
      .set({ points: sql`${users.points} - ${BOOST_COST}` })
      .where(and(eq(users.id, user.id), gt(users.points, BOOST_COST - 1)))
      .returning({ points: users.points });

    if (!deducted[0]) {
      throw new BadRequest(`积分不够：兑换一次推荐位需要 ${BOOST_COST} 分，评 3 条别人的片子就能攒到`);
    }

    const boostUntil = new Date(Date.now() + BOOST_HOURS * 3600 * 1000);
    await db.update(videos).set({ boostUntil }).where(eq(videos.id, videoId));

    return ok({ points: deducted[0].points, boostUntil, cost: BOOST_COST, hours: BOOST_HOURS });
  } catch (err) {
    return toErrorResponse(err);
  }
}
