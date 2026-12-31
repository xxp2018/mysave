import { db } from "@repo/db";
import { shotExports } from "@repo/db/schema";
import { getCurrentUser } from "@/lib/auth";
import { ok, readJson, toErrorResponse } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * 分镜包导出打点。
 *
 * 导出是把 txt 下载到本地，服务端看不到这个动作，所以前端在点「导出分镜包」时回打一笔，
 * /me 的「分镜包导出率」就靠这张表当分母。
 *
 * 口径：匿名直接放过（不报错、不落库）；镜数/秒数做钳位，防止前端传脏数据把指标带歪。
 */
export async function POST(req: Request) {
  try {
    const user = await getCurrentUser();
    if (!user) return ok({ logged: false });

    const body = await readJson<{ styleCode?: string; shots?: number; totalSec?: number }>(req).catch(
      () => ({}) as { styleCode?: string; shots?: number; totalSec?: number },
    );
    const styleCode = (body.styleCode ?? "").trim().toUpperCase().slice(0, 8) || null;
    const shots = Math.max(0, Math.min(12, Math.round(Number(body.shots) || 0)));
    const totalSec = Math.max(0, Math.min(180, Math.round(Number(body.totalSec) || 0)));

    await db.insert(shotExports).values({ userId: user.id, styleCode, shots, totalSec });

    return ok({ logged: true });
  } catch (err) {
    return toErrorResponse(err);
  }
}
