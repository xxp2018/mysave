import fs from "node:fs/promises";
import path from "node:path";
import {
  abrLadder,
  canvasFor,
  concatArgs,
  hlsArgs,
  listFileContent,
  normalizeArgs,
  probe,
  run,
  FFMPEG_BIN,
  PORTRAIT_CANVAS,
  type Canvas,
} from "../ffmpeg";

const STORAGE_ROOT = process.env.STORAGE_ROOT ?? "D:\\WORK\\doubaorj\\storage";
const TMP_ROOT = path.join(STORAGE_ROOT, "_tmp");

export interface ConcatJobData {
  videoId: string;
  /** 按 orderIndex 排好序的本地素材路径与裁剪点 */
  clips: Array<{ file: string; inSec?: number | null; outSec?: number | null }>;
}

/**
 * 拼接任务：归一化每段 → concat → 产出 outputs/<videoId>.mp4
 * 单条 30–60 秒竖屏，4 核机器上大约 1–2 分钟跑完。
 * v58：画幅由第一段素材定（横屏素材出 1920×1080），不再一律压成 1080×1920。
 */
export async function handleConcat(data: ConcatJobData): Promise<{
  output: string;
  durationSec: number;
  clipDurations: number[];
  canvas: Canvas;
}> {
  if (!data.clips?.length) throw new Error("clips 为空，无法拼接");

  const workDir = path.join(TMP_ROOT, data.videoId);
  await fs.mkdir(workDir, { recursive: true });

  // 先把每段的参数都探出来：定画幅要用第一段的宽高，入出点也要一起算
  const infos = [];
  for (const clip of data.clips) {
    const info = await probe(clip.file);
    if (info.width === 0 || info.height === 0) throw new Error(`素材无视频流: ${clip.file}`);
    infos.push({ clip, info });
  }
  const canvas = canvasFor(infos.map((x) => ({ width: x.info.width, height: x.info.height })));
  console.log(`[concat] ${data.videoId} 画幅 ${canvas.w}×${canvas.h}（第一段 ${infos[0]!.info.width}×${infos[0]!.info.height}）`);

  const normalized: string[] = [];
  const clipDurations: number[] = [];
  let totalDuration = 0;

  for (const [i, { clip, info }] of infos.entries()) {
    const out = path.join(workDir, `seg-${String(i).padStart(3, "0")}.mp4`);
    await run(FFMPEG_BIN, normalizeArgs({ ...clip, ...info }, out, canvas), 10 * 60 * 1000);
    normalized.push(out);
    const segDur = clip.inSec != null && clip.outSec != null ? clip.outSec - clip.inSec : info.durationSec;
    clipDurations.push(segDur);
    totalDuration += segDur;
  }

  const listFile = path.join(workDir, "list.txt");
  await fs.writeFile(listFile, listFileContent(normalized), "utf8");

  const outputsDir = path.join(STORAGE_ROOT, "outputs");
  await fs.mkdir(outputsDir, { recursive: true });
  const output = path.join(outputsDir, `${data.videoId}.mp4`);
  await run(FFMPEG_BIN, concatArgs(listFile, output), 10 * 60 * 1000);

  await fs.rm(workDir, { recursive: true, force: true });
  return { output, durationSec: totalDuration, clipDurations, canvas };
}

/**
 * 出片后切 ABR：1080p/720p/480p 三档 HLS，落在 outputs/<videoId>/hls/。
 * 失败不算交片失败——mp4 还在，只是播放时没有自适应档位。
 * v58：档位宽高跟着成片画幅（横屏片切 1920×1080 系列），否则 HLS 会把横屏重新塞进竖屏。
 */
export async function buildAbr(
  videoId: string,
  sourceFile: string,
  hasAudio: boolean,
  canvas: Canvas = PORTRAIT_CANVAS,
): Promise<string | null> {
  const outDir = path.join(STORAGE_ROOT, "outputs", videoId, "hls");
  await fs.rm(outDir, { recursive: true, force: true });
  await fs.mkdir(outDir, { recursive: true });
  const ladder = abrLadder(canvas);
  for (let i = 0; i < ladder.length; i++) {
    await fs.mkdir(path.join(outDir, `v${i}`), { recursive: true });
  }

  await run(FFMPEG_BIN, hlsArgs(sourceFile, outDir, hasAudio, canvas), 20 * 60 * 1000);

  const master = path.join(outDir, "master.m3u8");
  await fs.access(master);
  return path.relative(STORAGE_ROOT, master).split(path.sep).join("/");
}
