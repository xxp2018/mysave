import { CURATED_PAGE_SIZE, fetchCuratedPage } from "@/lib/curated";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** 创作精选的续页接口：/api/reels?offset=24&limit=24 */
export async function GET(req: Request) {
  const url = new URL(req.url);
  const offset = Number(url.searchParams.get("offset") ?? 0);
  const limit = Number(url.searchParams.get("limit") ?? CURATED_PAGE_SIZE);

  try {
    const page = await fetchCuratedPage(offset, limit);
    return Response.json(page);
  } catch {
    return Response.json({ items: [], hasMore: false, nextOffset: offset }, { status: 200 });
  }
}
