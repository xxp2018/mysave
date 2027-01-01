import { eq } from "drizzle-orm";
import { db } from "@repo/db";
import { videos } from "@repo/db/schema";
import { requireUser } from "@/lib/auth";
import { assertCanInteract } from "@/lib/dispose";
import { BadRequest, NotFound, ok, readJson, toErrorResponse } from "@/lib/http";
import { fetchMyMutes, muteVideo, unmuteVideo } from "@/lib/mutes";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * 「不感兴趣」（v79）
 *
 * POST   { videoId }            划掉一条（幂等，重复点仍回 ok）
 * GET                           我屏蔽过的
 * DELETE ?videoId= / ?all=1     恢复一条 / 全部恢复
 *
 * 匿名不发：屏蔽是「我的观感」，没有身份就没处存。
 */
export async function POST(req: Request) {
  try {
    const me = await requireUser();
    assertCanInteract(me);
    const body = await readJson<{ videoId?: string }>(req);
    const videoId = (body.videoId ?? "").trim();
    if (!videoId || videoId.length > 64) throw new BadRequest("作品 ID 不对");

    const rows = await db.select({ id: videos.id }).from(videos).where(eq(videos.id, videoId)).limit(1);
    if (!rows[0]) throw new NotFound("作品不存在");

    const added = await muteVideo(me.id, videoId);
    return ok({ muted: true, already: !added });
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function GET() {
  try {
    const me = await requireUser();
    const items = await fetchMyMutes(me.id);
    return ok({ items: items.map((i) => ({ ...i, createdAt: i.createdAt.toISOString() })) });
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function DELETE(req: Request) {
  try {
    const me = await requireUser();
    const url = new URL(req.url);
    const all = url.searchParams.get("all") === "1";
    const videoId = (url.searchParams.get("videoId") ?? "").trim();
    if (!all && !videoId) throw new BadRequest("要么给 videoId，要么 all=1");
    if (videoId.length > 64) throw new BadRequest("作品 ID 不对");
    const removed = await unmuteVideo(me.id, all ? undefined : videoId);
    return ok({ removed });
  } catch (err) {
    return toErrorResponse(err);
  }
}
