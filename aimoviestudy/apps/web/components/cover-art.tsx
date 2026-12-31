"use client";

import { useEffect, useRef } from "react";
import { coverPosition } from "@/lib/cover-crop";

/**
 * 个人主页背景图（需求 F-3.12）：带着轻微滚动视差，位移上限压到背景高度的 4.5%
 * ——需求写的是 ≤20%，这里刻意更保守，只求「有呼吸感」而不晃眼。
 *
 * 做法：外层就是原来那块 .me-cover（负责裁切与渐变遮罩），里面再放一层真图；
 * 图层带 1.08 的固定缩放当留白，向下的位移最多吃掉这 4% 的余量，因此永远不会露底。
 * 系统开了「减少动效」就只保留静态图，不做任何位移。
 */
export function CoverArt({ url, crop, className }: { url: string; crop?: string | null; className?: string }) {
  const artRef = useRef<HTMLSpanElement | null>(null);

  useEffect(() => {
    const el = artRef.current;
    if (!el) return;
    const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches ?? false;
    if (reduce) return;

    let raf = 0;
    const apply = () => {
      raf = 0;
      const box = el.parentElement;
      if (!box) return;
      // 页面里可能有多块，用自身高度算上限，别拿视口高度当分母
      const max = box.clientHeight * 0.045;
      const shift = Math.min(window.scrollY * 0.32, max);
      el.style.transform = `translate3d(0, ${shift.toFixed(1)}px, 0) scale(1.08)`;
    };
    const onScroll = () => {
      if (raf) return;
      raf = requestAnimationFrame(apply);
    };
    apply();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      window.removeEventListener("scroll", onScroll);
      if (raf) cancelAnimationFrame(raf);
    };
  }, []);

  return (
    <div className={className ?? "me-cover"} aria-hidden>
      <span
        ref={artRef}
        className="mc-art"
        style={{ backgroundImage: `url(${url})`, backgroundPosition: coverPosition(crop) }}
      />
    </div>
  );
}
