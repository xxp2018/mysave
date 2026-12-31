import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { db } from "@repo/db";
import { clips, diagnoses, tags, topics, users, videoTags, videos } from "@repo/db/schema";
import { STYLES } from "@/content/styles";

/** 创作精选卡片的一条数据（服务端查好，客户端只管排版和筛选） */
export interface CuratedItem {
  id: string;
  title: string;
  authorId: string;
  authorNickname: string;
  authorAvatar: string | null;
  coverAssetId: string | null;
  outputAssetId: string | null;
  durationSec: number | null;
  clipCount: number;
  commentCount: number;
  likeCount: number;
  playCount: number;
  boosted: boolean;
  /** null = 还没跑过看片诊断 */
  problemCount: number | null;
  topicTitle: string | null;
  /** 风格馆的 code（A1…A14），作者交片时标注的；没标就是 null */
  styleCode: string | null;
  publishedAt: number | null;
}

export interface CuratedPage {
  items: CuratedItem[];
  hasMore: boolean;
  /** 下一次要跳过的条数，客户端可以直接回传 */
  nextOffset: number;
}

export const CURATED_PAGE_SIZE = 24;

/**
 * 分页取「创作精选」：按「互评推荐 → 最新发布」排序，偏移分页。
 * 数据量小（十几到几百条）、排序几乎没有抖动，偏移分页够用且实现最简单。
 */
export async function fetchCuratedPage(
  offset = 0,
  limit = CURATED_PAGE_SIZE,
  filter?: { tagSlugs?: string[] },
): Promise<CuratedPage> {
  const safeOffset = Number.isFinite(offset) && offset > 0 ? Math.floor(offset) : 0;
  const safeLimit = Math.min(Math.max(Math.floor(limit) || CURATED_PAGE_SIZE, 1), 60);

  // 风格馆的四维筛选：每个 slug 一条 exists，多个标签就是「同时挂着这几个标签」
  const tagConds = (filter?.tagSlugs ?? [])
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean)
    .map(
      (slug) =>
        sql`exists (select 1 from video_tags vt join tags t on t.id = vt.tag_id where vt.video_id = ${videos.id} and t.slug = ${slug})`,
    );

  const rows = await db
    .select({
      id: videos.id,
      title: videos.title,
      coverAssetId: videos.coverAssetId,
      outputAssetId: videos.outputAssetId,
      durationSec: videos.durationSec,
      commentCount: videos.commentCount,
      likeCount: videos.likeCount,
      playCount: videos.playCount,
      boostUntil: videos.boostUntil,
      publishedAt: videos.publishedAt,
      createdAt: videos.createdAt,
      authorId: videos.authorId,
      authorNickname: users.nickname,
      authorAvatar: users.avatarUrl,
      topicTitle: topics.title,
    })
    .from(videos)
    .innerJoin(users, eq(users.id, videos.authorId))
    .leftJoin(topics, eq(topics.id, videos.topicId))
    .where(and(eq(videos.status, "published"), eq(videos.visibility, "public"), ...tagConds))
    .orderBy(
      sql`${videos.boostUntil} desc nulls last`,
      desc(sql`coalesce(${videos.publishedAt}, ${videos.createdAt})`),
      desc(videos.id),
    )
    .limit(safeLimit + 1)
    .offset(safeOffset);

  const hasMore = rows.length > safeLimit;
  const pageRows = hasMore ? rows.slice(0, safeLimit) : rows;
  if (pageRows.length === 0) {
    return { items: [], hasMore: false, nextOffset: safeOffset };
  }

  const ids = pageRows.map((r) => r.id);

  const [clipRows, diagRows, tagRows] = await Promise.all([
    db
      .select({ videoId: clips.videoId, n: sql<number>`count(*)::int` })
      .from(clips)
      .where(inArray(clips.videoId, ids))
      .groupBy(clips.videoId),
    db
      .select({ videoId: diagnoses.videoId, score: diagnoses.score, createdAt: diagnoses.createdAt })
      .from(diagnoses)
      .where(and(inArray(diagnoses.videoId, ids), eq(diagnoses.status, "done")))
      .orderBy(desc(diagnoses.createdAt)),
    db
      .select({ videoId: videoTags.videoId, slug: tags.slug })
      .from(videoTags)
      .innerJoin(tags, eq(tags.id, videoTags.tagId))
      .where(inArray(videoTags.videoId, ids)),
  ]);

  const clipMap = new Map(clipRows.map((r) => [r.videoId, r.n]));
  // tags.slug 存的是风格 code 的小写；对回风格馆的 A9 这种写法
  const styleBySlug = new Map(STYLES.map((s) => [s.code.toLowerCase(), s.code]));
  const styleMap = new Map<string, string>();
  for (const t of tagRows) {
    const code = styleBySlug.get(t.slug);
    if (code && !styleMap.has(t.videoId)) styleMap.set(t.videoId, code);
  }
  // 同一条片子可能有多次诊断，只拿最新那次的问题条数
  const diagMap = new Map<string, number>();
  for (const d of diagRows) {
    if (!d.videoId || diagMap.has(d.videoId)) continue;
    const problems = (d.score as { problems?: unknown[] } | null)?.problems;
    diagMap.set(d.videoId, Array.isArray(problems) ? problems.length : 0);
  }

  const items = pageRows.map((r) => ({
    id: r.id,
    title: r.title,
    authorId: r.authorId,
    authorNickname: r.authorNickname,
    authorAvatar: r.authorAvatar,
    coverAssetId: r.coverAssetId,
    outputAssetId: r.outputAssetId,
    durationSec: r.durationSec,
    clipCount: clipMap.get(r.id) ?? 0,
    commentCount: r.commentCount,
    likeCount: r.likeCount,
    playCount: r.playCount,
    boosted: !!r.boostUntil && r.boostUntil.getTime() > Date.now(),
    problemCount: diagMap.get(r.id) ?? null,
    topicTitle: r.topicTitle ?? null,
    styleCode: styleMap.get(r.id) ?? null,
    publishedAt: (r.publishedAt ?? r.createdAt)?.getTime() ?? null,
  }));

  return { items, hasMore, nextOffset: safeOffset + items.length };
}
