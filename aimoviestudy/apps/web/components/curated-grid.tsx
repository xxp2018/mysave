"use client";

import Link from "next/link";
import { useMemo, useRef, useState } from "react";

export interface CuratedItem {
  id: string;
  title: string;
  authorNickname: string;
  coverAssetId: string | null;
  outputAssetId: string | null;
  durationSec: number | null;
  clipCount: number;
  commentCount: number;
  likeCount: number;
  playCount: number;
  boosted: boolean;
  /** null = 还没跑过看片诊断 */
  problemCount: number | null;
  topicTitle: string | null;
  publishedAt: number | null;
}

const TABS = [
  { key: "all", label: "全部" },
  { key: "diag", label: "已看片诊断" },
  { key: "multi", label: "多镜叙事" },
  { key: "single", label: "单镜练习" },
  { key: "topic", label: "同题挑战" },
  { key: "review", label: "互评中" },
] as const;

type TabKey = (typeof TABS)[number]["key"];

function fmtDuration(sec?: number | null): string {
  if (!sec) return "--:--";
  const s = Math.round(sec);
  return `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
}

function inTab(v: CuratedItem, key: TabKey): boolean {
  switch (key) {
    case "diag":
      return v.problemCount !== null;
    case "multi":
      return v.clipCount >= 2;
    case "single":
      return v.clipCount === 1;
    case "topic":
      return !!v.topicTitle;
    case "review":
      return v.commentCount > 0;
    default:
      return true;
  }
}

const IconComment = () => (
  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
    <path d="M21 12a8 8 0 0 1-8 8H8l-5 3 1.5-5A8 8 0 1 1 21 12z" />
  </svg>
);

const IconSearch = () => (
  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
    <circle cx="11" cy="11" r="7" />
    <path d="m20 20-3.5-3.5" />
  </svg>
);

const IconPlay = () => (
  <svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor">
    <path d="m9 6 9 6-9 6z" />
  </svg>
);

/** 一张精选卡：封面 + 悬停静音预览（跟 LibTV 创作精选一样的观感） */
function Card({ item }: { item: CuratedItem }) {
  const videoRef = useRef<HTMLVideoElement | null>(null);

  const onEnter = () => {
    const v = videoRef.current;
    if (!v) return;
    v.currentTime = 0;
    void v.play().catch(() => {});
  };
  const onLeave = () => {
    const v = videoRef.current;
    if (!v) return;
    v.pause();
    v.currentTime = 0;
  };

  const chip =
    item.clipCount >= 2 ? `${item.clipCount} 镜` : item.clipCount === 1 ? "单镜" : "未拆镜";

  return (
    <Link
      href={`/watch/${item.id}`}
      className="c-card"
      onMouseEnter={onEnter}
      onMouseLeave={onLeave}
      aria-label={item.title}
    >
      <div className="c-cover">
        {item.coverAssetId ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={`/api/media/${item.coverAssetId}`} alt="" loading="lazy" />
        ) : (
          <div className="c-nocover">无封面</div>
        )}
        {item.outputAssetId ? (
          <video
            ref={videoRef}
            className="c-video"
            src={`/api/media/${item.outputAssetId}#t=0.1`}
            muted
            loop
            playsInline
            preload="none"
          />
        ) : null}

        <div className="c-badges">
          <span className="c-chip">{chip}</span>
          {item.boosted ? <span className="c-chip boost">推荐</span> : null}
        </div>

        <span className="c-pill">
          <IconComment />
          {item.commentCount}
        </span>

        <span className="c-hover">看诊断与镜头</span>

        <span className="c-dur">
          <IconPlay />
          {fmtDuration(item.durationSec)}
        </span>

        {item.problemCount !== null ? (
          <span className="c-diag">诊断 · {item.problemCount} 条待改</span>
        ) : null}
      </div>

      <div className="c-meta">
        <span className="c-av" aria-hidden>
          {item.authorNickname.slice(0, 1)}
        </span>
        <span className="c-text">
          <span className="c-title">{item.title}</span>
          <span className="c-sub">
            {item.authorNickname}
            {item.boosted ? <i className="c-verify">荐</i> : null}
            {item.publishedAt ? <em> · {timeAgo(item.publishedAt)}</em> : null}
          </span>
        </span>
      </div>
    </Link>
  );
}

function timeAgo(ms: number): string {
  const diff = Date.now() - ms;
  const min = Math.floor(diff / 60000);
  if (min < 60) return `${Math.max(min, 1)} 分钟前`;
  const h = Math.floor(min / 60);
  if (h < 24) return `${h} 小时前`;
  const d = Math.floor(h / 24);
  if (d < 30) return `${d} 天前`;
  return new Date(ms).toISOString().slice(0, 10);
}

export function CuratedGrid({ items }: { items: CuratedItem[] }) {
  const [tab, setTab] = useState<TabKey>("all");
  const [q, setQ] = useState("");

  const counts = useMemo(() => {
    const m: Record<TabKey, number> = { all: items.length, diag: 0, multi: 0, single: 0, topic: 0, review: 0 };
    for (const it of items) {
      for (const t of TABS) if (t.key !== "all" && inTab(it, t.key)) m[t.key] += 1;
    }
    return m;
  }, [items]);

  const list = useMemo(() => {
    const kw = q.trim().toLowerCase();
    return items.filter((it) => {
      if (!inTab(it, tab)) return false;
      if (!kw) return true;
      return (
        it.title.toLowerCase().includes(kw) ||
        it.authorNickname.toLowerCase().includes(kw) ||
        (it.topicTitle ?? "").toLowerCase().includes(kw)
      );
    });
  }, [items, tab, q]);

  return (
    <div className="curated">
      <div className="curated-head">
        <div className="curated-lead">
          <h1 className="curated-title">创作精选</h1>
          <p className="curated-sub">每条都能点开看：镜头怎么拆、问题在哪、下一版怎么改</p>
        </div>
        <label className="curated-search">
          <IconSearch />
          <input
            type="search"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="搜索片名、作者、命题"
            aria-label="搜索创作精选"
          />
        </label>
      </div>

      <div className="curated-tabs" role="tablist" aria-label="精选分类">
        {TABS.map((t) => (
          <button
            key={t.key}
            type="button"
            role="tab"
            aria-selected={tab === t.key}
            className={`ctab${tab === t.key ? " on" : ""}`}
            onClick={() => setTab(t.key)}
          >
            {t.label}
            <span className="ctab-n">{counts[t.key]}</span>
          </button>
        ))}
      </div>

      {list.length === 0 ? (
        <div className="curated-empty">
          <p className="ce-title">{items.length === 0 ? "精选区还空着" : "这个分类下暂时没有片子"}</p>
          <p className="ce-body">
            {items.length === 0
              ? "第一批成片进来之后，这里会自动按「推荐 → 最新」排；交一条，你的片子就会出现在这。"
              : "换个分类看看，或者直接搜片名。"}
          </p>
          <Link href="/upload" className="btn btn-primary">
            去创作台交一条
          </Link>
        </div>
      ) : (
        <div className="curated-grid">
          {list.map((item) => (
            <Card key={item.id} item={item} />
          ))}
        </div>
      )}

      {list.length > 0 ? (
        <p className="curated-foot">
          共 {list.length} 条 · 按「互评推荐 → 最新发布」排序 · 封面悬停可静音预览
        </p>
      ) : null}
    </div>
  );
}
