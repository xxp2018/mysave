import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { STORAGE_ROOT } from "@/lib/storage";

const run = promisify(execFile);

/** ffmpeg 在本地栈里，没配就用默认路径（和 worker 一个约定） */
const FFMPEG_BIN = process.env.FFMPEG_BIN ?? "D:\\WORK\\doubaorj\\ffmpeg\\bin\\ffmpeg.exe";

/**
 * 个人主页背景图：storage/profile-covers/<userId>.<ext>
 * 和头像一个套路（一人一张、换图先删旧的），但尺寸上限放宽到 3MB，
 * 因为背景图是横向大图，1MB 压出来会糊。
 */
export const PROFILE_COVER_DIR = path.join(STORAGE_ROOT, "profile-covers");

export const PROFILE_COVER_MAX_BYTES = 3 * 1024 * 1024;

export async function findProfileCoverFile(userId: string): Promise<string | null> {
  let names: string[];
  try {
    names = await fsp.readdir(PROFILE_COVER_DIR);
  } catch {
    return null;
  }
  const hit = names.find((n) => n.startsWith(`${userId}.`));
  return hit ? path.join(PROFILE_COVER_DIR, hit) : null;
}

export async function writeProfileCoverFile(userId: string, ext: string, bytes: Uint8Array): Promise<void> {
  await fsp.mkdir(PROFILE_COVER_DIR, { recursive: true });
  const previous = await findProfileCoverFile(userId);
  if (previous) await fsp.rm(previous, { force: true });
  await fsp.writeFile(path.join(PROFILE_COVER_DIR, `${userId}.${ext}`), bytes);
}

export async function removeProfileCoverFile(userId: string): Promise<void> {
  const previous = await findProfileCoverFile(userId);
  if (previous) await fsp.rm(previous, { force: true });
}

/**
 * 背景图入库前先归一：长边压到 1600px、转 WebP。
 * 需求文档 F-3.11 的原话是「自动压缩到长边 1600px、WebP，单文件 ≤ 3MB」。
 * 失败（没装 ffmpeg / 图坏了）就退回原图，不因为压不了图把用户挡在门外。
 */
export async function normalizeToWebp(bytes: Uint8Array): Promise<{ bytes: Uint8Array; ext: "webp" } | null> {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), "cover-"));
  const input = path.join(dir, "in.bin");
  const output = path.join(dir, "out.webp");
  try {
    await fsp.writeFile(input, bytes);
    await run(
      FFMPEG_BIN,
      [
        "-y",
        "-hide_banner",
        "-loglevel",
        "error",
        "-i",
        input,
        "-vf",
        "scale='min(1600,iw)':'min(1600,ih)':force_original_aspect_ratio=decrease",
        "-c:v",
        "libwebp",
        "-quality",
        "82",
        output,
      ],
      { timeout: 60_000, windowsHide: true },
    );
    const out = await fsp.readFile(output);
    return out.length > 0 ? { bytes: new Uint8Array(out), ext: "webp" } : null;
  } catch {
    return null;
  } finally {
    await fsp.rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}
