import { getCurrentUser } from "@/lib/auth";
import { NotFound, ok, toErrorResponse } from "@/lib/http";
import { fetchPrompt } from "@/lib/prompts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * 单份套餐（v89）
 * GET：详情 + 参数 + 实测样片 + 我收藏了没。私密套餐只有作者本人看得到，旁人 404（不泄露存在性）。
 */
export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await ctx.params;
    const me = await getCurrentUser();
    const card = await fetchPrompt(id, me?.id ?? null);
    if (!card) throw new NotFound("这份套餐不存在，或者作者没公开");
    return ok({ prompt: { ...card, createdAt: card.createdAt.toISOString() } });
  } catch (err) {
    return toErrorResponse(err);
  }
}
