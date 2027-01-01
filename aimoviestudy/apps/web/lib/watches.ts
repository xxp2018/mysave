import { and, desc, eq, sql } from "drizzle-orm";
import { db } from "@repo/db";
import { users, videoWatches, videos } from "@repo/db/schema";

/**
 * 观看历史（v78）：只记「点进作品页看过」这一件事。
 *
 * 为什么不在刷片流里也记：那里一处滑动就过一条，记下来整页都是「看过的」，
 * 历史会立刻变成垃圾。作品页是明确的「我要看这条」，才是用户真会回头找的东西。
 */
export interface WatchItem {
  videoId: string;
  title: string;
  kind: string;
  coverAssetId: string | null;
  durationSec: number | null;
  authorName: string | null;
  /** 看过几次（同一条反复点开会累加） */
  watchCount: number;
  watchedAt: Date;
  /** 这条片现在还能不能打开：被下架 / 转私密后仍留在历史里，但点进去打不开 */
  playable: boolean;
  stateNote: string | null;
}

export const MY_WATCH_LIMIT = 60;

/** 记一次观看：同一条只留一行，再看就 +1 并把时间顶到最新 */
export async function recordWatch(userId: string, videoId: string): Promise<{ watchCount: number } | null> {
  const rows = await db
    .insert(videoWatches)
    .values({ userId, videoId, watchCount: 1 })
    .onConflictDoUpdate({
      target: [videoWatches.userId, videoWatches.videoId],
      set: {
        watchCount: sql`${videoWatches.watchCount} + 1`,
        watchedAt: sql`now()`,
      },
    })
    .returning({ watchCount: videoWatches.watchCount });
  return rows[0] ?? null;
}

/** 移出一条；带 all=true 时清空这个人的历史 */
export async function removeWatch(userId: string, videoId?: string): Promise<number> {
  const rows = await db
    .delete(videoWatches)
    .where(videoId ? and(eq(videoWatches.userId, userId), eq(videoWatches.videoId, videoId)) : eq(videoWatches.userId, userId))
    .returning({ videoId: videoWatches.videoId });
  return rows.length;
}

/** 我的观看历史：按最近一次看的时间倒序，带上作品当下的状态 */
export async function fetchMyWatches(userId: string, limit = MY_WATCH_LIMIT): Promise<WatchItem[]> {
  const rows = await db
    .select({
      videoId: videoWatches.videoId,
      watchCount: videoWatches.watchCount,
      watchedAt: videoWatches.watchedAt,
      title: videos.title,
      kind: videos.kind,
      coverAssetId: videos.coverAssetId,
      durationSec: videos.durationSec,
      status: videos.status,
      visibility: videos.visibility,
      authorName: users.nickname,
    })
    .from(videoWatches)
    // 作品被硬删时这条历史也就没了（外键 cascade），所以这里用 inner join 不会丢「有历史但作品没了」的错觉
    .innerJoin(videos, eq(videos.id, videoWatches.videoId))
    .leftJoin(users, eq(users.id, videos.authorId))
    .where(eq(videoWatches.userId, userId))
    .orderBy(desc(videoWatches.watchedAt))
    .limit(Math.min(Math.max(limit, 1), MY_WATCH_LIMIT));

  return rows.map((r) => {
    const gone = r.status !== "published" || r.visibility === "private";
    return {
      videoId: r.videoId,
      title: r.title,
      kind: r.kind,
      coverAssetId: r.coverAssetId,
      durationSec: r.durationSec,
      authorName: r.authorName ?? null,
      watchCount: r.watchCount,
      watchedAt: r.watchedAt,
      playable: !gone,
      stateNote: gone ? (r.status === "removed" ? "已下架" : r.visibility === "private" ? "转私密了" : "暂不可看") : null,
    };
  });
}
