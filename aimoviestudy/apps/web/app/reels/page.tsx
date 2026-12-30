import { CuratedGrid } from "@/components/curated-grid";
import { CURATED_PAGE_SIZE, fetchCuratedPage } from "@/lib/curated";

export const dynamic = "force-dynamic";

/**
 * 创作精选：首屏只取一页（24 条），滚到底再走 /api/reels 续页，
 * 分类与搜索仍在客户端即时生效，不会因为筛选把「精选」的语义搞丢。
 */
export default async function CuratedPage() {
  let items = [] as Awaited<ReturnType<typeof fetchCuratedPage>>["items"];
  let hasMore = false;
  try {
    const page = await fetchCuratedPage(0, CURATED_PAGE_SIZE);
    items = page.items;
    hasMore = page.hasMore;
  } catch {
    items = [];
    hasMore = false;
  }

  return <CuratedGrid initialItems={items} initialHasMore={hasMore} pageSize={CURATED_PAGE_SIZE} />;
}
