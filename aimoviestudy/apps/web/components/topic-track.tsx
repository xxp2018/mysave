"use client";

import Link from "next/link";
import { useEffect, type ReactNode } from "react";
import { track, trackOnce } from "@/lib/track";

/**
 * 专题页的两笔埋点（v64 数据看板「专题转化」用）。
 *
 * 口径：专题页打开 → 从专题页点开一条作品 → 这条作品留下互评。
 * 前两步靠前端记，第三步走库（comments join videos.topic_id），
 * 所以看板能把这三级算成同一个人，不需要设备指纹那一套。
 */

/** 专题页打开：一屏只记一次（StrictMode 双调用也只会记一笔） */
export function TopicViewTrack({ topicId }: { topicId: string | null }) {
  useEffect(() => {
    trackOnce(`view:topic:${topicId ?? "all"}`, "topic_view", {
      targetType: "topic",
      targetId: topicId ?? undefined,
      meta: topicId ? { topic: topicId } : {},
    });
  }, [topicId]);
  return null;
}

/**
 * 同题墙上的作品卡：点开时记一笔带 topic 的点击。
 * 用 Link 而不是 <a>，保留 Next 的预取和前进后退行为。
 */
export function TopicWorkLink({
  href,
  topicId,
  videoId,
  className,
  kind,
  children,
}: {
  href: string;
  topicId: string | null;
  videoId: string;
  className?: string;
  /** v95：图集 / 文字也上墙了，卡片上标出来，验收也靠它数得出哪条是哪种 */
  kind?: string;
  children: ReactNode;
}) {
  return (
    <Link
      href={href}
      className={className}
      data-kind={kind}
      onClick={() =>
        track("topic_open_video", {
          targetType: "video",
          targetId: videoId,
          meta: topicId ? { topic: topicId, kind: kind ?? "video" } : { kind: kind ?? "video" },
        })
      }
    >
      {children}
    </Link>
  );
}
