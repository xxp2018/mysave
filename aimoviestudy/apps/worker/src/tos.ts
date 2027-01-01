import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import type { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { TOS } from "@volcengine/tos-sdk";

/**
 * worker 侧的 TOS 客户端：只做两件事——把远端素材拉回本地给 ffmpeg 用、把成片/切片推上去。
 * 配置和 web 共用同一组 TOS_* 环境变量。
 */

function cfg() {
  const bucket = process.env.TOS_BUCKET?.trim();
  const region = process.env.TOS_REGION?.trim();
  const endpoint = process.env.TOS_ENDPOINT?.trim();
  const accessKeyId = process.env.TOS_ACCESS_KEY_ID?.trim();
  const accessKeySecret = process.env.TOS_ACCESS_KEY_SECRET?.trim();
  if (!bucket || !region || !endpoint || !accessKeyId || !accessKeySecret) return null;
  return { bucket, region, endpoint, accessKeyId, accessKeySecret };
}

export function tosEnabled(): boolean {
  return process.env.STORAGE_DRIVER === "tos" && cfg() !== null;
}

let client: TOS | null = null;

function tos(): TOS {
  const c = cfg();
  if (!c) throw new Error("TOS 未配置：缺 TOS_BUCKET / TOS_REGION / TOS_ENDPOINT / AK / SK");
  if (!client) {
    client = new TOS({
      accessKeyId: c.accessKeyId,
      accessKeySecret: c.accessKeySecret,
      endpoint: c.endpoint,
      region: c.region,
      bucket: c.bucket,
      requestTimeout: 120_000,
    });
  }
  return client;
}

export async function tosHead(storageKey: string): Promise<{ size: number } | null> {
  try {
    const res = await tos().headObject({ bucket: cfg()!.bucket, key: storageKey });
    return { size: Number(res.data?.["content-length"] ?? 0) };
  } catch (err) {
    // TOS 的"对象不存在"有三种落法：code=NoSuchKey、statusCode=404、或者只给 ec=0017-00000003
    // （SDK 有时把 message 抹成空串，只留 ec，所以三种都得认，否则"桶里还没有"会被当成网络错误）
    const e = err as { code?: string; ec?: string; statusCode?: number; status?: number } | null;
    if (e?.code === "NoSuchKey" || e?.code === "NotFound" || e?.code === "404") return null;
    if (e?.ec === "0017-00000003" || e?.statusCode === 404 || e?.status === 404) return null;
    throw err;
  }
}

export async function tosDownload(storageKey: string, destPath: string): Promise<number> {
  await fsp.mkdir(path.dirname(destPath), { recursive: true });
  const res = await tos().getObjectV2({ bucket: cfg()!.bucket, key: storageKey, dataType: "stream" });
  // SDK v2 回来的是 { content, etag, lastModified } 这样的信封，真正的流在 content 上
  const payload = res.data as unknown as { content?: NodeJS.ReadableStream };
  const stream = payload?.content ?? (res.data as unknown as NodeJS.ReadableStream);
  // 先写 .part 再改名：中途失败不会留下一个"看起来存在但其实是半截"的文件
  const part = `${destPath}.part`;
  try {
    await pipeline(stream as unknown as Readable, fs.createWriteStream(part));
    await fsp.rename(part, destPath);
  } catch (err) {
    await fsp.rm(part, { force: true }).catch(() => {});
    throw err;
  }
  return (await fsp.stat(destPath)).size;
}

export async function tosPutFile(
  storageKey: string,
  absolutePath: string,
  contentType = "application/octet-stream",
): Promise<number> {
  const stat = await fsp.stat(absolutePath);
  await tos().putObject({
    bucket: cfg()!.bucket,
    key: storageKey,
    body: fs.createReadStream(absolutePath),
    contentLength: stat.size,
    contentType,
    cacheControl: "public, max-age=31536000, immutable",
  });
  return stat.size;
}

export async function tosDelete(storageKey: string): Promise<void> {
  try {
    await tos().deleteObject({ bucket: cfg()!.bucket, key: storageKey });
  } catch (err) {
    console.warn(`[tos] 删除失败 ${storageKey}`, err instanceof Error ? err.message : err);
  }
}

/**
 * 列前缀下的对象（键 + 大小），按 1000 一批翻完。
 *
 * v84 存储对账要用它把桶里的东西摊开跟库里比；注意 marker 不能传 undefined
 * （签名与实参对不上会 SignatureDoesNotMatch），只能按需拼进入参。
 */
export async function tosListObjects(
  prefix: string,
  max = 20_000,
): Promise<{ key: string; size: number }[]> {
  const out: { key: string; size: number }[] = [];
  let marker: string | undefined;
  for (let guard = 0; guard < 40 && out.length < max; guard++) {
    const input = marker
      ? { bucket: cfg()!.bucket, prefix, maxKeys: 1000, marker }
      : { bucket: cfg()!.bucket, prefix, maxKeys: 1000 };
    const res = await tos().listObjects(input);
    const data = (res.data ?? {}) as {
      Contents?: Array<{ Key?: string; Size?: string | number }>;
      IsTruncated?: boolean;
      NextMarker?: string;
    };
    for (const o of data.Contents ?? []) {
      if (o.Key) out.push({ key: o.Key, size: Number(o.Size ?? 0) });
    }
    if (!data.IsTruncated) break;
    marker = data.NextMarker ?? undefined;
    if (!marker) break;
  }
  return out;
}
