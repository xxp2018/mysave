import { and, eq, gte } from "drizzle-orm";
import { db } from "@repo/db";
import { reports } from "@repo/db/schema";
import { requireUser } from "@/lib/auth";
import { assertCanInteract } from "@/lib/dispose";
import { REPORT_REASONS as REASONS, fetchMyReports } from "@/lib/reports";
import { BadRequest, ok, readJson, toErrorResponse } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** 举报原因白名单（定义在 lib/reports.ts，提交侧与「我的举报」共用一份） */

const TARGET_TYPES = ["video", "comment"] as const;

interface ReportBody {
  targetType?: string;
  targetId?: string;
  reason?: string;
  detail?: string;
}

/**
 * 举报一条片子 / 一条互评。
 * 同一个人对同一个对象 24 小时内只记一次，重复点只回 already，不刷库也不刷后台。
 */
export async function POST(req: Request) {
  try {
    const me = await requireUser();
    assertCanInteract(me);
    const body = await readJson<ReportBody>(req);

    const targetType = (body.targetType ?? "").trim();
    if (!(TARGET_TYPES as readonly string[]).includes(targetType)) throw new BadRequest("举报对象类型不对");

    const targetId = (body.targetId ?? "").trim();
    if (!targetId || targetId.length > 64) throw new BadRequest("举报对象 ID 不对");

    const reason = (body.reason ?? "").trim();
    if (!(REASONS as readonly string[]).includes(reason)) throw new BadRequest("请选一个举报原因");

    const detail = (body.detail ?? "").trim().slice(0, 300);

    const since = new Date(Date.now() - 24 * 3600 * 1000);
    const dup = await db
      .select({ id: reports.id })
      .from(reports)
      .where(
        and(
          eq(reports.reporterId, me.id),
          eq(reports.targetType, targetType),
          eq(reports.targetId, targetId),
          gte(reports.createdAt, since),
        ),
      )
      .limit(1);
    if (dup.length) return ok({ already: true });

    await db.insert(reports).values({ reporterId: me.id, targetType, targetId, reason, detail: detail || null });
    return ok({ already: false });
  } catch (err) {
    return toErrorResponse(err);
  }
}

/**
 * v63：我提交过的举报。
 * 以前举报完就看不见了，只能靠「片子还在不在」猜结果；这个 GET 把状态摊开：
 * 排队中 / 已下架 / 判定不违规 / 已恢复。
 */
export async function GET() {
  try {
    const me = await requireUser();
    const list = await fetchMyReports(me.id);
    return ok({
      items: list.map((r) => ({
        ...r,
        handledAt: r.handledAt ? r.handledAt.toISOString() : null,
        createdAt: r.createdAt.toISOString(),
      })),
      limit: 50,
    });
  } catch (err) {
    return toErrorResponse(err);
  }
}
