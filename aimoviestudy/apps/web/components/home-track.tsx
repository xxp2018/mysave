"use client";

import { useEffect } from "react";
import { track, trackOnce } from "@/lib/track";

/**
 * 首页 4 指标（需求 5.1.9）的采集器。
 *
 * 为什么不做成给每个入口加 onClick：首页入口会随文案改来改去，
 * 用一次事件委托按 href 归类，改布局不用回来补埋点。
 *
 * 口径：
 * - 首页 UV       = home_view 的人数
 * - 首页→专题     = home_topic_click 人数 ÷ 首页 UV
 * - 首页→创作台   = home_upload_click 人数 ÷ 首页 UV
 * - 首页→刷片     = home_reels_click 人数 ÷ 首页 UV
 * - 首屏跳出率    = 有 home_view 但没有 home_scroll 的人数 ÷ 首页 UV
 *                   （四分之一屏才算「滚过」，避免触控板一抖就算没跳出）
 */
const SCROLLED_PX = 160;

export function HomeTrack() {
  useEffect(() => {
    trackOnce("home_view", "home_view");

    let scrolled = false;
    const onScroll = () => {
      if (scrolled || window.scrollY < SCROLLED_PX) return;
      scrolled = true;
      trackOnce("home_scroll", "home_scroll");
    };
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });

    const onClick = (e: MouseEvent) => {
      const el = e.target as HTMLElement | null;
      const a = el?.closest?.("a[href]") as HTMLAnchorElement | null;
      if (!a) return;
      const href = a.getAttribute("href") ?? "";
      // 只认首页正文里的入口，外加底部 Tab（需求 5.1.9 的「刷片」口径含底部 Tab）；
      // 顶栏「我的」「消息」这类不算转化。
      const inHome = a.closest(".hero, .topic-card, .home-cta, .tabbar, main, section");
      if (!inHome) return;

      if (href === "/topic" || href.startsWith("/topic")) track("home_topic_click", { targetId: href });
      else if (href === "/upload" || href.startsWith("/upload")) track("home_upload_click", { targetId: href });
      else if (href === "/reels" || href.startsWith("/reels") || href === "/style" || href.startsWith("/style"))
        track("home_reels_click", { targetId: href });
      else if (href === "/learn" || href.startsWith("/learn")) track("home_learn_click", { targetId: href });
    };
    document.addEventListener("click", onClick, true);

    // pagehide 比 beforeunload 在移动端可靠；没滚动就离开 = 首屏跳出
    const onHide = () => {
      if (!scrolled) track("home_bounce");
    };
    window.addEventListener("pagehide", onHide);

    return () => {
      window.removeEventListener("scroll", onScroll);
      document.removeEventListener("click", onClick, true);
      window.removeEventListener("pagehide", onHide);
    };
  }, []);

  return null;
}
