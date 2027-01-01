import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";
import { and, eq } from "drizzle-orm";
import { db } from "@repo/db";
import { videos } from "@repo/db/schema";
import { getCurrentUser } from "@/lib/auth";
import { resolveStoragePath, storageDriver } from "@/lib/storage";
import { tosExists, tosSignedGetUrl } from "@/lib/tos";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MIME: Record<string, string> = {
  ".m3u8": "application/vnd.apple.mpegurl",
  ".ts": "video/mp2t",
  ".m4s": "video/iso.segment",
  ".mp4": "video/mp4",
};

/**
 * ABR 片源：/api/hls/<videoId>/master.m3u8 与各档切片。
 * 权限跟播放页一致——没公开的片只有作者自己能取。
 * 走文件流 + Range，切档时的 seek 不会整段重下。
 */
export async function GET(req: Request, ctx: { params: Promise<{ id: string; seg: string[] }> }) {
  const { id, seg } = await ctx.params;
  const rel = seg.join("/");
  if (!rel || rel.includes("..")) return new Response("bad path", { status: 400 });

  const rows = await db
    .select({ visibility: videos.visibility, status: videos.status, authorId: videos.authorId, hls: videos.hlsManifest })
    .from(videos)
    .where(eq(videos.id, id))
    .limit(1);
  const v = rows[0];
  if (!v || !v.hls) return new Response("not found", { status: 404 });

  const me = await getCurrentUser();
  const isOwner = me?.id === v.authorId;
  if (!isOwner && (v.status !== "published" || v.visibility !== "public")) {
    return new Response("forbidden", { status: 403 });
  }

  // v.hls 形如 outputs/<videoId>/hls/master.m3u8，同一目录下的相对文件都在这个根里
  const rootKey = v.hls.split("/").slice(0, -1).join("/");
  let filePath: string;
  try {
    filePath = resolveStoragePath(`${rootKey}/${rel}`);
  } catch {
    return new Response("bad path", { status: 400 });
  }

  let stat;
  try {
    stat = await fsp.stat(filePath);
  } catch {
    // v83：出片后切片已经搬进 TOS，本地没有就 302 到预签名 URL（hls.js 自己会跟 302）
    if (storageDriver() === "tos") {
      const key = `${rootKey}/${rel}`;
      const head = await tosExists(key).catch(() => false);
      if (head) {
        return new Response(null, {
          status: 302,
          headers: {
            Location: tosSignedGetUrl(key, 1800),
            "Cache-Control": "private, max-age=60",
            "Content-Length": "0",
          },
        });
      }
    }
    return new Response("file missing", { status: 404 });
  }

  const mime = MIME[path.extname(filePath).toLowerCase()] ?? "application/octet-stream";
  const baseHeaders: Record<string, string> = {
    "Content-Type": mime,
    "Accept-Ranges": "bytes",
    // 片子内容不会变，但别让 CDN 之外的中间层缓存太久（本地开发没有 CDN）
    "Cache-Control": "private, max-age=60",
  };

  const range = req.headers.get("range");
  const total = stat.size;

  if (!range) {
    return new Response(Readable.toWeb(fs.createReadStream(filePath)) as ReadableStream, {
      status: 200,
      headers: { ...baseHeaders, "Content-Length": String(total) },
    });
  }

  const match = /^bytes=(\d*)-(\d*)$/.exec(range.trim());
  if (!match) return new Response("bad range", { status: 416 });
  const startRaw = match[1];
  const endRaw = match[2];
  let start = startRaw ? Number(startRaw) : 0;
  let end = endRaw ? Number(endRaw) : total - 1;
  if (!startRaw && endRaw) {
    start = Math.max(0, total - Number(endRaw));
    end = total - 1;
  }
  if (start >= total || start > end) {
    return new Response("range not satisfiable", { status: 416, headers: { "Content-Range": `bytes */${total}` } });
  }
  end = Math.min(end, total - 1);

  return new Response(Readable.toWeb(fs.createReadStream(filePath, { start, end })) as ReadableStream, {
    status: 206,
    headers: {
      ...baseHeaders,
      "Content-Range": `bytes ${start}-${end}/${total}`,
      "Content-Length": String(end - start + 1),
    },
  });
}
