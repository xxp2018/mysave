"use client";

import { useEffect } from "react";
import { track } from "@/lib/track";

/**
 * 播放进度打点：只记「真的播了多久」，不是页面停留。
 * 累加 timeupdate 的增量（用户拖进度条不会把时长刷爆），
 * 在暂停 / 播完 / 离开页面时上报一次，带 ms 和 ratio 两个数。
 * 门槛 1 秒：点了播放立刻关掉的那种不算，免得完播率分母失真。
 */
export function WatchMeter({ videoId }: { videoId: string }) {
  useEffect(() => {
    const el = document.querySelector<HTMLVideoElement>("video.player");
    if (!el) return;

    let watched = 0;
    let last = el.currentTime;
    let sent = false;

    const onTime = () => {
      const now = el.currentTime;
      const delta = now - last;
      // 正常播放的 250ms tick 增量很小；跳转或倍速会给出很大的值，直接丢弃
      if (delta > 0 && delta < 2) watched += delta;
      last = now;
    };

    const flush = () => {
      if (sent) return;
      const ms = Math.round(watched * 1000);
      if (ms < 1000) return;
      sent = true;
      const dur = Number.isFinite(el.duration) && el.duration > 0 ? el.duration : 0;
      track("watch_progress", {
        targetType: "video",
        targetId: videoId,
        meta: { ms, ratio: dur ? Math.min(1, Math.round((watched / dur) * 100) / 100) : 0 },
      });
    };

    const onPause = () => flush();
    const onEnded = () => flush();
    const onHide = () => {
      if (document.visibilityState === "hidden") flush();
    };

    el.addEventListener("timeupdate", onTime);
    el.addEventListener("pause", onPause);
    el.addEventListener("ended", onEnded);
    document.addEventListener("visibilitychange", onHide);
    window.addEventListener("pagehide", flush);

    return () => {
      flush();
      el.removeEventListener("timeupdate", onTime);
      el.removeEventListener("pause", onPause);
      el.removeEventListener("ended", onEnded);
      document.removeEventListener("visibilitychange", onHide);
      window.removeEventListener("pagehide", flush);
    };
  }, [videoId]);

  return null;
}
