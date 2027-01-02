import Link from "next/link";
import type { FeedHook } from "@/content/feed-hooks";

/**
 * 学习钩子卡本体（v92）。渲染成 `<li>`，因为它是插在 `.fwlist` 两条作品之间的。
 * 刻意比作品行矮一档：底色走 `--s1`、左缘一条主色、不配封面图 —— 让人一眼看出
 * 「这不是一条片，是一张卡片」，不会误点成播放。
 *
 * 两型共用一个壳，只是引子/动作不同：`learn` 去读知识卡，`topic` 去交今日命题（F-4.12）。
 */
export function FeedHookCard({ hook }: { hook: FeedHook }) {
  return (
    <li className="fwli-hook">
      <Link href={hook.href} className={`hook hook-${hook.kind}`} data-hook={`${hook.kind}:${hook.code}`}>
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
