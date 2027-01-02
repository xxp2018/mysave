import { and, desc, eq, ne, sql } from "drizzle-orm";
import { db } from "@repo/db";
import { users, videoMutes, videos } from "@repo/db/schema";

/**
 * 动态流的「推荐」半边（v61，v92 起「不感兴趣」参与打分）。
 *
 * 口径很土，但可解释、可复算，符合「不做推荐算法」的产品约定：
 *  - 候选 = 已发布 + 公开的片；
 *  - 登录用户剔除「自己」、「已关注的人」（关注的人已经在「关注」这个 tab 里了，别重复）
 *    和「自己划过不感兴趣的」那几条；
 *  - 基础分 = 互动分 / 时间衰减，Hacker News 那套：
 *      base = (like*3 + comment*5 + 1) / (小时数 + 2)^0.7
 *  - **v92 起的降权**：划过的不只是「看不见那一条」，还会让「同一作者」与「同一类型」往后沉：
 *      final = base / (1 + 0.8 × 划过的该作者条数) / (1 + 0.4 × 划过的同 kind 条数)
 *    权重写在 `MUTE_AUTHOR_WEIGHT` / `MUTE_KIND_WEIGHT`，页面上原样写着，谁都能复算。
 *    **不隐藏**：降权只是排序，用 `?ignoreMutes=1` 或从「不感兴趣的」里恢复就回到原位 ——
 *    一个人的观感不该变成对作者的处罚（作者的作品也不会被标任何东西）。
 *
 * 没有协同过滤、没有画像、没有个性化 embedding —— 用户明确说过不要「猜你喜欢」那一套。
 */

export const RECOMMEND_LIMIT = 24;

/** 划过这个作者的 N 条 → 该作者的其余片除以 (1 + 0.8N) */
export const MUTE_AUTHOR_WEIGHT = 0.8;
/** 划过同 kind 的 N 条 → 该类型除以 (1 + 0.4N)（图集/文字划得多，视频就不会被误伤太多） */
export const MUTE_KIND_WEIGHT = 0.4;

/** 候选池倍率：先按基础分多取一些，再在 JS 里按降权后的分复排 —— 不然降权完池子里没牌可换 */
const POOL_FACTOR = 3;

export interface DiscoverItem {
  id: string;
  title: string;
  kind: string;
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
  /** 基础分（互动分 ÷ 时间衰减），接口原样给，便于外部复算 */
  baseScore: number;
  /** 降权后真正用于排序的分 */
  score: number;
  /** 我划过这个作者的几条 / 划过这个类型的几条（0 = 没动过） */
  authorMutes: number;
  kindMutes: number;
}

/** 互动分 / 时间衰减；写成 SQL 片段，排序与「为什么排这儿」共用一套口径 */
const scoreSql = sql`(coalesce(${videos.likeCount}, 0) * 3 + coalesce(${videos.commentCount}, 0) * 5 + 1)
  / power(greatest(0, extract(epoch from (now() - coalesce(${videos.publishedAt}, ${videos.createdAt}))) / 3600) + 2, 0.7)`;

/** 基础分（与 SQL 里那条完全同口径，页面与脚本都用它复算） */
export function baseScoreOf(it: { likeCount: number; commentCount: number; publishedAt: Date | null; createdAt: Date }): number {
  const t = new Date(it.publishedAt ?? it.createdAt).getTime();
  const hours = Math.max(0, (Date.now() - t) / 3600_000);
  return (it.likeCount * 3 + it.commentCount * 5 + 1) / Math.pow(hours + 2, 0.7);
}

/** 降权后的分：页面文案、验收脚本、服务端排序三处共用这一个函数，别各写一份 */
export function withMutePenalty(base: number, authorMutes: number, kindMutes: number): number {
  return base / (1 + MUTE_AUTHOR_WEIGHT * Math.max(0, authorMutes)) / (1 + MUTE_KIND_WEIGHT * Math.max(0, kindMutes));
}

export interface MuteSignals {
  byAuthor: Map<string, number>;
  byKind: Map<string, number>;
  total: number;
}

/**
 * 我划过哪些作者、哪些类型（一次聚合查完，别按条查）。
 * 只读 `video_mutes` 与那条片的作者/类型 —— 「划过的那条」本身在候选里已被剔除，不重复算。
 */
export async function fetchMuteSignals(viewerId: string | null): Promise<MuteSignals> {
  const empty: MuteSignals = { byAuthor: new Map(), byKind: new Map(), total: 0 };
  if (!viewerId) return empty;

  const rows = await db
    .select({
      authorId: videos.authorId,
      kind: videos.kind,
      n: sql<number>`count(*)::int`,
    })
    .from(videoMutes)
    .innerJoin(videos, eq(videos.id, videoMutes.videoId))
    .where(eq(videoMutes.userId, viewerId))
    .groupBy(videos.authorId, videos.kind);

  const byAuthor = new Map<string, number>();
  const byKind = new Map<string, number>();
  let total = 0;
  for (const r of rows) {
    const n = Number(r.n);
    total += n;
    byAuthor.set(r.authorId, (byAuthor.get(r.authorId) ?? 0) + n);
    byKind.set(r.kind, (byKind.get(r.kind) ?? 0) + n);
  }
  return { byAuthor, byKind, total };
}

export async function fetchRecommendFeed(
  viewerId: string | null,
  limit = RECOMMEND_LIMIT,
  opts: { ignoreMutes?: boolean } = {},
): Promise<DiscoverItem[]> {
  const filters = [eq(videos.status, "published"), eq(videos.visibility, "public")];
  if (viewerId) {
    filters.push(ne(videos.authorId, viewerId));
    // 已关注的人留给「关注」tab，这里不重复推
    filters.push(sql`not exists (select 1 from follows f where f.follower_id = ${viewerId} and f.followee_id = ${videos.authorId})`);
    // v79：自己划过「不感兴趣」的那几条也别再来
    filters.push(sql`not exists (select 1 from video_mutes m where m.user_id = ${viewerId} and m.video_id = ${videos.id})`);
  }

  const wantPenalty = Boolean(viewerId) && !opts.ignoreMutes;
  const signals = wantPenalty ? await fetchMuteSignals(viewerId) : { byAuthor: new Map(), byKind: new Map(), total: 0 };

  const rows = await db
    .select({
      id: videos.id,
      title: videos.title,
      kind: videos.kind,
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
    .limit(Math.min(Math.max(limit, 1), 60) * POOL_FACTOR);

  const items: DiscoverItem[] = rows.map((r) => {
    const baseScore = baseScoreOf(r);
    const authorMutes = signals.byAuthor.get(r.authorId) ?? 0;
    const kindMutes = signals.byKind.get(r.kind) ?? 0;
    return {
      ...r,
      baseScore,
      score: withMutePenalty(baseScore, authorMutes, kindMutes),
      authorMutes,
      kindMutes,
    };
  });

  // 没有降权信号时保持 SQL 的顺序（分数相等时也不乱动），有信号才按降权后的分复排
  if (signals.total > 0) {
    items.sort((a, b) => b.score - a.score || (a.id < b.id ? 1 : -1));
  }
  return items.slice(0, Math.min(Math.max(limit, 1), 60));
}

/** 推荐位为什么排在这一条：给页面一句人话，别让「推荐」变成玄学 */
export function scoreNote(row: DiscoverItem): string {
  const bits: string[] = [];
  if (row.likeCount > 0) bits.push(`${row.likeCount} 人点了赞`);
  if (row.commentCount > 0) bits.push(`${row.commentCount} 条互评`);
  const t = (row.publishedAt ?? row.createdAt).getTime();
  const hours = Math.max(0, Math.round((Date.now() - t) / 3600_000));
  bits.push(hours < 1 ? "刚刚交的" : hours < 24 ? `${hours} 小时前交的` : `${Math.round(hours / 24)} 天前交的`);
  if (row.authorMutes > 0) bits.push(`你划过这个作者 ${row.authorMutes} 条 · 已降权`);
  if (row.kindMutes > 0 && row.authorMutes === 0) bits.push(`你划过同类型 ${row.kindMutes} 条 · 略降`);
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
