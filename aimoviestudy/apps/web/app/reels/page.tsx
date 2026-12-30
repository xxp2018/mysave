import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { db } from "@repo/db";
import { clips, diagnoses, topics, users, videos } from "@repo/db/schema";
import { CuratedGrid, type CuratedItem } from "@/components/curated-grid";

export const dynamic = "force-dynamic";

/**
 * 创作精选：一次取回一屏够用的片子（60 条），分类/搜索都在客户端做，
 * 这样切分类不用等请求，也不会因为筛选把"精选"这个语义搞丢。
 */
async function getItems(): Promise<CuratedItem[]> {
  try {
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
        authorNickname: users.nickname,
        topicTitle: topics.title,
      })
      .from(videos)
      .innerJoin(users, eq(users.id, videos.authorId))
      .leftJoin(topics, eq(topics.id, videos.topicId))
      .where(and(eq(videos.status, "published"), eq(videos.visibility, "public")))
      .orderBy(
        sql`${videos.boostUntil} desc nulls last`,
        desc(sql`coalesce(${videos.publishedAt}, ${videos.createdAt})`),
      )
      .limit(60);

    if (rows.length === 0) return [];
    const ids = rows.map((r) => r.id);

    const [clipRows, diagRows] = await Promise.all([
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
    ]);

    const clipMap = new Map(clipRows.map((r) => [r.videoId, r.n]));
    // 同一条片子可能有多次诊断，只拿最新那次的问题条数
    const diagMap = new Map<string, number>();
    for (const d of diagRows) {
      if (!d.videoId || diagMap.has(d.videoId)) continue;
      const problems = (d.score as { problems?: unknown[] } | null)?.problems;
      diagMap.set(d.videoId, Array.isArray(problems) ? problems.length : 0);
    }

    return rows.map((r) => ({
      id: r.id,
      title: r.title,
      authorNickname: r.authorNickname,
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
      publishedAt: (r.publishedAt ?? r.createdAt)?.getTime() ?? null,
    }));
  } catch {
    return [];
  }
}

export default async function CuratedPage() {
  const items = await getItems();
  return <CuratedGrid items={items} />;
}
