import { spawn } from "node:child_process";
import path from "node:path";

export const FFMPEG_BIN =
  process.env.FFMPEG_BIN ?? "D:\\WORK\\doubaorj\\ffmpeg\\bin\\ffmpeg.exe";
export const FFPROBE_BIN =
  process.env.FFPROBE_BIN ?? "D:\\WORK\\doubaorj\\ffmpeg\\bin\\ffprobe.exe";

export const OUTPUT_W = 1080;
export const OUTPUT_H = 1920;
export const OUTPUT_FPS = 30;

export interface ProbeResult {
  durationSec: number;
  width: number;
  height: number;
  rotation: number;
  hasAudio: boolean;
}

/** 用 ffprobe 读时长/分辨率/旋转/是否有音轨；后面拼接要靠它决定是否补静音轨 */
export async function probe(file: string): Promise<ProbeResult> {
  const args = [
    "-v",
    "error",
    "-print_format",
    "json",
    "-show_streams",
    "-show_format",
    file,
  ];
  const out = await run(FFPROBE_BIN, args);
  const json = JSON.parse(out) as {
    streams?: Array<Record<string, unknown>>;
    format?: { duration?: string };
  };
  const streams = json.streams ?? [];
  const video = streams.find((s) => s.codec_type === "video") ?? {};
  const rotationFromTags = (() => {
    const side = video.side_data_list as Array<{ rotation?: number }> | undefined;
    if (side?.length) return Number(side[0]?.rotation ?? 0);
    const tags = video.tags as Record<string, string> | undefined;
    return tags?.rotate ? Number(tags.rotate) : 0;
  })();

  return {
    durationSec: Number(json.format?.duration ?? 0),
    width: Number(video.width ?? 0),
    height: Number(video.height ?? 0),
    rotation: Number.isFinite(rotationFromTags) ? rotationFromTags : 0,
    hasAudio: streams.some((s) => s.codec_type === "audio"),
  };
}

export interface ClipSpec {
  file: string;
  /** 入点/出点，单位秒；为空表示整段使用 */
  inSec?: number | null;
  outSec?: number | null;
  hasAudio: boolean;
  durationSec: number;
}

/**
 * 二段式归一化 + concat（需求文档 11.9）：
 * 1) 每个片段先统一成 1080x1920 / 30fps / yuv420p / 48k 立体声，缺音轨补静音；
 * 2) 再用 concat demuxer -c copy 秒级拼接。
 * 直接 concat 不同参数的手机素材会花屏或音画不同步，所以必须先归一化。
 */
export function normalizeArgs(clip: ClipSpec, outFile: string): string[] {
  const args: string[] = ["-y", "-hide_banner", "-loglevel", "error"];
  if (clip.inSec != null) {
    args.push("-ss", String(clip.inSec));
  }
  if (clip.inSec != null && clip.outSec != null) {
    args.push("-t", String(Math.max(0, clip.outSec - clip.inSec)));
  }
  args.push("-i", clip.file);

  const vf = [
    `scale=${OUTPUT_W}:${OUTPUT_H}:force_original_aspect_ratio=decrease`,
    `pad=${OUTPUT_W}:${OUTPUT_H}:(ow-iw)/2:(oh-ih)/2:color=black`,
    "setsar=1",
    `fps=${OUTPUT_FPS}`,
    "format=yuv420p",
  ].join(",");

  if (clip.hasAudio) {
    args.push(
      "-vf",
      vf,
      "-c:v",
      "libx264",
      "-preset",
      "veryfast",
      "-crf",
      "20",
      "-c:a",
      "aac",
      "-ar",
      "48000",
      "-ac",
      "2",
      "-movflags",
      "+faststart",
      outFile,
    );
  } else {
    // 无音轨片段补一条等长静音，否则 concat 后音画错位
    args.push(
      "-f",
      "lavfi",
      "-t",
      String(clip.outSec != null && clip.inSec != null ? clip.outSec - clip.inSec : clip.durationSec),
      "-i",
      "anullsrc=channel_layout=stereo:sample_rate=48000",
      "-vf",
      vf,
      "-c:v",
      "libx264",
      "-preset",
      "veryfast",
      "-crf",
      "20",
      "-c:a",
      "aac",
      "-shortest",
      "-movflags",
      "+faststart",
      outFile,
    );
  }
  return args;
}

export function concatArgs(listFile: string, outFile: string): string[] {
  return [
    "-y",
    "-hide_banner",
    "-loglevel",
    "error",
    "-f",
    "concat",
    "-safe",
    "0",
    "-i",
    listFile,
    "-c",
    "copy",
    "-movflags",
    "+faststart",
    outFile,
  ];
}

/** concat 列表文件必须用正斜杠或转义单引号，Windows 反斜杠会被当转义符 */
export function listFileContent(files: string[]): string {  return files
    .map((f) => `file '${path.resolve(f).replace(/\\/g, "/").replace(/'/g, "'\\''")}'`)
    .join("\n")
    .concat("\n");
}

/** 抽第一帧当封面：1 秒处取一帧，竖屏裁成 9:16 缩略图，信息流加载才快 */
export function coverArgs(videoFile: string, outFile: string): string[] {
  return [
    "-y",
    "-hide_banner",
    "-loglevel",
    "error",
    "-ss",
    "1",
    "-i",
    videoFile,
    "-frames:v",
    "1",
    "-vf",
    "scale=360:640:force_original_aspect_ratio=increase,crop=360:640",
    "-q:v",
    "4",
    outFile,
  ];
}

/**
 * 诊断用：ffmpeg 的 showinfo / blackdetect / silencedetect 全写在 stderr，
 * 所以要同时拿回 stdout 与完整 stderr（上限 2MB，避免手机长片爆内存）。
 */
export function runCapture(
  bin: string,
  args: string[],
  timeoutMs = 5 * 60 * 1000,
): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, { windowsHide: true });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error(`${path.basename(bin)} 超时（${timeoutMs}ms）`));
    }, timeoutMs);

    child.stdout.on("data", (d: Buffer) => {
      if (stdout.length < 2_000_000) stdout += d.toString();
    });
    child.stderr.on("data", (d: Buffer) => {
      if (stderr.length < 2_000_000) stderr += d.toString();
    });
    child.on("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code === 0) resolve({ stdout, stderr });
      else reject(new Error(`${path.basename(bin)} 退出码 ${code}\n${stderr.slice(-2000)}`));
    });
  });
}

export function run(bin: string, args: string[], timeoutMs = 10 * 60 * 1000): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, { windowsHide: true });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error(`${path.basename(bin)} 超时（${timeoutMs}ms）`));
    }, timeoutMs);

    child.stdout.on("data", (d: Buffer) => {
      stdout += d.toString();
    });
    child.stderr.on("data", (d: Buffer) => {
      stderr = (stderr + d.toString()).slice(-4000);
    });
    child.on("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code === 0) resolve(stdout);
      else reject(new Error(`${path.basename(bin)} 退出码 ${code}\n${stderr}`));
    });
  });
}
