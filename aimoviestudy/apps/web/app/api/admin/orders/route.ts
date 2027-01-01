import { requireUser } from "@/lib/auth";
import { BadRequest, Forbidden, ok, readJson, toErrorResponse } from "@/lib/http";
import { confirmOrder, listOrdersForReview, orderStats, rejectOrder } from "@/lib/orders";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * 后台会员审核台（只有 admin 能进来）。
 *
 * GET   待确认队列 + 最近处理过的
 * PATCH 确认到账 / 驳回（{id, action:"confirm"|"reject", note?}）
 *
 * 确认到账是**唯一**抬 users.tier 的地方，每次都在 audit_logs 留一行，
 * 事后能回答「这个人的会员是谁给开的、哪一单、买了多久」。
 */

interface Body {
  id?: string;
  action?: "confirm" | "reject";
  note?: string;
}

async function requireAdmin() {
  const me = await requireUser();
  // 403 而不是 404/400：能抬手给一个人开一年会员的权限，不该和「删评论」同级
  if (me.role !== "admin") throw new Forbidden("只有管理员能审核订单", { role: me.role });
  return me;
}

export async function GET() {
  try {
    await requireAdmin();
    const [queues, stats] = await Promise.all([listOrdersForReview(), orderStats()]);
    return ok({ ...queues, stats });
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function PATCH(req: Request) {
  try {
    const me = await requireAdmin();
    const body = await readJson<Body>(req);
    if (!body.id) throw new BadRequest("缺少订单 id");
    if (body.action === "confirm") return ok({ order: await confirmOrder(me.id, body.id, body.note) });
    if (body.action === "reject") return ok({ order: await rejectOrder(me.id, body.id, body.note) });
    throw new BadRequest("action 只能是 confirm 或 reject");
  } catch (err) {
    return toErrorResponse(err);
  }
}
