"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

/**
 * 拉黑开关（需求 F-3.16）：双向生效 —— 拉黑后你俩的主页互相都看不到。
 * 二次点击才真拉黑，避免误触；解除直接生效。
 */
export function BlockButton({ userId, initialBlocked }: { userId: string; initialBlocked: boolean }) {
  const router = useRouter();
  const [blocked, setBlocked] = useState(initialBlocked);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  async function run(next: boolean) {
    setBusy(true);
    setMsg(null);
    try {
      const res = await fetch(`/api/users/${userId}/block`, { method: next ? "POST" : "DELETE" });
      const data = (await res.json()) as { ok?: boolean; error?: string };
      if (!res.ok || !data.ok) throw new Error(data.error ?? "操作没成功");
      setBlocked(next);
      setConfirming(false);
      if (next) {
        setMsg("已拉黑，你们互相看不到主页");
        router.refresh();
      } else {
        router.refresh();
      }
    } catch (err) {
      setMsg((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  if (blocked) {
    return (
      <span className="blk-cell">
        <button type="button" className="blk-btn on" onClick={() => void run(false)} disabled={busy}>
          {busy ? "…" : "已拉黑 · 解除"}
        </button>
        {msg ? <span className="blk-msg">{msg}</span> : null}
      </span>
    );
  }

  return (
    <span className="blk-cell">
      {confirming ? (
        <>
          <button type="button" className="blk-btn danger" onClick={() => void run(true)} disabled={busy}>
            {busy ? "…" : "确定拉黑"}
          </button>
          <button type="button" className="blk-btn" onClick={() => setConfirming(false)} disabled={busy}>
            算了
          </button>
        </>
      ) : (
        <button type="button" className="blk-btn" onClick={() => setConfirming(true)}>
          拉黑
        </button>
      )}
      {msg ? <span className="blk-msg">{msg}</span> : null}
    </span>
  );
}
