"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";

export interface PlanCard {
  key: string;
  label: string;
  tagline: string;
  priceLabel: string;
  perks: string[];
}

interface CreatedOrder {
  id: string;
  orderNo: string;
  planLabel: string;
  statusLabel: string;
  amountLabel: string;
}

/**
 * /pro 的下单区（v82）。
 *
 * 支付通道没接，所以这里的动作只有「下一单」，不下单也能先看会员权益。
 * 下单成功就地把订单号亮出来 —— 用户要拿这个号去转账备注里写，藏起来等于没有。
 */
export function MemberPlans({
  plans,
  signedIn,
  isPro,
  memberNote,
}: {
  plans: PlanCard[];
  signedIn: boolean;
  isPro: boolean;
  memberNote: string;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState("");
  const [created, setCreated] = useState<CreatedOrder | null>(null);
  const [submitted, setSubmitted] = useState(false);
  const [reused, setReused] = useState(false);

  async function order(plan: string) {
    setBusy(plan);
    setErr("");
    try {
      const res = await fetch("/api/orders", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ plan }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        setErr(res.status === 401 ? "请先登录再下单" : (data.error ?? "下单没成功"));
        return;
      }
      const o = data.order;
      setCreated({
        id: o.id,
        orderNo: o.orderNo,
        planLabel: o.planLabel,
        statusLabel: o.statusLabel,
        amountLabel: `¥${Math.round(o.amountFen / 100)}`,
      });
      setReused(!!data.reused);
      setSubmitted(o.status === "submitted");
      router.refresh();
    } catch {
      setErr("网络异常，请重试");
    } finally {
      setBusy(null);
    }
  }

  async function submitProof() {
    if (!created) return;
    setBusy("submit");
    setErr("");
    try {
      const res = await fetch("/api/orders", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ id: created.id, action: "submit" }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        setErr(data.error ?? "提交没成功");
        return;
      }
      setSubmitted(true);
      router.refresh();
    } catch {
      setErr("网络异常，请重试");
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="mp-wrap">
      <div className="mp-state" data-member-state={isPro ? "pro" : "free"}>
        {isPro ? <b>你现在是会员。</b> : <b>你现在是免费版。</b>}
        <span className="muted"> {memberNote}</span>
      </div>

      <div className="mp-plans">
        {plans.map((p) => (
          <div className="mp-plan" key={p.key} data-plan-card={p.key}>
            <div className="mp-plan-top">
              <span className="mp-plan-name">{p.label}</span>
              <span className="mp-plan-price">{p.priceLabel}</span>
            </div>
            <p className="mp-plan-tag">{p.tagline}</p>
            <ul className="mp-perks">
              {p.perks.map((x) => (
                <li key={x}>{x}</li>
              ))}
            </ul>
            <button
              type="button"
              className={p.key === "yearly" ? "btn" : "btn btn-ghost"}
              style={{ width: "100%" }}
              data-plan={p.key}
              disabled={busy !== null}
              onClick={() => order(p.key)}
            >
              {busy === p.key ? "下单中…" : isPro ? `续这一档（${p.label}）` : `选${p.label}下单`}
            </button>
          </div>
        ))}
      </div>

      {!signedIn ? (
        <p className="mp-hint" data-plan-guest>
          还没登录，按钮点下去会提示先登录。
          <Link href="/login?next=/pro"> 去登录 ↗</Link>
        </p>
      ) : null}

      {created ? (
        <div className="mp-made" data-order-made={created.id}>
          <div className="mp-made-head">
            <b>{reused ? "这一档你还有一张没付的单，直接接着用" : "下单了"}</b>
            <span className="mp-made-no" data-order-no={created.orderNo}>
              {created.orderNo}
            </span>
          </div>
          <p className="mp-made-body">
            {created.planLabel} · {created.amountLabel} · 现在状态是「{submitted ? "已提交凭证，等确认" : created.statusLabel}
            」。
            <br />
            转账时把订单号写进备注，然后回来点下面这个按钮；管理员确认到账后会员立刻生效（这版没接支付网关，靠人工对账）。
          </p>
          <div className="mp-made-row">
            <button
              type="button"
              className="btn"
              data-order-submit-proof
              disabled={submitted || busy !== null}
              onClick={submitProof}
            >
              {submitted ? "已提交，等确认" : busy === "submit" ? "提交中…" : "我已完成支付"}
            </button>
            <Link className="btn btn-ghost" href="/me/orders" data-order-mine>
              去我的订单 ↗
            </Link>
          </div>
        </div>
      ) : null}

      {err ? (
        <p className="mp-err" data-plan-err>
          {err}
        </p>
      ) : null}
    </div>
  );
}
