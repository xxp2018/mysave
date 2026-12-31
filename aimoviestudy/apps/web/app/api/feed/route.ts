import { getCurrentUser } from "@/lib/auth";
import { ok, toErrorResponse } from "@/lib/http";
import { FEED_PAGE_SIZE, fetchFeedPage } from "@/lib/feed";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * 刷片流续页：按时间倒序，偏移分页（数据量小、排序几乎不抖，见 6.x）。
 * GET /api/feed?offset=8&limit=8
 */
export async function GET(req: Request) {
  try {
    const url = new URL(req.url);
    const offset = Number(url.searchParams.get("offset") ?? 0);
    const limit = Number(url.searchParams.get("limit") ?? FEED_PAGE_SIZE);
    const me = await getCurrentUser();
    const page = await fetchFeedPage(offset, limit, me?.id ?? null);
    return ok({ items: page.items, hasMore: page.hasMore, nextOffset: page.nextOffset });
  } catch (err) {
    return toErrorResponse(err);
  }
}
