/**
 * 给已经发布的成片补跑浅诊断（不需要重新渲染）
 * 用法：pnpm --filter @repo/worker exec tsx src/dev/analyze-backfill.ts [videoId]
 */
import { eq } from "drizzle-orm";
import { db } from "@repo/db";
import { clips as clipsTable, videoAssets, videos } from "@repo/db/schema";
import { resolveStoragePath } from "../storage";
import { analyzeVideo } from "../jobs/analyze";

async function clipSpans(videoId: string) {
  const rows = await db
    .select({
      inSec: clipsTable.inSec,
      outSec: clipsTable.outSec,
      assetDur: videoAssets.durationSec,
      hasAudio: videoAssets.hasAudio,
    })
    .from(clipsTable)
    .innerJoin(videoAssets, eq(videoAssets.id, clipsTable.assetId))
    .where(eq(clipsTable.videoId, videoId))
    .orderBy(clipsTable.orderIndex);
  return rows.map((r) => ({
    dur:
      r.inSec != null && r.outSec != null
        ? Number(r.outSec) - Number(r.inSec)
        : Number(r.assetDur ?? 0),
  }));
}

async function main() {
  const only = process.argv[2];
  const rows = await db
    .select({
      id: videos.id,
      authorId: videos.authorId,
      outputAssetId: videos.outputAssetId,
      durationSec: videos.durationSec,
      storageKey: videoAssets.storageKey,
      hasAudio: videoAssets.hasAudio,
    })
    .from(videos)
    .innerJoin(videoAssets, eq(videoAssets.id, videos.outputAssetId))
    .where(eq(videos.status, "published"));

  const targets = only ? rows.filter((r) => r.id === only) : rows;
  console.log(`待诊断 ${targets.length} 条`);

  for (const t of targets) {
    try {
      const clips = await clipSpans(t.id);
      const result = await analyzeVideo({
        videoId: t.id,
        userId: t.authorId,
        outputFile: resolveStoragePath(t.storageKey),
        duration: Number(t.durationSec ?? 0) || clips.reduce((a, c) => a + c.dur, 0),
        clips,
        assetId: t.outputAssetId,
        hasAudio: t.hasAudio ?? true,
      });
      console.log(
        `${t.id.slice(0, 8)}  ok  ${result.headline}  问题=${result.problems.length} 规则=${result.rules.join(",") || "无"}`,
      );
    } catch (err) {
      console.error(`${t.id.slice(0, 8)}  fail  ${err instanceof Error ? err.message : err}`);
    }
  }
  process.exit(0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
