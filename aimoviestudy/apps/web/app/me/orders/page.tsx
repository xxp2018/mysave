import Link from "next/link";
import { redirect } from "next/navigation";
import { effectiveTier } from "@repo/shared";
import { getCurrentUser } from "@/lib/auth";
import { PLANS, listMyOrders, yuan } from "@/lib/orders";
import { OrderActions } from "@/components/order-actions";

export const metadata = { title: "我的会员订单 · 取景" };
export const dynamic = "force-dynamic";

function fmtDateTime(d: Date | null): string {
  if (!d) return "—";
  const x = new Date(d);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${x.getFullYear()}-${p(x.getMonth() + 1)}-${p(x.getDate())} ${p(x.getHours())}:${p(x.getMinutes())}`;
}

const TONE: Record<string, string> = {
  pending: "wait",
  submitted: "wait",
  paid: "ok",
  rejected: "bad",
  cancelled: "off",
  expired: "off",
};

/**
 * 我的会员订单（v82）。
 *
 * 放在 /me/orders 而不是塞进 /pro：这一页是「我付过什么、现在算不算会员」，
 * 会员页是「要不要买」—— 两件事混在一起，用户付款后找不到自己的单子。
 */
export default async function MyOrdersPage() {
  const me = await getCurrentUser();
  if (!me) redirect("/login?next=/me/orders");

  const list = await listMyOrders(me.id);
  const isPro = effectiveTier(me) === "pro" || me.role === "admin";
  const waiting = list.filter((o) => o.status === "submitted").length;
  const openPending = list.filter((o) => o.status === "pending").length;
  const spentFen = list.filter((o) => o.status === "paid").reduce((s, o) => s + o.amountFen, 0);

  return (
    <>
      <div className="crumb">
        <Link href="/me">我的</Link>
        <span>/</span>
        <span>会员订单</span>
      </div>

      <h1 className="rp-title">我的会员订单</h1>
      <p className="rp-intro">
        这一页只回答两个问题：我付过什么、现在算不算会员。下单在
        <Link href="/pro"> 会员页 </Link>
        —— 这一版没接支付网关，转账后在下面点「我已完成支付」，管理员确认到账后会员立刻生效。
      </p>

      <div className="rp-sum" data-od-sum>
        <span data-od-member={isPro ? "pro" : "free"}>
          <b>{isPro ? "会员" : "免费版"}</b>
          {me.tierExpiresAt ? `（到 ${fmtDateTime(new Date(me.tierExpiresAt))}）` : isPro ? "（不过期）" : ""}
        </span>
        <span>
          <b>{list.length}</b>张单
        </span>
        <span className={waiting ? "rp-sum-wait" : ""}>
          <b>{waiting}</b>张等管理员确认
        </span>
        {openPending ? (
          <span className="rp-sum-wait">
            <b>{openPending}</b>张待支付
          </span>
        ) : null}
        <span>
          累计付过 <b>{yuan(spentFen)}</b>
        </span>
      </div>

      {list.length === 0 ? (
        <div className="card od-empty" data-orders-empty>
          <b>还没下过单。</b>
          <p className="muted" style={{ margin: "8px 0 0", fontSize: "var(--text-xs)", lineHeight: 1.9 }}>
            免费版能用的东西没少：学习内容、规则诊断、交片、互评、推荐位都免费。要是想开会员（4 套皮肤 +
            深度诊断 30 次/月），月付 {yuan(PLANS.monthly.priceFen)}、年付 {yuan(PLANS.yearly.priceFen)}。
          </p>
          <Link className="btn" href="/pro" style={{ marginTop: 12 }}>
            去看会员
          </Link>
        </div>
      ) : (
        <div className="od-list" data-od-list>
          {list.map((o) => (
            <article key={o.id} className={`od-card od-${TONE[o.status] ?? "off"}`} data-order={o.orderNo} data-order-status={o.status}>
              <div className="od-top">
                <span className="od-plan">{o.planLabel}</span>
                <span className="od-amount">{yuan(o.amountFen)}</span>
                <span className="od-badge" data-order-badge={o.status}>
                  {o.statusLabel}
                </span>
              </div>
              <div className="od-meta">
                <span>
                  单号 <b data-order-no={o.orderNo}>{o.orderNo}</b>
                </span>
                <span>下的时间 {fmtDateTime(o.createdAt)}</span>
                {o.status === "pending" && o.expiresAt ? <span>请在 {fmtDateTime(o.expiresAt)} 前转账</span> : null}
                {o.submittedAt && o.status !== "pending" ? <span>提交凭证 {fmtDateTime(o.submittedAt)}</span> : null}
                {o.periodEnd && o.status === "paid" ? (
                  <span data-order-period>
                    会员 {fmtDateTime(o.periodStart)} → <b>{fmtDateTime(o.periodEnd)}</b>
                  </span>
                ) : null}
              </div>

              {o.status === "pending" ? (
                <>
                  <p className="od-tip">
                    转账时把单号写进备注（这一步省了，对账要靠猜）。转完点「我已完成支付」，管理员确认后就生效。
                  </p>
                  <OrderActions id={o.id} orderNo={o.orderNo} />
                </>
              ) : null}

              {o.status === "submitted" ? <p className="od-tip">凭证收到了，等管理员对一下账。这期间会员还没生效，别急着用皮肤。</p> : null}
              {o.status === "paid" ? <p className="od-tip">这单已经算过了。到期自动回落免费版，不会自动扣款。</p> : null}
              {o.status === "rejected" ? (
                <p className="od-tip">没对到账{o.note ? `：${o.note}` : "，可能备注里没有单号"}。要的话再下一单，别重复转账。</p>
              ) : null}
              {o.status === "expired" ? <p className="od-tip">超过 30 分钟没付，这张单自己过期了。要买的话重新下一张。</p> : null}
              {o.status === "cancelled" ? <p className="od-tip">你自己取消的。想买随时再下。</p> : null}

              {o.status === "rejected" || o.status === "expired" || o.status === "cancelled" ? (
                <Link className="od-link" href="/pro">
                  再下一单 ↗
                </Link>
              ) : null}
            </article>
          ))}
        </div>
      )}

      <p className="muted" style={{ marginTop: 20, fontSize: "var(--text-xs)", lineHeight: 1.9 }}>
        对账口径写在这：金额存整数分、单号 QJ+日期+6 位随机、同一档还有待支付的单不会重复开、续费从原到期时间往后接。
        这一版没有退款流程，转错账找管理员人工处理。
      </p>
    </>
  );
}
