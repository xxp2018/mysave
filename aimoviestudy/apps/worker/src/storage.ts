import fs from "node:fs";
import path from "node:path";
import { tosDownload, tosEnabled, tosHead } from "./tos";

export const STORAGE_ROOT = process.env.STORAGE_ROOT ?? "D:\\WORK\\doubaorj\\storage";

export function resolveStoragePath(storageKey: string): string {
  const absolute = path.resolve(STORAGE_ROOT, storageKey);
  const root = path.resolve(STORAGE_ROOT);
  if (!absolute.startsWith(root + path.sep)) throw new Error(`非法存储路径: ${storageKey}`);
  return absolute;
}

/**
 * 拿到一个"本地一定能读"的路径：本地有就用本地的，没有就从 TOS 拉回来。
 * 拉回来的位置就是 storageKey 对应的原路径，所以下游 relKey/封面逻辑一行都不用改。
 */
export async function materialize(storageKey: string): Promise<string> {
  const absolute = resolveStoragePath(storageKey);
  // 0 字节多半是上次下载中断留下的半截文件，当成没有重新拉
  try {
    const st = fs.statSync(absolute);
    if (st.size > 0) return absolute;
  } catch {
    /* 不存在就走下面拉取 */
  }
  if (!tosEnabled()) throw new Error(`文件不存在: ${storageKey}`);
  if (!(await tosHead(storageKey))) throw new Error(`对象不存在: ${storageKey}`);
  const size = await tosDownload(storageKey, absolute);
  console.log(`[tos] 已把 ${storageKey} 拉回本地（${size}B）`);
  return absolute;
}

export function storageKeyOfOutput(videoId: string): string {
  return `outputs/${videoId}.mp4`;
}

/** ABR 输出的目录：outputs/<videoId>/hls/（master.m3u8 + v0..v2） */
export function storageKeyOfHls(videoId: string): string {
  return `outputs/${videoId}/hls`;
}
