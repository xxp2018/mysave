"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

/**
 * 「不感兴趣的」里的恢复（v79）：一条一条恢复，或一次全恢复。
 * 和 v78 观看历史的移出一个手感 —— 先换文案再发请求，手滑点一下不会真恢复。
 */
export function MuteRestore({ videoId, all = false }: { videoId?: string; all?: boolean }) {
  const router = useRouter();
  const [armed, setArmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  async function run() {
    if (!armed) {
      setArmed(true);
      window.setTimeout(() => setArmed(false), 4000);
      return;
    }
    setBusy(true);
    setMsg(null);
    try {
      const q = all ? "all=1" : `videoId=${encodeURIComponent(videoId ?? "")}`;
      const res = await fetch(`/api/mutes?${q}`, { method: "DELETE" });
      const data = await res.json();
      if (!res.ok || !data?.ok) {
        setMsg(data?.error ?? "没恢复成，稍后再试");
        setArmed(false);
        return;
      }
      router.refresh();
    } catch {
      setMsg("网络异常，请重试");
      setArmed(false);
    } finally {
      setBusy(false);
    }
  }

  const label = all ? (armed ? "再点一次全恢复" : "全部恢复") : armed ? "再点一次恢复" : "恢复";

  return (
    <span className="wl-act">
      <button
        type="button"
        className={`wl-btn ${armed ? "arm" : ""}`}
        data-mute-restore={all ? "all" : videoId}
        data-armed={armed ? "1" : "0"}
        disabled={busy}
        onClick={() => void run()}
      >
        {busy ? "处理中…" : label}
      </button>
      {msg ? <span className="wl-msg">{msg}</span> : null}
    </span>
  );
}
