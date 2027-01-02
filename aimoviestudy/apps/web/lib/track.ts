"use client";

/**
 * 极简前端埋点：只做「记一笔」和「同一个东西一屏只记一次」，不做队列、不重试。
 * 打点永远不该影响用户：失败静默，请求用 keepalive 以便点链接离开页面也能发出去。
 *
 * 人数（UV）口径：events.user_id 为空的行靠 meta.vid 认人。
 * vid 存在 localStorage，一个人一个浏览器一个 id —— 够算「人数 / UV」，
 * 不用为此上设备指纹那类东西。
 */

export type TrackName =
  | "reels_impression"
  | "reels_click"
  | "following_view"
  | "discover_view"
  | "watch_open"
  | "watch_progress"
  // 首页 4 指标（需求 5.1.9）
  | "home_view"
  | "home_scroll"
  | "home_bounce"
  | "home_topic_click"
  | "home_upload_click"
  | "home_reels_click"
  | "home_learn_click"
  // 13 章漏斗：刷片 → 创作台 → 投稿
  | "reels_view"
  | "upload_open"
  | "video_submit"
  // v64 数据看板：专题转化（专题页 → 点作品 → 互评）
  | "topic_view"
  | "topic_open_video"
  // v60 刷片流（全屏上下滑）
  | "feed_view"
  | "feed_swipe"
  | "feed_like"
  | "feed_comment"
  | "feed_share"
  // v79 不感兴趣
  | "feed_mute"
  // v93 动态流里的学习钩子卡（曝光 / 点击）—— 回答「插了到底有没有人点」
  | "hook_impression"
  | "hook_click";

interface TrackOpts {
  targetType?: string;
  targetId?: string;
  meta?: Record<string, unknown>;
}

const onceKeys = new Set<string>();
const VID_KEY = "qj_vid";

/** 匿名访问者 id：localStorage 有的就用，没有就现造一个；被禁也不报错，退回不带 vid */
function visitorId(): string | null {
  try {
    const old = window.localStorage.getItem(VID_KEY);
    if (old && old.length >= 8) return old;
    const id =
      typeof crypto !== "undefined" && "randomUUID" in crypto
        ? crypto.randomUUID()
        : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
    window.localStorage.setItem(VID_KEY, id);
    return id;
  } catch {
    return null;
  }
}

function send(payload: Array<{ name: TrackName } & TrackOpts>): void {
  if (!payload.length) return;
  const vid = visitorId();
  const body = payload.map((e) => (vid ? { ...e, meta: { ...e.meta, vid } } : e));
  try {
    void fetch("/api/events", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ events: body }),
      keepalive: true,
    }).catch(() => undefined);
  } catch {
    // 老浏览器没有 keepalive 也不该冒泡
  }
}

/** 每次都记（点击、打开页面这类本来就不重复的动作用它） */
export function track(name: TrackName, opts: TrackOpts = {}): void {
  send([{ name, ...opts }]);
}

/**
 * 同一个 key 一屏只记一次（曝光用）。
 * key 建议写成 `${name}:${targetId}`，避免同一张卡反复进出视口把分母刷爆。
 */
export function trackOnce(key: string, name: TrackName, opts: TrackOpts = {}): void {
  if (onceKeys.has(key)) return;
  onceKeys.add(key);
  send([{ name, ...opts }]);
}
