"use client";

import Link from "next/link";
import { useState } from "react";
import { Avatar } from "@/components/avatar";

export interface CommentItem {
  id: string;
  content: string;
  parentId: string | null;
  likeCount: number;
  createdAt: string | Date;
  userId: string;
  nickname: string;
  avatarUrl?: string | null;
}

function fmtTime(v: string | Date): string {
  const d = typeof v === "string" ? new Date(v) : v;
  const diff = Date.now() - d.getTime();
  if (diff < 60_000) return "刚刚";
  if (diff < 3600_000) return `${Math.floor(diff / 60_000)} 分钟前`;
  if (diff < 86400_000) return `${Math.floor(diff / 3600_000)} 小时前`;
  return `${d.getMonth() + 1}-${String(d.getDate()).padStart(2, "0")} ${String(d.getHours()).padStart(2, "0")}:${String(
    d.getMinutes(),
  ).padStart(2, "0")}`;
}

export function Comments({
  videoId,
  initial,
  currentUserId,
}: {
  videoId: string;
  initial: CommentItem[];
  currentUserId: string | null;
}) {
  const [list, setList] = useState<CommentItem[]>(initial);
  const [text, setText] = useState("");
  const [replyTo, setReplyTo] = useState<{ id: string; nickname: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ tone: "ok" | "warn" | "err"; text: string } | null>(null);

  const len = [...text.trim()].length;

  async function submit() {
    if (!currentUserId) {
      window.location.href = "/login";
      return;
    }
    if (len < 2 || busy) return;
    setBusy(true);
    setMsg(null);
    try {
      const res = await fetch(`/api/videos/${videoId}/comments`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ content: text.trim(), parentId: replyTo?.id }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        setMsg({ tone: "err", text: data.error ?? "发表失败" });
        return;
      }
      setList((prev) => [...prev, data.comment as CommentItem]);
      setText("");
      setReplyTo(null);
      if (data.pointsAwarded > 0) {
        setMsg({ tone: "ok", text: `已发表，+${data.pointsAwarded} 积分（当前 ${data.points} 分，3 分可换 1 次推荐位）` });
      } else {
        setMsg({ tone: "warn", text: `已发表，但没计分：${data.pointsReason || "本次不计分"}` });
      }
    } catch {
      setMsg({ tone: "err", text: "网络异常，请重试" });
    } finally {
      setBusy(false);
    }
  }

  async function remove(id: string) {
    const res = await fetch(`/api/comments/${id}`, { method: "DELETE" });
    const data = await res.json();
    if (res.ok && data.ok) setList((prev) => prev.filter((c) => c.id !== id));
    else setMsg({ tone: "err", text: data.error ?? "删除失败" });
  }

  return (
    <section id="comments" className="card" style={{ marginTop: "var(--space-6)" }}>
      <div className="row" style={{ justifyContent: "space-between" }}>
        <strong style={{ fontSize: "var(--text-sm)" }}>互评区（{list.length}）</strong>
        <span className="muted" style={{ fontSize: "var(--text-xs)" }}>
          评别人 1 条（≥10 字）+1 分 · 3 分换 1 次推荐位
        </span>
      </div>
      <div className="divider" style={{ margin: "var(--space-3) 0" }} />

      {list.length === 0 ? (
        <p className="muted" style={{ fontSize: "var(--text-sm)", margin: 0 }}>
          还没有人评。认真说清"哪个镜头为什么成立/不成立"，比一句"好看"有用得多。
        </p>
      ) : (
        <div className="stack" style={{ gap: "var(--space-3)" }}>
          {list.map((c) => {
            const parentNick = c.parentId ? list.find((x) => x.id === c.parentId)?.nickname : null;
            return (
            <article key={c.id} style={{ borderTop: "1px solid var(--border)", paddingTop: "var(--space-3)" }}>
              <div className="row" style={{ justifyContent: "space-between" }}>
                <span className="row" style={{ alignItems: "center", gap: 8 }}>
                  <Link href={`/u/${c.userId}`} aria-label={`${c.nickname} 的主页`}>
                    <Avatar nickname={c.nickname} avatarUrl={c.avatarUrl} size={24} />
                  </Link>
                  <span style={{ fontSize: "var(--text-sm)" }}>
                    <Link href={`/u/${c.userId}`} style={{ color: "inherit" }}>
                      <strong>{c.nickname}</strong>
                    </Link>
                    {c.parentId ? (
                      <span className="muted"> · 回复 {parentNick ?? "某人"}</span>
                    ) : null}
                  </span>
                </span>
                <span className="row" style={{ gap: "var(--space-3)" }}>
                  <span className="muted" style={{ fontSize: "var(--text-xs)" }}>
                    {fmtTime(c.createdAt)}
                  </span>
                  <button
                    type="button"
                    className="btn btn-ghost"
                    style={{ padding: "2px 8px", fontSize: "var(--text-xs)" }}
                    onClick={() => {
                      if (!currentUserId) {
                        window.location.href = "/login";
                        return;
                      }
                      setReplyTo({ id: c.id, nickname: c.nickname });
                      setMsg(null);
                    }}
                  >
                    回复
                  </button>
                  {currentUserId && currentUserId === c.userId ? (
                    <button
                      type="button"
                      className="btn btn-ghost"
                      style={{ padding: "2px 8px", fontSize: "var(--text-xs)" }}
                      onClick={() => remove(c.id)}
                    >
                      删除
                    </button>
                  ) : null}
                </span>
              </div>
              <p style={{ margin: "6px 0 0", whiteSpace: "pre-wrap", lineHeight: 1.7, fontSize: "var(--text-sm)" }}>
                {c.content}
              </p>
            </article>
            );
          })}
        </div>
      )}

      <div style={{ marginTop: "var(--space-4)" }}>
        {replyTo ? (
          <div
            className="row"
            style={{
              alignItems: "center",
              gap: 8,
              marginBottom: "var(--space-2)",
              padding: "5px 10px",
              borderRadius: 8,
              border: "1px solid var(--border)",
              background: "rgba(226,84,47,0.08)",
              fontSize: "var(--text-xs)",
            }}
          >
            <span className="muted">正在回复</span>
            <strong>{replyTo.nickname}</strong>
            <button
              type="button"
              className="btn btn-ghost"
              style={{ marginLeft: "auto", padding: "1px 8px", fontSize: "var(--text-xs)" }}
              onClick={() => setReplyTo(null)}
            >
              取消
            </button>
          </div>
        ) : null}
        <textarea
          className="input"
          rows={3}
          value={text}
          maxLength={500}
          placeholder={
            currentUserId
              ? replyTo
                ? `回 ${replyTo.nickname}：接着说清楚哪一镜、为什么`
                : "说说你看到的具体问题：景别、轴线、节奏、光比、声音……（≥10 字计 1 分）"
              : "登录后才能评论"
          }
          disabled={!currentUserId || busy}
          onChange={(e) => setText(e.target.value)}
          style={{ width: "100%", resize: "vertical", fontFamily: "inherit" }}
        />
        <div className="row" style={{ justifyContent: "space-between", marginTop: "var(--space-2)" }}>
          <span className="muted" style={{ fontSize: "var(--text-xs)" }}>
            {len}/500
          </span>
          <button type="button" className="btn btn-primary" disabled={busy || len < 2} onClick={submit}>
            {busy ? "发表中…" : !currentUserId ? "去登录" : replyTo ? `回复 ${replyTo.nickname}` : "发表评论"}
          </button>
        </div>
        {msg ? (
          <p
            style={{
              marginTop: "var(--space-2)",
              fontSize: "var(--text-xs)",
              color: msg.tone === "ok" ? "var(--accent, #4ade80)" : msg.tone === "warn" ? "#fbbf24" : "#f87171",
            }}
          >
            {msg.text}
          </p>
        ) : null}
      </div>
    </section>
  );
}
