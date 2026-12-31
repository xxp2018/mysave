import { eq } from "drizzle-orm";
import { db } from "@repo/db";
import { aiCostLogs } from "@repo/db/schema";
import { getCurrentUser, requireUser } from "@/lib/auth";
import { getCostBoard, recordAiCost, estimateCostCny, SCENE_LABEL } from "@/lib/ai-cost";
import { BadRequest, fail, ok, readJson, toErrorResponse } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * AI 成本台账入口（需求 11.8「每次调用记 token 与金额」）。
 *
 * POST 记一笔：
 * - 管理台里的人带着会话直接调；
 * - 后台 worker / 脚本没有会话，用 `x-cost-token` 头对上 AI_COST_TOKEN 环境变量即可。
 * GET 读看板聚合，只给 admin / moderator。
 */

const TOKEN_ENV = "AI_COST_TOKEN";

function serviceTokenOk(req: Request): boolean {
  const expected = process.env[TOKEN_ENV];
  if (!expected) return false;
  return req.headers.get("x-cost-token") === expected;
}

export async function POST(req: Request) {
  try {
    const body = await readJson<{
      scene?: string;
      model?: string;
      inputTokens?: number;
      outputTokens?: number;
      costCny?: number;
      userId?: string | null;
    }>(req);

    let actorId: string | null = null;
    if (!serviceTokenOk(req)) {
      const user = await requireUser();
      if (user.role !== "admin" && user.role !== "moderator") {
        return fail("只有管理员能记账", 403);
      }
      actorId = user.id;
    }

    const scene = (body.scene ?? "").trim();
    const model = (body.model ?? "").trim();
    if (!scene) throw new BadRequest("缺少 scene");
    if (scene.length > 40) throw new BadRequest("scene 最长 40 个字");
    if (!Object.prototype.hasOwnProperty.call(SCENE_LABEL, scene)) {
      throw new BadRequest(`scene 只能是 ${Object.keys(SCENE_LABEL).join(" / ")} 之一`);
    }
    if (!model) throw new BadRequest("缺少 model");
    if (model.length > 80) throw new BadRequest("model 最长 80 个字");

    const inputTokens = body.inputTokens ?? 0;
    const outputTokens = body.outputTokens ?? 0;
    for (const [name, v] of [
      ["inputTokens", inputTokens],
      ["outputTokens", outputTokens],
    ] as const) {
      if (typeof v !== "number" || !Number.isFinite(v) || v < 0 || v > 1_000_000_000) {
        throw new BadRequest(`${name} 要说 0 到 10 亿之间的数`);
      }
    }
    if (body.costCny !== undefined && body.costCny !== null) {
      if (typeof body.costCny !== "number" || !Number.isFinite(body.costCny) || body.costCny < 0) {
        throw new BadRequest("costCny 要说不小于 0 的数");
      }
    }

    const cost = body.costCny ?? estimateCostCny(model, inputTokens, outputTokens);
    const userId = body.userId && !actorId ? body.userId : actorId;
    const id = await recordAiCost({ userId, scene, model, inputTokens, outputTokens, costCny: cost });

    return ok(
      {
        id,
        scene,
        model,
        inputTokens,
        outputTokens,
        costCny: Math.round(cost * 1e6) / 1e6,
        estimated: body.costCny === undefined || body.costCny === null,
      },
      { status: 201 },
    );
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function GET() {
  try {
    const me = await getCurrentUser();
    if (!me || (me.role !== "admin" && me.role !== "moderator")) return fail("只有管理员能看成本看板", 403);
    const board = await getCostBoard();
    return ok({ board });
  } catch (err) {
    return toErrorResponse(err);
  }
}

/** 记错了要能删掉，不然台账越记越假（只删单条，不给整表清空） */
export async function DELETE(req: Request) {
  try {
    const user = await requireUser();
    if (user.role !== "admin" && user.role !== "moderator") return fail("只有管理员能删台账", 403);
    const id = new URL(req.url).searchParams.get("id")?.trim() ?? "";
    if (!id) throw new BadRequest("要指定哪一笔（?id=）");
    const rows = await db.delete(aiCostLogs).where(eq(aiCostLogs.id, id)).returning({ id: aiCostLogs.id });
    if (rows.length === 0) return fail("没有这笔台账", 404);
    return ok({ id: rows[0]!.id, deleted: true });
  } catch (err) {
    return toErrorResponse(err);
  }
}
