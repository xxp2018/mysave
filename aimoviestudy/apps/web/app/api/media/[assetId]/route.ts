import fs from "node:fs";
import fsp from "node:fs/promises";
import { Readable } from "node:stream";
import { and, eq, or } from "drizzle-orm";
import { db } from "@repo/db";
import { videoAssets, videos } from "@repo/db/schema";
import { getCurrentUser } from "@/lib/auth";
import { storageDriver, resolveStoragePath } from "@/lib/storage";
import { tosHead, tosSignedGetUrl } from "@/lib/tos";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * 素材/成片读取，支持 Range（拖动进度条必需）。
 * 权限：自己的素材随时可读；别人只能读已发布成片的输出文件。
 */
export async function GET(req: Request, ctx: { params: Promise<{ assetId: string }> }) {
  const { assetId } = await ctx.params;

  const rows = await db.select().from(videoAssets).where(eq(videoAssets.id, assetId)).limit(1);
  const asset = rows[0];
  if (!asset) return new Response("not found", { status: 404 });

  const me = await getCurrentUser();
  let allowed = me?.id === asset.ownerId;

  if (!allowed) {
    // 成片本体和封面都属于"已发布公开作品"，允许匿名访问
    const published = await db
      .select({ id: videos.id })
      .from(videos)
      .where(
        and(
          or(eq(videos.outputAssetId, assetId), eq(videos.coverAssetId, assetId)),
          eq(videos.status, "published"),
          eq(videos.visibility, "public"),
        ),
      )
      .limit(1);
    allowed = published.length > 0;
  }

  if (!allowed) return new Response("forbidden", { status: 403 });

  let filePath: string;
  try {
    filePath = resolveStoragePath(asset.storageKey);
  } catch {
    return new Response("bad storage key", { status: 500 });
  }

  let stat;
  try {
    stat = await fsp.stat(filePath);
  } catch {
    // 本地没有：素材在对象存储上，302 到预签名 URL（Range 由 TOS 自己处理）
    if (storageDriver() === "tos") {
      const head = await tosHead(asset.storageKey).catch(() => null);
      if (head) {
        return new Response(null, {
          status: 302,
          headers: {
            Location: tosSignedGetUrl(asset.storageKey, 1800),
            "Cache-Control": "private, max-age=300",
            "Content-Length": "0",
          },
        });
      }
    }
    return new Response("file missing", { status: 404 });
  }

  const total = stat.size;
  const range = req.headers.get("range");

  const baseHeaders: Record<string, string> = {
    "Content-Type": asset.mime ?? "video/mp4",
    "Accept-Ranges": "bytes",
    "Cache-Control": "private, max-age=300",
  };

  if (!range) {
    const stream = fs.createReadStream(filePath);
    return new Response(Readable.toWeb(stream) as ReadableStream, {
      status: 200,
      headers: { ...baseHeaders, "Content-Length": String(total) },
    });
  }

  // Range: bytes=start-end
  const match = /^bytes=(\d*)-(\d*)$/.exec(range.trim());
  if (!match) return new Response("bad range", { status: 416 });

  const startRaw = match[1];
  const endRaw = match[2];
  let start = startRaw ? Number(startRaw) : 0;
  let end = endRaw ? Number(endRaw) : total - 1;
  if (!startRaw && endRaw) {
    // bytes=-N 表示末尾 N 字节
    start = Math.max(0, total - Number(endRaw));
    end = total - 1;
  }
  if (start >= total || start > end) {
    return new Response("range not satisfiable", {
      status: 416,
      headers: { "Content-Range": `bytes */${total}` },
    });
  }

  end = Math.min(end, total - 1);
  const chunk = end - start + 1;
  const stream = fs.createReadStream(filePath, { start, end });

  return new Response(Readable.toWeb(stream) as ReadableStream, {
    status: 206,
    headers: {
      ...baseHeaders,
      "Content-Range": `bytes ${start}-${end}/${total}`,
      "Content-Length": String(chunk),
    },
  });
}
