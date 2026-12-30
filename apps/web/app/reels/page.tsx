import { and, desc, eq, sql } from "drizzle-orm";
import { db } from "@repo/db";
import { users, videos } from "@repo/db/schema";
import { ReelsFeed, type ReelItem } from "@/components/reels-feed";

export const dynamic = "force-dynamic";

async function getReels(limit = 20): Promise<ReelItem[]> {
  try {
    const rows = await db
      .select({
        id: videos.id,
        title: videos.title,
        description: videos.description,
        outputAssetId: videos.outputAssetId,
        coverAssetId: videos.coverAssetId,
        commentCount: videos.commentCount,
        durationSec: videos.durationSec,
        authorNickname: users.nickname,
        boostUntil: videos.boostUntil,
      })
      .from(videos)
      .innerJoin(users, eq(users.id, videos.authorId))
      .where(and(eq(videos.status, "published"), eq(videos.visibility, "public")))
      .orderBy(sql`${videos.boostUntil} desc nulls last`, desc(sql`coalesce(${videos.publishedAt}, ${videos.createdAt})`))
      .limit(limit);
    return rows.map((r) => ({
      id: r.id,
      title: r.title,
      description: r.description,
      outputAssetId: r.outputAssetId,
      coverAssetId: r.coverAssetId,
      commentCount: r.commentCount,
      durationSec: r.durationSec,
      authorNickname: r.authorNickname,
      boosted: !!r.boostUntil && r.boostUntil.getTime() > Date.now(),
    }));
  } catch {
    return [];
  }
}

export default async function ReelsPage({
  searchParams,
}: {
  searchParams: Promise<{ start?: string }>;
}) {
  const [items, params] = await Promise.all([getReels(), searchParams]);
  return <ReelsFeed items={items} startId={params.start} />;
}
