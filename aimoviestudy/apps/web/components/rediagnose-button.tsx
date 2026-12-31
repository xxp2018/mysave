"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";

type State = "idle" | "queued" | "running" | "done" | "failed";

/** 作者手动重跑看片诊断：POST 拿 jobId → 轮询 → 完成后刷新页面拿新卡 */
export function RediagnoseButton({
  videoId,
  initialStatus,
}: {
  videoId: string;
  initialStatus?: string | null;
}) {
  const router = useRouter();
  const [state, setState] = useState<State>((initialStatus as State) ?? "idle");
  const [err, setErr] = useState("");
  const [note, setNote] = useState("");
  const [jobId, setJobId] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
  }, []);

  // 进来时任务已经在我们手里（比如刷新页面）：没有 jobId 就定时刷新页面看结果
  useEffect(() => {
    if (jobId) return;
    if (state !== "queued" && state !== "running") return;
    const t = setTimeout(() => router.refresh(), 5000);
    return () => clearTimeout(t);
  }, [jobId, state, router]);

  async function poll(jobId: string) {
    try {
      const res = await fetch(`/api/diagnosis/${jobId}`, { cache: "no-store" });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        // 410 = 这条 job 被更新的一版取代（诊断只留最新一条）：不是失败，刷新就能看到新结论
        if (res.status === 410 || data.superseded) {
          setState("done");
          setNote("已更新（这版被更新的一版取代）");
          router.refresh();
          return;
        }
        setState("failed");
        setErr(data.error ?? "诊断失败");
        return;
      }
      setState(data.status as State);
      if (data.status === "done") {
        setNote("已更新");
        router.refresh();
        return;
      }
      if (data.status === "failed") {
        setErr(data.error ?? "诊断失败");
        return;
      }
      timer.current = setTimeout(() => poll(jobId), 1800);
    } catch {
      setState("failed");
      setErr("拿不到诊断进度，稍后再试");
    }
  }

  async function run() {
    setErr("");
    setNote("");
    setState("queued");
    try {
      const res = await fetch("/api/diagnosis", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ videoId, level: "basic" }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        setState("failed");
        setErr(data.error ?? "提交失败");
        return;
      }
      setState(data.status as State);
      setJobId(data.jobId);
      poll(data.jobId);
    } catch {
      setState("failed");
      setErr("网络异常，请重试");
    }
  }

  const busy = state === "queued" || state === "running";

  return (
    <div className="row" style={{ marginTop: 14, gap: 10, alignItems: "center", flexWrap: "wrap" }}>
      <button type="button" className="btn btn-ghost" onClick={run} disabled={busy}>
        {busy ? "诊断中…" : state === "done" ? "再诊断一次" : "重新诊断这条片"}
      </button>
      <span className="muted" style={{ fontSize: 12 }}>
        {busy
          ? "正在抽帧量指标：切镜、亮度、画面变化量，通常 5–15 秒"
          : note || "免费基础版不限额；同一版本重复诊断不会改结论，但能确认改动有没有生效"}
      </span>
      {err ? <span style={{ fontSize: 12, color: "var(--danger)" }}>{err}</span> : null}
    </div>
  );
}
