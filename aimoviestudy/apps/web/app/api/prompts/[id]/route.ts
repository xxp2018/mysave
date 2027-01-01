import { getCurrentUser, requireUser } from "@/lib/auth";
import { BadRequest, NotFound, ok, readJson, toErrorResponse } from "@/lib/http";
import { fetchPrompt, retirePrompt, updatePrompt, type PromptParams } from "@/lib/prompts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * 单份套餐（v89 起：读；v90 起：作者可以改、可以撤）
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

/**
 * 改（v90）：标题 / 正文 / 参数白名单 / 公开私密。
 * 非作者一律 404 —— 不告诉对方「存在但你没权限」。
 */
export async function PATCH(req: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    const me = await requireUser();
    const { id } = await ctx.params;
    const body = await readJson<{ title?: string; body?: string; params?: PromptParams; visibility?: string }>(req);
    const r = await updatePrompt(id, me.id, body);
    if ("error" in r) throw r.notFound ? new NotFound(r.error) : new BadRequest(r.error);
    return ok({ ok: true, visibility: r.visibility });
  } catch (err) {
    return toErrorResponse(err);
  }
}

/**
 * 撤下（v90）。
 * 没作品挂着 → 真删（收藏行一起清）；有作品挂着 → 只转私密（保住「这条片用了哪套写法」的记录）。
 * 返回里说清楚是哪一种，前端别猜。
 */
export async function DELETE(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    const me = await requireUser();
    const { id } = await ctx.params;
    const r = await retirePrompt(id, me.id);
    if ("error" in r) throw r.notFound ? new NotFound(r.error) : new BadRequest(r.error);
    return ok({ ok: true, unlisted: r.unlisted, samples: r.samples });
  } catch (err) {
    return toErrorResponse(err);
  }
}
