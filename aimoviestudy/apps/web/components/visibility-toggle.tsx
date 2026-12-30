"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

/** 作者在播放页上直接切换「公开 / 仅自己可见」 */
export function VisibilityToggle({ videoId, visibility }: { videoId: string; visibility: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const isPrivate = visibility === "private";

  async function flip() {
    setBusy(true);
    setErr("");
    try {
      const res = await fetch(`/api/videos/${videoId}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ visibility: isPrivate ? "public" : "private" }),
      });
      const data = (await res.json()) as { ok?: boolean; error?: string };
      if (!res.ok || !data.ok) {
        setErr(data.error ?? "改不了，等一下再试");
        return;
      }
      router.refresh();
    } catch {
      setErr("网络错误，等一下再试");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="visrow">
      <span className={`dtag${isPrivate ? " t-same" : " t-better"}`}>{isPrivate ? "仅自己可见" : "公开"}</span>
      <span className="visrow-note">
        {isPrivate ? "只有你拿着链接能打开，不进首页和创作精选" : "已进首页信息流与创作精选，别人能看能评"}
      </span>
      <button type="button" className="btn btn-ghost btn-sm" onClick={() => void flip()} disabled={busy}>
        {busy ? "改…" : isPrivate ? "改成公开" : "改为仅自己可见"}
      </button>
      {err ? <span className="error" style={{ fontSize: 12 }}>{err}</span> : null}
    </div>
  );
}
