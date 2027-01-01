"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

/**
 * 后台审核台的两个按钮（v82）：确认到账 / 不认账。
 *
 * 「确认到账」是唯一会把用户抬成会员的动作，所以必须两下：
 * 第一次点成「确认把这单算成已付？」，第二次才真的改 users.tier ——
 * 点错一次就是白送一年会员，这个代价值得多一次点击。
 */
export function OrderReview({ id, orderNo }: { id: string; orderNo: string }) {
  const router = useRouter();
  const [armed, setArmed] = useState<"confirm" | "reject" | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [done, setDone] = useState("");

  async function send(action: "confirm" | "reject") {
    if (armed !== action) {
      setArmed(action);
      setErr("");
      return;
    }
    setBusy(true);
    try {
      const res = await fetch("/api/admin/orders", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ id, action }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        setErr(data.error ?? "没成功");
        setArmed(null);
        return;
      }
      setArmed(null);
      setDone(action === "confirm" ? "已开通" : "已驳回");
      router.refresh();
    } catch {
      setErr("网络异常，请重试");
      setArmed(null);
    } finally {
      setBusy(false);
    }
  }

  if (done) return <span className="orv-done" data-review-done={orderNo}>{done}</span>;

  return (
    <div className="orv-acts">
      <button
        type="button"
        className="btn"
        data-review-confirm={orderNo}
        disabled={busy}
        onClick={() => send("confirm")}
      >
        {busy && armed === "confirm" ? "开通中…" : armed === "confirm" ? "真的确认到账？" : "确认到账"}
      </button>
      <button
        type="button"
        className="btn btn-ghost"
        data-review-reject={orderNo}
        disabled={busy}
        onClick={() => send("reject")}
      >
        {armed === "reject" ? "真的不认？" : "没收到"}
      </button>
      {err ? <span className="orv-err">{err}</span> : null}
    </div>
  );
}
