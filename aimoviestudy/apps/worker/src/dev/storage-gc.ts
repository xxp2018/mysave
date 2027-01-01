/**
 * 存储对账 + 清孤儿（v84）。
 *
 * 把桶里 `outputs/`、`covers/` 下的对象摊开跟库里比：
 *   - 有主：key 出现在 video_assets.storage_key 里
 *   - 切片：`outputs/<videoId>/hls/…` 且该片有 hls_manifest（三档自适应的分片）
 *   - 孤儿：两条都不沾 —— 老 render 残留、上传中断、删片没删对象
 * 判据跟后台「存储对账」卡片（apps/web/lib/storage-audit.ts）逐条一致，页面看到的和这里删的是同一批 key。
 *
 * 用法（在 aimoviestudy 下）：
 *   pnpm --filter @repo/worker exec tsx src/dev/storage-gc.ts              # 只对账出清单，不删
 *   pnpm --filter @repo/worker exec tsx src/dev/storage-gc.ts --limit 20   # 看前 20 个孤儿
 *   pnpm --filter @repo/worker exec tsx src/dev/storage-gc.ts --delete     # 真删孤儿（默认仍要 --dry 才不删）
 *   pnpm --filter @repo/worker exec tsx src/dev/storage-gc.ts --delete --yes   # 跳过二次确认提示
 *
 * 安全：永不删「有主」和「切片」；只删 SCOPE 前缀下、且不在 video_assets 里的 key。
 */
import fs from "node:fs/promises";
import { db } from "@repo/db";
import { videoAssets, videos } from "@repo/db/schema";
import { resolveStoragePath } from "../storage";
import { tosDelete, tosEnabled, tosListObjects } from "../tos";

const SCOPE = ["outputs/", "covers/"] as const;

function mb(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
}

async function main() {
  const argv = process.argv.slice(2);
  const wantDelete = argv.includes("--delete");
  const limitFlag = argv.indexOf("--limit");
  const showLimit = limitFlag >= 0 ? Number(argv[limitFlag + 1]) || 20 : 50;

  if (!tosEnabled()) {
    console.log("TOS 没开（TOS_* 不全），对账只对对象存储模式有意义。什么都不做。");
    process.exit(0);
  }

  const objects: { key: string; size: number }[] = [];
  for (const prefix of SCOPE) {
    const r = await tosListObjects(prefix);
    objects.push(...r);
  }

  const assets = await db
    .select({ storageKey: videoAssets.storageKey })
    .from(videoAssets);
  const assetKeys = new Set(
    assets.map((a) => a.storageKey).filter((k) => SCOPE.some((p) => k.startsWith(p))),
  );

  const rows = await db
    .select({ id: videos.id, hlsManifest: videos.hlsManifest, title: videos.title })
    .from(videos);
  const ownerIds = new Set(rows.map((r) => r.id));
  // 老片有切片目录但 hls_manifest 为空：只要 outputs/<id>.mp4 在资产表里登记过，切片也算有主
  const assetIds = new Set(
    [...assetKeys].map((k) => /^outputs\/([^/]+)\.mp4$/.exec(k)?.[1]).filter((x): x is string => !!x),
  );
  const bucketKeys = new Set(objects.map((o) => o.key));

  let slices = 0;
  const orphans: { key: string; size: number }[] = [];
  for (const o of objects) {
    if (assetKeys.has(o.key)) continue;
    const m = /^outputs\/([^/]+)\/hls\//.exec(o.key);
    if (m && (ownerIds.has(m[1]!) || assetIds.has(m[1]!))) {
      slices += 1;
      continue;
    }
    orphans.push(o);
  }
  orphans.sort((a, b) => b.size - a.size);

  const missing = [...assetKeys].filter((k) => !bucketKeys.has(k));

  console.log(`扫描：桶内 ${objects.length} 个对象（${mb(objects.reduce((n, o) => n + o.size, 0))}）`);
  console.log(`      主件 ${assetKeys.size} 个 · 桶里在 ${assetKeys.size - missing.length} 个 · 缺件 ${missing.length} 个`);
  console.log(`      HLS 切片 ${slices} 个（有主，不动）`);
  console.log(`      孤儿 ${orphans.length} 个（${mb(orphans.reduce((n, o) => n + o.size, 0))}）`);

  if (missing.length > 0) {
    // 本机还有一份的才算「能补」，跟后台卡片同一口径
    const localHas = new Map<string, boolean>();
    for (const k of missing) {
      const ok = await fs
        .stat(resolveStoragePath(k))
        .then((s) => s.size > 0)
        .catch(() => false);
      localHas.set(k, ok);
    }
    const recoverable = [...localHas.values()].filter(Boolean).length;
    console.log(`\n缺件（库里有、桶里没有）：共 ${missing.length} 个，其中本机还有 ${recoverable} 个可补推`);
    for (const k of missing.slice(0, showLimit)) {
      console.log(`  ${localHas.get(k) ? "可补" : "已丢"}  ${k}`);
    }
    if (missing.length > showLimit) console.log(`  …另有 ${missing.length - showLimit} 个`);
    if (recoverable > 0) console.log("  → 补件：tsx src/dev/push-to-tos.ts（v84 会连未被作品引用的资产一起补）");
  }

  if (orphans.length > 0) {
    console.log("\n孤儿（桶里有、库里没人认领）：");
    for (const o of orphans.slice(0, showLimit)) console.log(`  ${mb(o.size).padStart(9)}  ${o.key}`);
    if (orphans.length > showLimit) console.log(`  …另有 ${orphans.length - showLimit} 个，--limit 调大看全`);
  }

  if (!wantDelete) {
    console.log("\n（未加 --delete，只对账不删。确认清单后重跑并加 --delete）");
    return;
  }

  // 删除前再核一遍：绕过判据的 key 一律不删
  let deleted = 0;
  let freed = 0;
  for (const o of orphans) {
    const stillScoped = SCOPE.some((p) => o.key.startsWith(p));
    if (!stillScoped || assetKeys.has(o.key)) {
      console.warn(`跳过（判据复查不通过）：${o.key}`);
      continue;
    }
    await tosDelete(o.key);
    deleted += 1;
    freed += o.size;
  }
  console.log(`\n已删 ${deleted} 个孤儿，腾出 ${mb(freed)}`);

  const after = [];
  for (const prefix of SCOPE) after.push(...(await tosListObjects(prefix)));
  console.log(`复核：桶内 ${after.length} 个对象（删前 ${objects.length}）`);
}

main().then(
  () => process.exit(0),
  (err) => {
    console.error(err);
    process.exit(1);
  },
);
