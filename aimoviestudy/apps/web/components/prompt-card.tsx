"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";

/** 套餐墙卡片与详情共用的一份数据（服务端序列化后传进来，Date 已转成字符串） */
export interface PromptView {
  id: string;
  title: string;
  body: string;
  preview: string;
  authorId: string;
  authorName: string | null;
  authorAvatar: string | null;
  tool: string;
  aspect: string;
  durationSec: number | null;
  shots: number | null;
  copyCount: number;
  likeCount: number;
  liked: boolean;
  samples: { id: string; title: string; coverAssetId: string | null; authorName: string | null }[];
  createdAt: string;
  /** 详情页才有：当前是否公开（作者编辑面板据此初始化） */
  visibility?: "public" | "private";
}

/** 参数 chips：工具 / 画幅 / 时长 / 镜数，缺的不显示（别给人看「— 秒」） */
export function ParamChips({ p }: { p: PromptView }) {
  return (
    <div className="pm-params">
      {p.tool ? <span className="pm-chip">写法：{p.tool}</span> : null}
      {p.aspect ? <span className="pm-chip">{p.aspect}</span> : null}
      {p.durationSec ? <span className="pm-chip">合计 {p.durationSec} 秒</span> : null}
      {p.shots ? <span className="pm-chip">{p.shots} 镜</span> : null}
      {p.samples.length > 0 ? <span className="pm-chip">实测 {p.samples.length} 条</span> : null}
    </div>
  );
}

/**
 * 套用 = 把全文拷进剪贴板 + copyCount +1 + 带着这份套餐去创作台。
 * 为什么要跳创作台：PRD 的硬约束是「复制 → 切到自己的 App → 回来粘贴上传」三步内完成，
 * 这里把最后一步直接送到创作台，少一次找入口。
 */
export function usePromptActions() {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  async function apply(id: string, body: string) {
    if (busy) return;
    setBusy(true);
    setErr(null);
    setMsg(null);
    try {
      // 先把全文放剪贴板：手机上「复制」比「跳页再看一遍」更符合真实动作
      await navigator.clipboard.writeText(body).catch(() => undefined);
      const res = await fetch(`/api/prompts/${id}/copy`, { method: "POST" });
      if (!res.ok) {
        setErr("套用没成功，稍后再试");
        return;
      }
      setMsg("已取到全文，带你去创作台");
      router.push(`/upload?fromPrompt=${id}`);
    } catch {
      setErr("网络不太好，再点一次");
    } finally {
      setBusy(false);
    }
  }

  return { apply, busy, msg, err, setMsg, setErr };
}

export function PromptCard({ p }: { p: PromptView }) {
  const { apply, busy, msg, err } = usePromptActions();
  const [liked, setLiked] = useState(p.liked);
  const [likes, setLikes] = useState(p.likeCount);
  const [likeBusy, setLikeBusy] = useState(false);

  async function toggle() {
    if (likeBusy) return;
    setLikeBusy(true);
    try {
      const res = await fetch(`/api/prompts/${p.id}/like`, { method: "POST" });
      const data = (await res.json().catch(() => ({}))) as { ok?: boolean; liked?: boolean; likeCount?: number; error?: string };
      if (res.ok && data.ok) {
        setLiked(!!data.liked);
        setLikes(Number(data.likeCount ?? likes));
      }
    } finally {
      setLikeBusy(false);
    }
  }

  return (
    <article className="pm-card">
      <h2>
        <Link href={`/prompts/${p.id}`}>{p.title}</Link>
      </h2>
      <div className="pm-author">
        {p.authorAvatar ? (
          <img src={p.authorAvatar} alt="" />
        ) : (
          <span className="pm-ava" aria-hidden />
        )}
        <Link href={`/u/${p.authorId}`} style={{ color: "inherit", textDecoration: "none" }}>
          {p.authorName ?? "一位同学"}
        </Link>
        <span>· {p.createdAt}</span>
      </div>
      <ParamChips p={p} />
      <p className="pm-preview">{p.preview}</p>
      <div className="pm-foot">
        <button type="button" className="btn btn-primary btn-sm" onClick={() => void apply(p.id, p.body)} disabled={busy}>
          {busy ? "正在套用…" : "一键套用"}
        </button>
        <button
          type="button"
          className={`btn btn-ghost btn-sm${liked ? " pm-liked" : ""}`}
          onClick={() => void toggle()}
          disabled={likeBusy}
          aria-pressed={liked}
        >
          {liked ? "已收藏" : "收藏"}
        </button>
        <span className="pm-count">
          {likes} 收藏 · {p.copyCount} 次套用
        </span>
      </div>
      {msg ? <span className="pm-msg">{msg}</span> : null}
      {err ? <span className="pm-msg is-err">{err}</span> : null}
    </article>
  );
}
