"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

/** 作者在详情页把自己的作品推到「互评推荐」位：3 积分 → 24 小时 */
export function BoostButton({
  videoId,
  points,
  boostUntil,
}: {
  videoId: string;
  points: number;
  boostUntil: string | null;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [until, setUntil] = useState<string | null>(boostUntil);
  const [left, setLeft] = useState(points);

  const active = until ? new Date(until).getTime() > Date.now() : false;

  async function boost() {
    setBusy(true);
    setErr("");
    try {
      const res = await fetch("/api/boost", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ videoId }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        setErr(data.error ?? "兑换失败");
        return;
      }
      setLeft(data.points);
      setUntil(data.boostUntil);
      router.refresh();
    } catch {
      setErr("网络异常，请重试");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="card" style={{ marginTop: "var(--space-4)" }}>
      <div className="row" style={{ justifyContent: "space-between" }}>
        <strong style={{ fontSize: "var(--text-sm)" }}>互评推荐位</strong>
        <span className="muted" style={{ fontSize: "var(--text-xs)" }}>
          我的积分 {left}
        </span>
      </div>
      <p className="muted" style={{ fontSize: "var(--text-xs)", lineHeight: 1.7, marginBottom: 0 }}>
        {active
          ? `正在推荐中，到 ${new Date(until!).toLocaleString("zh-CN", { hour12: false })} 结束。`
          : "3 积分换 24 小时首页「互评推荐」曝光。积分来自认真评别人的片子（每条 ≥10 字 +1，24 小时最多 5 分）。"}
      </p>
      {!active ? (
        <div className="row" style={{ marginTop: "var(--space-3)" }}>
          <button type="button" className="btn btn-primary" onClick={boost} disabled={busy || left < 3}>
            {busy ? "兑换中…" : left < 3 ? `还差 ${3 - left} 分` : "花 3 积分上推荐位"}
          </button>
          {err ? <span style={{ fontSize: "var(--text-xs)", color: "#f87171" }}>{err}</span> : null}
        </div>
      ) : null}
    </div>
  );
}
