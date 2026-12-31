import Link from "next/link";
import { redirect } from "next/navigation";
import { desc, eq } from "drizzle-orm";
import { db } from "@repo/db";
import { favorites, likes, users, videos } from "@repo/db/schema";
import { getCurrentUser } from "@/lib/auth";

export const metadata = { title: "我赞过与收藏的 · 取景" };
export const dynamic = "force-dynamic";

function fmt(ts: Date | null): string {
  if (!ts) return "--";
  const d = new Date(ts);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/**
 * 赞过 / 收藏过，各取最近 24 条。
 * 私密或已下架的不在这里露出——收藏不等于能看到。
 */
export default async function SavedPage() {
  const me = await getCurrentUser();
  if (!me) redirect("/login");

  const [likeRows, favRows] = await Promise.all([
    db
      .select({
        id: videos.id,
        title: videos.title,
        visibility: videos.visibility,
        durationSec: videos.durationSec,
        author: users.nickname,
        at: likes.createdAt,
      })
      .from(likes)
      .innerJoin(videos, eq(videos.id, likes.videoId))
      .innerJoin(users, eq(users.id, videos.authorId))
      .where(eq(likes.userId, me.id))
      .orderBy(desc(likes.createdAt))
      .limit(24),
    db
      .select({
        id: videos.id,
        title: videos.title,
        visibility: videos.visibility,
        durationSec: videos.durationSec,
        author: users.nickname,
        at: favorites.createdAt,
      })
      .from(favorites)
      .innerJoin(videos, eq(videos.id, favorites.videoId))
      .innerJoin(users, eq(users.id, videos.authorId))
      .where(eq(favorites.userId, me.id))
      .orderBy(desc(favorites.createdAt))
      .limit(24),
  ]);

  const shown = <T extends { visibility: string }>(rows: T[]) =>
    rows.filter((r) => r.visibility === "public" || r.visibility === "unlisted");

  const likedList = shown(likeRows);
  const favList = shown(favRows);

  return (
    <>
      <div className="crumb">
        <Link href="/me">我的</Link>
        <span>/</span>
        <span>赞过与收藏</span>
      </div>

      <h1 style={{ fontFamily: "var(--serif)", fontSize: 26, margin: "6px 0 8px" }}>赞过与收藏</h1>
      <p className="muted" style={{ margin: "0 0 18px", lineHeight: 1.8 }}>
        点赞是态度，收藏是「回头还要用」。两者分开记，因为口径不一样：点赞看众口，收藏看谁真在学。
      </p>

      <section className="saved-sec">
        <div className="saved-sec-head">
          <h2>我赞过的</h2>
          <span>{likedList.length} 条</span>
        </div>
        {likedList.length === 0 ? (
          <p className="muted">还没赞过。看到好镜头就在播放页点一下。</p>
        ) : (
          <div className="saved-list">
            {likedList.map((v) => (
              <Link key={v.id} href={`/watch/${v.id}`} className="saved-card">
                <b>{v.title}</b>
                <small>
                  {v.author} · {v.durationSec ? Math.round(v.durationSec) + "s" : "--"} · {fmt(v.at)}
                </small>
              </Link>
            ))}
          </div>
        )}
      </section>

      <section className="saved-sec">
        <div className="saved-sec-head">
          <h2>我收藏的</h2>
          <span>{favList.length} 条</span>
        </div>
        {favList.length === 0 ? (
          <p className="muted">收藏夹空着。遇到想拆解的片子，点播放页的「收藏」。</p>
        ) : (
          <div className="saved-list">
            {favList.map((v) => (
              <Link key={v.id} href={`/watch/${v.id}`} className="saved-card">
                <b>{v.title}</b>
                <small>
                  {v.author} · {v.durationSec ? Math.round(v.durationSec) + "s" : "--"} · {fmt(v.at)}
                </small>
              </Link>
            ))}
          </div>
        )}
      </section>
    </>
  );
}
