import { db } from "@repo/db";
import { events } from "@repo/db/schema";
import { getCurrentUser } from "@/lib/auth";
import { BadRequest, ok, readJson, toErrorResponse } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** 允许的事件名：加新事件先在这里开白，避免前端随手把任意字符串写进库 */
const NAMES = [
  "reels_impression",
  "reels_click",
  "following_view",
  "discover_view",
  "watch_open",
  "watch_progress",
  "home_view",
  "home_scroll",
  "home_bounce",
  "home_topic_click",
  "home_upload_click",
  "home_reels_click",
  "home_learn_click",
  "reels_view",
  "upload_open",
  "video_submit",
  "topic_view",
  "topic_open_video",
  "feed_view",
  "feed_swipe",
  "feed_like",
  "feed_comment",
  "feed_share",
  "feed_mute",
  // v93 学习钩子卡：曝光（一半进视口，一屏一次）/ 点击
  "hook_impression",
  "hook_click",
] as const;
const MAX_BATCH = 20;

interface EventInput {
  name?: string;
  targetType?: string;
  targetId?: string;
  meta?: Record<string, unknown>;
}

/**
 * meta 只收扁平标量，最多 8 个键、字符串截 48 字。
 * 埋点表是「能长期躺在库里的小表」，不能让前端随手把整段 JSON 塞进来。
 */
function sanitizeMeta(raw: unknown): Record<string, unknown> | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>).slice(0, 8)) {
    const key = k.slice(0, 24);
    if (typeof v === "number" && Number.isFinite(v)) out[key] = v;
    else if (typeof v === "boolean") out[key] = v;
    else if (typeof v === "string") out[key] = v.slice(0, 48);
  }
  return Object.keys(out).length ? out : null;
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
        meta: sanitizeMeta(e.meta),
      }));

    if (!rows.length) throw new BadRequest("事件名不在白名单里");

    await db.insert(events).values(rows);
    return ok({ logged: rows.length });
  } catch (err) {
    return toErrorResponse(err);
  }
}
