/**
 * 在架缺件巡检（v88）：把「用户能点开的坏片」从视野里摘掉，或者救回来。
 *
 * 问题：v84~v87 的对账只把「库里登记了、桶里没有」的 key 报出来，其中被**在架作品**
 * （status=published 且 visibility=public）引用的那几条，用户一点开就是黑屏 —— 但系统
 * 除了在后台亮个红数字，什么都不做。这个脚本补上「动手」：
 *
 *   ├ 本机还有一份  → 补推回桶（只需 --push），作品继续在架
 *   └ 彻底丢了      → 转 private + 通知作者「源文件缺失，已暂转私密」+ 写 audit_logs
 *                    （这是会改变用户可见状态的动作，必须显式 --unpublish 才做）
 *
 * 用法（在 aimoviestudy 下，先 `. .\scripts\env.ps1`）：
 *   pnpm --filter @repo/worker exec tsx src/dev/heal-missing.ts                 # 只看账，不动任何东西
 *   pnpm --filter @repo/worker exec tsx src/dev/heal-missing.ts --push          # 补推本机还有的那批
 *   pnpm --filter @repo/worker exec tsx src/dev/heal-missing.ts --unpublish     # 把彻底丢了的转 private
 *   pnpm --filter @repo/worker exec tsx src/dev/heal-missing.ts --push --unpublish
 *   ... --limit 5        # 最多处理几条（试水）
 *
 * 三条安全闸：①STORAGE_DRIVER 必须 tos（本地模式下「桶」就是本机盘，缺件判定会全错）；
 * ②只碰 outputs/ 与 covers/ 前缀，绝不推 uploads/；③--unpublish 只对「桶和本机都没有」
 * 的成片生效，且作品的 status 仍是 published（只改可见性，不动审核状态）。
 */
import fs from "node:fs/promises";
import path from "node:path";
import { and, eq, inArray } from "drizzle-orm";
import { db } from "@repo/db";
import { auditLogs, notifications, videoAssets, videos } from "@repo/db/schema";
import { STORAGE_ROOT, resolveStoragePath } from "../storage";
import { tosEnabled, tosHead, tosListObjects } from "../tos";
import { pushFiles } from "../jobs/archive";

const SCOPE = ["outputs/", "covers/"] as const;

interface Broken {
  videoId: string;
  title: string;
  authorId: string;
  /** 缺失的 key 与它是什么（成片 / 封面） */
  missing: { key: string; role: "output" | "cover"; localAbs: string | null; localBytes: number }[];
  /** 全部缺失项本机都有 → 能靠补推救回来 */
  recoverable: boolean;
}

async function localInfo(key: string): Promise<{ abs: string; bytes: number } | null> {
  try {
    const abs = resolveStoragePath(key);
    const st = await fs.stat(abs);
    return st.size > 0 ? { abs, bytes: st.size } : null;
  } catch {
    return null;
  }
}

async function main() {
  const argv = process.argv.slice(2);
  const doPush = argv.includes("--push");
  const doUnpublish = argv.includes("--unpublish");
  const limitFlag = argv.indexOf("--limit");
  const limit = limitFlag >= 0 ? Number(argv[limitFlag + 1]) || 0 : 0;

  if (!tosEnabled()) {
    console.log("TOS 没开（STORAGE_DRIVER=tos + TOS_* 齐全），缺件无从判定，退出。");
    process.exit(0);
  }

  // 桶里现在有什么：只列两个前缀，跟对账、清理脚本同口径
  const bucketKeys = new Set<string>();
  for (const prefix of SCOPE) {
    const r = await tosListObjects(prefix, 20_000).catch(() => [] as { key: string; size: number }[]);
    for (const k of r) bucketKeys.add(k.key);
  }

  // 在架作品 + 它的成片 / 封面 key
  const rows = await db
    .select({
      id: videos.id,
      title: videos.title,
      authorId: videos.authorId,
      outputKey: videoAssets.storageKey,
    })
    .from(videos)
    .innerJoin(videoAssets, eq(videoAssets.id, videos.outputAssetId))
    .where(and(eq(videos.status, "published"), eq(videos.visibility, "public")));

  const coverIds = (
    await db
      .select({ id: videos.id, coverAssetId: videos.coverAssetId })
      .from(videos)
      .where(and(eq(videos.status, "published"), eq(videos.visibility, "public")))
  ).filter((r) => r.coverAssetId);
  const coverKeys = coverIds.length
    ? await db
        .select({ id: videoAssets.id, storageKey: videoAssets.storageKey })
        .from(videoAssets)
        .where(inArray(videoAssets.id, coverIds.map((c) => c.coverAssetId!)))
    : [];
  const coverKeyOf = new Map(coverKeys.map((c) => [c.id, c.storageKey]));
  const coverByVideo = new Map(coverIds.map((c) => [c.id, coverKeyOf.get(c.coverAssetId!) ?? null]));

  const broken: Broken[] = [];
  for (const v of rows) {
    const missing: Broken["missing"] = [];
    const outLocal = await localInfo(v.outputKey);
    if (!bucketKeys.has(v.outputKey)) {
      missing.push({ key: v.outputKey, role: "output", localAbs: outLocal?.abs ?? null, localBytes: outLocal?.bytes ?? 0 });
    }
    const coverKey = coverByVideo.get(v.id);
    if (coverKey && !bucketKeys.has(coverKey)) {
      const coverLocal = await localInfo(coverKey);
      missing.push({ key: coverKey, role: "cover", localAbs: coverLocal?.abs ?? null, localBytes: coverLocal?.bytes ?? 0 });
    }
    if (missing.length === 0) continue;
    broken.push({
      videoId: v.id,
      title: v.title,
      authorId: v.authorId,
      missing,
      recoverable: missing.every((m) => m.localBytes > 0),
    });
  }

  const pushable = broken.filter((b) => b.recoverable);
  const lost = broken.filter((b) => !b.recoverable);
  const targets = (list: Broken[]) => (limit > 0 ? list.slice(0, limit) : list);

  console.log(
    `在架缺件巡检（${new Date().toISOString().slice(0, 16).replace("T", " ")}）` +
      `${doPush ? " · 补推" : ""}${doUnpublish ? " · 下架" : ""}`,
  );
  console.log(`  在架作品 ${rows.length} 条 · 有缺件的 ${broken.length} 条`);
  console.log(`    ├ 本机还有，能补推：${pushable.length} 条`);
  console.log(`    └ 彻底丢了，只能下架：${lost.length} 条`);

  for (const b of pushable) {
    const bytes = b.missing.reduce((n, m) => n + m.localBytes, 0);
    console.log(`\n[可补推] 「${b.title}」${b.videoId.slice(0, 8)} · ${b.missing.length} 件 ${(bytes / 1048576).toFixed(2)}MB`);
    for (const m of b.missing) console.log(`    ${m.role === "output" ? "成片" : "封面"} ${m.key}（本机 ${m.localBytes} B）`);
  }
  for (const b of lost) {
    console.log(`\n[只能下架] 「${b.title}」${b.videoId.slice(0, 8)}`);
    for (const m of b.missing) {
      console.log(`    ${m.role === "output" ? "成片" : "封面"} ${m.key}（桶和本机都没有）`);
    }
  }

  let pushed = 0;
  let pushFailed = 0;
  let offlined = 0;

  if (doPush && pushable.length) {
    for (const b of targets(pushable)) {
      const files = b.missing.map((m) => m.localAbs).filter((x): x is string => !!x);
      const r = await pushFiles(files, { skipExisting: true });
      // 补完再 HEAD 复核：桶里确实有了才算修好
      let okAll = true;
      for (const m of b.missing) {
        const head = await tosHead(m.key).catch(() => null);
        if (!head) okAll = false;
      }
      if (okAll && r.failed.length === 0) {
        pushed += 1;
        console.log(`· 补推成功 「${b.title}」${r.keys.length} 个对象 ${(r.bytes / 1048576).toFixed(2)}MB（作品仍在架）`);
      } else {
        pushFailed += 1;
        console.log(
          `· 补推未成 「${b.title}」传 ${r.keys.length} / 跳过 ${r.skipped.length} / 失败 ${r.failed.length}` +
            `${r.failed.length ? `：${r.failed[0]!.key} ${r.failed[0]!.error}` : "（HEAD 复核没拿到对象）"}`,
        );
      }
    }
  }

  if (doUnpublish && lost.length) {
    for (const b of targets(lost)) {
      try {
        await db.transaction(async (tx) => {
          // 只改可见性，不动 status（审核状态是另一回事）
          await tx.update(videos).set({ visibility: "private" }).where(eq(videos.id, b.videoId));
          await tx.insert(notifications).values({
            userId: b.authorId,
            type: "video_offline",
            payload: {
              videoId: b.videoId,
              videoTitle: b.title,
              reason: "源文件缺失",
              missingKeys: b.missing.map((m) => m.key),
              note: "桶和服务器上都已经找不到这条片的源文件，先把它转成了私密，别人打不开了。重新上传一版就能再公开。",
            },
          });
          await tx.insert(auditLogs).values({
            actorId: null, // 系统动作，没有操作人
            action: "video.unpublish_missing",
            targetType: "video",
            targetId: b.videoId,
            detail: { title: b.title, missingKeys: b.missing.map((m) => m.key), by: "dev/heal-missing.ts" },
          });
        });
        offlined += 1;
        console.log(`· 已转私密 「${b.title}」${b.videoId.slice(0, 8)}（已通知作者 + 写 audit_logs）`);
      } catch (err) {
        console.log(`· 转私密失败 「${b.title}」：${err instanceof Error ? err.message : err}`);
      }
    }
  }

  console.log(
    `\n复核：在架作品 ${rows.length} 条，本次补推 ${pushed} 条（失败 ${pushFailed}），转私密 ${offlined} 条` +
      `${!doPush && !doUnpublish ? "（未加 --push / --unpublish，只列账不动）" : ""}`,
  );
  const stillBad = await db
    .select({ n: videos.id })
    .from(videos)
    .innerJoin(videoAssets, eq(videoAssets.id, videos.outputAssetId))
    .where(and(eq(videos.status, "published"), eq(videos.visibility, "public")));
  // 复核用的是「还剩多少在架作品」，具体还剩几条缺件要重算一遍才准 —— 这里只报在架总数，
  // 免得为了好看把账算糊；真要看缺件请重跑一次不带参数。
  console.log(`    在架作品现在 ${stillBad.length} 条（想确认还剩几条缺件，重跑一次本脚本即可）`);
  process.exit(pushFailed > 0 ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
