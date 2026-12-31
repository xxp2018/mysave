import { spawn } from "node:child_process";
import path from "node:path";

export const FFMPEG_BIN =
  process.env.FFMPEG_BIN ?? "D:\\WORK\\doubaorj\\ffmpeg\\bin\\ffmpeg.exe";
export const FFPROBE_BIN =
  process.env.FFPROBE_BIN ?? "D:\\WORK\\doubaorj\\ffmpeg\\bin\\ffprobe.exe";

export const OUTPUT_W = 1080;
export const OUTPUT_H = 1920;
export const OUTPUT_FPS = 30;

export interface Canvas {
  w: number;
  h: number;
}

/** 竖屏画幅（默认，短视频口径） */
export const PORTRAIT_CANVAS: Canvas = { w: 1080, h: 1920 };
/** 横屏画幅：素材本来就是 16:9 时用它，否则整条片子会被塞进竖框、上下补黑边 */
export const LANDSCAPE_CANVAS: Canvas = { w: 1920, h: 1080 };
/** 宽高比超过这个值就算横屏（1.15 留出 1:1 和轻微方画幅的余地） */
export const LANDSCAPE_AR = 1.15;

/** 封面固定 16:9（v59：封面默认横屏，卡片位也是 16:9） */
export const COVER_W = 1280;
export const COVER_H = 720;

/**
 * 成片画幅由**第一段素材**决定（分镜顺序就是观感顺序）：
 * 第一段是横的就出 1920×1080，是竖的/方的就出 1080×1920。
 * 后面与之不同的镜头照旧「等比缩放进画幅 + 黑边补齐」，不会把素材裁掉。
 */
export function canvasFor(clips: Array<{ width: number; height: number }>): Canvas {
  const first = clips.find((c) => c.width > 0 && c.height > 0);
  if (!first) return PORTRAIT_CANVAS;
  return first.width / first.height >= LANDSCAPE_AR ? LANDSCAPE_CANVAS : PORTRAIT_CANVAS;
}

export function isLandscapeCanvas(c: Canvas): boolean {
  return c.w / c.h >= LANDSCAPE_AR;
}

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
 * 1) 每个片段先统一成 `<canvas>` / 30fps / yuv420p / 48k 立体声，缺音轨补静音；
 * 2) 再用 concat demuxer -c copy 秒级拼接。
 * 直接 concat 不同参数的手机素材会花屏或音画不同步，所以必须先归一化。
 * canvas 由 `canvasFor` 按第一段素材定，横屏片不会再被压进竖框。
 */
export function normalizeArgs(clip: ClipSpec, outFile: string, canvas: Canvas = PORTRAIT_CANVAS): string[] {
  const { w: outW, h: outH } = canvas;
  const args: string[] = ["-y", "-hide_banner", "-loglevel", "error"];
  if (clip.inSec != null) {
    args.push("-ss", String(clip.inSec));
  }
  if (clip.inSec != null && clip.outSec != null) {
    args.push("-t", String(Math.max(0, clip.outSec - clip.inSec)));
  }
  args.push("-i", clip.file);

  const vf = [
    `scale=${outW}:${outH}:force_original_aspect_ratio=decrease`,
    `pad=${outW}:${outH}:(ow-iw)/2:(oh-ih)/2:color=black`,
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

/**
 * ABR 转码（需求文档 11.9 / M1 验收线）：一条源片同时切 1080p / 720p / 480p 三档，
 * 输出 master.m3u8 + 各档 index.m3u8，播放器按带宽自己挑。
 * 三档固定 GOP 60（2s@30fps）+ 关掉场景切换插帧，否则三档切片对不齐、切档会抖。
 * v58：档位跟着成片画幅走 —— 横屏片切 1920×1080 / 1280×720 / 854×480，
 * 否则 HLS 会把横屏成片重新塞进竖屏档，播放器再自适应也只能看到黑边。
 */
export interface AbrRung {
  name: string;
  w: number;
  h: number;
  vbr: string;
  maxrate: string;
  bufsize: string;
}

const ABR_PORTRAIT: readonly AbrRung[] = [
  { name: "1080", w: 1080, h: 1920, vbr: "4500k", maxrate: "4950k", bufsize: "9000k" },
  { name: "720", w: 720, h: 1280, vbr: "2200k", maxrate: "2420k", bufsize: "4400k" },
  { name: "480", w: 480, h: 854, vbr: "950k", maxrate: "1045k", bufsize: "1900k" },
];

const ABR_LANDSCAPE: readonly AbrRung[] = [
  { name: "1080", w: 1920, h: 1080, vbr: "4500k", maxrate: "4950k", bufsize: "9000k" },
  { name: "720", w: 1280, h: 720, vbr: "2200k", maxrate: "2420k", bufsize: "4400k" },
  { name: "480", w: 854, h: 480, vbr: "950k", maxrate: "1045k", bufsize: "1900k" },
];

/** 默认档位（竖屏），保留给旧调用方 */
export const ABR_LADDER = ABR_PORTRAIT;

export function abrLadder(canvas: Canvas = PORTRAIT_CANVAS): readonly AbrRung[] {
  return isLandscapeCanvas(canvas) ? ABR_LANDSCAPE : ABR_PORTRAIT;
}

export function hlsArgs(input: string, outDir: string, hasAudio: boolean, canvas: Canvas = PORTRAIT_CANVAS): string[] {
  const ladder = abrLadder(canvas);
  const n = ladder.length;
  const split = `[0:v]split=${n}${ladder.map((_, i) => `[s${i}]`).join("")}`;
  const scales = ladder.map((r, i) => `[s${i}]scale=${r.w}:${r.h}:force_original_aspect_ratio=decrease,pad=${r.w}:${r.h}:(ow-iw)/2:(oh-ih)/2:color=black,setsar=1[v${i}]`).join(";");

  const args: string[] = ["-y", "-hide_banner", "-loglevel", "error", "-i", input];
  args.push("-filter_complex", `${split};${scales}`);

  for (let i = 0; i < n; i++) {
    args.push("-map", `[v${i}]`);
    if (hasAudio) args.push("-map", "0:a:0");
  }

  args.push("-c:v", "libx264", "-preset", "veryfast", "-profile:v", "main", "-pix_fmt", "yuv420p");
  args.push("-g", "60", "-keyint_min", "60", "-sc_threshold", "0");
  for (let i = 0; i < n; i++) {
    const r = ladder[i]!;
    args.push(`-b:v:${i}`, r.vbr, `-maxrate:v:${i}`, r.maxrate, `-bufsize:v:${i}`, r.bufsize);
  }
  if (hasAudio) {
    args.push("-c:a", "aac", "-ar", "48000", "-ac", "2", "-b:a", "128k");
  }

  // 关键：Windows 下 ffmpeg 会把 path.join 的反斜杠原样写进 m3u8，浏览器按 URL 取就 404，
  // 所以这里统一换成正斜杠（ffmpeg 在 Windows 也认 /）
  const dir = outDir.replace(/\\/g, "/");

  args.push(
    "-f",
    "hls",
    "-hls_time",
    "4",
    "-hls_playlist_type",
    "vod",
    "-hls_flags",
    "independent_segments",
    "-hls_segment_filename",
    `${dir}/v%v/seg%03d.ts`,
    "-master_pl_name",
    "master.m3u8",
    "-var_stream_map",
    ladder.map((_, i) => (hasAudio ? `v:${i},a:${i}` : `v:${i}`)).join(" "),
    `${dir}/v%v/index.m3u8`,
  );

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

/**
 * 抽帧当封面（v59：**封面默认横屏**）。
 * 不管成片是 16:9 还是 9:16，封面统一出 1280×720：先等比撑满再中心裁切，
 * 这样卡片 16:9 位上不会出现黑边，竖屏片也取到画面中间那块内容。
 * atSec 由投稿时选（默认第 1 秒），越界由调用方收好。
 */
export function coverArgs(videoFile: string, outFile: string, atSec = 1): string[] {
  return [
    "-y",
    "-hide_banner",
    "-loglevel",
    "error",
    "-ss",
    Math.max(0, atSec).toFixed(2),
    "-i",
    videoFile,
    "-frames:v",
    "1",
    "-vf",
    `scale=${COVER_W}:${COVER_H}:force_original_aspect_ratio=increase,crop=${COVER_W}:${COVER_H}`,
    "-q:v",
    "4",
    outFile,
  ];
}

/** 用户自己传的封面图：同样压成 1280×720（撑满 + 中心裁切），不裁人、不留黑边 */
export function coverImageArgs(imageFile: string, outFile: string): string[] {
  return [
    "-y",
    "-hide_banner",
    "-loglevel",
    "error",
    "-i",
    imageFile,
    "-frames:v",
    "1",
    "-vf",
    `scale=${COVER_W}:${COVER_H}:force_original_aspect_ratio=increase,crop=${COVER_W}:${COVER_H}`,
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
