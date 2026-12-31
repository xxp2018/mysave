import fsp from "node:fs/promises";
import path from "node:path";
import { eq } from "drizzle-orm";
import { db } from "@repo/db";
import { users } from "@repo/db/schema";
import { EXT_MIME } from "@/lib/avatar-store";
import { findProfileCoverFile } from "@/lib/profile-cover-store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * 背景图公开读：URL 带 ?v=<时间戳>，可长缓存。
 * 只有 users.cover_url 指向本接口时才给文件，其余 404（别当图床用）。
 */
export async function GET(_req: Request, ctx: { params: Promise<{ userId: string }> }) {
  const { userId } = await ctx.params;

  const rows = await db.select({ coverUrl: users.coverUrl }).from(users).where(eq(users.id, userId)).limit(1);
  const coverUrl = rows[0]?.coverUrl;
  if (!coverUrl || !coverUrl.startsWith("/api/cover/")) {
    return new Response("not found", { status: 404 });
  }

  const file = await findProfileCoverFile(userId);
  if (!file) return new Response("not found", { status: 404 });

  let bytes: Buffer;
  try {
    bytes = await fsp.readFile(file);
  } catch {
    return new Response("not found", { status: 404 });
  }

  const ext = path.extname(file).replace(/^\./, "").toLowerCase();
  return new Response(new Uint8Array(bytes), {
    status: 200,
    headers: {
      "Content-Type": EXT_MIME[ext] ?? "image/jpeg",
      "Content-Length": String(bytes.byteLength),
      "Cache-Control": "public, max-age=31536000, immutable",
    },
  });
}
