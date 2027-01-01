import { and, desc, eq, sql } from "drizzle-orm";
import { db } from "@repo/db";
import { users, videoMutes, videos } from "@repo/db/schema";

/**
 * 「不感兴趣」（v79）
 *
 * 刷片流里划掉一条 = 记一行 `video_mutes`，然后：
 *  - 刷片流与「推荐」tab 的候选里都不再出现这条；
 *  - 不改作品任何计数，也不写后台审计 —— 这是一个人的观感，不是对作者的处罚。
 * 恢复就是把这一行删掉。没有「屏蔽这个作者」：那属于拉黑（v58 已有 block），两件事别混。
 */

export interface MutedItem {
  videoId: string;
  title: string;
  kind: string;
  coverAssetId: string | null;
  authorName: string | null;
  createdAt: Date;
}

export const MY_MUTE_LIMIT = 100;

/** 记一条「不感兴趣」；重复点不报错（幂等） */
export async function muteVideo(userId: string, videoId: string): Promise<boolean> {
  const rows = await db
    .insert(videoMutes)
    .values({ userId, videoId })
    .onConflictDoNothing({ target: [videoMutes.userId, videoMutes.videoId] })
    .returning({ videoId: videoMutes.videoId });
  // 已经屏蔽过也当他「成功」——用户点第二次只想确认「它不会再来了」
  return rows.length > 0;
}

/** 恢复一条；不传 videoId 时清空这个人的全部屏蔽 */
export async function unmuteVideo(userId: string, videoId?: string): Promise<number> {
  const rows = await db
    .delete(videoMutes)
    .where(videoId ? and(eq(videoMutes.userId, userId), eq(videoMutes.videoId, videoId)) : eq(videoMutes.userId, userId))
    .returning({ videoId: videoMutes.videoId });
  return rows.length;
}

/** 我屏蔽过的（给「我的 → 不感兴趣的」列表，能一条条恢复） */
export async function fetchMyMutes(userId: string, limit = MY_MUTE_LIMIT): Promise<MutedItem[]> {
  const rows = await db
    .select({
      videoId: videoMutes.videoId,
      createdAt: videoMutes.createdAt,
      title: videos.title,
      kind: videos.kind,
      coverAssetId: videos.coverAssetId,
      authorName: users.nickname,
    })
    .from(videoMutes)
    .innerJoin(videos, eq(videos.id, videoMutes.videoId))
    .leftJoin(users, eq(users.id, videos.authorId))
    .where(eq(videoMutes.userId, userId))
    .orderBy(desc(videoMutes.createdAt))
    .limit(Math.min(Math.max(limit, 1), MY_MUTE_LIMIT));

  return rows.map((r) => ({
    videoId: r.videoId,
    title: r.title,
    kind: r.kind,
    coverAssetId: r.coverAssetId,
    authorName: r.authorName ?? null,
    createdAt: r.createdAt,
  }));
}

/** 屏蔽条数（「我的」页给个角标，别让人忘了自己划掉过什么） */
export async function countMyMutes(userId: string): Promise<number> {
  const rows = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(videoMutes)
    .where(eq(videoMutes.userId, userId));
  return Number(rows[0]?.n ?? 0);
}
