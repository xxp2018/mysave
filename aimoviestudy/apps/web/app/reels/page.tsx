import { CuratedGrid } from "@/components/curated-grid";
import { STYLES } from "@/content/styles";
import { CURATED_PAGE_SIZE, fetchCuratedPage } from "@/lib/curated";
import { PageViewTrack } from "@/components/page-view-track";

export const dynamic = "force-dynamic";

/**
 * 创作精选：首屏只取一页（24 条），滚到底再走 /api/reels 续页，
 * 分类与搜索仍在客户端即时生效，不会因为筛选把「精选」的语义搞丢。
 * 支持 /reels?style=A9 这种深链（从风格馆点进来的），首屏就带上该风格筛选。
 */
export default async function CuratedPage({
  searchParams,
}: {
  searchParams?: Promise<{ style?: string }>;
}) {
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

  const sp = (await searchParams) ?? {};
  const want = (sp.style ?? "").toUpperCase();
  const initialStyle = STYLES.some((s) => s.code === want) ? want : "";

  return (
    <>
      <PageViewTrack name="reels_view" />
      <CuratedGrid
        initialItems={items}
        initialHasMore={hasMore}
        pageSize={CURATED_PAGE_SIZE}
        initialStyle={initialStyle}
      />
    </>
  );
}
