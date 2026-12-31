"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

/**
 * 点赞 / 收藏。两个都是「点第二次取消」，乐观更新，失败回滚。
 * 没登录时点一下直接跳登录页，不弹提示——省一次点击。
 */
export function ReactionBar({
  videoId,
  initialLiked,
  initialFavorited,
  likeCount,
  signedIn,
}: {
  videoId: string;
  initialLiked: boolean;
  initialFavorited: boolean;
  likeCount: number;
  signedIn: boolean;
}) {
  const router = useRouter();
  const [liked, setLiked] = useState(initialLiked);
  const [favorited, setFavorited] = useState(initialFavorited);
  const [count, setCount] = useState(likeCount);
  const [busy, setBusy] = useState<"like" | "favorite" | null>(null);
  const [msg, setMsg] = useState<string | null>(null);

  async function toggle(kind: "like" | "favorite") {
    if (!signedIn) {
      router.push("/login");
      return;
    }
    if (busy) return;
    setBusy(kind);
    setMsg(null);

    const prev = { liked, favorited, count };
    if (kind === "like") {
      setLiked(!liked);
      setCount((n) => Math.max(0, n + (liked ? -1 : 1)));
    } else {
      setFavorited(!favorited);
    }

    try {
      const res = await fetch("/api/reactions", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ videoId, kind }),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        error?: string;
        liked?: boolean;
        favorited?: boolean;
        likeCount?: number;
      };
      if (!res.ok || !data.ok) throw new Error(data.error ?? "没成功");
      if (kind === "like") {
        setLiked(!!data.liked);
        setCount(data.likeCount ?? prev.count);
      } else {
        setFavorited(!!data.favorited);
        setMsg(data.favorited ? "收进「我收藏的」了" : "已取消收藏");
      }
    } catch (err) {
      setLiked(prev.liked);
      setFavorited(prev.favorited);
      setCount(prev.count);
      setMsg((err as Error).message);
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="reactrow">
      <button
        type="button"
        className={`react-btn${liked ? " on" : ""}`}
        onClick={() => void toggle("like")}
        disabled={busy === "like"}
        aria-pressed={liked}
      >
        <svg width="15" height="15" viewBox="0 0 24 24" fill={liked ? "currentColor" : "none"} stroke="currentColor" strokeWidth="1.6">
          <path d="M7 10v10H4V10h3zm3 10V10l3.5-6.5a1.7 1.7 0 0 1 3.1 1.2L15.5 9H19a2 2 0 0 1 2 2.3l-1 6.4A2 2 0 0 1 18 19h-8z" />
        </svg>
        {liked ? "已赞" : "点赞"}
        <b>{count}</b>
      </button>

      <button
        type="button"
        className={`react-btn${favorited ? " on" : ""}`}
        onClick={() => void toggle("favorite")}
        disabled={busy === "favorite"}
        aria-pressed={favorited}
      >
        <svg width="15" height="15" viewBox="0 0 24 24" fill={favorited ? "currentColor" : "none"} stroke="currentColor" strokeWidth="1.6">
          <path d="M6 3h12v18l-6-4.5L6 21V3z" />
        </svg>
        {favorited ? "已收藏" : "收藏"}
      </button>

      {msg ? <span className="react-msg">{msg}</span> : null}
    </div>
  );
}
