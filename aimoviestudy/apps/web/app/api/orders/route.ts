import { requireUser } from "@/lib/auth";
import { BadRequest, ok, readJson, toErrorResponse } from "@/lib/http";
import { cancelOrder, createOrder, isPlanKey, listMyOrders, submitPayment } from "@/lib/orders";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * 我的会员订单。
 *
 * POST  下单（{plan}）：同一计划还有待支付/已提交的单会原样还回来，不重复造单
 * GET   我下过的单
 * PATCH 用户动作（{id, action:"submit"|"cancel"}）：提交付款凭证 / 取消待支付
 *
 * 注意：这里**不会**把 users.tier 抬成 pro。抬会员只在 /api/admin/orders 确认到账那一步，
 * 否则用户自己点一下就成会员了。
 */

interface CreateBody {
  plan?: string;
}

interface PatchBody {
  id?: string;
  action?: "submit" | "cancel";
  note?: string;
}

export async function POST(req: Request) {
  try {
    const me = await requireUser();
    const body = await readJson<CreateBody>(req).catch(() => ({}) as CreateBody);
    if (!isPlanKey(body.plan)) throw new BadRequest("套餐只能是 monthly 或 yearly");
    const { order, reused } = await createOrder(me.id, body.plan);
    return ok({ order, reused });
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function GET() {
  try {
    const me = await requireUser();
    const list = await listMyOrders(me.id);
    return ok({ orders: list });
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function PATCH(req: Request) {
  try {
    const me = await requireUser();
    const body = await readJson<PatchBody>(req);
    if (!body.id) throw new BadRequest("缺少订单 id");
    if (body.action === "submit") return ok({ order: await submitPayment(me.id, body.id, body.note) });
    if (body.action === "cancel") return ok({ order: await cancelOrder(me.id, body.id) });
    throw new BadRequest("action 只能是 submit 或 cancel");
  } catch (err) {
    return toErrorResponse(err);
  }
}
