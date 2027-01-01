import { eq } from "drizzle-orm";
import { db } from "@repo/db";
import { videos } from "@repo/db/schema";
import { requireUser } from "@/lib/auth";
import { assertCanInteract } from "@/lib/dispose";
import { BadRequest, NotFound, ok, readJson, toErrorResponse } from "@/lib/http";
import { fetchMyWatches, recordWatch, removeWatch } from "@/lib/watches";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * 观看历史（v78）
 *
 * POST   { videoId }           记一次观看（同一条累加次数、时间顶到最新）
 * GET    ?limit=               我的历史（按最近看的时间倒序）
 * DELETE ?videoId= / ?all=1    移出一条 / 清空
 *
 * 匿名不发：不记匿名浏览。历史是给人回头找片用的，匿名的「看过」存下来只会变成隐私负担。
 */
export async function POST(req: Request) {
  try {
    const me = await requireUser();
    assertCanInteract(me);
    const body = await readJson<{ videoId?: string }>(req);
    const videoId = (body.videoId ?? "").trim();
    if (!videoId || videoId.length > 64) throw new BadRequest("作品 ID 不对");

    const rows = await db
      .select({ id: videos.id, status: videos.status, visibility: videos.visibility })
      .from(videos)
      .where(eq(videos.id, videoId))
      .limit(1);
    const v = rows[0];
    if (!v) throw new NotFound("作品不存在");
    // 只看得到的东西才值得进历史：下架/私密的片子记下来，用户回头点开是 404，等于给他留了个坏链接
    if (v.status !== "published" || v.visibility !== "public") return ok({ skipped: true });

    const saved = await recordWatch(me.id, videoId);
    return ok({ saved: true, watchCount: saved?.watchCount ?? 1 });
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function GET() {
  try {
    const me = await requireUser();
    const items = await fetchMyWatches(me.id);
    return ok({
      items: items.map((i) => ({ ...i, watchedAt: i.watchedAt.toISOString() })),
    });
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
    const removed = await removeWatch(me.id, all ? undefined : videoId);
    return ok({ removed });
  } catch (err) {
    return toErrorResponse(err);
  }
}
