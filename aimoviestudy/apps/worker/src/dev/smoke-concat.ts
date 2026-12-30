/**
 * 拼接链路冒烟测试（不需要数据库、不需要真实素材）
 * 用法：pnpm --filter @repo/worker exec tsx src/dev/smoke-concat.ts
 *
 * 会造三段参数各不相同的测试片段（不同分辨率/帧率/有无音轨/带旋转元数据），
 * 走一遍 handleConcat，最后用 ffprobe 校验成片时长与分辨率。
 */
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { handleConcat } from "../jobs/concat";
import { FFMPEG_BIN, FFPROBE_BIN, probe } from "../ffmpeg";

const execFileAsync = promisify(execFile);
const TMP = "D:\\WORK\\doubaorj\\storage\\_smoke";

async function makeClips() {
  await fs.rm(TMP, { recursive: true, force: true });
  await fs.mkdir(TMP, { recursive: true });

  // 1. 720x1280 竖屏 + 音轨
  await execFileAsync(FFMPEG_BIN, [
    "-y", "-hide_banner", "-loglevel", "error",
    "-f", "lavfi", "-i", "testsrc2=size=720x1280:rate=30",
    "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=44100",
    "-t", "2", "-c:v", "libx264", "-preset", "veryfast", "-c:a", "aac", "-shortest",
    path.join(TMP, "a.mp4"),
  ]);

  // 2. 1280x720 横屏、25fps、无音轨（验证补静音轨逻辑）
  await execFileAsync(FFMPEG_BIN, [
    "-y", "-hide_banner", "-loglevel", "error",
    "-f", "lavfi", "-i", "testsrc2=size=1280x720:rate=25",
    "-t", "2", "-an", "-c:v", "libx264", "-preset", "veryfast",
    path.join(TMP, "b.mp4"),
  ]);

  // 3. 带 rotate=90 元数据的手机竖拍等价物（验证 autorotate）
  await execFileAsync(FFMPEG_BIN, [
    "-y", "-hide_banner", "-loglevel", "error",
    "-f", "lavfi", "-i", "testsrc2=size=1280x720:rate=30",
    "-t", "2", "-an", "-c:v", "libx264", "-preset", "veryfast",
    path.join(TMP, "c0.mp4"),
  ]);
  await execFileAsync(FFMPEG_BIN, [
    "-y", "-hide_banner", "-loglevel", "error",
    "-i", path.join(TMP, "c0.mp4"), "-c", "copy",
    "-metadata:s:v:0", "rotate=90",
    path.join(TMP, "c.mp4"),
  ]);

  // 4. 带裁剪点的片段：取前 1 秒
  return [
    { file: path.join(TMP, "a.mp4") },
    { file: path.join(TMP, "b.mp4") },
    { file: path.join(TMP, "c.mp4") },
  ];
}

async function main() {
  const clips = await makeClips();
  for (const c of clips) {
    const info = await probe(c.file);
    console.log(`输入 ${path.basename(c.file)}: ${info.width}x${info.height} ${info.durationSec.toFixed(2)}s rot=${info.rotation} audio=${info.hasAudio}`);
  }

  const result = await handleConcat({ videoId: "smoke-test", clips });
  const out = await probe(result.output);
  console.log(`成片: ${result.output}`);
  console.log(`成片参数: ${out.width}x${out.height} ${out.durationSec.toFixed(2)}s audio=${out.hasAudio}`);
  console.log(`预期时长约 ${result.durationSec.toFixed(2)}s`);

  const ok = out.width === 1080 && out.height === 1920 && out.hasAudio && Math.abs(out.durationSec - result.durationSec) < 1.5;
  await execFileAsync(FFPROBE_BIN, ["-v", "error", "-show_entries", "format=duration", "-of", "default=nw=1", result.output]);
  console.log(ok ? "SMOKE PASS" : "SMOKE FAIL");
  process.exit(ok ? 0 : 1);
}

main().catch((err) => {
  console.error("SMOKE ERROR", err);
  process.exit(1);
});
