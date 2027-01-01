import fs from "node:fs/promises";
import path from "node:path";
import { requireUser } from "@/lib/auth";
import { BadRequest, Forbidden, ok, toErrorResponse } from "@/lib/http";
import { resolveStoragePath, storageDriver } from "@/lib/storage";
import { auditStorage } from "@/lib/storage-audit";
import { tosHead, tosPutFile } from "@/lib/tos";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * v87 一键补推：把「库里登记了 key、桶里没有、但本机还有一份」的缺件推回桶。
 *
 * 为什么不直接让运维跑 `dev/push-to-tos.ts`：那个脚本按「已发布作品」遍历再补漏，
 * 逻辑没错但要开终端、还得记得先 `. scripts\env.ps1`。缺件一般就几条，后台点一下更快，
 * 而且判据与对账卡片完全同源（auditStorage 算出来的 recoverable 清单）。
 *
 * 四道闸，任何一条不满足就跳过这一条，不影响别的：
 *   ① 存储必须是 tos（本地模式下「桶」就是本机盘，推等于自欺欺人）；
 *   ② key 必须落在 outputs/ 或 covers/，且绝对路径在 STORAGE_ROOT 之内（防路径穿越）；
 *   ③ 本机文件必须存在且 size > 0（别把 0 字节残片推上去冒充）；
 *   ④ 推之前再 HEAD 一次，桶里已经有了就跳过（幂等，可以反复点）。
 * 推完立刻 HEAD 校验大小，对不上算失败 —— 上传静默截断比报错更难查。
 */

const SCOPE = ["outputs/", "covers/"] as const;

/** 扩展名 → content-type；桶里那些对象当初出片时就是这个类型，别改成 octet-stream */
const MIME: Record<string, string> = {
  mp4: "video/mp4",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
  m3u8: "application/vnd.apple.mpegurl",
  ts: "video/mp2t",
  vtt: "text/vtt",
};

function contentTypeOf(key: string): string {
  const ext = path.extname(key).replace(/^\./, "").toLowerCase();
  return MIME[ext] ?? "application/octet-stream";
}

/** 单次最多推这么多条：几百 MB 的成片一口气推会把请求拖死，分批点更可控 */
const MAX_PER_CALL = 20;

interface Item {
  key: string;
  result: "pushed" | "skipped" | "failed";
  sizeBytes?: number;
  reason?: string;
}

export async function POST() {
  try {
    const me = await requireUser();
    if (me.role !== "admin") throw new Forbidden("只有管理员能补推", { role: me.role });
    if (storageDriver() !== "tos") {
      throw new BadRequest("当前是本地存储模式（STORAGE_DRIVER 不是 tos），没有「桶」可补");
    }

    const audit = await auditStorage();
    const targets = audit.missing.filter((m) => m.recoverable).slice(0, MAX_PER_CALL);
    if (!targets.length) {
      return ok({ pushed: 0, skipped: 0, failed: 0, items: [] as Item[], remaining: 0, bytes: 0 });
    }

    const items: Item[] = [];
    let pushed = 0;
    let skipped = 0;
    let failed = 0;
    let bytes = 0;

    for (const t of targets) {
      // 闸 ②：只碰 outputs/ covers/，且不许跳出 STORAGE_ROOT
      if (!SCOPE.some((p) => t.key.startsWith(p)) || t.key.includes("..")) {
        items.push({ key: t.key, result: "skipped", reason: "不在 outputs/ 或 covers/ 前缀" });
        skipped += 1;
        continue;
      }
      let abs: string;
      try {
        abs = resolveStoragePath(t.key);
      } catch (err) {
        items.push({ key: t.key, result: "skipped", reason: err instanceof Error ? err.message : "路径非法" });
        skipped += 1;
        continue;
      }

      // 闸 ③：本机那一份要真在
      const stat = await fs.stat(abs).catch(() => null);
      if (!stat || stat.size <= 0) {
        items.push({ key: t.key, result: "skipped", reason: "本机文件不在了" });
        skipped += 1;
        continue;
      }

      // 闸 ④：桶里已有就跳过（幂等）
      if (await tosHead(t.key)) {
        items.push({ key: t.key, result: "skipped", reason: "桶里已经有了" });
        skipped += 1;
        continue;
      }

      try {
        const r = await tosPutFile(t.key, abs, {
          contentType: contentTypeOf(t.key),
          // 成片/封面 key 里带 uuid，内容不会变，可以长缓存
          cacheControl: "private, max-age=31536000, immutable",
        });
        // 推完立刻校验：HEAD 拿到的大小必须和本机一致，否则算失败（静默截断比报错难查）
        const head = await tosHead(t.key);
        if (!head || head.size !== r.sizeBytes) {
          items.push({
            key: t.key,
            result: "failed",
            sizeBytes: r.sizeBytes,
            reason: head ? `桶里大小对不上（本机 ${r.sizeBytes} / 桶 ${head.size}）` : "推完 HEAD 拿不到对象",
          });
          failed += 1;
          continue;
        }
        items.push({ key: t.key, result: "pushed", sizeBytes: r.sizeBytes });
        pushed += 1;
        bytes += r.sizeBytes;
        console.log(`[admin-storage] 补推 ${t.key}（${r.sizeBytes} B）`);
      } catch (err) {
        items.push({ key: t.key, result: "failed", reason: err instanceof Error ? err.message : "上传失败" });
        failed += 1;
      }
    }

    // 剩多少条要补：本次没处理完的（超过单次上限）也算进来
    const remaining = Math.max(0, audit.missingRecoverable - pushed);
    return ok({ pushed, skipped, failed, bytes, items, remaining });
  } catch (err) {
    return toErrorResponse(err);
  }
}
