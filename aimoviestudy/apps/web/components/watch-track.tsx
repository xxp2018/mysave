"use client";

import { useEffect } from "react";

/**
 * 记一次「看过了」（v78）。
 *
 * 挂在作品页而不是刷片流：刷片流一滑就是一条，记下来整页历史都是误触。
 * sessionStorage 去重：同一个标签页里同一条只上报一次，否则 React 的 StrictMode
 * 双执行 / 前进后退重挂载会把「看了一次」记成两三次，历史里就会出现「看过 3 次」。
 * 换标签页再看一次仍会 +1 —— 那确实是又看了一遍。
 */
export function WatchTrack({ videoId }: { videoId: string }) {
  useEffect(() => {
    const key = `jq.watched:${videoId}`;
    try {
      if (sessionStorage.getItem(key) === "1") return;
      sessionStorage.setItem(key, "1");
    } catch {
      // 隐私模式下 sessionStorage 可能抛错：记不住去重就让它记，宁可多一条也别报错
    }
    void fetch("/api/watches", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ videoId }),
    }).catch(() => undefined);
  }, [videoId]);

  return null;
}
