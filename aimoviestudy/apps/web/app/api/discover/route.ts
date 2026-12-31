import type { NextRequest } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { fetchRecommendAuthors, fetchRecommendFeed, RECOMMEND_LIMIT } from "@/lib/discover";
import { fail, ok } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * 推荐流的取数口（v61）。
 * 页面首屏直接走 lib/discover 拿，不强依赖这个接口；这里给「加载更多」与验收脚本用。
 * 返回里带上 likeCount / commentCount / publishedAt，让排序口径在外面能复算、能验。
 */
export async function GET(req: NextRequest) {
  const url = new URL(req.url);
  const limitRaw = Number(url.searchParams.get("limit") ?? RECOMMEND_LIMIT);
  const limit = Number.isFinite(limitRaw) ? Math.min(Math.max(Math.trunc(limitRaw), 1), 60) : RECOMMEND_LIMIT;

  const me = await getCurrentUser().catch(() => null);

  try {
    const [items, authors] = await Promise.all([
      fetchRecommendFeed(me?.id ?? null, limit),
      fetchRecommendAuthors(me?.id ?? null, Math.min(limit, 12)),
    ]);
    return ok({ items, authors, viewer: me?.id ?? null });
  } catch (err) {
    console.error("discover failed", err);
    return fail("推荐暂时取不到，稍后再试", 500);
  }
}
