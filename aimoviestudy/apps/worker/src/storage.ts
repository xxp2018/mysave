import path from "node:path";

export const STORAGE_ROOT = process.env.STORAGE_ROOT ?? "D:\\WORK\\doubaorj\\storage";

export function resolveStoragePath(storageKey: string): string {
  const absolute = path.resolve(STORAGE_ROOT, storageKey);
  const root = path.resolve(STORAGE_ROOT);
  if (!absolute.startsWith(root + path.sep)) throw new Error(`非法存储路径: ${storageKey}`);
  return absolute;
}

export function storageKeyOfOutput(videoId: string): string {
  return `outputs/${videoId}.mp4`;
}

/** ABR 输出的目录：outputs/<videoId>/hls/（master.m3u8 + v0..v2） */
export function storageKeyOfHls(videoId: string): string {
  return `outputs/${videoId}/hls`;
}
