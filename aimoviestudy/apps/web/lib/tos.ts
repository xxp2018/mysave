import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { TOS } from "@volcengine/tos-sdk";

/**
 * 火山引擎对象存储（TOS）客户端与最小封装。
 *
 * 设计原则：本地磁盘仍是"工作区"（ffprobe / ffmpeg 都要读盘，300MB 走内存会炸），
 * TOS 是"系统记录"。所以上传先落临时盘 → 校验 → 推 TOS → 删临时盘；
 * 读取时先看本地有没有，没有就 302 到预签名 URL。
 *
 * 没配 TOS_* 环境变量时整套逻辑自动退化成纯本地，行为和以前一致。
 */

export interface TosConfig {
  bucket: string;
  region: string;
  endpoint: string;
  accessKeyId: string;
  accessKeySecret: string;
  publicBase: string | null;
}

function cfg(): TosConfig | null {
  const bucket = process.env.TOS_BUCKET?.trim();
  const region = process.env.TOS_REGION?.trim();
  const endpoint = process.env.TOS_ENDPOINT?.trim();
  const accessKeyId = process.env.TOS_ACCESS_KEY_ID?.trim();
  const accessKeySecret = process.env.TOS_ACCESS_KEY_SECRET?.trim();
  if (!bucket || !region || !endpoint || !accessKeyId || !accessKeySecret) return null;
  return {
    bucket,
    region,
    endpoint,
    accessKeyId,
    accessKeySecret,
    publicBase: process.env.TOS_PUBLIC_BASE?.trim() || null,
  };
}

export function tosEnabled(): boolean {
  if (process.env.STORAGE_DRIVER !== "tos") return false;
  return cfg() !== null;
}

/** 给前端看的开关：只有"直传"才需要浏览器知道，真正的凭证永远不下发 */
export function tosDirectUploadEnabled(): boolean {
  return tosEnabled() && process.env.TOS_DIRECT_UPLOAD !== "0";
}

let cached: TOS | null = null;
let cachedFor: string | null = null;

export function tosClient(): TOS {
  const c = cfg();
  if (!c) throw new Error("TOS 未配置：缺 TOS_BUCKET / TOS_REGION / TOS_ENDPOINT / AK / SK");
  const stamp = `${c.bucket}|${c.endpoint}|${c.accessKeyId}`;
  if (cached && cachedFor === stamp) return cached;
  cached = new TOS({
    accessKeyId: c.accessKeyId,
    accessKeySecret: c.accessKeySecret,
    endpoint: c.endpoint,
    region: c.region,
    bucket: c.bucket,
    requestTimeout: 60_000,
  });
  cachedFor = stamp;
  return cached;
}

export function tosBucket(): string {
  const c = cfg();
  if (!c) throw new Error("TOS 未配置");
  return c.bucket;
}

/** 私有桶的临时下载链接；有效期最短给 60 秒，够 <video> 边下边播 */
export function tosSignedGetUrl(storageKey: string, expiresSec = 600): string {
  const client = tosClient();
  return client.getPreSignedUrl({
    bucket: tosBucket(),
    key: storageKey,
    method: "GET",
    expires: Math.max(60, expiresSec),
  });
}

/** 浏览器直传用的预签名 PUT；有效期短，绑定 content-type 由前端自己带 */
export function tosSignedPutUrl(storageKey: string, expiresSec = 900): string {
  const client = tosClient();
  return client.getPreSignedUrl({
    bucket: tosBucket(),
    key: storageKey,
    method: "PUT",
    expires: Math.max(60, expiresSec),
  });
}

/** 公共读域名直接拼（本项目桶是私有的，正常走预签名） */
export function tosPublicUrl(storageKey: string): string | null {
  const c = cfg();
  if (!c?.publicBase) return null;
  return `${c.publicBase.replace(/\/$/, "")}/${storageKey.replace(/^\//, "")}`;
}

export async function tosHead(storageKey: string): Promise<{ size: number; contentType: string | null } | null> {
  try {
    const res = await tosClient().headObject({ bucket: tosBucket(), key: storageKey });
    const data = res.data ?? {};
    const size = Number(data["content-length"] ?? 0);
    const contentType = (data["content-type"] as string | undefined) ?? null;
    return { size, contentType };
  } catch (err) {
    // 同 worker 侧：TOS 判断"对象不存在"可能只给 ec=0017-00000003，code 为空、message 为空串
    const e = err as { code?: string; ec?: string; statusCode?: number; status?: number } | null;
    if (e?.code === "NoSuchKey" || e?.code === "NotFound" || e?.code === "404") return null;
    if (e?.ec === "0017-00000003" || e?.statusCode === 404 || e?.status === 404) return null;
    throw err;
  }
}

export async function tosExists(storageKey: string): Promise<boolean> {
  return (await tosHead(storageKey)) !== null;
}

/** 把本地文件推到 TOS；大文件用流式 + 显式 contentLength，不进内存 */
export async function tosPutFile(
  storageKey: string,
  absolutePath: string,
  opts: { contentType?: string | null; cacheControl?: string } = {},
): Promise<{ sizeBytes: number }> {
  const stat = await fsp.stat(absolutePath);
  await tosClient().putObject({
    bucket: tosBucket(),
    key: storageKey,
    body: fs.createReadStream(absolutePath),
    contentLength: stat.size,
    contentType: opts.contentType ?? "application/octet-stream",
    cacheControl: opts.cacheControl,
  });
  return { sizeBytes: stat.size };
}

/** 拉回本地（worker 要跑 ffmpeg、导出打包要用） */
export async function tosDownload(storageKey: string, destPath: string): Promise<number> {
  await fsp.mkdir(path.dirname(destPath), { recursive: true });
  const res = await tosClient().getObjectV2({
    bucket: tosBucket(),
    key: storageKey,
    dataType: "stream",
  });
  // SDK v2 回来的是 { content, etag, lastModified } 信封，真正的流在 content 上
  const payload = res.data as unknown as { content?: NodeJS.ReadableStream };
  const stream = payload?.content ?? (res.data as unknown as NodeJS.ReadableStream);
  const { pipeline } = await import("node:stream/promises");
  // 先写 .part 再改名，失败不留半截文件
  const part = `${destPath}.part`;
  try {
    await pipeline(stream as unknown as import("node:stream").Readable, fs.createWriteStream(part));
    await fsp.rename(part, destPath);
  } catch (err) {
    await fsp.rm(part, { force: true }).catch(() => {});
    throw err;
  }
  const stat = await fsp.stat(destPath);
  return stat.size;
}

export async function tosDelete(storageKey: string): Promise<void> {
  try {
    await tosClient().deleteObject({ bucket: tosBucket(), key: storageKey });
  } catch (err) {
    // 删不掉不阻断业务：对象残留由运维清理
    console.warn(`[tos] 删除失败 ${storageKey}`, err instanceof Error ? err.message : err);
  }
}

/** 桶用量（成本看板要的存储口径）：按 prefix 累加 size */
export async function tosUsage(prefix = ""): Promise<{ bytes: number; objects: number }> {
  let bytes = 0;
  let objects = 0;
  let marker: string | undefined;
  for (let guard = 0; guard < 200; guard++) {
    // 注意：marker 传 undefined 会让 SDK 签名和实参对不上（SignatureDoesNotMatch），必须按需拼 key
    const input = marker
      ? { bucket: tosBucket(), prefix, maxKeys: 1000, marker }
      : { bucket: tosBucket(), prefix, maxKeys: 1000 };
    const res = await tosClient().listObjects(input);
    const data = res.data ?? { Contents: [] as Array<{ Size?: string | number }> };
    for (const o of data.Contents ?? []) {
      bytes += Number(o.Size ?? 0);
      objects += 1;
    }
    if (!data.IsTruncated) break;
    marker = data.NextMarker ?? undefined;
    if (!marker) break;
  }
  return { bytes, objects };
}

/**
 * 列前缀下的对象（键 + 大小）。v84 存储对账用：把桶里摊开跟库里逐个比。
 * 上限 max 条，超了截断（对账会标 partial，不装作全对）。
 */
export async function tosListKeys(
  prefix: string,
  max = 20_000,
): Promise<{ keys: { key: string; size: number }[]; truncated: boolean }> {
  const keys: { key: string; size: number }[] = [];
  let marker: string | undefined;
  for (let guard = 0; guard < 40; guard++) {
    const input = marker
      ? { bucket: tosBucket(), prefix, maxKeys: 1000, marker }
      : { bucket: tosBucket(), prefix, maxKeys: 1000 };
    const res = await tosClient().listObjects(input);
    const data = res.data ?? { Contents: [] };
    for (const o of data.Contents ?? []) {
      if (o.Key) keys.push({ key: String(o.Key), size: Number(o.Size ?? 0) });
    }
    if (!data.IsTruncated) return { keys, truncated: false };
    marker = data.NextMarker ?? undefined;
    if (!marker || keys.length >= max) break;
  }
  return { keys: keys.slice(0, max), truncated: true };
}
