import path from "node:path";
import fs from "node:fs/promises";
import { eq } from "drizzle-orm";
import { db } from "@repo/db";
import { follows, notifications, renderJobs, users, videoAssets, videos } from "@repo/db/schema";
import { handleConcat, buildAbr } from "./concat";
import { analyzeVideo } from "./analyze";
import { markDone, markFailed, type ClaimedJob } from "../queue";
import { coverArgs, coverImageArgs, FFMPEG_BIN, probe, run } from "../ffmpeg";
import { materialize, resolveStoragePath, STORAGE_ROOT } from "../storage";
import {
  archiveEnabled,
  keepLocalCopies,
  listHlsFiles,
  pushFiles,
  relKeyOf,
  removeLocalArtifacts,
  type PushResult,
} from "./archive";

function relKey(absolute: string): string {
  return path.relative(STORAGE_ROOT, absolute).split(path.sep).join("/");
}

/**
 * 出片后通知关注者：只在成片公开时发，一人一条。
 * 粉丝多的时候也不炸库：一轮最多写 2000 条（开发版够用）。
 */
async function notifyFollowers(videoId: string): Promise<void> {
  const [v] = await db
    .select({
      title: videos.title,
      visibility: videos.visibility,
      authorId: videos.authorId,
      nickname: users.nickname,
      avatarUrl: users.avatarUrl,
    })
    .from(videos)
    .innerJoin(users, eq(users.id, videos.authorId))
    .where(eq(videos.id, videoId))
    .limit(1);
  if (!v || v.visibility !== "public") return;

  const fans = await db
    .select({ id: follows.followerId })
    .from(follows)
    .where(eq(follows.followeeId, v.authorId))
    .limit(2000);
  if (!fans.length) return;

  await db.insert(notifications).values(
    fans.map((f) => ({
      userId: f.id,
      type: "follow_post",
      payload: {
        videoId,
        videoTitle: v.title,
        fromUserId: v.authorId,
        fromNickname: v.nickname,
        fromAvatar: v.avatarUrl,
      },
    })),
  );
}

/**
 * 渲染一条成片：payload.clips → 归一化拼接 → 抽封面 → 发布 video
 * 任何一步失败都把原因写回 render_jobs.error，前端直接能显示。
 */
export async function renderJob(job: ClaimedJob): Promise<void> {
  const clipSpecs = job.payload?.clips ?? [];
  if (!clipSpecs.length) {
    await markFailed(job.id, "任务里没有镜头");
    return;
  }

  try {
    // 素材可能只存在 TOS 上（浏览器直传的那批），统一拉回本地再交给 ffmpeg
    const clips = await Promise.all(
      clipSpecs.map(async (c) => ({
        file: await materialize(c.storageKey),
        inSec: c.inSec ?? null,
        outSec: c.outSec ?? null,
      })),
    );

    const result = await handleConcat({ videoId: job.videoId, clips });
    const info = await probe(result.output);

    // ABR 三档：慢一点但值得，播放端才能按网速挑档；ABR=0 可跳过（本地调试省时间）
    let hlsManifest: string | null = null;
    if (process.env.ABR !== "0") {
      try {
        hlsManifest = await buildAbr(job.videoId, result.output, info.hasAudio, result.canvas);
        console.log(`[abr] ${job.videoId} 三档 HLS 完成：${hlsManifest}`);
      } catch (err) {
        console.warn(`[abr] ${job.videoId} 转码失败，回落单条 mp4`, err instanceof Error ? err.message : err);
      }
    }

    // 封面（v59）：优先用用户上传的封面图（投稿时可设），否则按投稿选的秒数抽一帧；
    // 两种情况都统一压成 1280×720，卡片 16:9 位才能满幅不补黑边。
    const coverAt = Math.min(Math.max(Number(job.payload?.coverTimeSec ?? 1) || 1, 0), Math.max(0, info.durationSec - 0.1));
    const coverDir = path.join(STORAGE_ROOT, "covers");
    await fs.mkdir(coverDir, { recursive: true });
    const coverPath = path.join(coverDir, `${job.videoId}.jpg`);
    try {
      const coverSource = job.payload?.coverImageKey;
      if (coverSource) {
        const imageFile = await materialize(coverSource);
        await run(FFMPEG_BIN, coverImageArgs(imageFile, coverPath), 60_000);
      } else {
        await run(FFMPEG_BIN, coverArgs(result.output, coverPath, coverAt), 60_000);
      }
    } catch (err) {
      // 封面失败不影响成片发布，只是信息流没有缩略图
      console.warn(`[render] 封面生成失败 ${job.videoId}`, err instanceof Error ? err.message : err);
    }

    // v83：成片 / 封面 / ABR 切片先推进 TOS，之后才允许删本地。
    // 顺序是硬的：上传成功 ⇒ 写库（发布即代表"桶里有"）⇒ 诊断还要读本地 mp4 ⇒ 最后清本地。
    // 上传失败（TOS 抽风 / 没配）不阻断出片，本地文件原样留着，行为和 v82 一致。
    let archived: PushResult | null = null;
    let artifactPaths: string[] = [];
    let hlsDir: string | null = null;
    if (archiveEnabled()) {
      hlsDir = hlsManifest ? path.dirname(resolveStoragePath(hlsManifest)) : null;
      artifactPaths = [result.output];
      try {
        await fs.access(coverPath);
        artifactPaths.push(coverPath);
      } catch {
        // 没封面就不传，正常
      }
      if (hlsDir) artifactPaths = artifactPaths.concat(await listHlsFiles(hlsDir));
      try {
        archived = await pushFiles(artifactPaths);
        console.log(
          `[archive] ${job.videoId} 进桶 ${archived.keys.length} 个对象（${(archived.bytes / 1048576).toFixed(1)}MB），` +
            `跳过 ${archived.skipped.length}，失败 ${archived.failed.length}`,
        );
        if (archived.failed.length) {
          const f = archived.failed[0]!;
          console.warn(`[archive] 首个失败：${f.key} ${f.error}`);
        }
      } catch (err) {
        console.warn(`[archive] ${job.videoId} 归档整体失败，保留本地文件`, err instanceof Error ? err.message : err);
        archived = null;
      }
    }

    await db.transaction(async (tx) => {
      const [author] = await tx
        .select({ authorId: videos.authorId })
        .from(videos)
        .where(eq(videos.id, job.videoId))
        .limit(1);
      if (!author) throw new Error("成片记录已不存在");

      const upsertAsset = async (kind: "output" | "cover", storageKey: string, mime: string) => {
        const existing = await tx
          .select({ id: videoAssets.id })
          .from(videoAssets)
          .where(eq(videoAssets.storageKey, storageKey))
          .limit(1);
        if (existing[0]) return existing[0].id;
        const inserted = await tx
          .insert(videoAssets)
          .values({
            ownerId: author.authorId,
            kind,
            status: "ready",
            storageKey,
            mime,
            durationSec: info.durationSec,
            width: info.width,
            height: info.height,
            rotation: 0,
            hasAudio: info.hasAudio,
          })
          .returning({ id: videoAssets.id });
        return inserted[0]!.id;
      };

      const outputKey = relKey(result.output);
      const outputAssetId = await upsertAsset("output", outputKey, "video/mp4");

      let coverAssetId: string | undefined;
      try {
        await fs.access(coverPath);
        coverAssetId = await upsertAsset("cover", relKey(coverPath), "image/jpeg");
      } catch {
        coverAssetId = undefined;
      }

      await tx
        .update(videos)
        .set({
          status: "published",
          outputAssetId,
          coverAssetId: coverAssetId ?? undefined,
          hlsManifest,
          durationSec: info.durationSec,
          width: info.width,
          height: info.height,
          publishedAt: new Date(),
          updatedAt: new Date(),
        })
        .where(eq(videos.id, job.videoId));
    });

    await markDone(job.id, relKey(result.output));
    console.log(`[render] ${job.videoId} 完成：${info.width}x${info.height} ${info.durationSec.toFixed(1)}s`);

    // 关注的作者交了新片：通知粉丝，失败不影响成片
    try {
      await notifyFollowers(job.videoId);
    } catch (err) {
      console.error(`[render] ${job.videoId} 通知粉丝失败：`, err);
    }

    // 出片即诊断（免费浅版）：失败不影响成片，只少一张反馈卡
    try {
      const [owner] = await db
        .select({ authorId: videos.authorId, outputAssetId: videos.outputAssetId })
        .from(videos)
        .where(eq(videos.id, job.videoId))
        .limit(1);
      if (owner) {
        await analyzeVideo({
          videoId: job.videoId,
          userId: owner.authorId,
          outputFile: result.output,
          duration: info.durationSec,
          clips: result.clipDurations.map((dur) => ({ dur })),
          assetId: owner.outputAssetId,
          hasAudio: info.hasAudio,
        });
        console.log(`[analyze] ${job.videoId} 结构指标与浅诊断已写入`);
      }
    } catch (err) {
      console.warn(`[analyze] ${job.videoId} 诊断失败`, err instanceof Error ? err.message : err);
    }

    // 诊断跑完（它要读本地 mp4 抓帧），这时才把本地收掉：一条片在本机只占几秒钟的工作区
    if (archived && archived.failed.length === 0 && !keepLocalCopies()) {
      const okKeys = new Set([...archived.keys, ...archived.skipped]);
      const removable = artifactPaths.filter((p) => okKeys.has(relKeyOf(p)));
      const gone = await removeLocalArtifacts(removable, hlsDir ? [hlsDir] : []);
      console.log(
        `[archive] ${job.videoId} 本地已清 ${gone.removed} 个文件（释放 ${(gone.bytes / 1048576).toFixed(1)}MB），` +
          `往后播放/诊断都从桶里取`,
      );
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await markFailed(job.id, message);
    // 还有重试机会就保持 processing 让前端继续转圈，用尽则退回草稿
    if (job.attempts >= job.maxAttempts) {
      await db
        .update(videos)
        .set({ status: "draft", updatedAt: new Date() })
        .where(eq(videos.id, job.videoId));
    }
    console.error(`[render] ${job.videoId} 失败（第 ${job.attempts}/${job.maxAttempts} 次）：${message}`);
  }
}

/** 供调试：把某条任务重置为 queued */
export async function resetJob(videoId: string): Promise<void> {
  await db
    .update(renderJobs)
    .set({ status: "queued", attempts: 0, error: null, updatedAt: new Date() })
    .where(eq(renderJobs.videoId, videoId));
}
