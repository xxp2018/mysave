"use client";

/**
 * 极简前端埋点：只做「记一笔」和「同一个东西一屏只记一次」，不做队列、不重试。
 * 打点永远不该影响用户：失败静默，请求用 keepalive 以便点链接离开页面也能发出去。
 */

export type TrackName =
  | "reels_impression"
  | "reels_click"
  | "following_view"
  | "watch_open"
  | "watch_progress";

interface TrackOpts {
  targetType?: string;
  targetId?: string;
  meta?: Record<string, unknown>;
}

const onceKeys = new Set<string>();

function send(payload: Array<{ name: TrackName } & TrackOpts>): void {
  if (!payload.length) return;
  try {
    void fetch("/api/events", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ events: payload }),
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
