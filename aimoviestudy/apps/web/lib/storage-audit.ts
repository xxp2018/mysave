import fs from "node:fs/promises";
import path from "node:path";
import { db } from "@repo/db";
import { clips, diagnoses, videoAssets, videoImages, videos } from "@repo/db/schema";
import { STORAGE_ROOT, storageDriver } from "@/lib/storage";
import { tosListKeys } from "@/lib/tos";

/**
 * v84 存储对账：桶里到底有什么、库里说该有什么，两边并起来看。
 *
 * 只对 `outputs/`（成片 / HLS 三档切片）和 `covers/`（作品封面）两个前缀负责：
 * 头像、主页背景、分镜包还在本机，别的 prefix 归「其它」不计入。
 * 判据三档：
 *   - 有主：key 出现在 video_assets.storage_key 里（成片/原片/封面都算）
 *   - 切片：`outputs/<videoId>/hls/…` 且该片有 hls_manifest（三档自适应的分片，不单列资产行）
 *   - 孤儿：桶里有、上面两条都不沾 —— 老 render 残留、上传中断、删片没删对象
 */

export interface AuditObject {
  key: string;
  size: number;
}

export interface MissingObject extends AuditObject {
  assetId: string;
  kind: string;
  videos: { id: string; title: string }[];
  /** 本机还留着一份（能靠 push-to-tos 补推），否则就是彻底丢了 */
  recoverable: boolean;
  /** 本机那一份的真实字节数（0 = 本机没有）；可补推体积按它算，不用库里的 size_bytes（历史行常是 0） */
  localSize: number;
  /** 有在架作品在用它 —— 这种缺件是用户能直接看到的坏片，不是废行 */
  inUse: boolean;
  /**
   * 还被别的表指着（诊断 / 切片 / 图集，含草稿作品）—— 删这条行会把对方点成空，
   * 所以只有「桶里没有 + 本机没有 + 谁都没引用」才允许清账（v86）
   */
  referenced: boolean;
}

export interface StorageAudit {
  driver: "tos" | "local";
  scannedAt: string;
  bucket: { objects: number; bytes: number; truncated: boolean };
  /** 库里登记的主件数（video_assets 的 storage_key） */
  expected: number;
  /** 主件里桶内确实存在的数量 */
  present: number;
  /** HLS 切片对象数量（有主之作的分片） */
  slices: number;
  /** 孤儿：桶里有、库里没有 */
  orphanCount: number;
  orphanBytes: number;
  /** 只截前 20 条给页面看，全量在 dev/storage-gc.ts 里跑 */
  orphans: AuditObject[];
  /** 缺件：库里有、桶里没有（全量，页面按需截断展示） */
  missing: MissingObject[];
  /** 缺件总数（missing 只截前 20 条给页面） */
  missingCount: number;
  /** 缺件里本机还留着的（能补推）与彻底丢了的各多少 */
  missingRecoverable: number;
  /** 能补推的那批在本机占多少字节（v87 一键补推按钮上要报体积） */
  missingRecoverableBytes: number;
  missingLost: number;
  /** 缺件里被在架作品引用着的（用户能直接看到的坏片） */
  missingInUse: number;
  /** 在架缺件里本机还有一份的：跑一次补推就修好，作品不用动（v88） */
  missingInUseRecoverable: number;
  /** 在架缺件里桶和本机都没有的：只能转私密，作者那边要收通知（v88） */
  missingInUseLost: number;
  /** 缺件里桶和本机都没有、且谁都没引用（可清账的条数，v86 给 resolve-missing 用） */
  missingUnused: number;
  /**
   * 本机工作盘（v85）：outputs/ + covers/ 还压着多少。
   * 桶已经是系统记录，本地这批只是出片时的工作区 —— 已经在桶里的那部分删了不影响播放。
   */
  localDisk: {
    files: number;
    bytes: number;
    /** 已在桶里、可回收的文件数与体积（本地模式下恒为 0：那时「桶」就是本机盘） */
    reclaimFiles: number;
    reclaimBytes: number;
  };
}

const SCOPE = ["outputs/", "covers/"] as const;

function inScope(key: string): boolean {
  return SCOPE.some((p) => key.startsWith(p));
}

/** 本地模式用：把 outputs/ covers/ 摊成 key→size 的扁平表，口径跟桶里一致 */
async function walkLocal(prefix: string): Promise<{ key: string; size: number }[]> {
  const out: { key: string; size: number }[] = [];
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
        const rel = path.relative(STORAGE_ROOT, full).split(path.sep).join("/");
        out.push({ key: rel, size: st.size });
      } catch {
        /* 坏文件跳过 */
      }
    }
  };
  await walk(root);
  return out;
}

export async function auditStorage(): Promise<StorageAudit> {
  const driver = storageDriver();
  let objects: AuditObject[] = [];
  let truncated = false;

  if (driver === "tos") {
    for (const prefix of SCOPE) {
      const r = await tosListKeys(prefix, 20_000).catch(() => ({ keys: [], truncated: false }));
      objects = objects.concat(r.keys);
      if (r.truncated) truncated = true;
    }
  } else {
    for (const prefix of SCOPE) objects = objects.concat(await walkLocal(prefix));
  }

  const bucketKeys = new Set(objects.map((o) => o.key));
  const bucketBytes = objects.reduce((n, o) => n + o.size, 0);

  // 库里登记的主件：所有资产行（原片 uploads 不在本次范围，单独留着不参与判定）
  const assets = await db
    .select({
      id: videoAssets.id,
      storageKey: videoAssets.storageKey,
      kind: videoAssets.kind,
      sizeBytes: videoAssets.sizeBytes,
    })
    .from(videoAssets);
  const scopedAssets = assets.filter((a) => inScope(a.storageKey));
  const assetKeySet = new Set(scopedAssets.map((a) => a.storageKey));

  // 谁在用这个资产（缺件时给出片名，运维才知道该不该补）
  const owners = await db
    .select({
      id: videos.id,
      title: videos.title,
      status: videos.status,
      visibility: videos.visibility,
      outputAssetId: videos.outputAssetId,
      coverAssetId: videos.coverAssetId,
      hlsManifest: videos.hlsManifest,
    })
    .from(videos);
  const useMap = new Map<string, { id: string; title: string; live: boolean }[]>();
  const ownerIds = new Set<string>();
  for (const v of owners) {
    ownerIds.add(v.id);
    const live = v.status === "published" && v.visibility === "public";
    for (const aid of [v.outputAssetId, v.coverAssetId]) {
      if (!aid) continue;
      const arr = useMap.get(aid) ?? [];
      arr.push({ id: v.id, title: v.title, live });
      useMap.set(aid, arr);
    }
  }

  let slices = 0;
  const orphans: AuditObject[] = [];
  // 「谁算切片的主人」不能只看 hls_manifest：v83 之前的老片有切片目录、manifest 却是空的，
  // 那些切片在桶里是合法资产，判成孤儿就会被人手一删把老片点成默认档 404。
  // 所以认两种户口：作品 id 在 videos 里有行，或 outputs/<id>.mp4 在资产表里登记过。
  const assetIds = new Set(
    scopedAssets.map((a) => /^outputs\/([^/]+)\.mp4$/.exec(a.storageKey)?.[1]).filter((x): x is string => !!x),
  );
  for (const o of objects) {
    if (assetKeySet.has(o.key)) continue;
    const m = /^outputs\/([^/]+)\/hls\//.exec(o.key);
    if (m && (ownerIds.has(m[1]!) || assetIds.has(m[1]!))) {
      slices += 1;
      continue;
    }
    orphans.push(o);
  }
  orphans.sort((a, b) => b.size - a.size);

  const missingAll: MissingObject[] = [];
  // v86：除了 videos 的两列，诊断 / 切片 / 图集也各自挂着 asset_id —— 谁指着就不许清账。
  // 判据跟 worker 的 `dev/resolve-missing.ts` 一模一样，页面说「可清账」的脚本才删。
  const otherRefs = new Set<string>();
  for (const d of await db.select({ assetId: diagnoses.assetId }).from(diagnoses)) if (d.assetId) otherRefs.add(d.assetId);
  for (const c of await db.select({ assetId: clips.assetId }).from(clips)) if (c.assetId) otherRefs.add(c.assetId);
  for (const i of await db.select({ assetId: videoImages.assetId }).from(videoImages)) if (i.assetId) otherRefs.add(i.assetId);

  for (const a of scopedAssets) {
    if (bucketKeys.has(a.storageKey)) continue;
    // 本机还有没有一份？有就是「能补推」，没有就是「彻底丢了」，页面要能分开
    const localSize = await fs
      .stat(path.join(STORAGE_ROOT, a.storageKey))
      .then((st) => st.size)
      .catch(() => 0);
    const recoverable = localSize > 0;
    missingAll.push({
      key: a.storageKey,
      assetId: a.id,
      kind: a.kind,
      size: a.sizeBytes ?? 0,
      videos: (useMap.get(a.id) ?? []).map((v) => ({ id: v.id, title: v.title })),
      inUse: (useMap.get(a.id) ?? []).some((v) => v.live),
      referenced: (useMap.get(a.id) ?? []).length > 0 || otherRefs.has(a.id),
      recoverable,
      localSize,
    });
  }
  const missing = missingAll;

  // v85 本机工作盘：本地还压着多少、其中多少已经进了桶（可以回收）。
  // 本地模式下 bucketKeys 就是本机文件，说「已进桶」没意义，一律报 0。
  const localAll: AuditObject[] = [];
  for (const prefix of SCOPE) localAll.push(...(await walkLocal(prefix)));
  let reclaimFiles = 0;
  let reclaimBytes = 0;
  if (driver === "tos") {
    for (const f of localAll) {
      if (bucketKeys.has(f.key)) {
        reclaimFiles += 1;
        reclaimBytes += f.size;
      }
    }
  }

  return {
    driver,
    scannedAt: new Date().toISOString(),
    bucket: { objects: objects.length, bytes: bucketBytes, truncated },
    expected: scopedAssets.length,
    present: scopedAssets.length - missing.length,
    slices,
    orphanCount: orphans.length,
    orphanBytes: orphans.reduce((n, o) => n + o.size, 0),
    orphans: orphans.slice(0, 20),
    // 缺件全量返回（一般是几十条，页面自己限制展示条数）：
    // 排序「在架作品缺的 → 能补推的 → 彻底丢的」，同档按体积降序，页面第一眼看到的就是该动手的
    missing: missing
      .slice()
      .sort(
        (a, b) =>
          Number(b.inUse) - Number(a.inUse) ||
          Number(b.recoverable) - Number(a.recoverable) ||
          b.size - a.size,
      ),
    missingCount: missing.length,
    missingRecoverable: missing.filter((m) => m.recoverable).length,
    missingRecoverableBytes: missing.filter((m) => m.recoverable).reduce((n, m) => n + m.localSize, 0),
    missingLost: missing.filter((m) => !m.recoverable).length,
    missingInUse: missing.filter((m) => m.inUse).length,
    // v88：在架缺件再分两档 —— 能补推（本机还有）和只能下架（彻底没了），
    // 页面直接告诉运维「跑 --push 能救几条、跑 --unpublish 要摘几条」，不用自己去数
    missingInUseRecoverable: missing.filter((m) => m.inUse && m.recoverable).length,
    missingInUseLost: missing.filter((m) => m.inUse && !m.recoverable).length,
    missingUnused: missing.filter((m) => !m.recoverable && !m.referenced).length,
    localDisk: {
      files: localAll.length,
      bytes: localAll.reduce((n, f) => n + f.size, 0),
      reclaimFiles,
      reclaimBytes,
    },
  };
}
