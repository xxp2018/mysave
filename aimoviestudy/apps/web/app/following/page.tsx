import Link from "next/link";
import { and, desc, eq, sql } from "drizzle-orm";
import { db } from "@repo/db";
import { follows, users, videos } from "@repo/db/schema";
import { getCurrentUser } from "@/lib/auth";
import { Avatar } from "@/components/avatar";
import { FollowButton } from "@/components/follow-button";
import { PageViewTrack } from "@/components/page-view-track";

export const dynamic = "force-dynamic";

function fmtDuration(sec?: number | null): string {
  if (!sec) return "--:--";
  const s = Math.round(sec);
  return `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
}

function fmtDate(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/**
 * 关注的作者：只看我关注的人公开的作品，按发布时间倒序。
 * 不做推荐算法，也没有"猜你喜欢"——这一页的意义是"我认得的人新拍了什么"。
 */
export default async function FollowingPage() {
  const me = await getCurrentUser();

  if (!me) {
    return (
      <>
        <div className="crumb">
          <Link href="/">首页</Link>
          <span>/</span>
          <span>关注</span>
        </div>
        <section className="card" style={{ padding: 24 }}>
          <h1 style={{ fontFamily: "var(--serif)", fontSize: 22, margin: "0 0 10px" }}>关注</h1>
          <p className="muted" style={{ margin: 0, lineHeight: 1.85 }}>
            登录后就能关注认得的作者，他们的新片会按时间排在这一页，不用在精选里翻。
          </p>
          <div className="row" style={{ marginTop: 16 }}>
            <Link href="/login" className="btn btn-primary">
              登录 / 注册
            </Link>
            <Link href="/reels" className="btn btn-ghost">
              先去精选看看
            </Link>
          </div>
        </section>
      </>
    );
  }

  const [authors, feed] = await Promise.all([
    db
      .select({
        id: users.id,
        nickname: users.nickname,
        avatarUrl: users.avatarUrl,
      })
      .from(follows)
      .innerJoin(users, eq(users.id, follows.followeeId))
      .where(eq(follows.followerId, me.id))
      .orderBy(desc(follows.createdAt))
      .limit(60),
    db
      .select({
        id: videos.id,
        title: videos.title,
        coverAssetId: videos.coverAssetId,
        durationSec: videos.durationSec,
        commentCount: videos.commentCount,
        publishedAt: videos.publishedAt,
        createdAt: videos.createdAt,
        authorId: videos.authorId,
        authorName: users.nickname,
        authorAvatar: users.avatarUrl,
      })
      .from(follows)
      .innerJoin(videos, eq(videos.authorId, follows.followeeId))
      .innerJoin(users, eq(users.id, videos.authorId))
      .where(
        and(
          eq(follows.followerId, me.id),
          eq(videos.status, "published"),
          eq(videos.visibility, "public"),
        ),
      )
      .orderBy(desc(sql`coalesce(${videos.publishedAt}, ${videos.createdAt})`))
      .limit(40),
  ]);

  return (
    <>
      <PageViewTrack name="following_view" />
      <div className="crumb">
        <Link href="/">首页</Link>
        <span>/</span>
        <span>关注</span>
      </div>

      <div className="sec-head">
        <h1 className="sec-title">关注的作者</h1>
        <span className="sec-sub">
          {authors.length} 位 · {feed.length} 条新片
        </span>
      </div>

      {authors.length === 0 ? (
        <section className="card" style={{ padding: 22 }}>
          <p className="muted" style={{ margin: 0, lineHeight: 1.85 }}>
            还没关注谁。在精选里点开一条你愿意跟着看的片子，播放页作者名旁边有个「＋ 关注」，或者在作者的公开主页上关。
          </p>
          <div className="row" style={{ marginTop: 16 }}>
            <Link href="/reels" className="btn btn-primary">
              去精选认人
            </Link>
            <Link href="/me" className="btn btn-ghost">
              回我的
            </Link>
          </div>
        </section>
      ) : (
        <>
          <div className="me-hint me-hint-row" style={{ marginBottom: 16 }}>
            <span>关注不占积分、不换推荐位，只决定这一页出现谁；不想看就点「已关注」取消。</span>
          </div>

          <div className="fauthors">
            {authors.map((a) => (
              <span key={a.id} className="fauthor">
                <Link href={`/u/${a.id}`} className="fauthor-id">
                  <Avatar nickname={a.nickname} avatarUrl={a.avatarUrl} size={26} />
                  <span>{a.nickname}</span>
                </Link>
                <FollowButton userId={a.id} initialFollowing />
              </span>
            ))}
          </div>

          <div className="sec-head">
            <h2 className="sec-title">他们的新片</h2>
            <span className="sec-sub">按发布时间倒序 · 只算公开作品</span>
          </div>

          {feed.length === 0 ? (
            <div className="card" style={{ padding: 20 }}>
              <p className="muted" style={{ margin: 0, lineHeight: 1.85 }}>
                你关注的作者还没交公开作品。等他们发第一条，这里就会有。
              </p>
            </div>
          ) : (
            <ul className="fwlist">
              {feed.map((v) => (
                <li key={v.id}>
                  <Link href={`/watch/${v.id}`} className="fwrow">
                    <span className="fwthumb">
                      {v.coverAssetId ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img src={`/api/media/${v.coverAssetId}`} alt="" loading="lazy" />
                      ) : (
                        <span className="fwthumb-none">无封面</span>
                      )}
                    </span>
                    <span className="fwmain">
                      <span className="fwtitle">{v.title}</span>
                      <span className="fwmeta">
                        <span className="fwauthor">
                          <Avatar nickname={v.authorName} avatarUrl={v.authorAvatar} size={16} />
                          {v.authorName}
                        </span>
                        <span>{fmtDuration(v.durationSec)}</span>
                        <span>{v.commentCount} 条互评</span>
                        <span>{fmtDate(v.publishedAt ?? v.createdAt)}</span>
                      </span>
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </>
  );
}
