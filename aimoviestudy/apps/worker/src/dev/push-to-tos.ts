/**
 * 存量搬迁（v83）：把已经落在本机盘上的成片 / 封面 / ABR 切片批量推进 TOS。
 *
 * 出片流程（jobs/render.ts）从 v83 起会自己归档；这个脚本只负责「v83 之前的老片」，
 * 以及「当时 TOS 抽风没传上去的那几条」。
 *
 * 用法（在 aimoviestudy 下）：
 *   pnpm --filter @repo/worker exec tsx src/dev/push-to-tos.ts --dry          # 只看会传什么
 *   pnpm --filter @repo/worker exec tsx src/dev/push-to-tos.ts                # 真传，本地保留
 *   pnpm --filter @repo/worker exec tsx src/dev/push-to-tos.ts --delete       # 传完删本地（省盘）
 *   pnpm --filter @repo/worker exec tsx src/dev/push-to-tos.ts --force        # 桶里已有也重传
 *   pnpm --filter @repo/worker exec tsx src/dev/push-to-tos.ts --video <id>   # 只搬一条
 *   pnpm --filter @repo/worker exec tsx src/dev/push-to-tos.ts --limit 5      # 先拿 5 条试水
 *
 * 幂等：默认「桶里已经有同名对象就跳过」，所以可以反复跑；要覆盖用 --force。
 * 安全：只有 --delete 才删本地，而且只删这次「确认已经传上去（或本来就已在桶里）」的那些文件。
 */
import fs from "node:fs/promises";
import path from "node:path";
import { eq, inArray } from "drizzle-orm";
import { db } from "@repo/db";
import { videoAssets, videos } from "@repo/db/schema";
import { STORAGE_ROOT, resolveStoragePath } from "../storage";
import { archiveEnabled, keepLocalCopies, listHlsFiles, pushFiles, removeLocalArtifacts } from "../jobs/archive";

async function dirSize(dir: string): Promise<{ bytes: number; files: number }> {
  let bytes = 0;
  let files = 0;
  const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => null);
  if (!entries) return { bytes, files };
  for (const e of entries) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) {
      const sub = await dirSize(full);
      bytes += sub.bytes;
      files += sub.files;
    } else if (e.isFile()) {
      try {
        bytes += (await fs.stat(full)).size;
        files += 1;
      } catch {
        /* 读不到就当 0 */
      }
    }
  }
  return { bytes, files };
}

async function exists(file: string): Promise<boolean> {
  try {
    const st = await fs.stat(file);
    return st.size > 0;
  } catch {
    return false;
  }
}

async function main() {
  const argv = process.argv.slice(2);
  const dry = argv.includes("--dry");
  const force = argv.includes("--force");
  const wantDelete = argv.includes("--delete");
  const videoFlag = argv.indexOf("--video");
  const onlyVideo = videoFlag >= 0 ? argv[videoFlag + 1] : null;
  const limitFlag = argv.indexOf("--limit");
  const limit = limitFlag >= 0 ? Number(argv[limitFlag + 1]) || 0 : 0;

  if (!archiveEnabled()) {
    console.log("TOS 没开（STORAGE_DRIVER=tos + TOS_* 齐全 + TOS_OUTPUTS!==0），什么都不做。");
    process.exit(0);
  }
  const willDelete = wantDelete && !keepLocalCopies();

  const rows = await db
    .select({
      id: videos.id,
      title: videos.title,
      hls: videos.hlsManifest,
      coverAssetId: videos.coverAssetId,
      outputKey: videoAssets.storageKey,
    })
    .from(videos)
    .innerJoin(videoAssets, eq(videoAssets.id, videos.outputAssetId))
    .where(eq(videos.status, "published"));

  // 封面 key 单查一次：成片那条 asset 已经 join 掉了，同一张表再 join 一次得用别名，
  // 两行查询比引一个别名助手更不容易踩版本差异
  const coverIds = rows.map((r) => r.coverAssetId).filter((x): x is string => !!x);
  const coverRows = coverIds.length
    ? await db
        .select({ id: videoAssets.id, storageKey: videoAssets.storageKey })
        .from(videoAssets)
        .where(inArray(videoAssets.id, coverIds))
    : [];
  const coverKeyOf = new Map(coverRows.map((c) => [c.id, c.storageKey]));

  let targets = (onlyVideo ? rows.filter((r) => r.id === onlyVideo) : rows).map((r) => ({
    ...r,
    coverKey: r.coverAssetId ? (coverKeyOf.get(r.coverAssetId) ?? null) : null,
  }));
  if (limit > 0) targets = targets.slice(0, limit);

  console.log(
    `存量搬迁：候选 ${targets.length} 条（${dry ? "dry-run，只看不动" : "真传"}${willDelete ? "，传完删本地" : "，本地保留"}${force ? "，已存在也覆盖" : "，已存在跳过"}）`,
  );

  let uploaded = 0;
  let skipped = 0;
  let failed = 0;
  let bytes = 0;
  let cleaned = 0;
  let cleanedBytes = 0;

  for (const t of targets) {
    const files: string[] = [];
    const outputAbs = resolveStoragePath(t.outputKey);
    if (await exists(outputAbs)) files.push(outputAbs);
    if (t.coverKey) {
      const coverAbs = resolveStoragePath(t.coverKey);
      if (await exists(coverAbs)) files.push(coverAbs);
    }
    let hlsDir: string | null = null;
    if (t.hls) {
      hlsDir = path.dirname(resolveStoragePath(t.hls));
      const hlsFiles = await listHlsFiles(hlsDir);
      files.push(...hlsFiles);
    }

    if (!files.length) {
      console.log(`· ${t.id.slice(0, 8)}「${t.title}」本地已经没有文件，跳过（大概早就搬过）`);
      skipped += 1;
      continue;
    }

    if (dry) {
      const size = await Promise.all(files.map((f) => fs.stat(f).then((s) => s.size).catch(() => 0)));
      const mb = size.reduce((a, b) => a + b, 0) / 1048576;
      console.log(
        `· ${t.id.slice(0, 8)}「${t.title}」会传 ${files.length} 个对象（${mb.toFixed(1)}MB）` +
          `${hlsDir ? "，含三档切片" : "，无切片"}`,
      );
      uploaded += files.length;
      continue;
    }

    try {
      const r = await pushFiles(files, { skipExisting: !force });
      uploaded += r.keys.length;
      skipped += r.skipped.length;
      failed += r.failed.length;
      bytes += r.bytes;
      console.log(
        `· ${t.id.slice(0, 8)}「${t.title}」传 ${r.keys.length} / 跳过 ${r.skipped.length} / 失败 ${r.failed.length}` +
          `（${(r.bytes / 1048576).toFixed(1)}MB）`,
      );
      if (r.failed.length) {
        for (const f of r.failed.slice(0, 3)) console.log(`    ↳ ${f.key}：${f.error}`);
      }

      if (willDelete && r.failed.length === 0) {
        const ok = new Set([...r.keys, ...r.skipped]);
        const removable = files.filter((f) => ok.has(path.relative(STORAGE_ROOT, f).split(path.sep).join("/")));
        const gone = await removeLocalArtifacts(removable, hlsDir ? [hlsDir] : []);
        cleaned += gone.removed;
        cleanedBytes += gone.bytes;
      }
    } catch (err) {
      failed += 1;
      console.log(`· ${t.id.slice(0, 8)} 失败：${err instanceof Error ? err.message : err}`);
    }
  }

  // v84 补漏：库里有资产行、但没被任何「已发布作品」引用的（草稿片、失败重渲染、换过封面的历史资产），
  // 上面按作品遍历永远碰不到它们 —— 存储对账里的那批「缺件」基本都是这样漏下来的。
  if (!onlyVideo) {
    const seen = new Set<string>();
    for (const t of targets) {
      seen.add(t.outputKey);
      if (t.coverKey) seen.add(t.coverKey);
    }
    const allAssets = await db.select({ storageKey: videoAssets.storageKey }).from(videoAssets);
    const SCOPE = ["outputs/", "covers/"];
    const leftover = allAssets
      .map((a) => a.storageKey)
      .filter((k) => SCOPE.some((p) => k.startsWith(p)) && !seen.has(k));
    if (leftover.length) {
      console.log(`\n补漏：${leftover.length} 个资产行没被已发布作品引用，逐个看本地还在不在`);
    }
    for (const key of leftover) {
      const abs = resolveStoragePath(key);
      if (!(await exists(abs))) continue;
      const files = [abs];
      // 成片旁边可能还挂着三档切片目录
      const stem = key.replace(/^outputs\//, "").replace(/\.[a-z0-9]+$/i, "");
      const hlsDirGuess = path.join(STORAGE_ROOT, "outputs", stem, "hls");
      const hlsFiles = await listHlsFiles(hlsDirGuess).catch(() => []);
      files.push(...hlsFiles);

      if (dry) {
        const size = await Promise.all(files.map((f) => fs.stat(f).then((s) => s.size).catch(() => 0)));
        console.log(
          `· ${key} 会传 ${files.length} 个对象（${(size.reduce((a, b) => a + b, 0) / 1048576).toFixed(1)}MB）`,
        );
        uploaded += files.length;
        continue;
      }
      try {
        const r = await pushFiles(files, { skipExisting: !force });
        uploaded += r.keys.length;
        skipped += r.skipped.length;
        failed += r.failed.length;
        bytes += r.bytes;
        console.log(`· ${key} 传 ${r.keys.length} / 跳过 ${r.skipped.length} / 失败 ${r.failed.length}`);
        for (const f of r.failed.slice(0, 3)) console.log(`    ↳ ${f.key}：${f.error}`);
      } catch (err) {
        failed += 1;
        console.log(`· ${key} 失败：${err instanceof Error ? err.message : err}`);
      }
    }
  }

  const outDir = await dirSize(path.join(STORAGE_ROOT, "outputs"));
  const coverDir = await dirSize(path.join(STORAGE_ROOT, "covers"));
  console.log(
    `\n完成：上传 ${uploaded} 个对象（${(bytes / 1048576).toFixed(1)}MB），跳过 ${skipped}，失败 ${failed}` +
      `${willDelete ? `；本地清掉 ${cleaned} 个文件（${(cleanedBytes / 1048576).toFixed(1)}MB）` : ""}`,
  );
  console.log(
    `本地还占：outputs ${outDir.files} 个文件 ${(outDir.bytes / 1048576).toFixed(1)}MB / covers ${coverDir.files} 个 ${(coverDir.bytes / 1048576).toFixed(1)}MB`,
  );
  process.exit(failed > 0 ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
