"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

const REASONS = ["违法违规", "色情低俗", "血腥暴力", "侵权盗用", "AI 内容未标识", "广告引流", "其他"];

/**
 * 举报：点开就地展开一张小面板，选原因 + 一句说明，提交后收起。
 * 不做弹层，是为了不打断看片；举报结果不回推给你，处理结果看这条片子还在不在。
 */
export function ReportButton({ targetType, targetId }: { targetType: "video" | "comment"; targetId: string }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [detail, setDetail] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  async function submit() {
    if (!reason) {
      setMsg("先选一个原因");
      return;
    }
    setBusy(true);
    setMsg(null);
    try {
      const res = await fetch("/api/reports", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ targetType, targetId, reason, detail }),
      });
      if (res.status === 401) {
        router.push("/login");
        return;
      }
      const data = (await res.json()) as { ok?: boolean; already?: boolean; error?: string };
      if (!res.ok || !data.ok) {
        setMsg(data.error ?? "提交失败，再试一次");
        return;
      }
      setDone(true);
      setOpen(false);
    } catch {
      setMsg("网络中断，再试一次");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="reportbox">
      <button
        type="button"
        className="report-toggle"
        onClick={() => {
          setOpen((v) => !v);
          setMsg(null);
        }}
        aria-expanded={open}
      >
        {done ? "已举报，等待处理" : open ? "收起举报" : "举报这条片"}
      </button>

      {done ? (
        <p className="report-note">
          已收到。同一个对象 24 小时内只记一次；处理结果不单独通知，片子被下架就是处理了。
        </p>
      ) : null}

      {open && !done ? (
        <div className="reportpanel">
          <div className="reportreasons">
            {REASONS.map((r) => (
              <button
                key={r}
                type="button"
                className={`chip${reason === r ? " on" : ""}`}
                onClick={() => setReason(r)}
              >
                {r}
              </button>
            ))}
          </div>
          <textarea
            className="input reportdetail"
            rows={2}
            maxLength={300}
            placeholder="补充一句：哪一秒、哪句话有问题（选填）"
            value={detail}
            onChange={(e) => setDetail(e.target.value)}
          />
          <div className="reportrow">
            <button type="button" className="btn btn-primary btn-sm" disabled={busy} onClick={submit}>
              {busy ? "提交中…" : "提交举报"}
            </button>
            <span className="report-note">
              恶意举报会被记在你自己名下，别拿来吵架。
            </span>
          </div>
          {msg ? <p className="report-err">{msg}</p> : null}
        </div>
      ) : null}
    </div>
  );
}
