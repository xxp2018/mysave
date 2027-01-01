import { requireUser } from "@/lib/auth";
import { Forbidden, ok, toErrorResponse } from "@/lib/http";
import { auditStorage } from "@/lib/storage-audit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * v84 存储对账接口（只有 admin）。
 *
 * GET 返回一份快照：桶里的对象数 / 字节数、库里登记的主件数、切片数、
 * 孤儿（桶有库无）、缺件（库有桶无）。运维脚本 dev/storage-gc.ts 用的是同一套判据，
 * 页面能看到的和脚本会删的是同一批 key，不会出现「页面说干净、脚本却删东西」。
 */

export async function GET() {
  try {
    const me = await requireUser();
    if (me.role !== "admin") throw new Forbidden("只有管理员能看存储对账", { role: me.role });
    const audit = await auditStorage();
    return ok({ audit });
  } catch (err) {
    return toErrorResponse(err);
  }
}
