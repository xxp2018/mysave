import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { db } from "@repo/db";
import { auditLogs, orders, users } from "@repo/db/schema";
import { BadRequest, Forbidden, NotFound } from "@/lib/http";

/**
 * 会员订单（v82）：支付通道没接，先做人工对账闭环。
 *
 * 状态机（只有这四个动作是人能触发的，别的都是算出来的）：
 *   pending ──用户点「我已完成支付」──> submitted ──管理员确认──> paid（此刻才抬 tier）
 *      │                                    └──管理员驳回──> rejected
 *      ├──用户取消──> cancelled
 *      └──超过 30 分钟没付──> expired（读的时候算出来，不跑定时任务）
 *
 * 为什么不用定时任务把 pending 扫成 expired：额度、告警、清理都还没有，
 * 为一个展示状态多养一个 cron 不值；`showStatusOf()` 一条函数就够，且不会因为 worker 停摆而显示错。
 */
export type PlanKey = "monthly" | "yearly";

export interface Plan {
  key: PlanKey;
  label: string;
  /** 价格一律存分，别在库里放浮点数 */
  priceFen: number;
  days: number;
  tagline: string;
  perks: string[];
}

export const PLANS: Record<PlanKey, Plan> = {
  monthly: {
    key: "monthly",
    label: "月付",
    priceFen: 2900,
    days: 30,
    tagline: "¥29 / 月 · 先试一个月",
    perks: ["4 套会员皮肤", "深度诊断 30 次/月", "随时停，不用申请"],
  },
  yearly: {
    key: "yearly",
    label: "年付",
    priceFen: 26800,
    days: 365,
    tagline: "¥268 / 年 · 等于每月 ¥22.3",
    perks: ["同上，一次买一年", "折下来省 ¥80", "到期不自动扣，得自己续"],
  },
};

export function isPlanKey(k: unknown): k is PlanKey {
  return k === "monthly" || k === "yearly";
}

/** 分 → 人话价格（2900 → "¥29"），价格都是整元所以不保留小数 */
export function yuan(fen: number): string {
  return `¥${Math.round(fen / 100)}`;
}

const STATUS_LABEL: Record<string, string> = {
  pending: "待支付",
  submitted: "已提交凭证，等确认",
  paid: "已生效",
  rejected: "凭证没认",
  cancelled: "已取消",
  expired: "超时未付",
};

/** 待支付有效期：30 分钟。太长会让后台堆着永远不会付的单，太短用户来不及转账 */
export const PENDING_MINUTES = 30;

export interface OrderView {
  id: string;
  orderNo: string;
  plan: PlanKey;
  planLabel: string;
  amountFen: number;
  /** 展示状态：pending 过了有效期就是 expired */
  status: string;
  statusLabel: string;
  note: string | null;
  submittedAt: Date | null;
  paidAt: Date | null;
  periodStart: Date | null;
  periodEnd: Date | null;
  expiresAt: Date | null;
  createdAt: Date;
  /** 还能让用户点「我已完成支付」/「取消」 */
  actionable: boolean;
}

type Row = typeof orders.$inferSelect;

export function showStatusOf(o: Pick<Row, "status" | "expiresAt">): string {
  if (o.status === "pending" && o.expiresAt && new Date(o.expiresAt).getTime() <= Date.now()) return "expired";
  return o.status;
}

function toView(o: Row): OrderView {
  const status = showStatusOf(o);
  return {
    id: o.id,
    orderNo: o.orderNo,
    plan: (o.plan as PlanKey) ?? "monthly",
    planLabel: PLANS[o.plan as PlanKey]?.label ?? o.plan,
    amountFen: o.amountFen,
    status,
    statusLabel: STATUS_LABEL[status] ?? status,
    note: o.note,
    submittedAt: o.submittedAt,
    paidAt: o.paidAt,
    periodStart: o.periodStart,
    periodEnd: o.periodEnd,
    expiresAt: o.expiresAt,
    createdAt: o.createdAt,
    actionable: status === "pending",
  };
}

/** 订单号：QJ + 年月日 + 6 位随机。人能念出来、能对账就够了，不做校验位 */
function makeOrderNo(now = new Date()): string {
  const p = (n: number) => String(n).padStart(2, "0");
  const tail = String(Math.floor(Math.random() * 1e6)).padStart(6, "0");
  return `QJ${now.getFullYear()}${p(now.getMonth() + 1)}${p(now.getDate())}${tail}`;
}

/**
 * 下单。同一个计划还有「待支付 / 已提交」的单就直接还回去（`reused=true`），
 * 不然用户连点两下就多出两张单，后台对账时分不清哪张是真的。
 */
export async function createOrder(userId: string, planKey: PlanKey): Promise<{ order: OrderView; reused: boolean }> {
  const plan = PLANS[planKey];

  const live = await db
    .select()
    .from(orders)
    .where(and(eq(orders.userId, userId), eq(orders.plan, planKey), inArray(orders.status, ["pending", "submitted"])))
    .orderBy(desc(orders.createdAt))
    .limit(1);

  const existing = live[0];
  if (existing && showStatusOf(existing) !== "expired") {
    return { order: toView(existing), reused: true };
  }

  const now = new Date();
  const inserted = await db
    .insert(orders)
    .values({
      orderNo: makeOrderNo(now),
      userId,
      plan: planKey,
      amountFen: plan.priceFen,
      status: "pending",
      channel: "manual",
      expiresAt: new Date(now.getTime() + PENDING_MINUTES * 60 * 1000),
    })
    .returning();

  return { order: toView(inserted[0]!), reused: false };
}

export async function listMyOrders(userId: string, limit = 20): Promise<OrderView[]> {
  const rows = await db
    .select()
    .from(orders)
    .where(eq(orders.userId, userId))
    .orderBy(desc(orders.createdAt))
    .limit(Math.min(Math.max(limit, 1), 50));
  return rows.map(toView);
}

async function mustOwn(userId: string, id: string): Promise<Row> {
  const rows = await db.select().from(orders).where(eq(orders.id, id)).limit(1);
  const o = rows[0];
  if (!o) throw new NotFound("订单不存在");
  if (o.userId !== userId) throw new Forbidden("这不是你的订单");
  return o;
}

/** 用户点「我已完成支付」：只改状态，不改钱、不改 tier —— 抬会员必须等管理员确认 */
export async function submitPayment(userId: string, id: string, note?: string): Promise<OrderView> {
  const o = await mustOwn(userId, id);
  const st = showStatusOf(o);
  if (st === "submitted") return toView(o);
  if (st !== "pending") throw new BadRequest(`这一单是「${STATUS_LABEL[st] ?? st}」，不能再提交凭证`);

  const updated = await db
    .update(orders)
    .set({ status: "submitted", submittedAt: new Date(), note: note?.slice(0, 200) ?? o.note, updatedAt: new Date() })
    .where(eq(orders.id, id))
    .returning();
  return toView(updated[0]!);
}

export async function cancelOrder(userId: string, id: string): Promise<OrderView> {
  const o = await mustOwn(userId, id);
  const st = showStatusOf(o);
  if (st === "cancelled") return toView(o);
  if (st !== "pending") throw new BadRequest(`「${STATUS_LABEL[st] ?? st}」的单不能取消`);
  const updated = await db
    .update(orders)
    .set({ status: "cancelled", updatedAt: new Date() })
    .where(eq(orders.id, id))
    .returning();
  return toView(updated[0]!);
}

/** 后台待确认队列（已提交凭证的），加上最近处理过的，方便对账 */
export async function listOrdersForReview(): Promise<{ pending: OrderView[]; recent: OrderView[] }> {
  const pendingRows = await db
    .select()
    .from(orders)
    .where(eq(orders.status, "submitted"))
    .orderBy(desc(orders.submittedAt))
    .limit(30);

  const recentRows = await db
    .select()
    .from(orders)
    .where(inArray(orders.status, ["paid", "rejected"]))
    .orderBy(desc(orders.updatedAt))
    .limit(12);

  return { pending: pendingRows.map(toView), recent: recentRows.map(toView) };
}

async function mustPendingReview(id: string): Promise<Row> {
  const rows = await db.select().from(orders).where(eq(orders.id, id)).limit(1);
  const o = rows[0];
  if (!o) throw new NotFound("订单不存在");
  if (o.status !== "submitted") throw new BadRequest("这一单不在待确认队列里");
  return o;
}

/**
 * 管理员确认到账：**这里是唯一会把 users.tier 抬起来的地方**。
 * 续期口径：从「现在」和「现有到期时间」里取更晚的那个往后接，
 * 所以提前续费不会把剩下的天数吞掉（这是用户最容易记仇的一处）。
 */
export async function confirmOrder(adminId: string, id: string, note?: string): Promise<OrderView> {
  const o = await mustPendingReview(id);
  const plan = PLANS[o.plan as PlanKey] ?? PLANS.monthly;

  const userRows = await db.select({ tierExpiresAt: users.tierExpiresAt }).from(users).where(eq(users.id, o.userId)).limit(1);
  const current = userRows[0]?.tierExpiresAt ? new Date(userRows[0].tierExpiresAt) : null;
  const now = new Date();
  const start = current && current.getTime() > now.getTime() ? current : now;
  const end = new Date(start.getTime() + plan.days * 24 * 3600 * 1000);

  const updated = await db
    .update(orders)
    .set({
      status: "paid",
      paidAt: now,
      periodStart: start,
      periodEnd: end,
      reviewerId: adminId,
      note: note?.slice(0, 200) ?? o.note,
      updatedAt: now,
    })
    .where(eq(orders.id, id))
    .returning();

  await db.update(users).set({ tier: "pro", tierExpiresAt: end }).where(eq(users.id, o.userId));

  await db.insert(auditLogs).values({
    actorId: adminId,
    action: "order_paid",
    targetType: "order",
    targetId: id,
    detail: { orderNo: o.orderNo, plan: o.plan, amountFen: o.amountFen, userId: o.userId, periodEnd: end.toISOString() },
  });

  return toView(updated[0]!);
}

export async function rejectOrder(adminId: string, id: string, note?: string): Promise<OrderView> {
  await mustPendingReview(id);
  const updated = await db
    .update(orders)
    .set({ status: "rejected", reviewerId: adminId, note: note?.slice(0, 200) ?? "转账没对到账", updatedAt: new Date() })
    .where(eq(orders.id, id))
    .returning();

  await db.insert(auditLogs).values({
    actorId: adminId,
    action: "order_rejected",
    targetType: "order",
    targetId: id,
    detail: { note: note ?? null },
  });

  return toView(updated[0]!);
}

/** 后台用的计数：待确认几单、本月成交几单、本月收入多少分 */
export async function orderStats(): Promise<{ waiting: number; paidThisMonth: number; incomeFen: number }> {
  const now = new Date();
  const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  const waiting = await db.select({ n: sql<number>`count(*)::int` }).from(orders).where(eq(orders.status, "submitted"));
  const paid = await db
    .select({ n: sql<number>`count(*)::int`, sum: sql<number>`coalesce(sum(${orders.amountFen}), 0)::int` })
    .from(orders)
    .where(and(eq(orders.status, "paid"), sql`${orders.paidAt} >= ${monthStart}`));
  return {
    waiting: waiting[0]?.n ?? 0,
    paidThisMonth: paid[0]?.n ?? 0,
    incomeFen: paid[0]?.sum ?? 0,
  };
}
