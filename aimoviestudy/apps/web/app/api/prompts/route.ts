import { requireUser, getCurrentUser } from "@/lib/auth";
import { assertCanInteract } from "@/lib/dispose";
import { BadRequest, ok, readJson, toErrorResponse } from "@/lib/http";
import { createPrompt, fetchPrompts, type PromptSort, type PromptParams } from "@/lib/prompts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * 提示词套餐（v89，需求 F-5.8；v90 加筛选）
 *
 * GET  ?sort=hot|new&limit=N&tool=&aspect=&q=   套餐墙（匿名也能看 —— 这是「免费内容、作者署名」）
 *      tool / aspect 精确等于 params 里的值；q 命中标题或正文（大小写不敏感、% 与 _ 当普通字符）
 * POST { title, body, params } 发布一份套餐
 *
 * 不售卖：没有价格、没有购买接口。计数只有 copyCount（被套用次数）与 likeCount（被收藏次数）。
 */
export async function GET(req: Request) {
  try {
    const me = await getCurrentUser();
    const url = new URL(req.url);
    const rawSort = (url.searchParams.get("sort") ?? "hot").trim();
    const sort: PromptSort = rawSort === "new" ? "new" : "hot";
    const limit = Number(url.searchParams.get("limit") ?? 0) || undefined;
    const filter = {
      tool: (url.searchParams.get("tool") ?? "").trim() || null,
      aspect: (url.searchParams.get("aspect") ?? "").trim() || null,
      q: (url.searchParams.get("q") ?? "").trim() || null,
    };
    const items = await fetchPrompts({ viewerId: me?.id ?? null, sort, limit, filter });
    return ok({
      items: items.map((i) => ({ ...i, createdAt: i.createdAt.toISOString() })),
      sort,
      filter,
    });
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function POST(req: Request) {
  try {
    const me = await requireUser();
    assertCanInteract(me);
    const body = await readJson<{ title?: string; body?: string; params?: PromptParams; visibility?: string }>(req);
    const params = body.params ?? {};
    // params 只留白名单字段，别让客户端塞进来一堆没用的东西（会原样落进 jsonb）
    const clean: PromptParams = {
      tool: typeof params.tool === "string" ? params.tool.slice(0, 32) : undefined,
      aspect: typeof params.aspect === "string" ? params.aspect.slice(0, 16) : undefined,
      durationSec: Number.isFinite(Number(params.durationSec)) ? Number(params.durationSec) : undefined,
      shots: Number.isFinite(Number(params.shots)) ? Number(params.shots) : undefined,
      sampleVideoId: typeof params.sampleVideoId === "string" ? params.sampleVideoId.slice(0, 64) : undefined,
    };
    if (!body.title || !body.body) throw new BadRequest("标题和提示词都要有");

    const r = await createPrompt({
      authorId: me.id,
      title: body.title,
      body: body.body,
      params: clean,
      visibility: body.visibility === "private" ? "private" : "public",
    });
    if ("error" in r) throw new BadRequest(r.error);
    return ok({ id: r.id });
  } catch (err) {
    return toErrorResponse(err);
  }
}
