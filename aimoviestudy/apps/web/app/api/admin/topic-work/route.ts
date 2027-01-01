import { eq, inArray, sql } from "drizzle-orm";
import { db } from "@repo/db";
import { auditLogs, topics, videos } from "@repo/db/schema";
import { requireUser } from "@/lib/auth";
import { BadRequest, fail, ok, readJson, toErrorResponse } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * 作品与专题的挂靠关系（v68 移出 / v69 改挂 / v71 批量）。
 *
 * 看板下钻里看到一条作品挂错了期，原来的两个动作都不合适：
 * 下架会把作品从全站拿掉，恢复又什么都没做。所以单独开一个挂靠接口：
 * - `detach`：只把 videos.topic_id 置空，作品保持公开，作者主页/精选/刷片流都不受影响；
 * - `attach`：把作品挂到另一期（含从「未挂专题」挂回去），同样不动可见性。
 *
 * v71 收 `videoIds` 批量：一期十几条时不用一条条点。审计仍是**一条作品一条**——
 * 复盘时要能查到「哪条什么时候被谁挪的」，合并成一条就查不到单条了。
 *
 * 两个动作都写 audit_logs（`topic_detach` / `topic_attach`），detail 里留原专题和目标专题，
 * 「这条是怎么被挪走的」事后能复盘。挂靠只增删关系，不改 duration/封面/审核态。
 *
 * v75 再加排位：看板能看出「哪条袜子带得动人」，但原来改不了顺序。
 * - `top`：把一条提到这一期第 1（同期的其余手排位整体 +1，一人一格不撞车），写 `topic_rank`；
 * - `unrank`：清掉手排位，回到「按数据排」。
 * 排位只影响专题页同题墙的先后，不动可见性；detach / attach 会把排位一起清掉（换了期就重新排）。
 */

interface Body {
  videoId?: string;
  /** v71 批量：与 videoId 二选一，最多 50 条 */
  videoIds?: string[];
  action?: "detach" | "attach" | "top" | "unrank";
  /** action=attach 时必填：目标期 */
  topicId?: string;
  note?: string;
}

const MAX_BATCH = 50;

export async function POST(req: Request) {
  try {
    const me = await requireUser();
    if (me.role !== "admin" && me.role !== "moderator") return fail("只有管理员能动专题挂靠", 403);
    const body = await readJson<Body>(req);
    const ACTIONS = ["detach", "attach", "top", "unrank"];
    if (!body.action || !ACTIONS.includes(body.action)) throw new BadRequest("动作只能是 detach / attach / top / unrank");

    // 单个与批量走同一套逻辑：只给 videoId 时就是「一条的批量」
    const ids = [...new Set([...(body.videoIds ?? []), body.videoId ?? ""].map((s) => s.trim()).filter(Boolean))];
    if (!ids.length) throw new BadRequest("缺少作品 id");
    if (ids.length > MAX_BATCH) throw new BadRequest(`一次最多 ${MAX_BATCH} 条`);

    const rows = await db
      .select({ id: videos.id, topicId: videos.topicId, title: videos.title, topicRank: videos.topicRank })
      .from(videos)
      .where(inArray(videos.id, ids));
    if (!rows.length) return fail("没有这些作品", 404);
    const note = body.note?.slice(0, 200) ?? null;

    // v75 排位：只能一条条来（「第一条」是一个位置，不是一批语义）
    if (body.action === "top" || body.action === "unrank") {
      if (ids.length !== 1) throw new BadRequest("排位一次只改一条");
      const v = rows[0]!;
      if (body.action === "unrank") {
        if (v.topicRank === null) return ok({ unranked: false, already: true });
        await db.update(videos).set({ topicRank: null, updatedAt: new Date() }).where(eq(videos.id, v.id));
        await db.insert(auditLogs).values({
          actorId: me.id,
          action: "topic_unrank",
          targetType: "video",
          targetId: v.id,
          detail: { topicId: v.topicId, fromRank: v.topicRank, title: v.title.slice(0, 80), note },
        });
        return ok({ unranked: true, topicId: v.topicId });
      }
      if (!v.topicId) return fail("这条作品没挂专题，先挂上再排位", 400);
      if (v.topicRank === 1) return ok({ ranked: false, already: true, rank: 1 });
      // 同期的其余手排位整体后移一格，再把这条放第 1：一人一格，不会撞车
      await db.execute(
        sql`update videos set topic_rank = topic_rank + 1
            where topic_id = ${v.topicId} and topic_rank is not null and id <> ${v.id}`,
      );
      await db.update(videos).set({ topicRank: 1, updatedAt: new Date() }).where(eq(videos.id, v.id));
      await db.insert(auditLogs).values({
        actorId: me.id,
        action: "topic_rank",
        targetType: "video",
        targetId: v.id,
        detail: { topicId: v.topicId, fromRank: v.topicRank, toRank: 1, title: v.title.slice(0, 80), note },
      });
      return ok({ ranked: true, rank: 1, topicId: v.topicId });
    }

    if (body.action === "detach") {
      // 没有专题可解绑的不动、也不写审计，前端按「已经在未挂专题里」处理
      const targets = rows.filter((v) => v.topicId);
      if (!targets.length) return ok({ detached: 0, alreadyDetached: rows.length });
      const hit = targets.map((v) => v.id);
      await db.update(videos).set({ topicId: null, topicRank: null, updatedAt: new Date() }).where(inArray(videos.id, hit));
      await db.insert(auditLogs).values(
        targets.map((v) => ({
          actorId: me.id,
          action: "topic_detach",
          targetType: "video",
          targetId: v.id,
          detail: { topicId: v.topicId, title: v.title.slice(0, 80), note },
        })),
      );
      return ok({ detached: hit.length, fromTopicIds: [...new Set(targets.map((v) => v.topicId))] });
    }

    // attach：目标期必须真存在（前端下拉是数据源，但接口不能只信前端）
    const topicId = body.topicId?.trim() ?? "";
    if (!topicId) throw new BadRequest("缺少目标专题 id");
    const target = await db
      .select({ id: topics.id, title: topics.title })
      .from(topics)
      .where(eq(topics.id, topicId))
      .limit(1);
    if (!target[0]) return fail("没有这个专题", 404);

    // 已经在这一期的不重复写库、不堆审计（一批里混着已经挂好的很常见）
    const moving = rows.filter((v) => v.topicId !== topicId);
    if (!moving.length) return ok({ attached: 0, alreadyThere: rows.length, topicId });

    const hit = moving.map((v) => v.id);
    // 换了一期，原来的排位就没意义了（换进新期按数据排，需要再手动提）
    await db.update(videos).set({ topicId, topicRank: null, updatedAt: new Date() }).where(inArray(videos.id, hit));
    await db.insert(auditLogs).values(
      moving.map((v) => ({
        actorId: me.id,
        action: "topic_attach",
        targetType: "video",
        targetId: v.id,
        detail: {
          fromTopicId: v.topicId,
          topicId,
          topicTitle: target[0]!.title.slice(0, 80),
          title: v.title.slice(0, 80),
          note,
        },
      })),
    );
    return ok({ attached: hit.length, topicId, fromTopicIds: [...new Set(moving.map((v) => v.topicId))] });
  } catch (err) {
    return toErrorResponse(err);
  }
}
