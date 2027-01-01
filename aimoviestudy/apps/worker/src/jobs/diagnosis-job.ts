import { desc, eq } from "drizzle-orm";
import { db } from "@repo/db";
import { diagnoses, notifications, videoAssets, videoMetrics, videos } from "@repo/db/schema";
import type { VideoMetricsData } from "@repo/shared";
import { failDiagnosisJob, type ClaimedDiagnosisJob } from "../queue";
import { materialize } from "../storage";
import { analyzeVideo, type ClipSpan } from "./analyze";

/**
 * 异步诊断任务：POST /api/diagnosis 只负责在 diagnoses 表里写一行 status=queued，
 * 真正的抓帧 / 量指标 / 出结论在这里跑（与出片自动诊断走同一段代码）。
 * 重跑时沿用上一版的镜长当兜底边界——同色素材切点检不出来时它比"平均切"准。
 */
export async function runDiagnosisJob(job: ClaimedDiagnosisJob): Promise<void> {
  if (!job.videoId) {
    await failDiagnosisJob(job.id, "诊断任务没有绑定成片");
    return;
  }

  try {
    const rows = await db
      .select({
        videoId: videos.id,
        authorId: videos.authorId,
        title: videos.title,
        outputAssetId: videos.outputAssetId,
        durationSec: videos.durationSec,
        storageKey: videoAssets.storageKey,
        assetDuration: videoAssets.durationSec,
        hasAudio: videoAssets.hasAudio,
      })
      .from(videos)
      .leftJoin(videoAssets, eq(videoAssets.id, videos.outputAssetId))
      .where(eq(videos.id, job.videoId))
      .limit(1);

    const video = rows[0];
    if (!video) {
      await failDiagnosisJob(job.id, "成片记录不存在");
      return;
    }
    if (!video.storageKey) {
      await failDiagnosisJob(job.id, "这条成片还没有可读的视频文件，等渲染完成后再诊断");
      return;
    }

    const duration = video.assetDuration ?? video.durationSec ?? 0;
    if (!duration) {
      await failDiagnosisJob(job.id, "拿不到成片时长，无法诊断");
      return;
    }

    // 兜底边界：优先用上一版量出来的镜长
    const prev = await db
      .select({ metrics: videoMetrics.metrics })
      .from(videoMetrics)
      .where(eq(videoMetrics.videoId, video.videoId))
      .orderBy(desc(videoMetrics.computedAt))
      .limit(1);
    const prevMetrics = (prev[0]?.metrics ?? null) as VideoMetricsData | null;
    const clips: ClipSpan[] =
      prevMetrics?.shotLengths?.length && prevMetrics.shotLengths.length > 0
        ? prevMetrics.shotLengths.map((dur) => ({ dur }))
        : [{ dur: duration }];

    const result = await analyzeVideo({
      videoId: video.videoId,
      userId: video.authorId,
      // v83：成片出片后已经从本地挪进 TOS，这里统一 materialize（本地有就用本地，没有就拉回来）
      outputFile: await materialize(video.storageKey),
      duration,
      clips,
      assetId: video.outputAssetId,
      hasAudio: video.hasAudio ?? true,
      diagnosisId: job.id,
    });

    // 站内通知：只给"用户自己点重新诊断"这条路径发，出片自动诊断不打扰
    const diff = result.diff ?? null;
    await db.insert(notifications).values({
      userId: video.authorId,
      type: "diagnosis_done",
      payload: {
        videoId: video.videoId,
        videoTitle: video.title,
        jobId: job.id,
        verdict: diff?.verdict ?? "same",
        solved: diff?.solved ?? [],
        introduced: diff?.introduced ?? [],
        problems: result.problems.length,
        summary:
          diff?.summary ??
          `诊断完成：${result.problems.length} 条结构问题，${result.plan?.length ?? 0} 步改进计划`,
      },
    });

    console.log(`[diagnose] ${video.videoId} 手动诊断完成（job ${job.id}）`);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error(`[diagnose] 任务 ${job.id} 失败：${message}`);
    await failDiagnosisJob(job.id, message);
  }
}
