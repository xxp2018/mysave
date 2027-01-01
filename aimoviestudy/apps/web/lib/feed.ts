import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { db } from "@repo/db";
import { likes, topics, users, videos } from "@repo/db/schema";
import { fetchImageCounts, textExcerpt } from "@/lib/posts";

/**
 * 刷片流（M3 基础版）：**按发布/创建时间倒序**，不做推荐算法。
 * 与「创作精选」刻意分开：精选看的是最好的一批，刷片流看的是最新的一批，
 * 所以这里既不排序 boostUntil，也不按诊断分排，只是时间线。
 */
export interface FeedItem {
  id: string;
  title: string;
  /** 作品类型（v62）：video / gallery / text —— 图文没有成片，刷片流要换一种画法 */
  kind: string;
  /** 文字作品正文摘要；非文字作品为 null */
  bodyExcerpt: string | null;
  /** 图集张数；非图集为 0 */
  imageCount: number;
  authorId: string;
  authorNickname: string;
  authorAvatar: string | null;
  coverAssetId: string | null;
  outputAssetId: string | null;
  hasHls: boolean;
  durationSec: number | null;
  width: number | null;
  height: number | null;
  likeCount: number;
  commentCount: number;
  topicTitle: string | null;
  /** 当前登录用户是否已经点过赞（未登录恒 false） */
  liked: boolean;
  publishedAt: number | null;
}

export interface FeedPage {
  items: FeedItem[];
  hasMore: boolean;
  nextOffset: number;
}

export const FEED_PAGE_SIZE = 8;

export async function fetchFeedPage(
  offset = 0,
  limit = FEED_PAGE_SIZE,
  viewerId: string | null = null,
): Promise<FeedPage> {
  const safeOffset = Number.isFinite(offset) && offset > 0 ? Math.floor(offset) : 0;
  const safeLimit = Math.min(Math.max(Math.floor(limit) || FEED_PAGE_SIZE, 1), 30);

  const filters = [eq(videos.status, "published"), eq(videos.visibility, "public")];
  // v79：自己划掉的那些别再出现。用 not exists 而不是拉 id 列表，屏蔽多了也不会把 SQL 撑成几百个参数。
  if (viewerId) {
    filters.push(
      sql`not exists (select 1 from video_mutes m where m.user_id = ${viewerId} and m.video_id = ${videos.id})`,
    );
  }

  const rows = await db
    .select({
      id: videos.id,
      title: videos.title,
      kind: videos.kind,
      bodyText: videos.bodyText,
      authorId: videos.authorId,
      coverAssetId: videos.coverAssetId,
      outputAssetId: videos.outputAssetId,
      hlsManifest: videos.hlsManifest,
      durationSec: videos.durationSec,
      width: videos.width,
      height: videos.height,
      likeCount: videos.likeCount,
      commentCount: videos.commentCount,
      publishedAt: videos.publishedAt,
      createdAt: videos.createdAt,
      authorNickname: users.nickname,
      authorAvatar: users.avatarUrl,
      topicTitle: topics.title,
    })
    .from(videos)
    .innerJoin(users, eq(users.id, videos.authorId))
    .leftJoin(topics, eq(topics.id, videos.topicId))
    .where(and(...filters))
    .orderBy(desc(sql`coalesce(${videos.publishedAt}, ${videos.createdAt})`), desc(videos.id))
    .limit(safeLimit + 1)
    .offset(safeOffset);

  const hasMore = rows.length > safeLimit;
  const pageRows = hasMore ? rows.slice(0, safeLimit) : rows;
  if (pageRows.length === 0) return { items: [], hasMore: false, nextOffset: safeOffset };

  const ids = pageRows.map((r) => r.id);
  let likedSet = new Set<string>();
  if (viewerId) {
    const liked = await db
      .select({ videoId: likes.videoId })
      .from(likes)
      .where(and(eq(likes.userId, viewerId), inArray(likes.videoId, ids)));
    likedSet = new Set(liked.map((l) => l.videoId));
  }

  // 图集张数：只算条数，不拉图（列表页只要角标）
  const imageCounts = await fetchImageCounts(pageRows.filter((r) => r.kind === "gallery").map((r) => r.id));

  const items: FeedItem[] = pageRows.map((r) => ({
    id: r.id,
    title: r.title,
    kind: r.kind,
    bodyExcerpt: r.kind === "text" ? textExcerpt(r.bodyText, 90) : null,
    imageCount: imageCounts.get(r.id) ?? 0,
    authorId: r.authorId,
    authorNickname: r.authorNickname,
    authorAvatar: r.authorAvatar,
    coverAssetId: r.coverAssetId,
    outputAssetId: r.outputAssetId,
    hasHls: !!r.hlsManifest,
    durationSec: r.durationSec,
    width: r.width,
    height: r.height,
    likeCount: r.likeCount,
    commentCount: r.commentCount,
    topicTitle: r.topicTitle ?? null,
    liked: likedSet.has(r.id),
    publishedAt: (r.publishedAt ?? r.createdAt)?.getTime() ?? null,
  }));

  return { items, hasMore, nextOffset: safeOffset + items.length };
}
