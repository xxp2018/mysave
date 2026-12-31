import { db } from "@repo/db";
import { events } from "@repo/db/schema";
import { getCurrentUser } from "@/lib/auth";
import { BadRequest, ok, readJson, toErrorResponse } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** 允许的事件名：加新事件先在这里开白，避免前端随手把任意字符串写进库 */
const NAMES = ["reels_impression", "reels_click", "following_view", "watch_open", "watch_progress"] as const;
const MAX_BATCH = 20;

interface EventInput {
  name?: string;
  targetType?: string;
  targetId?: string;
  meta?: Record<string, unknown>;
}

/**
 * 前端埋点写入口。允许匿名（分母要算没登录的人），一次最多 20 条。
 * 打点失败不该影响任何页面行为，前端一律 keepalive + 忽略错误，所以这里尽力而为。
 */
export async function POST(req: Request) {
  try {
    const body = await readJson<{ events?: EventInput[] }>(req);
    const list = Array.isArray(body.events) ? body.events.slice(0, MAX_BATCH) : [];
    if (!list.length) throw new BadRequest("没有要记的事件");

    const me = await getCurrentUser();

    const rows = list
      .filter((e) => typeof e?.name === "string" && (NAMES as readonly string[]).includes(e.name))
      .map((e) => ({
        userId: me?.id ?? null,
        name: e.name!,
        targetType: typeof e.targetType === "string" ? e.targetType.slice(0, 24) : null,
        targetId: typeof e.targetId === "string" ? e.targetId.slice(0, 64) : null,
        meta: e.meta && typeof e.meta === "object" ? e.meta : null,
      }));

    if (!rows.length) throw new BadRequest("事件名不在白名单里");

    await db.insert(events).values(rows);
    return ok({ logged: rows.length });
  } catch (err) {
    return toErrorResponse(err);
  }
}
