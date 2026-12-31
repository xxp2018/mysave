import { and, asc, eq, gte, sql } from "drizzle-orm";
import { db } from "@repo/db";
import { comments, notifications, users, videos } from "@repo/db/schema";
import { requireUser } from "@/lib/auth";
import { assertCanInteract } from "@/lib/dispose";
import { BadRequest, ok, readJson, toErrorResponse } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** 互评积分规则（M1 版，见 PRD 15.x「评 3 条换 1 次推荐」） */
const MIN_SCORED_CHARS = 10; // 少于 10 个字算"水评"，不计分
const DAILY_POINT_CAP = 5; // 24 小时内最多计 5 分，防刷
const MAX_COMMENT_CHARS = 500;

function charLen(s: string): number {
  return [...s.trim()].length;
}

export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await ctx.params;

    const rows = await db
      .select({
        id: comments.id,
        content: comments.content,
        parentId: comments.parentId,
        likeCount: comments.likeCount,
        createdAt: comments.createdAt,
        userId: comments.userId,
        nickname: users.nickname,
        avatarUrl: users.avatarUrl,
      })
      .from(comments)
      .innerJoin(users, eq(users.id, comments.userId))
      .where(and(eq(comments.videoId, id), eq(comments.status, "pass")))
      .orderBy(asc(comments.createdAt))
      .limit(200);

    return ok({ comments: rows, total: rows.length });
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    const user = await requireUser();
    assertCanInteract(user);
    const { id } = await ctx.params;
    const body = await readJson<{ content?: string; parentId?: string }>(req);

    const content = (body.content ?? "").trim();
    if (charLen(content) < 2) throw new BadRequest("评论太短了，至少 2 个字");
    if (charLen(content) > MAX_COMMENT_CHARS) throw new BadRequest(`评论最多 ${MAX_COMMENT_CHARS} 字`);

    const videoRows = await db
      .select({ id: videos.id, authorId: videos.authorId, status: videos.status, title: videos.title })
      .from(videos)
      .where(eq(videos.id, id))
      .limit(1);
    const video = videoRows[0];
    if (!video) return Response.json({ ok: false, error: "成片不存在" }, { status: 404 });
    if (video.authorId === user.id) {
      // 自己的片子可以留言，但不计积分（互评的本意是评别人的片）
    }

    const parentId = body.parentId?.trim() || null;
    let parentAuthorId: string | null = null;
    if (parentId) {
      const parentRows = await db
        .select({ id: comments.id, videoId: comments.videoId, userId: comments.userId })
        .from(comments)
        .where(eq(comments.id, parentId))
        .limit(1);
      if (!parentRows[0] || parentRows[0].videoId !== id) throw new BadRequest("回复的评论不存在");
      parentAuthorId = parentRows[0].userId;
    }

    const since = new Date(Date.now() - 24 * 3600 * 1000);

    const result = await db.transaction(async (tx) => {
      // M1 暂无机器审核：先直接置 pass，接机审后改回 pending + 回调放行
      const inserted = await tx
        .insert(comments)
        .values({ videoId: id, userId: user.id, parentId, content, status: "pass" })
        .returning({ id: comments.id, createdAt: comments.createdAt });

      await tx
        .update(videos)
        .set({ commentCount: sql`${videos.commentCount} + 1` })
        .where(eq(videos.id, id));

      // 通知：作者收到新互评；被回复的人收到回复（去重、不通知自己）
      const snippet = charLen(content) > 40 ? `${[...content].slice(0, 40).join("")}…` : content;
      const targets: { userId: string; kind: "comment" | "reply" }[] = [];
      if (video.authorId !== user.id) targets.push({ userId: video.authorId, kind: "comment" });
      if (parentAuthorId && parentAuthorId !== user.id && parentAuthorId !== video.authorId) {
        targets.push({ userId: parentAuthorId, kind: "reply" });
      }
      if (targets.length > 0) {
        await tx.insert(notifications).values(
          targets.map((t) => ({
            userId: t.userId,
            type: "comment",
            payload: {
              kind: t.kind,
              videoId: id,
              videoTitle: video.title,
              commentId: inserted[0]!.id,
              fromUserId: user.id,
              fromNickname: user.nickname,
              fromAvatar: user.avatarUrl ?? null,
              snippet,
            },
          })),
        );
      }

      // 计分判定：够长 + 评的是别人的片 + 同一片只计一次 + 24h 上限
      let pointsAwarded = 0;
      let reason = "";
      if (video.authorId === user.id) {
        reason = "评论自己的作品不计积分";
      } else if (charLen(content) < MIN_SCORED_CHARS) {
        reason = `少于 ${MIN_SCORED_CHARS} 个字不计积分`;
      } else {
        const [scoredOnSameVideo] = await tx
          .select({ n: sql<number>`count(*)::int` })
          .from(comments)
          .where(
            and(
              eq(comments.videoId, id),
              eq(comments.userId, user.id),
              gte(comments.createdAt, new Date(0)),
              sql`length(${comments.content}) >= ${MIN_SCORED_CHARS}`,
            ),
          );
        const already = (scoredOnSameVideo?.n ?? 0) > 1; // 含刚插入的这条
        const [recent] = await tx
          .select({ n: sql<number>`count(*)::int` })
          .from(comments)
          .where(
            and(
              eq(comments.userId, user.id),
              gte(comments.createdAt, since),
              sql`length(${comments.content}) >= ${MIN_SCORED_CHARS}`,
            ),
          );
        if (already) {
          reason = "同一条片子只计一次分";
        } else if ((recent?.n ?? 0) > DAILY_POINT_CAP) {
          reason = `24 小时内最多计 ${DAILY_POINT_CAP} 分`;
        } else {
          await tx
            .update(users)
            .set({ points: sql`${users.points} + 1`, lastActiveAt: new Date() })
            .where(eq(users.id, user.id));
          pointsAwarded = 1;
        }
      }

      const [me] = await tx.select({ points: users.points }).from(users).where(eq(users.id, user.id));
      return { id: inserted[0]!.id, createdAt: inserted[0]!.createdAt, pointsAwarded, reason, points: me?.points ?? 0 };
    });

    return ok({
      comment: {
        id: result.id,
        content,
        parentId,
        userId: user.id,
        nickname: user.nickname,
        avatarUrl: user.avatarUrl,
        likeCount: 0,
        createdAt: result.createdAt,
      },
      pointsAwarded: result.pointsAwarded,
      pointsReason: result.pointsAwarded ? "" : result.reason,
      points: result.points,
    });
  } catch (err) {
    return toErrorResponse(err);
  }
}
