"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

/**
 * 我的订单行内动作（v82）。
 *
 * 两个动作都要点两下：第一次把按钮换成「真的吗」，第二次才发请求。
 * 不用 window.confirm —— 无头浏览器里弹窗会卡住自动化，而且手机上那个原生弹窗很难看。
 */
export function OrderActions({ id, orderNo }: { id: string; orderNo: string }) {
  const router = useRouter();
  const [armed, setArmed] = useState<"submit" | "cancel" | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");

  async function send(action: "submit" | "cancel") {
    if (armed !== action) {
      setArmed(action);
      setErr("");
      return;
    }
    setBusy(true);
    try {
      const res = await fetch("/api/orders", {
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
      router.refresh();
    } catch {
      setErr("网络异常，请重试");
      setArmed(null);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="od-acts">
      <button
        type="button"
        className="btn"
        data-order-submit={orderNo}
        disabled={busy}
        onClick={() => send("submit")}
      >
        {busy && armed === "submit" ? "提交中…" : armed === "submit" ? "确认已转账？" : "我已完成支付"}
      </button>
      <button
        type="button"
        className="btn btn-ghost"
        data-order-cancel={orderNo}
        disabled={busy}
        onClick={() => send("cancel")}
      >
        {armed === "cancel" ? "真的不要了？" : "取消这一单"}
      </button>
      {err ? <span className="od-err">{err}</span> : null}
    </div>
  );
}
