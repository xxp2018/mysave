"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

/**
 * 主页置顶开关（需求 F-3.13）：手边这几个字比去设置页翻逻辑更省事，
 * 点一下置顶 / 再点取消，三个位子满了会收到接口的明确提示。
 */
export function VideoPinToggle({
  videoId,
  pinned,
  disabled,
  disabledHint,
}: {
  videoId: string;
  pinned: boolean;
  disabled?: boolean;
  disabledHint?: string;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  async function toggle() {
    if (busy) return;
    setBusy(true);
    setMsg(null);
    try {
      const res = await fetch(`/api/videos/${videoId}/pin`, {
        method: pinned ? "DELETE" : "POST",
        headers: { "content-type": "application/json" },
        body: pinned ? undefined : JSON.stringify({}),
      });
      const data = (await res.json()) as { ok?: boolean; error?: string };
      if (!res.ok || !data.ok) throw new Error(data.error ?? "没置顶成功");
      router.refresh();
    } catch (err) {
      setMsg((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <span className="pin-cell">
      <button
        type="button"
        className={`pin-btn${pinned ? " on" : ""}`}
        onClick={() => void toggle()}
        disabled={busy || disabled}
        title={disabled ? disabledHint : pinned ? "取消置顶" : "置顶到主页最上面（最多 3 条）"}
      >
        {busy ? "…" : pinned ? "已置顶" : "置顶"}
      </button>
      {msg ? <span className="pin-err">{msg}</span> : null}
    </span>
  );
}
