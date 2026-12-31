"use client";

import { useEffect, useRef } from "react";
import { coverPosition } from "@/lib/cover-crop";
import { findTemplate } from "@/lib/cover-templates";

/**
 * 个人主页背景（需求 F-3.12 视差 + F-3.15 现成模板）。
 *
 * 三个来源，优先级从高到低：
 * 1. 选了现成模板（coverTemplate）→ 用 CSS 渐变画出来，不下载任何图片；
 * 2. 有自己传的图（coverUrl）→ 真图 + 取景百分比；
 * 3. 都没有 → 就是一块空 .me-cover（保留原本的底纹）。
 *
 * 视差做法：外层 .me-cover 负责裁切与渐变遮罩，内层 .mc-art 带 1.08 缩放当留白，
 * 向下位移最多吃掉这点余量，所以永远不会露底。位移上限压到背景高的 4.5%
 * （需求写 ≤20%，这里刻意更保守，只求「有呼吸感」而不晃眼）；
 * 系统开了「减少动效」就只保留静态图层。
 */
export function CoverArt({
  url,
  crop,
  template,
  className,
}: {
  url?: string | null;
  crop?: string | null;
  template?: string | null;
  className?: string;
}) {
  const artRef = useRef<HTMLSpanElement | null>(null);
  const tpl = findTemplate(template);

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

  if (!tpl && !url) return <div className={className ?? "me-cover"} aria-hidden />;

  return (
    <div className={`${className ?? "me-cover"}${tpl ? " me-cover-tpl" : ""}`} aria-hidden data-cover={tpl ? tpl.id : "upload"}>
      <span
        ref={artRef}
        className="mc-art"
        style={
          tpl
            ? { backgroundImage: tpl.image, backgroundSize: tpl.size ?? "auto", backgroundPosition: "center" }
            : { backgroundImage: `url(${url})`, backgroundPosition: coverPosition(crop) }
        }
      />
    </div>
  );
}
