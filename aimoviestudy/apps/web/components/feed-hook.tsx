"use client";

import Link from "next/link";
import { useEffect, useRef } from "react";
import type { FeedHook } from "@/content/feed-hooks";
import { track, trackOnce } from "@/lib/track";

/**
 * 学习钩子卡本体（v92）。渲染成 `<li>`，因为它是插在 `.fwlist` 两条作品之间的。
 * 刻意比作品行矮一档：底色走 `--s1`、左缘一条主色、不配封面图 —— 让人一眼看出
 * 「这不是一条片，是一张卡片」，不会误点成播放。
 *
 * 两型共用一个壳，只是引子/动作不同：`learn` 去读知识卡，`topic` 去交今日命题（F-4.12）。
 *
 * v93 起这一层是客户端组件，只为一件事：**埋点**（曝光 + 点击）。
 * - 曝光：这张卡有一半进了视口才算被看到，而且同一张卡一屏只记一次（`trackOnce`）。
 *   用 IntersectionObserver 而不是「页面打开就记」—— 第 3 张卡常常在几屏之后，
 *   页面打开就记会把分母灌成「所有人看了所有卡」。
 * - 点击：`onClick` 记一笔，`keepalive` 保证跳走也能发出去（`lib/track.ts` 里定的）。
 * - 埋点失败一律静默，不带任何用户可见的表现。
 *
 * 卡片是纯数据渲染（props 都是字符串），所以从服务端组件里渲染也没问题。
 */
export function FeedHookCard({ hook }: { hook: FeedHook }) {
  const ref = useRef<HTMLAnchorElement | null>(null);
  const tag = `${hook.kind}:${hook.code}`;

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const fire = () =>
      trackOnce(`hook_impression:${hook.key}`, "hook_impression", {
        targetType: "feed_hook",
        targetId: tag,
        meta: { kind: hook.kind, code: hook.code },
      });
    if (typeof IntersectionObserver === "undefined") {
      // 极老的浏览器：没有观察者就当它是被看到的（宁可多记，也别整张卡没有分母）
      fire();
      return;
    }
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting && e.intersectionRatio >= 0.5)) {
          fire();
          io.disconnect();
        }
      },
      { threshold: [0.5] },
    );
    io.observe(el);
    return () => io.disconnect();
    // hook.key 一换就是另一张卡，要重新观察
  }, [hook.key, hook.kind, hook.code, tag]);

  return (
    <li className="fwli-hook">
      <Link
        ref={ref}
        href={hook.href}
        className={`hook hook-${hook.kind}`}
        data-hook={tag}
        onClick={() =>
          track("hook_click", {
            targetType: "feed_hook",
            targetId: tag,
            meta: { kind: hook.kind, code: hook.code },
          })
        }
      >
        <span className="hook-kicker">{hook.kicker}</span>
        <span className="hook-title">{hook.title}</span>
        <span className="hook-line">{hook.line}</span>
        <span className="hook-foot">
          <span className="hook-tag">{hook.tag}</span>
          {hook.minutes ? <span className="hook-min">{hook.minutes} 分钟</span> : null}
          <span className="hook-go">{hook.cta}</span>
        </span>
      </Link>
    </li>
  );
}
