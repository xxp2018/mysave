/**
 * 诊断冒烟测试（不需要数据库、不需要真实素材）
 * 用法：pnpm --filter @repo/worker exec tsx src/dev/smoke-diagnose.ts
 *
 * 造一条"4s 暗场 + 1s 亮场 + 3s 中灰 + 1s 黑场、无音轨"的竖屏片，
 * 应当切出 4 镜、检出亮度跳变、黑场、全片静音，并给出 3 问题 2 改法 1 参考片。
 */
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { FFMPEG_BIN } from "../ffmpeg";
import { buildDiagnosis, computeMetrics } from "../jobs/analyze";

const execFileAsync = promisify(execFile);
const TMP = "D:\\WORK\\doubaorj\\storage\\_smoke";
const OUT = path.join(TMP, "diagnose.mp4");

async function makeVideo() {
  await fs.rm(TMP, { recursive: true, force: true });
  await fs.mkdir(TMP, { recursive: true });
  const f = (color: string, d: number) => [`color=c=${color}:s=1080x1920:d=${d}:r=30`];
  await execFileAsync(FFMPEG_BIN, [
    "-y", "-hide_banner", "-loglevel", "error",
    "-f", "lavfi", "-i", f("0x1e1e1e", 4)[0]!,
    "-f", "lavfi", "-i", f("0xe8e8e8", 1)[0]!,
    "-f", "lavfi", "-i", f("0x707070", 3)[0]!,
    "-f", "lavfi", "-i", f("black", 1)[0]!,
    "-filter_complex", "[0][1][2][3]concat=n=4:v=1:a=0[v]",
    "-map", "[v]",
    "-c:v", "libx264", "-preset", "veryfast", "-pix_fmt", "yuv420p",
    OUT,
  ]);
}

async function main() {
  await makeVideo();
  const duration = 9;
  const metrics = await computeMetrics(OUT, duration, [{ dur: 9 }], false);
  const result = buildDiagnosis(metrics, { maxShots: 3, maxDurationSec: 15 });

  console.log("镜头数:", metrics.shotCount, "镜长:", metrics.shotLengths.join(" / "));
  console.log("检测方式:", metrics.detection, "黑场:", metrics.blackFrames, "静音:", metrics.silenceSec);
  console.log("亮度:", metrics.shots.map((s) => `${s.index}:${s.luma}`).join(" "));
  console.log("亮度跳变:", JSON.stringify(metrics.lumaJumps));
  console.log("规则命中:", result.rules.join(",") || "无");
  console.log("结构判定:", result.headline);
  for (const p of result.problems) console.log(`  · [${p.severity}] ${p.title} | ${p.evidence}`);
  for (const fx of result.fixes) console.log(`  → ${fx.action}`);
  console.log("参考片:", result.refFilm?.title);
  console.log("契合度:", result.checks.map((c) => `${c.pass ? "✓" : "✕"}${c.label}`).join(" "));

  const ok =
    metrics.shotCount >= 3 &&
    metrics.blackFrames >= 1 &&
    metrics.silenceSec >= duration * 0.9 &&
    metrics.lumaJumps.length >= 1 &&
    result.problems.length === 3 &&
    result.fixes.length === 2 &&
    !!result.refFilm;
  console.log(ok ? "SMOKE PASS" : "SMOKE FAIL");
  process.exit(ok ? 0 : 1);
}

main().catch((err) => {
  console.error("SMOKE ERROR", err);
  process.exit(1);
});
