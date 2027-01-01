/**
 * 本机工作盘回收（v85）。
 *
 * v83 把成片/封面/切片搬进 TOS 之后，本机 `outputs/` 还压着一份 — 桶已经是系统记录，
 * 本地这些只是「当时出片用的工作区」。这个脚本把本地文件和桶里的 key 对起来，分三档：
 *
 *   - 已在桶里（可清）：删了不影响任何页面播放，纯粹省盘
 *   - 桶里还没有（要留）：本机是唯一一份，先 `push-to-tos.ts` 补推，别删
 *   - 本地孤儿：桶里没有、库里也没人认领 —— 老 render / 上传中断的残渣，默认不删
 *     （要删得同时加 --orphan，明确知道自己要什么）
 *
 * 只对 `outputs/`、`covers/` 负责。`uploads/`（原片）按 PRD 15.5 留 90 天，本脚本不碰；
 * 下划线开头的目录（`_cover`、`_e2e`…）是验收脚本的临时工作区，`--scratch` 才清。
 *
 * 用法（在 aimoviestudy 下）：
 *   pnpm --filter @repo/worker exec tsx src/dev/prune-local.ts                # 只对账，不删
 *   pnpm --filter @repo/worker exec tsx src/dev/prune-local.ts --limit 20     # 只看前 20 条可清
 *   pnpm --filter @repo/worker exec tsx src/dev/prune-local.ts --delete       # 真删「已在桶里」的那批
 *   pnpm --filter @repo/worker exec tsx src/dev/prune-local.ts --delete --orphan   # 连本地孤儿一起删
 *   pnpm --filter @repo/worker exec tsx src/dev/prune-local.ts --delete --scratch  # 连验收临时目录一起清
 *
 * 安全闸（任何一条不满足就不删，退 2）：
 *   ① STORAGE_DRIVER=tos 且 TOS_* 齐全（本地模式下「桶」就是本机盘，删了就是删库）
 *   ② ARCHIVE_KEEP_LOCAL 没设（设了 = 用户明确要留本地副本）
 *   ③ 要删的每个绝对路径都在 STORAGE_ROOT 之内、且落在 SCOPE 前缀下
 */
import fs from "node:fs/promises";
import path from "node:path";
import { db } from "@repo/db";
import { videoAssets, videos } from "@repo/db/schema";
import { STORAGE_ROOT } from "../storage";
import { tosEnabled, tosListObjects } from "../tos";

const SCOPE = ["outputs/", "covers/"] as const;

function mb(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 ** 3) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  return `${(bytes / 1024 ** 3).toFixed(2)} GB`;
}

interface LocalFile {
  abs: string;
  key: string;
  size: number;
}

async function walkLocal(prefix: string): Promise<LocalFile[]> {
  const out: LocalFile[] = [];
  const root = path.join(STORAGE_ROOT, prefix.replace(/\/$/, ""));
  const walk = async (dir: string): Promise<void> => {
    const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const e of entries) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) {
        await walk(full);
        continue;
      }
      try {
        const st = await fs.stat(full);
        out.push({
          abs: full,
          key: path.relative(STORAGE_ROOT, full).split(path.sep).join("/"),
          size: st.size,
        });
      } catch {
        /* 坏文件跳过 */
      }
    }
  };
  await walk(root);
  return out;
}

/** 目录树后序遍历，把空目录删掉（删完文件后 outputs/<id>/hls 会剩一堆空壳） */
async function pruneEmptyDirs(dir: string): Promise<number> {
  let removed = 0;
  const walk = async (current: string): Promise<boolean> => {
    const entries = await fs.readdir(current, { withFileTypes: true }).catch(() => null);
    if (!entries) return false;
    let empty = true;
    for (const e of entries) {
      if (e.isDirectory()) {
        const childEmpty = await walk(path.join(current, e.name));
        if (!childEmpty) empty = false;
      } else {
        empty = false;
      }
    }
    if (empty && current !== dir) {
      await fs.rmdir(current).catch(() => {
        empty = false;
      });
      if (empty) removed += 1;
    }
    return empty;
  };
  await walk(dir);
  return removed;
}

async function scratchDirs(): Promise<{ name: string; abs: string; files: number; bytes: number }[]> {
  const out: { name: string; abs: string; files: number; bytes: number }[] = [];
  const entries = await fs.readdir(STORAGE_ROOT, { withFileTypes: true }).catch(() => []);
  for (const e of entries) {
    if (!e.isDirectory() || !e.name.startsWith("_")) continue;
    const abs = path.join(STORAGE_ROOT, e.name);
    const files = await walkLocal(e.name);
    out.push({
      name: e.name,
      abs,
      files: files.length,
      bytes: files.reduce((n, f) => n + f.size, 0),
    });
  }
  return out.sort((a, b) => b.bytes - a.bytes);
}

async function main() {
  const argv = process.argv.slice(2);
  const wantDelete = argv.includes("--delete");
  const wantOrphan = argv.includes("--orphan");
  const wantScratch = argv.includes("--scratch");
  const limitFlag = argv.indexOf("--limit");
  const limit = limitFlag >= 0 ? Number(argv[limitFlag + 1]) || 0 : 0;

  if (!tosEnabled()) {
    console.log("STORAGE_DRIVER 不是 tos（或 TOS_* 不全）：本地盘就是唯一存储，不能回收。什么都不做。");
    process.exit(0);
  }
  if (process.env.ARCHIVE_KEEP_LOCAL === "1") {
    console.log("ARCHIVE_KEEP_LOCAL=1：你明确要求留本地副本，本脚本不删。去掉这个变量再跑。");
    process.exit(2);
  }

  const local: LocalFile[] = [];
  for (const prefix of SCOPE) local.push(...(await walkLocal(prefix)));

  const bucketKeys = new Set<string>();
  for (const prefix of SCOPE) {
    for (const o of await tosListObjects(prefix)) bucketKeys.add(o.key);
  }

  // 认主规则跟 storage-gc / storage-audit 逐条一致：资产行登记过算有主；
  // 老片 hls_manifest 为空，只要作品 id 有行、或 outputs/<id>.mp4 登记过，切片也算有主
  const assets = await db
    .select({ storageKey: videoAssets.storageKey })
    .from(videoAssets);
  const assetKeys = new Set(
    assets.map((a) => a.storageKey).filter((k) => SCOPE.some((p) => k.startsWith(p))),
  );
  const assetIds = new Set(
    [...assetKeys].map((k) => /^outputs\/([^/]+)\.mp4$/.exec(k)?.[1]).filter((x): x is string => !!x),
  );
  const owners = await db.select({ id: videos.id }).from(videos);
  const ownerIds = new Set(owners.map((o) => o.id));
  const owned = (key: string): boolean => {
    if (assetKeys.has(key)) return true;
    const m = /^outputs\/([^/]+)\/hls\//.exec(key);
    return !!m && (ownerIds.has(m[1]!) || assetIds.has(m[1]!));
  };

  const reclaim: LocalFile[] = [];
  const keep: LocalFile[] = [];
  const orphanLocal: LocalFile[] = [];
  for (const f of local) {
    if (bucketKeys.has(f.key)) reclaim.push(f);
    else if (owned(f.key)) keep.push(f);
    else orphanLocal.push(f);
  }
  const sum = (arr: LocalFile[]): number => arr.reduce((n, f) => n + f.size, 0);
  const list = (arr: LocalFile[], n: number): void => {
    for (const f of arr.slice(0, n)) console.log(`  ${mb(f.size).padStart(9)}  ${f.key}`);
    if (arr.length > n) console.log(`  …另有 ${arr.length - n} 个（--limit 调大看全）`);
  };

  console.log(`本机工作盘对账（${new Date().toISOString().replace("T", " ").slice(0, 16)}）`);
  console.log(`  本地 outputs/covers：${local.length} 个文件 ${mb(sum(local))}`);
  console.log(`  已在桶里（可清）：  ${reclaim.length} 个 ${mb(sum(reclaim))}`);
  console.log(`  桶里还没有（要留）： ${keep.length} 个 ${mb(sum(keep))}`);
  console.log(`  本地孤儿（没人认领）：${orphanLocal.length} 个 ${mb(sum(orphanLocal))}`);
  console.log(`  桶内同前缀对象：     ${bucketKeys.size} 个`);
  if (reclaim.length > 0) {
    console.log("\n已在桶里、可清（删了不影响任何页面播放）：");
    list(reclaim, limit || 10);
  }
  if (keep.length > 0) {
    console.log("\n待补推（本机是唯一一份，删了就是丢件）：");
    list(keep, limit || 10);
    console.log("  → 先补推：tsx src/dev/push-to-tos.ts，成功后再回来回收");
  }
  if (orphanLocal.length > 0) {
    console.log("\n本地孤儿（桶里没有、库里也没人认领）：");
    list(orphanLocal, limit || 10);
    console.log("  → 要删得同时加 --orphan");
  }

  const scratch = await scratchDirs();
  if (scratch.length > 0) {
    console.log(
      `\n下划线目录（验收临时工作区，本脚本默认不动）：${scratch.length} 个 ` +
        `${mb(scratch.reduce((n, s) => n + s.bytes, 0))}`,
    );
    for (const s of scratch.slice(0, 10)) console.log(`  ${mb(s.bytes).padStart(9)}  ${s.name}/ (${s.files} 个文件)`);
    console.log("  → 要清得同时加 --scratch");
  }

  if (!wantDelete) {
    console.log("\n（未加 --delete，只对账不删。确认清单后重跑并加 --delete）");
    return;
  }

  const targets: LocalFile[] = [...reclaim];
  if (wantOrphan) targets.push(...orphanLocal);
  const capped = limit > 0 ? targets.slice(0, limit) : targets;

  let removed = 0;
  let freed = 0;
  for (const f of capped) {
    // 删前复查：路径必须在 STORAGE_ROOT 之内、key 落在 SCOPE、且桶里确实有（孤儿分支除外）
    const inside = path.resolve(f.abs).startsWith(path.resolve(STORAGE_ROOT) + path.sep);
    const scoped = SCOPE.some((p) => f.key.startsWith(p));
    const inBucket = bucketKeys.has(f.key);
    if (!inside || !scoped || (!inBucket && !(wantOrphan && orphanLocal.includes(f)))) {
      console.warn(`跳过（复查不通过）：${f.key} inside=${inside} scoped=${scoped} inBucket=${inBucket}`);
      continue;
    }
    try {
      const st = await fs.stat(f.abs);
      await fs.rm(f.abs, { force: true });
      removed += 1;
      freed += st.size;
    } catch (err) {
      console.warn(`删除失败 ${f.key}：${err instanceof Error ? err.message : err}`);
    }
  }

  let dirs = 0;
  for (const prefix of SCOPE) dirs += await pruneEmptyDirs(path.join(STORAGE_ROOT, prefix.replace(/\/$/, "")));

  let scratchRemoved = 0;
  let scratchBytes = 0;
  if (wantScratch) {
    for (const s of scratch) {
      scratchBytes += s.bytes;
      await fs.rm(s.abs, { recursive: true, force: true }).catch(() => {});
      scratchRemoved += 1;
    }
  }

  console.log(`\n已删 ${removed} 个文件，腾出 ${mb(freed)}；清掉空目录 ${dirs} 个`);
  if (wantScratch) console.log(`临时目录清掉 ${scratchRemoved} 个（${mb(scratchBytes)}）`);

  const after: LocalFile[] = [];
  for (const prefix of SCOPE) after.push(...(await walkLocal(prefix)));
  const bucketAfter = new Set<string>();
  for (const prefix of SCOPE) {
    for (const o of await tosListObjects(prefix)) bucketAfter.add(o.key);
  }
  console.log(
    `复核：本地还占 ${after.length} 个文件 ${mb(sum(after))}（删前 ${local.length} 个 ${mb(sum(local))}）；` +
      `桶内 ${bucketAfter.size} 个对象（删前 ${bucketKeys.size} 个，应当不变）`,
  );
}

main().then(
  () => process.exit(0),
  (err) => {
    console.error(err);
    process.exit(1);
  },
);
