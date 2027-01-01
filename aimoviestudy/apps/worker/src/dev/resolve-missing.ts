/**
 * 缺件清账（v86）：库里登记了 `storage_key`、桶里没有、本机也没有的资产行，要不要删。
 *
 * 这类行来自历史测试 / 手删对象 / 换封面留下的旧资产：桶和本机都没有文件，
 * 但 `video_assets` 里还挂着一条记录，于是对账永远显示「缺件 N 件」，账永远绿不了。
 * 删行等于把账改成「一致」——所以必须分两档，只有确定没人引用的才许删。
 *
 * 判据（两档）：
 *   - 可清账（unused）：没有任何 videos.output_asset_id / videos.cover_asset_id、
 *     diagnoses.asset_id、clips.asset_id、video_images.asset_id 指向它
 *   - 不许清（referenced）：还有东西指着它 —— 删了会把作品/诊断/切片/图集点成空，
 *     这种要么重出片、要么先把引用它的东西下架
 *
 * 用法（在 aimoviestudy 下）：
 *   pnpm --filter @repo/worker exec tsx src/dev/resolve-missing.ts            # 只列账，不删
 *   pnpm --filter @repo/worker exec tsx src/dev/resolve-missing.ts --delete   # 删「可清账」那批
 *   pnpm --filter @repo/worker exec tsx src/dev/resolve-missing.ts --limit 10 # 两个清单都只看前 10 条
 *
 * 安全：① 只处理 `outputs/`、`covers/` 前缀（`uploads/` 原片不归这里管）；
 *      ② 删前对每条再核一遍「桶里没有 + 本机没有 + 仍然没有引用」，有一条不成立就跳过；
 *      ③ 外键还在，被引用的行就算漏判也会被数据库拦住（FK violation），不会误删。
 */
import fs from "node:fs/promises";
import path from "node:path";
import { eq } from "drizzle-orm";
import { db } from "@repo/db";
import { clips, diagnoses, videoAssets, videoImages, videos } from "@repo/db/schema";
import { STORAGE_ROOT } from "../storage";
import { tosEnabled, tosListObjects } from "../tos";

const SCOPE = ["outputs/", "covers/"] as const;

function mb(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
}

interface MissingRow {
  id: string;
  key: string;
  kind: string;
  size: number;
  refs: string[];
}

async function main() {
  const argv = process.argv.slice(2);
  const wantDelete = argv.includes("--delete");
  const limitFlag = argv.indexOf("--limit");
  const showLimit = limitFlag >= 0 ? Number(argv[limitFlag + 1]) || 20 : 20;

  if (!tosEnabled()) {
    console.log("STORAGE_DRIVER 不是 tos（或 TOS_* 不全）：缺件只在对象存储模式下有意义。什么都不做。");
    process.exit(0);
  }

  const bucketKeys = new Set<string>();
  for (const prefix of SCOPE) {
    for (const o of await tosListObjects(prefix)) bucketKeys.add(o.key);
  }

  const assets = await db
    .select({
      id: videoAssets.id,
      storageKey: videoAssets.storageKey,
      kind: videoAssets.kind,
      sizeBytes: videoAssets.sizeBytes,
    })
    .from(videoAssets);
  const scoped = assets.filter((a) => SCOPE.some((p) => a.storageKey.startsWith(p)));

  // 引用关系先全查出来：任何一处指着的行都不许删
  const refs = new Map<string, string[]>();
  const addRef = (assetId: string | null, label: string): void => {
    if (!assetId) return;
    const arr = refs.get(assetId) ?? [];
    arr.push(label);
    refs.set(assetId, arr);
  };
  for (const v of await db
    .select({ id: videos.id, title: videos.title, status: videos.status, out: videos.outputAssetId, cover: videos.coverAssetId })
    .from(videos)) {
    addRef(v.out, `作品「${v.title}」成片（${v.status}）`);
    addRef(v.cover, `作品「${v.title}」封面（${v.status}）`);
  }
  for (const d of await db.select({ id: diagnoses.id, assetId: diagnoses.assetId }).from(diagnoses)) {
    addRef(d.assetId, `诊断 ${d.id.slice(0, 8)}`);
  }
  for (const c of await db.select({ id: clips.id, assetId: clips.assetId }).from(clips)) {
    addRef(c.assetId, `切片 ${c.id.slice(0, 8)}`);
  }
  for (const i of await db.select({ id: videoImages.id, assetId: videoImages.assetId }).from(videoImages)) {
    addRef(i.assetId, `图集 ${i.id.slice(0, 8)}`);
  }

  const missing: MissingRow[] = [];
  for (const a of scoped) {
    if (bucketKeys.has(a.storageKey)) continue;
    const localOk = await fs
      .stat(path.join(STORAGE_ROOT, a.storageKey))
      .then((st) => st.size > 0)
      .catch(() => false);
    if (localOk) continue; // 本机还有 → 属于「可补推」，跑 push-to-tos 而不是删账
    missing.push({ id: a.id, key: a.storageKey, kind: a.kind, size: a.sizeBytes ?? 0, refs: refs.get(a.id) ?? [] });
  }

  const unused = missing.filter((m) => m.refs.length === 0);
  const referenced = missing.filter((m) => m.refs.length > 0);

  console.log(`缺件清账（${new Date().toISOString().replace("T", " ").slice(0, 16)}）`);
  console.log(`  库里 outputs/covers 资产行：${scoped.length} 条 · 桶里在：${scoped.length - missing.length} 条`);
  console.log(`  缺件（桶里没有、本机也没有）：${missing.length} 条`);
  console.log(`    ├ 可清账（没人引用）：${unused.length} 条 ${mb(unused.reduce((n, m) => n + m.size, 0))}`);
  console.log(`    └ 不许清（还被指着）：${referenced.length} 条`);

  if (unused.length > 0) {
    console.log("\n可清账（删掉这些行，对账才会变绿）：");
    for (const m of unused.slice(0, showLimit)) console.log(`  ${mb(m.size).padStart(9)}  ${m.key}  (${m.kind})`);
    if (unused.length > showLimit) console.log(`  …另有 ${unused.length - showLimit} 条（--limit 调大看全）`);
  }
  if (referenced.length > 0) {
    console.log("\n不许清（还有东西指着，删了会把对方点成空）：");
    for (const m of referenced.slice(0, showLimit)) {
      console.log(`  ${m.key}  ← ${m.refs.slice(0, 2).join("、")}${m.refs.length > 2 ? ` 等 ${m.refs.length} 处` : ""}`);
    }
    console.log("  → 这些要么重出片补进桶，要么先把引用它的作品/诊断下架再回来清账");
  }

  if (!wantDelete) {
    console.log("\n（未加 --delete，只列账不删。确认清单后重跑并加 --delete）");
    return;
  }

  let deleted = 0;
  let skipped = 0;
  for (const m of unused) {
    // 删前复核：桶里仍没有、本机仍没有、仍然没有任何引用
    const stillMissing = !bucketKeys.has(m.key);
    const stillAbsent = await fs
      .stat(path.join(STORAGE_ROOT, m.key))
      .then((st) => st.size === 0)
      .catch(() => true);
    const stillUnused = (refs.get(m.id) ?? []).length === 0;
    if (!stillMissing || !stillAbsent || !stillUnused) {
      console.warn(`跳过（复核不通过）：${m.key} missing=${stillMissing} absent=${stillAbsent} unused=${stillUnused}`);
      skipped += 1;
      continue;
    }
    try {
      await db.delete(videoAssets).where(eq(videoAssets.id, m.id));
      deleted += 1;
    } catch (err) {
      // 外键兜底：真有引用会被数据库拦下来，不算失败
      console.warn(`跳过（数据库拦下）：${m.key} ${err instanceof Error ? err.message : err}`);
      skipped += 1;
    }
  }
  console.log(`\n已删 ${deleted} 条资产行${skipped ? `，跳过 ${skipped} 条` : ""}`);

  // 复核：重查一遍，看账是否真的变干净
  const after = await db.select({ storageKey: videoAssets.storageKey }).from(videoAssets);
  const afterScoped = after.filter((a) => SCOPE.some((p) => a.storageKey.startsWith(p)));
  let stillMissingCount = 0;
  for (const a of afterScoped) {
    if (bucketKeys.has(a.storageKey)) continue;
    const localOk = await fs
      .stat(path.join(STORAGE_ROOT, a.storageKey))
      .then((st) => st.size > 0)
      .catch(() => false);
    if (!localOk) stillMissingCount += 1;
  }
  console.log(
    `复核：库里 outputs/covers 资产行 ${afterScoped.length} 条（删前 ${scoped.length} 条），` +
      `桶内 ${bucketKeys.size} 个对象，仍缺件 ${stillMissingCount} 条`,
  );
}

main().then(
  () => process.exit(0),
  (err) => {
    console.error(err);
    process.exit(1);
  },
);
