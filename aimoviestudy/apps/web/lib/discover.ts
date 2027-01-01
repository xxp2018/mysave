import { and, desc, eq, ne, sql } from "drizzle-orm";
import { db } from "@repo/db";
import { users, videos } from "@repo/db/schema";

/**
 * 动态流的「推荐」半边（v61）。
 *
 * 口径很土，但可解释、可复算，符合「不做推荐算法」的产品约定：
 *  - 候选 = 已发布 + 公开的片；
 *  - 登录用户剔除「自己」和「已关注的人」（关注的人已经在「关注」这个 tab 里了，别重复）；
 *  - 排序 = 互动分 / 时间衰减，Hacker News 那套：
 *      score = (like*3 + comment*5 + 1) / (小时数 + 2)^0.7
 *    互动多、刚发的排前面，老片再怎么热也会顺次往下沉。
 *
 * 没有协同过滤、没有画像、没有个性化 embedding —— 用户明确说过不要「猜你喜欢」那一套。
 */

export const RECOMMEND_LIMIT = 24;

export interface DiscoverItem {
  id: string;
  title: string;
  coverAssetId: string | null;
  durationSec: number | null;
  commentCount: number;
  likeCount: number;
  publishedAt: Date | null;
  createdAt: Date;
  authorId: string;
  authorName: string;
  authorAvatar: string | null;
  topicTitle: string | null;
}

/** 互动分 / 时间衰减；写成 SQL 片段，排序与「为什么排这儿」共用一套口径 */
const scoreSql = sql`(coalesce(${videos.likeCount}, 0) * 3 + coalesce(${videos.commentCount}, 0) * 5 + 1)
  / power(greatest(0, extract(epoch from (now() - coalesce(${videos.publishedAt}, ${videos.createdAt}))) / 3600) + 2, 0.7)`;

export async function fetchRecommendFeed(viewerId: string | null, limit = RECOMMEND_LIMIT): Promise<DiscoverItem[]> {
  const filters = [eq(videos.status, "published"), eq(videos.visibility, "public")];
  if (viewerId) {
    filters.push(ne(videos.authorId, viewerId));
    // 已关注的人留给「关注」tab，这里不重复推
    filters.push(sql`not exists (select 1 from follows f where f.follower_id = ${viewerId} and f.followee_id = ${videos.authorId})`);
    // v79：自己划过「不感兴趣」的那几条也别再来
    filters.push(sql`not exists (select 1 from video_mutes m where m.user_id = ${viewerId} and m.video_id = ${videos.id})`);
  }

  const rows = await db
    .select({
      id: videos.id,
      title: videos.title,
      coverAssetId: videos.coverAssetId,
      durationSec: videos.durationSec,
      commentCount: videos.commentCount,
      likeCount: videos.likeCount,
      publishedAt: videos.publishedAt,
      createdAt: videos.createdAt,
      authorId: videos.authorId,
      authorName: users.nickname,
      authorAvatar: users.avatarUrl,
      topicTitle: sql<string | null>`(select t.title from topics t where t.id = ${videos.topicId})`,
    })
    .from(videos)
    .innerJoin(users, eq(users.id, videos.authorId))
    .where(and(...filters))
    .orderBy(desc(scoreSql), desc(videos.id))
    .limit(limit);

  return rows;
}

/** 推荐位为什么排在这一条：给页面一句人话，别让「推荐」变成玄学 */
export function scoreNote(row: DiscoverItem): string {
  const bits: string[] = [];
  if (row.likeCount > 0) bits.push(`${row.likeCount} 人点了赞`);
  if (row.commentCount > 0) bits.push(`${row.commentCount} 条互评`);
  const t = (row.publishedAt ?? row.createdAt).getTime();
  const hours = Math.max(0, Math.round((Date.now() - t) / 3600_000));
  bits.push(hours < 1 ? "刚刚交的" : hours < 24 ? `${hours} 小时前交的` : `${Math.round(hours / 24)} 天前交的`);
  return bits.join(" · ");
}

export interface RecommendAuthor {
  id: string;
  nickname: string;
  avatarUrl: string | null;
  works: number;
  lastAt: Date;
}

/**
 * 「推荐」tab 上半部分：值得认识的作者。
 * 同一条 score 按作者汇总（取该作者最高分的那条 + 作品数），剔除自己和已关注的人。
 */
export async function fetchRecommendAuthors(viewerId: string | null, limit = 8): Promise<RecommendAuthor[]> {
  const filters = [eq(videos.status, "published"), eq(videos.visibility, "public")];
  if (viewerId) {
    filters.push(ne(videos.authorId, viewerId));
    filters.push(sql`not exists (select 1 from follows f where f.follower_id = ${viewerId} and f.followee_id = ${videos.authorId})`);
    // v79：划过的那几条不计入「值得认识的作者」的分子（不然划掉了还在这儿占位）
    filters.push(sql`not exists (select 1 from video_mutes m where m.user_id = ${viewerId} and m.video_id = ${videos.id})`);
  }

  const rows = await db
    .select({
      id: users.id,
      nickname: users.nickname,
      avatarUrl: users.avatarUrl,
      works: sql<number>`count(*)::int`,
      best: sql<number>`max(${scoreSql})::float8`,
      lastAt: sql<Date>`max(coalesce(${videos.publishedAt}, ${videos.createdAt}))`,
    })
    .from(videos)
    .innerJoin(users, eq(users.id, videos.authorId))
    .where(and(...filters))
    .groupBy(users.id, users.nickname, users.avatarUrl)
    .orderBy(sql`max(${scoreSql}) desc`)
    .limit(limit);

  return rows.map((r) => ({ id: r.id, nickname: r.nickname, avatarUrl: r.avatarUrl, works: Number(r.works), lastAt: r.lastAt }));
}
