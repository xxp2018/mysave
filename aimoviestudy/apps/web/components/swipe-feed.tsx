"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Avatar } from "@/components/avatar";
import type { FeedItem } from "@/lib/feed";
import { track } from "@/lib/track";

/**
 * 刷片流（M3 基础版）：全屏上下滑 + 双击点赞 + 半屏评论 + 分享。
 * 按时间倒序，不做推荐算法 —— 进来看到的就是「最新交的片」。
 *
 * 播放用成片 mp4（`/api/media/<outputAssetId>`，支持 Range），只有当前这屏在播；
 * 上下滑走 CSS scroll-snap，手机上不抢惯性滚动。
 */

interface CommentItem {
  id: string;
  content: string;
  createdAt: string;
  nickname: string;
  avatarUrl?: string | null;
}

const PAGE = 8;

function fmtCount(n: number): string {
  if (n >= 10000) return `${(n / 10000).toFixed(1)}万`;
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k`;
  return String(n);
}

function fmtTime(iso: string): string {
  const d = new Date(iso);
  const diff = Date.now() - d.getTime();
  if (diff < 60_000) return "刚刚";
  if (diff < 3600_000) return `${Math.floor(diff / 60_000)} 分钟前`;
  if (diff < 86400_000) return `${Math.floor(diff / 3600_000)} 小时前`;
  return `${d.getMonth() + 1}-${String(d.getDate()).padStart(2, "0")}`;
}

export function SwipeFeed({
  initialItems,
  initialHasMore,
  initialOffset,
  currentUserId,
}: {
  initialItems: FeedItem[];
  initialHasMore: boolean;
  initialOffset: number;
  currentUserId: string | null;
}) {
  const [items, setItems] = useState<FeedItem[]>(initialItems);
  const [hasMore, setHasMore] = useState(initialHasMore);
  const [nextOffset, setNextOffset] = useState(initialOffset);
  const [loading, setLoading] = useState(false);
  const [active, setActive] = useState(0);
  const [muted, setMuted] = useState(true);
  const [toast, setToast] = useState<string | null>(null);
  const [burst, setBurst] = useState<{ key: number; idx: number } | null>(null);

  const [sheet, setSheet] = useState<{ idx: number; videoId: string } | null>(null);
  const [comments, setComments] = useState<CommentItem[]>([]);
  const [commentBusy, setCommentBusy] = useState(false);
  const [draft, setDraft] = useState("");
  const [sheetMsg, setSheetMsg] = useState<string | null>(null);

  const scrollerRef = useRef<HTMLDivElement | null>(null);
  const videoRefs = useRef<Array<HTMLVideoElement | null>>([]);
  const tapTimer = useRef<number | null>(null);
  const lastTap = useRef(0);
  const swiped = useRef<Set<number>>(new Set());

  const toastTimer = useRef<number | null>(null);
  const say = useCallback((text: string) => {
    setToast(text);
    if (toastTimer.current) window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), 1800);
  }, []);

  // 首屏打开打点
  useEffect(() => {
    track("feed_view");
  }, []);

  // 只让当前这屏播放；切屏时上一屏暂停并回到开头
  useEffect(() => {
    videoRefs.current.forEach((el, i) => {
      if (!el) return;
      if (i === active) {
        el.muted = muted;
        const p = el.play();
        if (p && typeof p.catch === "function") p.catch(() => undefined);
      } else {
        el.pause();
        try {
          el.currentTime = 0;
        } catch {
          /* 还没 metadata，忽略 */
        }
      }
    });
    if (!swiped.current.has(active)) {
      swiped.current.add(active);
      const item = items[active];
      if (item) track("feed_swipe", { targetType: "video", targetId: item.id, meta: { index: active } });
    }
  }, [active, muted, items]);

  // 每屏按视口高度算，滑一屏就是一屏（不依赖容器高度，键盘/地址栏变化也不会错位）
  const onScroll = useCallback(() => {
    const el = scrollerRef.current;
    if (!el) return;
    const h = el.clientHeight || 1;
    const idx = Math.round(el.scrollTop / h);
    if (idx !== active && idx >= 0 && idx < items.length) setActive(idx);
    if (idx >= items.length - 2 && hasMore && !loading) {
      setLoading(true);
      void fetch(`/api/feed?offset=${nextOffset}&limit=${PAGE}`)
        .then((r) => r.json())
        .then((data: { ok?: boolean; items?: FeedItem[]; hasMore?: boolean; nextOffset?: number }) => {
          if (data?.ok && Array.isArray(data.items)) {
            setItems((prev) => {
              const seen = new Set(prev.map((p) => p.id));
              return [...prev, ...data.items!.filter((i) => !seen.has(i.id))];
            });
            setHasMore(!!data.hasMore);
            setNextOffset(data.nextOffset ?? nextOffset + (data.items?.length ?? 0));
          }
        })
        .catch(() => undefined)
        .finally(() => setLoading(false));
    }
  }, [active, hasMore, items.length, loading, nextOffset]);

  const like = useCallback(
    async (idx: number) => {
      const item = items[idx];
      if (!item) return;
      if (!currentUserId) {
        say("登录后才能点赞");
        return;
      }
      if (item.liked) {
        setBurst({ key: Date.now(), idx });
        return;
      }
      // 先乐观更新，再以服务端计数为准
      setItems((prev) => prev.map((p, i) => (i === idx ? { ...p, liked: true, likeCount: p.likeCount + 1 } : p)));
      setBurst({ key: Date.now(), idx });
      track("feed_like", { targetType: "video", targetId: item.id });
      try {
        const res = await fetch("/api/reactions", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ videoId: item.id, kind: "like", want: true }),
        });
        const data = await res.json();
        if (res.ok && data?.ok) {
          setItems((prev) =>
            prev.map((p, i) =>
              i === idx ? { ...p, liked: !!data.liked, likeCount: Number(data.likeCount ?? p.likeCount) } : p,
            ),
          );
        } else {
          setItems((prev) => prev.map((p, i) => (i === idx ? { ...p, liked: false, likeCount: Math.max(0, p.likeCount - 1) } : p)));
          say(data?.error ?? "点赞失败");
        }
      } catch {
        setItems((prev) => prev.map((p, i) => (i === idx ? { ...p, liked: false, likeCount: Math.max(0, p.likeCount - 1) } : p)));
        say("网络异常，请重试");
      }
    },
    [currentUserId, items, say],
  );

  /** 单击播放/暂停，双击点赞：268ms 内的第二下算双击 */
  const onSlideClick = useCallback(
    (idx: number) => {
      const now = Date.now();
      if (now - lastTap.current < 268) {
        if (tapTimer.current) window.clearTimeout(tapTimer.current);
        tapTimer.current = null;
        lastTap.current = 0;
        void like(idx);
        return;
      }
      lastTap.current = now;
      if (tapTimer.current) window.clearTimeout(tapTimer.current);
      tapTimer.current = window.setTimeout(() => {
        const el = videoRefs.current[idx];
        if (!el) return;
        if (el.paused) {
          const p = el.play();
          if (p && typeof p.catch === "function") p.catch(() => undefined);
        } else {
          el.pause();
        }
      }, 268);
    },
    [like],
  );

  async function openSheet(idx: number) {
    const item = items[idx];
    if (!item) return;
    setSheet({ idx, videoId: item.id });
    setSheetMsg(null);
    setDraft("");
    setComments([]);
    try {
      const res = await fetch(`/api/videos/${item.id}/comments`);
      const data = await res.json();
      if (res.ok && data?.ok) setComments((data.comments ?? []) as CommentItem[]);
    } catch {
      setSheetMsg("评论没加载出来，稍后再试");
    }
    track("feed_comment", { targetType: "video", targetId: item.id, meta: { open: true } });
  }

  async function sendComment() {
    if (!sheet) return;
    const text = draft.trim();
    if (text.length < 2) {
      setSheetMsg("至少 2 个字");
      return;
    }
    if (!currentUserId) {
      say("登录后才能评论");
      return;
    }
    setCommentBusy(true);
    setSheetMsg(null);
    try {
      const res = await fetch(`/api/videos/${sheet.videoId}/comments`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ content: text }),
      });
      const data = await res.json();
      if (!res.ok || !data?.ok) {
        setSheetMsg(data?.error ?? "发表失败");
        return;
      }
      setComments((prev) => [...prev, data.comment as CommentItem]);
      setDraft("");
      setItems((prev) =>
        prev.map((p, i) => (i === sheet.idx ? { ...p, commentCount: p.commentCount + 1 } : p)),
      );
      setSheetMsg(
        data.pointsAwarded > 0 ? `已发表，+1 积分（当前 ${data.points} 分）` : `已发表（${data.pointsReason || "本次不计分"}）`,
      );
    } catch {
      setSheetMsg("网络异常，请重试");
    } finally {
      setCommentBusy(false);
    }
  }

  /**
   * 「不感兴趣」（v79）：把这条划掉并当场从流里抽走。
   *
   * 不动计数、不写后台 —— 只是「别再给我看这条」。抽走后同一屏会顺次补上后面那条，
   * 不用重新拉整页；确实想反悔的，去「我的 → 不感兴趣的」恢复。
   */
  const mute = useCallback(
    async (idx: number) => {
      const item = items[idx];
      if (!item) return;
      if (!currentUserId) {
        say("登录后才能标「不感兴趣」");
        return;
      }
      setItems((prev) => prev.filter((p) => p.id !== item.id));
      try {
        const res = await fetch("/api/mutes", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ videoId: item.id }),
        });
        const data = await res.json();
        if (!res.ok || !data?.ok) {
          // 失败就放不回去（位置已经变了），只能明说一句，别假装成功
          say(data?.error ?? "没记下来，稍后再试");
          return;
        }
        say("已减少这条 · 我的 → 不感兴趣的 里可恢复");
        track("feed_mute", { targetType: "video", targetId: item.id });
      } catch {
        say("网络异常，请重试");
      }
    },
    [currentUserId, items, say],
  );

  async function share(idx: number) {
    const item = items[idx];
    if (!item) return;
    const url = `${window.location.origin}/watch/${item.id}`;
    track("feed_share", { targetType: "video", targetId: item.id });
    // 桌面上的 navigator.share 常常没有可用目标（还容易不弹就报错），所以只在触屏端用它；
    // 桌面改成复制链接，一定能落地。
    const touchy =
      window.matchMedia("(max-width: 720px)").matches || /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
    if (touchy && typeof navigator.share === "function") {
      try {
        await navigator.share({ title: item.title, url });
        return;
      } catch (err) {
        // 用户自己取消：不提示，别拿「复制失败」打扰他
        if (err instanceof Error && err.name === "AbortError") return;
      }
    }
    try {
      if (!navigator.clipboard) throw new Error("no clipboard");
      await navigator.clipboard.writeText(url);
      say("链接已复制");
    } catch {
      say("复制失败，可长按视频标题复制");
    }
  }

  const total = items.length;
  const progress = useMemo(() => (total ? `${active + 1}/${total}` : "0/0"), [active, total]);

  return (
    <div className="feedwrap">
      <div className="feedtop">
        <Link href="/" className="feedtop-back" aria-label="返回首页">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
            <path d="m15 6-6 6 6 6" />
          </svg>
        </Link>
        <strong>刷片</strong>
        <span className="feedtop-sub">最新交的片 · 上下滑</span>
        <button
          type="button"
          className="feedtop-sound"
          onClick={() => setMuted((m) => !m)}
          aria-label={muted ? "打开声音" : "静音"}
        >
          {muted ? "🔇" : "🔊"}
        </button>
      </div>

      <div ref={scrollerRef} className="feedscroll" onScroll={onScroll}>
        {items.map((item, idx) => (
          <section className="feedslide" key={item.id} data-idx={idx}>
            <div className="feedslide-stage" onClick={() => onSlideClick(idx)}>
              {item.outputAssetId ? (
                <video
                  ref={(el) => {
                    videoRefs.current[idx] = el;
                  }}
                  className="feedvideo"
                  src={`/api/media/${item.outputAssetId}`}
                  poster={item.coverAssetId ? `/api/media/${item.coverAssetId}` : undefined}
                  playsInline
                  loop
                  muted={muted}
                  preload={idx === 0 ? "metadata" : "none"}
                />
              ) : item.coverAssetId ? (
                <>
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img className="feedvideo" src={`/api/media/${item.coverAssetId}`} alt={item.title} />
                  {item.kind === "gallery" ? (
                    <span className="feed-gtag">图集 · {item.imageCount || 1} 张 · 点详情翻</span>
                  ) : null}
                </>
              ) : (
                // 没配图的文字作品：整屏当一页书，标题 + 摘要，点进详情读全文
                <div className="feedtext">
                  <span className="feedtext-tag">文字</span>
                  <h2 className="feedtext-title">{item.title}</h2>
                  <p className="feedtext-body">{item.bodyExcerpt ?? ""}</p>
                  <Link href={`/watch/${item.id}`} className="feedtext-more">
                    读全文 →
                  </Link>
                </div>
              )}

              {burst && burst.idx === idx ? <span key={burst.key} className="fx-heart">❤️</span> : null}

              {!item.liked && idx === active ? (
                <span className="feed-hint">
                  {item.kind === "video" || item.outputAssetId ? "双击点赞 · 单击暂停" : "双击点赞 · 点详情看全"}
                </span>
              ) : null}
            </div>

            <div className="feedmeta">
              <Link href={`/u/${item.authorId}`} className="feedauthor">
                <Avatar nickname={item.authorNickname} avatarUrl={item.authorAvatar} size={30} />
                <span>{item.authorNickname}</span>
              </Link>
              <Link href={`/watch/${item.id}`} className="feedtitle">
                {item.title}
              </Link>
              <div className="feedtags">
                {item.topicTitle ? <span className="feedtag">{item.topicTitle}</span> : null}
                <span className="feedtag dim">
                  {item.kind === "gallery"
                    ? `图集 ${item.imageCount} 张`
                    : item.kind === "text"
                    ? "文字"
                    : item.durationSec
                    ? `${Math.round(item.durationSec)} 秒`
                    : "成片"}
                </span>
                <span className="feedtag dim">
                  {item.width && item.height ? `${item.width}×${item.height}` : ""}
                </span>
              </div>
            </div>

            <div className="feedrail">
              <button type="button" className={item.liked ? "feedbtn on" : "feedbtn"} onClick={() => void like(idx)}>
                <span className="feedbtn-ico">♥</span>
                <small>{fmtCount(item.likeCount)}</small>
              </button>
              <button type="button" className="feedbtn" onClick={() => void openSheet(idx)}>
                <span className="feedbtn-ico">💬</span>
                <small>{fmtCount(item.commentCount)}</small>
              </button>
              <button type="button" className="feedbtn" onClick={() => void share(idx)}>
                <span className="feedbtn-ico">↗</span>
                <small>分享</small>
              </button>
              <Link href={`/watch/${item.id}`} className="feedbtn">
                <span className="feedbtn-ico">◎</span>
                <small>详情</small>
              </Link>
              <button type="button" className="feedbtn feedbtn-mute" onClick={() => void mute(idx)}>
                <span className="feedbtn-ico">✕</span>
                <small>不感兴趣</small>
              </button>
            </div>
          </section>
        ))}

        {hasMore ? (
          <section className="feedslide feedmore">
            <p>{loading ? "正在加载下一批…" : "滑到底会自动加载下一批"}</p>
          </section>
        ) : (
          <section className="feedslide feedmore">
            <p>到头了 —— 这是最新的一批。想再刷，回首页看「创作精选」。</p>
            <Link href="/reels" className="btn btn-ghost">
              去创作精选
            </Link>
          </section>
        )}
      </div>

      <div className="feedprogress">{progress}</div>

      {sheet ? (
        <>
          <div className="feedmask" onClick={() => setSheet(null)} />
          <div className="feedsheet" role="dialog" aria-modal="true" aria-label="评论">
            <div className="feedsheet-grip" />
            <div className="feedsheet-head">
              <strong>评论（{comments.length}）</strong>
              <button type="button" className="btn btn-ghost feedsheet-close" onClick={() => setSheet(null)}>
                关闭
              </button>
            </div>
            <div className="feedsheet-list">
              {comments.length === 0 ? (
                <p className="feedsheet-empty">还没有人评。说清楚哪一镜成立 / 不成立，比一句「好看」有用。</p>
              ) : (
                comments.map((c) => (
                  <article key={c.id} className="feedcomment">
                    <Avatar nickname={c.nickname} avatarUrl={c.avatarUrl} size={22} />
                    <div>
                      <div className="feedcomment-head">
                        <b>{c.nickname}</b>
                        <span>{fmtTime(c.createdAt)}</span>
                      </div>
                      <p>{c.content}</p>
                    </div>
                  </article>
                ))
              )}
            </div>
            <div className="feedsheet-form">
              <textarea
                className="input"
                rows={2}
                maxLength={500}
                value={draft}
                placeholder={currentUserId ? "说说哪一镜、为什么（≥10 字计 1 积分）" : "登录后才能评论"}
                disabled={!currentUserId || commentBusy}
                onChange={(e) => setDraft(e.target.value)}
              />
              <button
                type="button"
                className="btn btn-primary"
                disabled={commentBusy || draft.trim().length < 2}
                onClick={() => void sendComment()}
              >
                {commentBusy ? "发表中…" : "发表"}
              </button>
            </div>
            {sheetMsg ? <p className="feedsheet-msg">{sheetMsg}</p> : null}
          </div>
        </>
      ) : null}

      <div className={toast ? "feedtoast on" : "feedtoast"}>{toast}</div>
    </div>
  );
}
