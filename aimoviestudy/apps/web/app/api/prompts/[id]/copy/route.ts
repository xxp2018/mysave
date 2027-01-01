import { getCurrentUser } from "@/lib/auth";
import { NotFound, ok, toErrorResponse } from "@/lib/http";
import { usePrompt } from "@/lib/prompts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * 套用（v89）：把提示词全文取回去塞进创作台，同时给 copyCount +1。
 * 匿名也能套用 —— 「免费内容，谁都能拿去用」，只是不计数归属。
 */
export async function POST(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await ctx.params;
    const me = await getCurrentUser();
    const r = await usePrompt(id, me?.id ?? null);
    if (!r) throw new NotFound("这份套餐不存在，或者作者没公开");
    return ok({ title: r.title, body: r.body, params: r.params });
  } catch (err) {
    return toErrorResponse(err);
  }
}
