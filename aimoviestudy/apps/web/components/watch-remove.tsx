"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

/**
 * 观看历史里的「移出」（v78）：一条一条删，或一次清空。
 * 先改文案再发请求（两步），和后台处置/举报一个手感：手滑点一下不会真删。
 */
export function WatchRemove({ videoId, all = false }: { videoId?: string; all?: boolean }) {
  const router = useRouter();
  const [armed, setArmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  async function run() {
    if (!armed) {
      setArmed(true);
      // 4 秒没跟进就复原，免得一直停在「确认」状态上
      window.setTimeout(() => setArmed(false), 4000);
      return;
    }
    setBusy(true);
    setMsg(null);
    try {
      const q = all ? "all=1" : `videoId=${encodeURIComponent(videoId ?? "")}`;
      const res = await fetch(`/api/watches?${q}`, { method: "DELETE" });
      const data = await res.json();
      if (!res.ok || !data?.ok) {
        setMsg(data?.error ?? "没删掉，稍后再试");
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

  const label = all ? (armed ? "再点一次清空" : "清空历史") : armed ? "再点一次移出" : "移出";

  return (
    <span className="wl-act">
      <button
        type="button"
        className={`wl-btn ${armed ? "arm" : ""}`}
        data-watch-remove={all ? "all" : videoId}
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
