import fsp from "node:fs/promises";
import path from "node:path";
import { STORAGE_ROOT } from "../storage";
import { tosEnabled, tosHead, tosPutFile } from "../tos";

/**
 * 出片归档（v83）：成片 mp4 / 封面 jpg / ABR 三档切片从「本机磁盘」搬进对象存储（TOS）。
 *
 * 口径：
 * - 本机盘只是工作区（ffmpeg 必须读盘），TOS 才是系统记录。出片成功后先把这三批对象推上去，
 *   推成功了才允许删本地——推失败就原地留着，行为退回 v82，页面照样能播。
 * - 关掉：TOS_OUTPUTS=0（只想本地调试）、或压根没配 STORAGE_DRIVER=tos。
 * - 留一份本地：ARCHIVE_KEEP_LOCAL=1（回滚更省事，代价是磁盘不清）。
 * - 幂等：同一个 key 已经有对象就跳过（存量搬迁脚本靠这个能反复跑）。
 */

export function archiveEnabled(): boolean {
  return tosEnabled() && process.env.TOS_OUTPUTS !== "0";
}

/** 出片后是否保留本地副本（默认不保留，挪走才叫"搬到 TOS"） */
export function keepLocalCopies(): boolean {
  return process.env.ARCHIVE_KEEP_LOCAL === "1";
}

const CONTENT_TYPE: Record<string, string> = {
  ".mp4": "video/mp4",
  ".m4s": "video/iso.segment",
  ".ts": "video/mp2t",
  ".m3u8": "application/vnd.apple.mpegurl",
  ".vtt": "text/vtt",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".webp": "image/webp",
};

export function contentTypeOf(absolute: string): string {
  return CONTENT_TYPE[path.extname(absolute).toLowerCase()] ?? "application/octet-stream";
}

/** 绝对路径 → 对象 key：和本地目录结构一一对应，页面侧不用做任何映射 */
export function relKeyOf(absolute: string): string {
  return path.relative(STORAGE_ROOT, absolute).split(path.sep).join("/");
}

/** ABR 目录里所有该进桶的文件：master.m3u8 + 各档 index.m3u8 + 所有切片 */
export async function listHlsFiles(hlsDir: string): Promise<string[]> {
  const out: string[] = [];
  const walk = async (dir: string): Promise<void> => {
    const entries = await fsp.readdir(dir, { withFileTypes: true }).catch(() => null);
    if (!entries) return;
    for (const e of entries) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) await walk(full);
      else if (e.isFile() && /\.(m3u8|ts|m4s|mp4|vtt)$/i.test(e.name)) out.push(full);
    }
  };
  await walk(hlsDir);
  return out.sort();
}

/** 错误信息尽力捞全：TOS SDK 有时只给 code / statusCode，message 是空串 */
function describeError(err: unknown): string {
  const e = err as { message?: string; code?: string; statusCode?: number; errorCode?: string } | null;
  const bits = [e?.message, e?.code ? `code=${e.code}` : null, e?.errorCode ? `errorCode=${e.errorCode}` : null, e?.statusCode ? `status=${e.statusCode}` : null]
    .filter(Boolean);
  return bits.length ? bits.join(" ") : JSON.stringify(err);
}

export interface PushResult {
  /** 本次真传上去的对象 key */
  keys: string[];
  /** 桶里已经有、直接跳过的 key */
  skipped: string[];
  /** 失败的对象与原因（有失败就别删本地） */
  failed: Array<{ key: string; error: string }>;
  bytes: number;
}

/**
 * 批量推文件。并发压到 3：TOS 小文件多（一条片的切片能到 30+ 个），
 * 全串行太慢、全并发又容易被限流。
 */
export async function pushFiles(
  absPaths: string[],
  opts: { skipExisting?: boolean; concurrency?: number } = {},
): Promise<PushResult> {
  const files = [...new Set(absPaths)];
  const skipExisting = opts.skipExisting !== false;
  const concurrency = Math.max(1, Math.min(6, opts.concurrency ?? 3));

  const result: PushResult = { keys: [], skipped: [], failed: [], bytes: 0 };
  let cursor = 0;

  const worker = async (): Promise<void> => {
    for (;;) {
      const index = cursor;
      cursor += 1;
      const file = files[index];
      if (!file) return;

      const key = relKeyOf(file);
      try {
        if (skipExisting && (await tosHead(key))) {
          result.skipped.push(key);
          continue;
        }
        const size = await tosPutFile(key, file, contentTypeOf(file));
        result.keys.push(key);
        result.bytes += size;
      } catch (err) {
        result.failed.push({ key, error: describeError(err) });
      }
    }
  };

  await Promise.all(Array.from({ length: Math.min(concurrency, files.length) }, worker));
  return result;
}

/** 删本地（传成功之后才调）：文件删掉，目录留着也会被清空 */
export async function removeLocalArtifacts(
  files: string[],
  dirs: string[] = [],
): Promise<{ removed: number; bytes: number }> {
  let removed = 0;
  let bytes = 0;
  for (const file of files) {
    try {
      const st = await fsp.stat(file);
      bytes += st.size;
      await fsp.rm(file, { force: true });
      removed += 1;
    } catch {
      // 已经不在了（或被占用）：不阻断交付，磁盘残留交给清理脚本
    }
  }
  for (const dir of dirs) {
    await fsp.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
  return { removed, bytes };
}
