import fsp from "node:fs/promises";
import path from "node:path";
import { STORAGE_ROOT } from "@/lib/storage";

/** 头像单独放一个目录：storage/avatars/<userId>.<ext> */
export const AVATAR_DIR = path.join(STORAGE_ROOT, "avatars");

export const AVATAR_MAX_BYTES = 1024 * 1024;

const MIME_EXT: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
};

export function extFromImageMime(mime: string): string | null {
  return MIME_EXT[mime] ?? null;
}

export const EXT_MIME: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
};

/** 找某个用户已有的头像文件（同一用户只留一张，换图先删旧的） */
export async function findAvatarFile(userId: string): Promise<string | null> {
  let names: string[];
  try {
    names = await fsp.readdir(AVATAR_DIR);
  } catch {
    return null;
  }
  const hit = names.find((n) => n.startsWith(`${userId}.`));
  return hit ? path.join(AVATAR_DIR, hit) : null;
}

/** 落盘新头像：清掉旧格式文件，写 <userId>.<ext> */
export async function writeAvatarFile(userId: string, ext: string, bytes: Uint8Array): Promise<void> {
  await fsp.mkdir(AVATAR_DIR, { recursive: true });
  const previous = await findAvatarFile(userId);
  if (previous) await fsp.rm(previous, { force: true });
  await fsp.writeFile(path.join(AVATAR_DIR, `${userId}.${ext}`), bytes);
}

export async function removeAvatarFile(userId: string): Promise<void> {
  const previous = await findAvatarFile(userId);
  if (previous) await fsp.rm(previous, { force: true });
}
