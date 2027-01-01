"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

/**
 * 点「跑一次深度诊断」：POST /api/diagnosis level=deep → 服务端拿最新指标算完直接回 done。
 * 不做轮询：深度诊断复用已经量好的 metrics，不跑 ffmpeg，返回就是结论。
 */
export function DeepDiagnoseButton({
  videoId,
  used,
  limit,
  needMember,
}: {
  videoId: string;
  used: number;
  limit: number;
  needMember: boolean;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const [err, setErr] = useState("");

  async function run() {
    setBusy(true);
    setErr("");
    setMsg("");
    try {
      const res = await fetch("/api/diagnosis", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ videoId, level: "deep" }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok) {
        setErr(data.error ?? "深度诊断没跑起来");
        const exits: string[] = data.exits ?? [];
        if (exits.length) setMsg(`还可以：${exits.join("；")}`);
        return;
      }
      setMsg("算好了，往下就是逐镜结果");
      router.refresh();
    } catch {
      setErr("网络异常，稍后再试");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="dgbar">
      <button type="button" className="btn btn-primary btn-sm" onClick={run} disabled={busy} data-deep-run>
        {busy ? "正在逐镜算…" : needMember ? "深度诊断（会员）" : "跑一次深度诊断"}
      </button>
      <span className="muted" style={{ fontSize: 12 }}>
        {needMember
          ? "免费版的结构反馈不限额；深度版按每一镜给判定，会员每月 30 次"
          : `本月已用 ${used}/${limit} 次 · 复用已量好的指标，几秒出结果`}
      </span>
      {msg ? <span style={{ fontSize: 12, opacity: 0.8 }}>{msg}</span> : null}
      {err ? <span style={{ fontSize: 12, color: "var(--danger)" }} data-deep-err>{err}</span> : null}
    </div>
  );
}
