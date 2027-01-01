import { requireUser } from "@/lib/auth";
import { assertCanInteract } from "@/lib/dispose";
import { NotFound, ok, toErrorResponse } from "@/lib/http";
import { togglePromptLike } from "@/lib/prompts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * 收藏 / 取消收藏（v89）：点一次收藏，再点一次取消，返回最新状态与计数。
 * 与「套用」分开：收藏是「我留着以后用」，套用是「现在就拷进创作台」。
 */
export async function POST(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    const me = await requireUser();
    assertCanInteract(me);
    const { id } = await ctx.params;
    const r = await togglePromptLike(id, me.id);
    if (!r) throw new NotFound("这份套餐不存在");
    return ok(r);
  } catch (err) {
    return toErrorResponse(err);
  }
}
