"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";

export interface ReelItem {
  id: string;
  title: string;
  description: string | null;
  outputAssetId: string | null;
  coverAssetId: string | null;
  commentCount: number;
  durationSec: number | null;
  authorNickname: string;
  boosted: boolean;
}

function fmtDuration(sec?: number | null): string {
  if (!sec) return "--:--";
  const s = Math.round(sec);
  return `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
}

/** 刷片：竖向 snap 滚动，滚到哪条播哪条；默认静音，点一下开声音 */
export function ReelsFeed({ items, startId }: { items: ReelItem[]; startId?: string }) {
  const feedRef = useRef<HTMLDivElement>(null);
  const [muted, setMuted] = useState(true);
  const [active, setActive] = useState(0);

  useEffect(() => {
    if (!startId) return;
    const idx = items.findIndex((v) => v.id === startId);
    if (idx > 0) {
      const el = feedRef.current?.children[idx + 1] as HTMLElement | undefined; // +1 = 前面那张 hook
      el?.scrollIntoView({ block: "start" });
    }
  }, [startId, items]);

  useEffect(() => {
    const feed = feedRef.current;
    if (!feed) return;
    const slides = Array.from(feed.querySelectorAll<HTMLElement>("[data-slide]"));
    const obs = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          const video = e.target.querySelector("video");
          if (!video) continue;
          if (e.isIntersecting && e.intersectionRatio > 0.6) {
            video.play().catch(() => {});
            setActive(Number((e.target as HTMLElement).dataset.slide));
          } else {
            video.pause();
          }
        }
      },
      { threshold: [0, 0.6, 1] },
    );
    slides.forEach((s) => obs.observe(s));
    return () => obs.disconnect();
  }, [items.length]);

  return (
    <div className="reels-view on">
      <div className="reels-feed" ref={feedRef}>
        <div className="slide hook-slide" data-slide="-1">
          <div className="hook-eyebrow">刷片 · 不学也能看</div>
          <h2 className="hook-title">
            他们都在用同一个招：
            <br />
            <em>把情绪放在画外</em>
          </h2>
          <p className="hook-body">
            看片时别急着学参数。先看一件事：<b>情绪是从画面里出来的，还是从画面外进来的？</b>
            每条片子下面都有人认真拆镜头，看完再回去拍，进步最快。
          </p>
          <div className="hook-actions">
            <Link href="/upload" className="btn btn-primary">
              我也交一条
            </Link>
            <Link href="/topic" className="btn btn-ghost">
              看同题墙
            </Link>
          </div>
          <div className="hook-meta">{items.length} 条成片 · 上下滑继续</div>
        </div>

        {items.map((v, i) => (
          <div key={v.id} className="slide" data-slide={i}>
            <div className="slide-media">
              {v.outputAssetId ? (
                <video
                  src={`/api/media/${v.outputAssetId}`}
                  poster={v.coverAssetId ? `/api/media/${v.coverAssetId}` : undefined}
                  playsInline
                  loop
                  muted={muted}
                  preload="none"
                  onClick={(e) => {
                    const el = e.currentTarget;
                    if (el.paused) void el.play();
                    else el.pause();
                  }}
                />
              ) : v.coverAssetId ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={`/api/media/${v.coverAssetId}`} alt={v.title} />
              ) : null}
            </div>
            <div className="slide-veil" />

            <div className="slide-top">
              <Link href="/" className="back" aria-label="回首页">
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                  <path d="m15 6-6 6 6 6" />
                </svg>
              </Link>
              <span className="now">
                {String(i + 1).padStart(2, "0")} / {String(items.length).padStart(2, "0")}
                {active === i ? " · 播放中" : ""}
              </span>
              <button
                type="button"
                className="back"
                aria-label="声音"
                onClick={() => setMuted((m) => !m)}
              >
                {muted ? (
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6">
                    <path d="M11 5 6 9H3v6h3l5 4z" />
                    <path d="m16 9 5 6M21 9l-5 6" />
                  </svg>
                ) : (
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6">
                    <path d="M11 5 6 9H3v6h3l5 4z" />
                    <path d="M15 8a5 5 0 0 1 0 8" />
                  </svg>
                )}
              </button>
            </div>

            <div className="slide-info">
              <div className="slide-author">
                <span className="av" />
                <b>{v.authorNickname}</b>
                {v.boosted ? <span className="follow">推荐中</span> : null}
              </div>
              <div className="slide-title">{v.title}</div>
              {v.description ? <div className="slide-desc">{v.description}</div> : null}
              <div className="slide-tags">
                <span className="stag">{fmtDuration(v.durationSec)}</span>
                <span className="stag">1080×1920</span>
                <span className="stag">互评 {v.commentCount}</span>
              </div>
            </div>

            <div className="slide-rail">
              <Link href={`/watch/${v.id}`} className="act" aria-label="去互评">
                <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6">
                  <path d="M21 12a8 8 0 0 1-8 8H8l-5 3 1.5-5A8 8 0 1 1 21 12z" />
                </svg>
                {v.commentCount}
              </Link>
            </div>

            <div className="slide-progress">
              <i style={{ width: active === i ? "100%" : "0%", transition: "width 0.4s" }} />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
