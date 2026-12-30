import fsp from "node:fs/promises";
import path from "node:path";
import { eq } from "drizzle-orm";
import { db } from "@repo/db";
import { users } from "@repo/db/schema";
import { EXT_MIME, findAvatarFile } from "@/lib/avatar-store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * 头像公开读：URL 里带 ?v=<时间戳>，所以可以长缓存。
 * 只有 users.avatar_url 指向上传头像时才给文件，其余一律 404（别拿它当图床）。
 */
export async function GET(_req: Request, ctx: { params: Promise<{ userId: string }> }) {
  const { userId } = await ctx.params;

  const rows = await db.select({ avatarUrl: users.avatarUrl }).from(users).where(eq(users.id, userId)).limit(1);
  const avatarUrl = rows[0]?.avatarUrl;
  if (!avatarUrl || !avatarUrl.startsWith("/api/avatar/")) {
    return new Response("not found", { status: 404 });
  }

  const file = await findAvatarFile(userId);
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
