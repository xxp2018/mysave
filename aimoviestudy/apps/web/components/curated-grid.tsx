"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { CuratedItem } from "@/lib/curated";
import { track, trackOnce } from "@/lib/track";
import { Avatar } from "@/components/avatar";
import { STYLES } from "@/content/styles";

export type { CuratedItem };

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
  const cardRef = useRef<HTMLAnchorElement | null>(null);

  // 曝光：卡片进入视口一半以上才算一次，同一张卡一屏只记一次（用于精选→播放的转化率）
  useEffect(() => {
    const el = cardRef.current;
    if (!el) return;
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          trackOnce(`imp:${item.id}`, "reels_impression", {
            targetType: "video",
            targetId: item.id,
            meta: { style: item.styleCode ?? null, clipCount: item.clipCount },
          });
          io.disconnect();
        }
      },
      { threshold: 0.5 },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [item.id, item.styleCode, item.clipCount]);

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
      ref={cardRef}
      href={`/watch/${item.id}`}
      className="c-card"
      onClick={() =>
        track("reels_click", {
          targetType: "video",
          targetId: item.id,
          meta: { style: item.styleCode ?? null },
        })
      }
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
          <span className="c-chip ai">AI</span>
          <span className="c-chip">{chip}</span>
          {item.styleCode ? <span className="c-chip style">{item.styleCode}</span> : null}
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
        <Avatar nickname={item.authorNickname} avatarUrl={item.authorAvatar} size={22} />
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

export function CuratedGrid({
  initialItems,
  initialHasMore,
  pageSize = 24,
  initialStyle = "",
  tagSlugs,
}: {
  initialItems: CuratedItem[];
  initialHasMore: boolean;
  pageSize?: number;
  initialStyle?: string;
  /** 风格馆标签页用：只列挂着这些标签的片子，续页也带着同样的过滤 */
  tagSlugs?: string[];
}) {
  const tagParam = (tagSlugs ?? []).join(",");
  const [items, setItems] = useState<CuratedItem[]>(initialItems);
  const [hasMore, setHasMore] = useState(initialHasMore);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const [tab, setTab] = useState<TabKey>("all");
  const [style, setStyle] = useState<string>(initialStyle);
  const [q, setQ] = useState("");
  const sentinelRef = useRef<HTMLDivElement | null>(null);
  const busyRef = useRef(false);

  /** 续页：滚到底自动取下一页，失败就留个按钮手动重试 */
  const loadMore = useCallback(async () => {
    if (busyRef.current || !hasMore) return;
    busyRef.current = true;
    setLoading(true);
    setFailed(false);
    try {
      const res = await fetch(
        `/api/reels?offset=${items.length}&limit=${pageSize}${tagParam ? `&tag=${encodeURIComponent(tagParam)}` : ""}`,
        { cache: "no-store" },
      );
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as { items: CuratedItem[]; hasMore: boolean };
      setItems((prev) => {
        const seen = new Set(prev.map((i) => i.id));
        const fresh = (data.items ?? []).filter((i) => !seen.has(i.id));
        return fresh.length ? [...prev, ...fresh] : prev;
      });
      setHasMore(!!data.hasMore);
    } catch {
      setFailed(true);
    } finally {
      busyRef.current = false;
      setLoading(false);
    }
  }, [hasMore, items.length, pageSize, tagParam]);

  useEffect(() => {
    const el = sentinelRef.current;
    if (!el || !hasMore) return;
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) void loadMore();
      },
      { rootMargin: "600px 0px" },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [hasMore, loadMore]);

  const counts = useMemo(() => {
    const m: Record<TabKey, number> = { all: items.length, diag: 0, multi: 0, single: 0, topic: 0, review: 0 };
    for (const it of items) {
      for (const t of TABS) if (t.key !== "all" && inTab(it, t.key)) m[t.key] += 1;
    }
    return m;
  }, [items]);

  const styleCounts = useMemo(() => {
    const m = new Map<string, number>();
    for (const it of items) {
      if (!it.styleCode) continue;
      m.set(it.styleCode, (m.get(it.styleCode) ?? 0) + 1);
    }
    return m;
  }, [items]);

  const list = useMemo(() => {
    const kw = q.trim().toLowerCase();
    return items.filter((it) => {
      if (!inTab(it, tab)) return false;
      if (style && it.styleCode !== style) return false;
      if (!kw) return true;
      return (
        it.title.toLowerCase().includes(kw) ||
        it.authorNickname.toLowerCase().includes(kw) ||
        (it.topicTitle ?? "").toLowerCase().includes(kw)
      );
    });
  }, [items, tab, style, q]);

  return (
    <div className="curated">
      {tagParam ? null : (
        <>
      <div className="curated-head">
        <div className="curated-lead">
          <h1 className="curated-title">创作精选</h1>
          <p className="curated-sub">每条都能点开看：镜头怎么拆、问题在哪、下一版怎么改</p>
        </div>
        <Link href="/feed" className="curated-feed">
          刷片流
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden>
            <path d="m9 6 6 6-6 6" />
          </svg>
        </Link>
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

      <div className="curated-styles" aria-label="按风格筛选">
        <span className="cs-label">风格</span>
        <button type="button" className={`cstyle${style === "" ? " on" : ""}`} onClick={() => setStyle("")}>
          全部
        </button>
        {STYLES.map((s) => {
          const n = styleCounts.get(s.code) ?? 0;
          return (
            <button
              key={s.code}
              type="button"
              className={`cstyle${style === s.code ? " on" : ""}${n === 0 ? " zero" : ""}`}
              onClick={() => setStyle(style === s.code ? "" : s.code)}
              title={s.name}
            >
              {s.code} {s.name.split(/[·\s]/)[0]}
              {n > 0 ? <span className="cstyle-n">{n}</span> : null}
            </button>
          );
        })}
        <Link href="/style" className="cs-label cstyle-more">
          风格馆 ↗
        </Link>
      </div>
        </>
      )}

      {list.length === 0 ? (
        items.length === 0 ? (
          <div className="curated-empty">
            <p className="ce-title">精选区还空着</p>
            <p className="ce-body">
              第一批成片进来之后，这里会自动按「推荐 → 最新」排；交一条，你的片子就会出现在这。
            </p>
            <Link href="/upload" className="btn btn-primary">
              去创作台交一条
            </Link>
          </div>
        ) : hasMore ? (
          <div className="curated-empty">
            <p className="ce-title">正在往下找符合条件的片子…</p>
            <p className="ce-body">这一屏没撞上，页面会自己接着往后翻。</p>
          </div>
        ) : (
          <div className="curated-empty">
            <p className="ce-title">这个分类下暂时没有片子</p>
            <p className="ce-body">换个分类看看，或者直接搜片名。</p>
            <Link href="/upload" className="btn btn-primary">
              去创作台交一条
            </Link>
          </div>
        )
      ) : (
        <div className="curated-grid">
          {list.map((item) => (
            <Card key={item.id} item={item} />
          ))}
        </div>
      )}

      {hasMore ? (
        <div className="curated-more">
          {failed ? (
            <button type="button" className="more-retry" onClick={() => void loadMore()}>
              没接上，点这里重试
            </button>
          ) : (
            <span className={`more-hint${loading ? " on" : ""}`}>
              {loading ? "正在加载更多…" : "继续往下滑"}
            </span>
          )}
          <div ref={sentinelRef} className="more-sentinel" aria-hidden />
        </div>
      ) : null}

      {list.length > 0 ? (
        <p className="curated-foot">
          已加载 {items.length} 条 · 按「互评推荐 → 最新发布」排序 · 封面悬停可静音预览
          {hasMore ? " · 往下滑继续" : " · 到底了"}
        </p>
      ) : null}
    </div>
  );
}
