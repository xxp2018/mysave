"use client";

import Link from "next/link";
import { useState } from "react";
import { ParamChips, usePromptActions, type PromptView } from "@/components/prompt-card";

/**
 * 套餐详情的操作区（v89）
 * 三个动作分开：套用（拷进剪贴板 + 计数 + 跳创作台）、收藏（toggle）、复制全文（不计数，纯工具）。
 */
export function PromptDetailActions({ p }: { p: PromptView }) {
  const { apply, busy, msg, err } = usePromptActions();
  const [liked, setLiked] = useState(p.liked);
  const [likes, setLikes] = useState(p.likeCount);
  const [likeBusy, setLikeBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [copyNote, setCopyNote] = useState<string | null>(null);

  async function toggle() {
    if (likeBusy) return;
    setLikeBusy(true);
    try {
      const res = await fetch(`/api/prompts/${p.id}/like`, { method: "POST" });
      const data = (await res.json().catch(() => ({}))) as { ok?: boolean; liked?: boolean; likeCount?: number };
      if (res.ok && data.ok) {
        setLiked(!!data.liked);
        setLikes(Number(data.likeCount ?? likes));
      }
    } finally {
      setLikeBusy(false);
    }
  }

  async function copyAll() {
    try {
      await navigator.clipboard.writeText(p.body);
      setCopied(true);
      setCopyNote(null);
      setTimeout(() => setCopied(false), 1600);
    } catch {
      // 浏览器可能不给写剪贴板（非 https、权限被拒）——别假装成功了
      setCopied(false);
      setCopyNote("浏览器没让写剪贴板，直接选中上面的正文复制也一样");
    }
  }

  return (
    <>
      <div className="pm-actions">
        <button type="button" className="btn btn-primary" onClick={() => void apply(p.id, p.body)} disabled={busy}>
          {busy ? "正在套用…" : "一键套用 · 去创作台"}
        </button>
        <button
          type="button"
          className={`btn btn-ghost${liked ? " pm-liked" : ""}`}
          onClick={() => void toggle()}
          disabled={likeBusy}
          aria-pressed={liked}
        >
          {liked ? "已收藏" : "收藏这套"}
        </button>
        <button type="button" className="btn btn-ghost" onClick={() => void copyAll()}>
          {copied ? "已复制全文" : "只复制全文"}
        </button>
        <span className="pm-count">
          {likes} 收藏 · {p.copyCount} 次套用
        </span>
      </div>
      <p className="muted" style={{ margin: "8px 0 0", fontSize: 12.5, lineHeight: 1.8 }}>
        套用会把全文取到（浏览器允许时也放进剪贴板），然后带你去创作台 —— 分镜稿里贴着改，改完照常回填交片。
        {copyNote ? ` ${copyNote}` : ""}
        {msg ? ` ${msg}` : ""}
        {err ? ` ${err}` : ""}
      </p>
    </>
  );
}

/** 详情页顶部那排参数（服务端渲染，和卡片共用同一套 chips） */
export function PromptDetailParams({ p }: { p: PromptView }) {
  return <ParamChips p={p} />;
}
