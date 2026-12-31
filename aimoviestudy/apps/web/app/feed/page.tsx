import Link from "next/link";
import { SwipeFeed } from "@/components/swipe-feed";
import { PageViewTrack } from "@/components/page-view-track";
import { getCurrentUser } from "@/lib/auth";
import { FEED_PAGE_SIZE, fetchFeedPage } from "@/lib/feed";

export const dynamic = "force-dynamic";

/**
 * 刷片流 /feed（M3 基础版）：全屏上下滑、双击点赞、半屏评论、分享。
 * 首屏由服务端取一页（8 条，按时间倒序），滑到底再走 /api/feed 续页。
 */
export default async function FeedPage() {
  const me = await getCurrentUser().catch(() => null);

  let items = [] as Awaited<ReturnType<typeof fetchFeedPage>>["items"];
  let hasMore = false;
  let nextOffset = 0;
  try {
    const page = await fetchFeedPage(0, FEED_PAGE_SIZE, me?.id ?? null);
    items = page.items;
    hasMore = page.hasMore;
    nextOffset = page.nextOffset;
  } catch {
    items = [];
  }

  if (items.length === 0) {
    return (
      <div className="feedwrap">
        <div className="feedtop">
          <Link href="/" className="feedtop-back" aria-label="返回首页">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <path d="m15 6-6 6 6 6" />
            </svg>
          </Link>
          <strong>刷片</strong>
        </div>
        <div className="feedempty">
          <p>还没有公开成片。第一批交片之后，这里就是最新的一条时间线。</p>
          <Link href="/upload" className="btn btn-primary">
            去交第一支
          </Link>
        </div>
      </div>
    );
  }

  return (
    <>
      <PageViewTrack name="feed_view" />
      <SwipeFeed
        initialItems={items}
        initialHasMore={hasMore}
        initialOffset={nextOffset}
        currentUserId={me?.id ?? null}
      />
    </>
  );
}
