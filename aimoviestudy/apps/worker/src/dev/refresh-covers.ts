/**
 * 把历史成片的封面重刷成 v59 口径（16:9 1280×720）。
 *
 * v59 之前封面是「按画幅双口径」的 360×640 / 640×360，卡片位改成 16:9 之后，
 * 老封面进去就被裁两侧 / 上下留黑边。这个脚本按新口径 coverArgs() 重抽一次帧，
 * 输出仍然是 covers/<videoId>.jpg —— 也就是 videoAssets 里那条 cover 的 storageKey，
 * 所以不用改库，页面刷新即生效。
 *
 * 用法：
 *   pnpm --filter @repo/worker exec tsx src/dev/refresh-covers.ts           # 全部已发布
 *   pnpm --filter @repo/worker exec tsx src/dev/refresh-covers.ts <videoId> # 只刷一条
 *   pnpm --filter @repo/worker exec tsx src/dev/refresh-covers.ts --at 3    # 抽第 3 秒（默认 1）
 *   pnpm --filter @repo/worker exec tsx src/dev/refresh-covers.ts --dry     # 只列清单不动手
 *   pnpm --filter @repo/worker exec tsx src/dev/refresh-covers.ts --pull    # 本地没有就从 TOS 拉回来再刷
 *
 * 说明：
 * - 默认只处理「本地已有成片 mp4」的条目；成片只在 TOS 上的会跳过（不为了刷封面去拉整条片子）。
 *   v83 之后新片都归档进 TOS 了，要刷它们得加 --pull（会先把整条 mp4 拉回本地，慢）。
 * - 抽帧秒数会被钳到 [0, duration-0.1]，跟 jobs/render.ts 完全同一套收口。
 * - 不动用户的投稿封面图（v59 之后新投稿若用了自己的图，这里用 --since 之类需要另说；
 *   目前口径就是「重抽成片帧」，要保留自己的图就别跑或者单条跑别的 id）。
 */
import fs from "node:fs/promises";
import path from "node:path";
import { eq } from "drizzle-orm";
import { db } from "@repo/db";
import { videoAssets, videos } from "@repo/db/schema";
import { STORAGE_ROOT, materialize, resolveStoragePath } from "../storage";
import { archiveEnabled, pushFiles } from "../jobs/archive";
import { COVER_H, COVER_W, FFMPEG_BIN, coverArgs, probe } from "../ffmpeg";
import { spawn } from "node:child_process";

function run(bin: string, args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, { windowsHide: true });
    let stderr = "";
    child.stderr.on("data", (b) => (stderr += String(b)));
    child.on("error", reject);
    child.on("close", (code) =>
      code === 0 ? resolve() : reject(new Error(`${bin} exit ${code}: ${stderr.slice(-400)}`)),
    );
  });
}

async function main() {
  const argv = process.argv.slice(2);
  const dry = argv.includes("--dry");
  const pull = argv.includes("--pull");
  const atFlag = argv.indexOf("--at");
  const forcedAt = atFlag >= 0 ? Number(argv[atFlag + 1]) : null;
  const only = argv.find((a) => /^[0-9a-f-]{36}$/i.test(a)) ?? null;

  const rows = await db
    .select({
      id: videos.id,
      title: videos.title,
      status: videos.status,
      durationSec: videos.durationSec,
      storageKey: videoAssets.storageKey,
    })
    .from(videos)
    .innerJoin(videoAssets, eq(videoAssets.id, videos.outputAssetId))
    .where(eq(videos.status, "published"));

  const targets = only ? rows.filter((r) => r.id === only) : rows;
  const coverDir = path.join(STORAGE_ROOT, "covers");
  if (!dry) await fs.mkdir(coverDir, { recursive: true });

  console.log(
    `封面重刷：待处理 ${targets.length} 条（口径 ${COVER_W}×${COVER_H}，默认第 1 秒${forcedAt != null ? `，本次强制 ${forcedAt} 秒` : ""}${dry ? "，dry-run" : ""}）`,
  );

  let done = 0;
  let skipped = 0;
  let failed = 0;
  for (const t of targets) {
    let source: string;
    try {
      // v83：老片可能已经归档进 TOS，本地没有；--pull 时才愿意花时间把整条片子拉回来
      source = pull ? await materialize(t.storageKey) : resolveStoragePath(t.storageKey);
      const st = await fs.stat(source);
      if (st.size <= 0) throw new Error("0 字节");
    } catch {
      skipped += 1;
      console.log(`  · 跳过 ${t.id}（本地没有成片${pull ? "，TOS 也没有" : "，未去 TOS 拉取；加 --pull 可拉"}）`);
      continue;
    }

    let duration = Number(t.durationSec ?? 0);
    if (!duration) {
      try {
        duration = (await probe(source)).durationSec;
      } catch {
        duration = 0;
      }
    }
    const want = forcedAt != null ? forcedAt : 1;
    const at = Math.min(Math.max(want, 0), Math.max(0, duration - 0.1));
    const out = path.join(coverDir, `${t.id}.jpg`);

    if (dry) {
      console.log(`  · 会重刷 ${t.id}「${t.title}」at=${at.toFixed(2)}s`);
      done += 1;
      continue;
    }

    try {
      await run(FFMPEG_BIN, coverArgs(source, out, at));
      // v83：新封面同步进桶，否则页面读的是本地这一张、别人拿到的是旧对象
      if (archiveEnabled()) await pushFiles([out], { skipExisting: false });
      const st = await fs.stat(out);
      console.log(`  ✔ ${t.id}「${t.title}」at=${at.toFixed(2)}s → ${(st.size / 1024).toFixed(1)}KB`);
      done += 1;
    } catch (err) {
      failed += 1;
      console.log(`  ✘ ${t.id} 失败：${(err as Error).message}`);
    }
  }

  console.log(`完成：重刷 ${done} 条，跳过 ${skipped} 条，失败 ${failed} 条`);
  process.exit(failed > 0 ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
