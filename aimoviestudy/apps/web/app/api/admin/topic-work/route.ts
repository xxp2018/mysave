import { eq } from "drizzle-orm";
import { db } from "@repo/db";
import { auditLogs, videos } from "@repo/db/schema";
import { requireUser } from "@/lib/auth";
import { BadRequest, fail, ok, readJson, toErrorResponse } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * 作品与专题的挂靠关系（v68）。
 *
 * 看板下钻里看到「这条不错但不属于这一期」时，原来的两个动作都不合适：
 * 下架会把作品从全站拿掉，恢复又什么都没做。所以单独开一个「移出这一期」：
 * 只把 videos.topic_id 置空，作品本身仍是公开的，作者主页、精选、刷片流都不受影响。
 *
 * 只做解绑，不做改挂别的专题——那属于「换期」，要选目标期、还要看截止与规则，
 * 是另一件事；先把最常用的「移出去」做扎实，动作可审计、可复盘（detail 里留原专题）。
 */

interface Body {
  videoId?: string;
  action?: "detach";
  note?: string;
}

export async function POST(req: Request) {
  try {
    const me = await requireUser();
    if (me.role !== "admin" && me.role !== "moderator") return fail("只有管理员能动专题挂靠", 403);
    const body = await readJson<Body>(req);
    const videoId = body.videoId?.trim() ?? "";
    if (!videoId) throw new BadRequest("缺少作品 id");
    if (body.action !== "detach") throw new BadRequest("动作只能是 detach");

    const rows = await db
      .select({ id: videos.id, topicId: videos.topicId, title: videos.title })
      .from(videos)
      .where(eq(videos.id, videoId))
      .limit(1);
    const video = rows[0];
    if (!video) return fail("没有这条作品", 404);
    // 没有专题可解绑：返回成功但不写审计，前端按「已经在未挂专题里」处理
    if (!video.topicId) return ok({ videoId, detached: false, alreadyDetached: true });

    await db.update(videos).set({ topicId: null, updatedAt: new Date() }).where(eq(videos.id, videoId));
    await db.insert(auditLogs).values({
      actorId: me.id,
      action: "topic_detach",
      targetType: "video",
      targetId: videoId,
      detail: { topicId: video.topicId, title: video.title.slice(0, 80), note: body.note?.slice(0, 200) ?? null },
    });
    return ok({ videoId, detached: true, fromTopicId: video.topicId });
  } catch (err) {
    return toErrorResponse(err);
  }
}
