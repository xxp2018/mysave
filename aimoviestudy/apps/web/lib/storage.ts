import { randomUUID } from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { Readable, Transform, type TransformCallback } from "node:stream";
import { pipeline } from "node:stream/promises";

/**
 * 本地对象存储替身。
 * 目录结构与以后换 S3/TOS 的 object key 一一对应：uploads/<userId>/<assetId>.<ext>
 */
export const STORAGE_ROOT = process.env.STORAGE_ROOT ?? "D:\\WORK\\doubaorj\\storage";

export const LIMITS = {
  /** 单个素材上限 300MB（需求文档 11.4） */
  maxAssetBytes: 300 * 1024 * 1024,
  /** 素材总时长放宽到 10 分钟，成片再校验 5 分钟 */
  maxTotalDurationSec: 600,
  /** 一次投稿最多片段数 */
  maxClips: 12,
} as const;

const MIME_EXT: Record<string, string> = {
  "video/mp4": "mp4",
  "video/quicktime": "mov",
  "video/webm": "webm",
  "video/x-matroska": "mkv",
  "application/octet-stream": "mp4",
};

export function extFromName(name: string, mime?: string | null): string {
  const fromName = path.extname(name).replace(/^\./, "").toLowerCase();
  if (fromName && /^[a-z0-9]{2,5}$/.test(fromName)) return fromName;
  if (mime && MIME_EXT[mime]) return MIME_EXT[mime];
  return "mp4";
}

export interface SavedUpload {
  assetId: string;
  storageKey: string;
  absolutePath: string;
  sizeBytes: number;
}

class ByteCounter extends Transform {
  private size = 0;
  constructor(private readonly max: number) {
    super();
  }
  _transform(chunk: Buffer, _enc: BufferEncoding, cb: TransformCallback): void {
    this.size += chunk.length;
    if (this.size > this.max) {
      cb(new Error(`素材超过 ${Math.round(this.max / 1024 / 1024)}MB 上限`));
      return;
    }
    cb(null, chunk);
  }
}

/** 把请求体流式落盘（300MB 不进内存），超限立刻中断并删掉半截文件 */
export async function saveUploadStream(
  stream: ReadableStream<Uint8Array>,
  opts: { userId: string; fileName: string; mime?: string | null },
): Promise<SavedUpload> {
  const assetId = randomUUID();
  const ext = extFromName(opts.fileName, opts.mime);
  const dir = path.join(STORAGE_ROOT, "uploads", opts.userId);
  await fsp.mkdir(dir, { recursive: true });

  const relativeKey = path.join("uploads", opts.userId, `${assetId}.${ext}`);
  const absolutePath = path.join(STORAGE_ROOT, relativeKey);

  try {
    await pipeline(
      Readable.fromWeb(stream as never),
      new ByteCounter(LIMITS.maxAssetBytes),
      fs.createWriteStream(absolutePath),
    );
  } catch (err) {
    await fsp.rm(absolutePath, { force: true });
    throw err;
  }

  const { size } = await fsp.stat(absolutePath);
  return {
    assetId,
    storageKey: relativeKey.split(path.sep).join("/"),
    absolutePath,
    sizeBytes: size,
  };
}

/** 校验 storageKey 不越界，防止路径穿越 */
export function resolveStoragePath(storageKey: string): string {
  const absolute = path.resolve(STORAGE_ROOT, storageKey);
  const root = path.resolve(STORAGE_ROOT);
  if (!absolute.startsWith(root + path.sep)) {
    throw new Error("非法存储路径");
  }
  return absolute;
}

/**
 * 删掉一个已落盘的素材文件（上传被额度拦下时要把已经写进去的文件收回来，不然白占磁盘）。
 * 删不掉不算错误：文件系统偶尔被占用，记在调用方日志里就行。
 */
export async function removeStorageFile(storageKey: string): Promise<void> {
  try {
    await fsp.rm(resolveStoragePath(storageKey), { force: true });
  } catch {
    // 忽略：调用方已经拒绝这次上传，文件残留由清理脚本处理
  }
}
