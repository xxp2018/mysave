import type { NextRequest } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { fetchMuteSignals, fetchRecommendAuthors, fetchRecommendFeed, RECOMMEND_LIMIT } from "@/lib/discover";
import { fail, ok } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * 推荐流的取数口（v61，v92 加「不感兴趣」降权）。
 * 页面首屏直接走 lib/discover 拿，不强依赖这个接口；这里给「加载更多」与验收脚本用。
 * 返回里带上 baseScore / score / authorMutes / kindMutes，让降权口径在外面能复算、能验。
 * `?ignoreMutes=1` 关掉降权（只排序变、候选集合不变，用来对照「恢复后回到原位」）。
 */
export async function GET(req: NextRequest) {
  const url = new URL(req.url);
  const limitRaw = Number(url.searchParams.get("limit") ?? RECOMMEND_LIMIT);
  const limit = Number.isFinite(limitRaw) ? Math.min(Math.max(Math.trunc(limitRaw), 1), 60) : RECOMMEND_LIMIT;
  const ignoreMutes = url.searchParams.get("ignoreMutes") === "1";

  const me = await getCurrentUser().catch(() => null);

  try {
    const [items, authors, signals] = await Promise.all([
      fetchRecommendFeed(me?.id ?? null, limit, { ignoreMutes }),
      fetchRecommendAuthors(me?.id ?? null, Math.min(limit, 12)),
      fetchMuteSignals(me?.id ?? null),
    ]);
    return ok({
      items,
      authors,
      viewer: me?.id ?? null,
      mutes: { total: signals.total, authors: signals.byAuthor.size, kinds: signals.byKind.size },
      ignoreMutes,
    });
  } catch (err) {
    console.error("discover failed", err);
    return fail("推荐暂时取不到，稍后再试", 500);
  }
}
