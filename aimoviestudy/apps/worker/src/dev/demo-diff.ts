/**
 * 造一条"改过一版"的片子，用来验证「这一版比上一版 + 下一步改什么」。
 *
 * v1：单镜 10 秒、全片一个亮度、几乎不动（典型"一镜撑整片 + 不动 + 偏暗"）
 * v2：三镜 2s / 2s / 1.5s，亮度一亮一中一暗（有切点、有明暗差）
 *
 * 两次都写进同一条 video 的 video_metrics（历史保留），第二次诊断就会带 diff / plan。
 *
 * 跑法：pnpm --filter @repo/worker exec tsx src/dev/demo-diff.ts
 */
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { eq } from "drizzle-orm";
import { db } from "@repo/db";
import { topics, users, videoAssets, videos } from "@repo/db/schema";
import { FFMPEG_BIN } from "../ffmpeg";
import { analyzeVideo } from "../jobs/analyze";
import { STORAGE_ROOT, resolveStoragePath, storageKeyOfOutput } from "../storage";

const TMP = path.join(STORAGE_ROOT, "tmp");
fs.mkdirSync(TMP, { recursive: true });

function makeFile(out: string, args: string[]) {
  execFileSync(FFMPEG_BIN, ["-hide_banner", "-loglevel", "error", "-y", ...args, out], {
    stdio: "inherit",
  });
  return out;
}

async function main() {
  const author = await db
    .select({ id: users.id })
    .from(users)
    .where(eq(users.email, "e2e72586@test.local"))
    .limit(1);
  const authorId = author[0]?.id;
  if (!authorId) throw new Error("找不到 e2e72586@test.local，先跑一遍 e2e 注册脚本");

  const topic = await db
    .select({ id: topics.id })
    .from(topics)
    .where(eq(topics.isFallback, true))
    .limit(1);

  // v1：10 秒一个镜头，纯深灰（暗 + 不动）
  const v1 = makeFile(path.join(TMP, "demo-diff-v1.mp4"), [
    "-f", "lavfi", "-i", "color=c=0x14161A:s=1080x1920:r=30:d=10",
    "-f", "lavfi", "-i", "sine=f=220:d=10",
    "-c:v", "libx264", "-pix_fmt", "yuv420p", "-preset", "veryfast",
    "-c:a", "aac", "-shortest",
  ]);

  const videoId = randomUUID();
  const outputKey = storageKeyOfOutput(videoId);
  const outPath = resolveStoragePath(outputKey);
  fs.mkdirSync(path.dirname(outPath), { recursive: true });

  // v2：三镜 2s / 2s / 1.5s，亮 → 中 → 暗（用渐变，画面自身有明暗差，不会被判"发灰"）
  makeFile(outPath, [
    "-f", "lavfi", "-i", "gradients=s=1080x1920:c0=0x6E6455:c1=0xF2ECE0:x0=540:y0=0:x1=540:y1=1920:d=2:speed=0.0016",
    "-f", "lavfi", "-i", "gradients=s=1080x1920:c0=0x14161A:c1=0xA8A296:x0=540:y0=0:x1=540:y1=1920:d=2:speed=0.0016",
    "-f", "lavfi", "-i", "gradients=s=1080x1920:c0=0x08080A:c1=0x4A4438:x0=540:y0=0:x1=540:y1=1920:d=1.5:speed=0.0016",
    "-f", "lavfi", "-i", "sine=f=330:d=5.5",
    "-filter_complex", "[0:v][1:v][2:v]concat=n=3:v=1:a=0[v]",
    "-map", "[v]", "-map", "3:a",
    "-c:v", "libx264", "-pix_fmt", "yuv420p", "-preset", "veryfast",
    "-c:a", "aac", "-shortest",
  ]);

  const assetId = randomUUID();
  await db.insert(videoAssets).values({
    id: assetId,
    ownerId: authorId,
    kind: "output",
    status: "ready",
    storageKey: outputKey,
    mime: "video/mp4",
    sizeBytes: fs.statSync(outPath).size,
    durationSec: 5.5,
    width: 1080,
    height: 1920,
    rotation: 0,
    hasAudio: true,
  });

  await db.insert(videos).values({
    id: videoId,
    authorId,
    title: "对比演示：一镜撑整片 → 三镜有明暗",
    description: "演示用片：v1 单镜 10s，v2 三镜 2/2/1.5s。",
    outputAssetId: assetId,
    status: "published",
    visibility: "public",
    moderation: "pass",
    topicId: topic[0]?.id ?? null,
    durationSec: 10,
    width: 1080,
    height: 1920,
    publishedAt: new Date(),
  });

  console.log("\n=== 第一版（单镜 10s）===");
  const r1 = await analyzeVideo({
    videoId,
    userId: authorId,
    outputFile: v1,
    duration: 10,
    clips: [{ dur: 10 }],
    assetId,
  });
  console.log("rules:", r1.rules.join(","), "| 首镜:", r1.shots[0]?.dur, "s | 平均亮度:", r1.shots[0]?.luma);

  console.log("\n=== 第二版（三镜 2/2/1.5s）===");
  const r2 = await analyzeVideo({
    videoId,
    userId: authorId,
    outputFile: outPath,
    duration: 5.5,
    clips: [{ dur: 2 }, { dur: 2 }, { dur: 1.5 }],
    assetId,
  });
  console.log("rules:", r2.rules.join(","));

  console.log("\n=== diff ===");
  console.log("verdict:", r2.diff?.verdict, "| changed:", r2.diff?.changed);
  console.log("summary:", r2.diff?.summary);
  for (const row of r2.diff?.rows ?? []) {
    console.log(
      `  ${row.label.padEnd(8, "　")} ${row.prev} → ${row.now}${row.unit}  [${row.verdict}]`,
    );
  }
  console.log("solved:", r2.diff?.solved.join(" / ") || "—");
  console.log("introduced:", r2.diff?.introduced.join(" / ") || "—");

  console.log("\n=== plan ===");
  for (const p of r2.plan ?? []) console.log(`  ${p.step}. ${p.action}（${p.target}｜${p.why}）`);

  console.log(`\n看页面：http://localhost:3000/watch/${videoId}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
