import { spawn } from "node:child_process";

const FFPROBE_BIN = process.env.FFPROBE_BIN ?? "D:\\WORK\\doubaorj\\ffmpeg\\bin\\ffprobe.exe";

export interface ProbeResult {
  durationSec: number;
  width: number;
  height: number;
  rotation: number;
  hasAudio: boolean;
}

function run(bin: string, args: string[], timeoutMs = 60_000): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, { windowsHide: true });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error("ffprobe 超时"));
    }, timeoutMs);
    child.stdout.on("data", (d: Buffer) => (stdout += d.toString()));
    child.stderr.on("data", (d: Buffer) => (stderr = (stderr + d.toString()).slice(-2000)));
    child.on("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code === 0) resolve(stdout);
      else reject(new Error(`ffprobe 退出码 ${code}: ${stderr}`));
    });
  });
}

export async function probeVideo(file: string): Promise<ProbeResult> {
  const out = await run(FFPROBE_BIN, [
    "-v",
    "error",
    "-print_format",
    "json",
    "-show_streams",
    "-show_format",
    file,
  ]);
  const json = JSON.parse(out) as {
    streams?: Array<Record<string, unknown>>;
    format?: { duration?: string };
  };
  const streams = json.streams ?? [];
  const video = streams.find((s) => s.codec_type === "video") ?? {};
  const side = video.side_data_list as Array<{ rotation?: number }> | undefined;
  const tags = video.tags as Record<string, string> | undefined;

  return {
    durationSec: Number(json.format?.duration ?? 0),
    width: Number(video.width ?? 0),
    height: Number(video.height ?? 0),
    rotation: Number(side?.[0]?.rotation ?? tags?.rotate ?? 0) || 0,
    hasAudio: streams.some((s) => s.codec_type === "audio"),
  };
}
