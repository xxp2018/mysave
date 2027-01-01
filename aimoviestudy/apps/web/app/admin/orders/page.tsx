import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { eq } from "drizzle-orm";
import { db } from "@repo/db";
import { orders, users } from "@repo/db/schema";
import { getCurrentUser } from "@/lib/auth";
import { listOrdersForReview, orderStats, yuan } from "@/lib/orders";
import { OrderReview } from "@/components/order-review";

export const metadata = { title: "会员订单审核 · 取景" };
export const dynamic = "force-dynamic";

function fmt(d: Date | null): string {
  if (!d) return "—";
  const x = new Date(d);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${p(x.getMonth() + 1)}-${p(x.getDate())} ${p(x.getHours())}:${p(x.getMinutes())}`;
}

/**
 * 后台会员审核台（v82）。
 *
 * 只有 admin 能进来（moderator 不行：能抬手给一个人开一年会员的权限，不该和「删评论」同级）。
 * 这一页的每一个「确认到账」都会改 users.tier 并写 audit_logs，是整套会员链路唯一的人工关口。
 */
export default async function AdminOrdersPage() {
  const me = await getCurrentUser();
  if (!me) redirect("/login?next=/admin/orders");
  if (me.role !== "admin") notFound();

  const [{ pending, recent }, stats] = await Promise.all([listOrdersForReview(), orderStats()]);

  // 队列里要显示是谁的单、昵称和邮箱：对账靠人眼，光有订单号认不出人
  const ownerRows = await db
    .select({ id: orders.id, nickname: users.nickname, email: users.email })
    .from(orders)
    .leftJoin(users, eq(users.id, orders.userId))
    .where(eq(orders.status, "submitted"))
    .limit(60);
  const ownerOf = new Map(ownerRows.map((r) => [r.id, r]));

  return (
    <>
      <div className="crumb">
        <Link href="/">首页</Link>
        <span>/</span>
        <Link href="/admin">审核与数据</Link>
        <span>/</span>
        <span>会员订单</span>
      </div>

      <div className="adm-head">
        <h1>会员订单审核</h1>
        <p className="adm-lead">
          只有一个动作有后果：「确认到账」会把这个人抬成会员，并按套餐从现有到期时间往后接。钱没到就别点 —— 驳回后用户能重新下单，但那笔转账要你人工处理。
        </p>
        <div className="adm-links">
          <Link href="/admin" className="btn btn-ghost btn-sm">
            ← 回审核台
          </Link>
          <Link href="/pro" className="btn btn-ghost btn-sm">
            看会员页长什么样
          </Link>
        </div>
      </div>

      <div className="rp-sum" data-ao-stats>
        <span className={stats.waiting ? "rp-sum-wait" : ""}>
          待确认 <b>{stats.waiting}</b> 张
        </span>
        <span>
          本月成交 <b>{stats.paidThisMonth}</b> 张
        </span>
        <span>
          本月收入 <b>{yuan(stats.incomeFen)}</b>
        </span>
      </div>

      <section className="me-sec" style={{ marginTop: 18 }}>
        <div className="sec-head">
          <h2 className="sec-title">等确认（{pending.length}）</h2>
          <span className="sec-sub">用户说已经付了，你按订单号核一下账</span>
        </div>

        {pending.length === 0 ? (
          <div className="card od-empty" data-review-empty>
            <b>没有待确认的单。</b>
            <p className="muted" style={{ margin: "8px 0 0", fontSize: "var(--text-xs)" }}>
              用户点「我已完成支付」之后，单子才会出现在这里。
            </p>
          </div>
        ) : (
          <div className="od-list" data-review-list>
            {pending.map((o) => {
              const owner = ownerOf.get(o.id);
              return (
                <article key={o.id} className="od-card od-wait" data-review={o.orderNo}>
                  <div className="od-top">
                    <span className="od-plan">{o.planLabel}</span>
                    <span className="od-amount">{yuan(o.amountFen)}</span>
                    <span className="od-badge" data-review-badge>
                      {o.statusLabel}
                    </span>
                  </div>
                  <div className="od-meta">
                    <span>
                      单号 <b data-review-no={o.orderNo}>{o.orderNo}</b>
                    </span>
                    <span>下单 {fmt(o.createdAt)}</span>
                    <span>提交凭证 {fmt(o.submittedAt)}</span>
                    <span data-review-owner>
                      {owner?.nickname ?? "已注销用户"}
                      {owner?.email ? ` · ${owner.email}` : ""}
                    </span>
                    {o.note ? <span>用户留言：{o.note}</span> : null}
                  </div>
                  <OrderReview id={o.id} orderNo={o.orderNo} />
                </article>
              );
            })}
          </div>
        )}
      </section>

      <section className="me-sec" style={{ marginTop: 24 }}>
        <div className="sec-head">
          <h2 className="sec-title">最近处理过</h2>
          <span className="sec-sub">对不上账的时候回来查：谁、哪一单、什么时候动的</span>
        </div>
        {recent.length === 0 ? (
          <p className="muted" style={{ fontSize: "var(--text-xs)" }}>
            还没有处理过的单。
          </p>
        ) : (
          <div className="od-list" data-review-recent>
            {recent.map((o) => (
              <article key={o.id} className={`od-card od-${o.status === "paid" ? "ok" : "bad"}`} data-review-recent-order={o.orderNo}>
                <div className="od-top">
                  <span className="od-plan">{o.planLabel}</span>
                  <span className="od-amount">{yuan(o.amountFen)}</span>
                  <span className="od-badge">{o.statusLabel}</span>
                </div>
                <div className="od-meta">
                  <span>
                    单号 <b>{o.orderNo}</b>
                  </span>
                  <span>{o.status === "paid" ? `生效到 ${fmt(o.periodEnd)}` : `驳回于 ${fmt(o.paidAt ?? o.submittedAt)}`}</span>
                  {o.note ? <span>备注：{o.note}</span> : null}
                </div>
              </article>
            ))}
          </div>
        )}
      </section>
    </>
  );
}
