import Link from "next/link";
import { and, desc, eq, or, sql } from "drizzle-orm";
import { db } from "@repo/db";
import { follows, topics, users, videos } from "@repo/db/schema";
import { getCurrentUser } from "@/lib/auth";
import { Avatar } from "@/components/avatar";
import { FeedHookCard } from "@/components/feed-hook";
import { FollowButton } from "@/components/follow-button";
import { PageViewTrack } from "@/components/page-view-track";
import { hookCountFor, interleaveHooks } from "@/content/feed-hooks";
import { fetchMuteSignals, fetchRecommendAuthors, fetchRecommendFeed, scoreNote } from "@/lib/discover";

export const dynamic = "force-dynamic";

/** 今日命题（F-2.9 口径，与首页一致：当天命题优先，没有就落兜底常驻题） */
async function getTodayTopic(): Promise<{ id: string; title: string } | null> {
  const today = new Date().toISOString().slice(0, 10);
  try {
    const rows = await db
      .select({ id: topics.id, title: topics.title })
      .from(topics)
      .where(or(and(eq(topics.activeDate, today), eq(topics.isFallback, false)), eq(topics.isFallback, true)))
      .orderBy(desc(topics.activeDate))
      .limit(1);
    return rows[0] ?? null;
  } catch {
    return null;
  }
}

function fmtDuration(sec?: number | null): string {
  if (!sec) return "--:--";
  const s = Math.round(sec);
  return `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
}

function fmtDate(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/**
 * 动态流（M3）：两个 tab 共用一页。
 *  - 关注：只看我关注的人公开的作品，按发布时间倒序。这一页的意义是「我认得的人新拍了什么」。
 *  - 推荐：没见过的人 + 值得点开的片，按「互动分 / 时间衰减」排，剔除自己和已关注的人。
 * 都不做「猜你喜欢」那套画像，排序口径写在页面上，谁都能复算。
 */
export default async function FollowingPage({
  searchParams,
}: {
  searchParams?: Promise<{ tab?: string }>;
}) {
  const sp = (await searchParams) ?? {};
  const tab = sp.tab === "recommend" ? "recommend" : "following";
  const me = await getCurrentUser();

  const [authors, feed] = me
    ? await Promise.all([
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
      ])
    : [[], []];

  const [recAuthors, recFeed, muteSignals] =
    tab === "recommend"
      ? await Promise.all([fetchRecommendAuthors(me?.id ?? null), fetchRecommendFeed(me?.id ?? null), fetchMuteSignals(me?.id ?? null)])
      : [[], [], { total: 0, byAuthor: new Map(), byKind: new Map() }];

  const todayTopic = await getTodayTopic();
  const recRows = interleaveHooks(recFeed, undefined, todayTopic);
  const followRows = interleaveHooks(feed, undefined, todayTopic);
  const recHooks = hookCountFor(recFeed.length);
  const followHooks = hookCountFor(feed.length);

  return (
    <>
      <PageViewTrack name={tab === "recommend" ? "discover_view" : "following_view"} />
      <div className="crumb">
        <Link href="/">首页</Link>
        <span>/</span>
        <span>{tab === "recommend" ? "推荐" : "关注"}</span>
      </div>

      <nav className="dyntabs" aria-label="动态流切换">
        <Link href="/following" className={`dtab${tab === "following" ? " on" : ""}`} aria-current={tab === "following"}>
          关注
          {me ? <span className="dtab-n">{authors.length}</span> : null}
        </Link>
        <Link
          href="/following?tab=recommend"
          className={`dtab${tab === "recommend" ? " on" : ""}`}
          aria-current={tab === "recommend"}
        >
          推荐
        </Link>
        <Link href="/feed" className="dtab dtab-feed">
          刷片
        </Link>
      </nav>

      {tab === "recommend" ? (
        <>
          <div className="sec-head">
            <h1 className="sec-title">推荐</h1>
            <span className="sec-sub">按互动分 ÷ 时间衰减排 · 不含你关注的人</span>
          </div>
          <div className="me-hint me-hint-row" style={{ marginBottom: 16 }}>
            <span>
              排序口径写死可复算：<b>(点赞×3 + 互评×5 + 1) ÷ (发布小时数 + 2)^0.7</b>
              —— 互动多、刚交的排前面，老片再热也会沉；没有画像，也没有「猜你喜欢」。
              {muteSignals.total > 0 ? (
                <>
                  {" "}
                  你划过 <b>{muteSignals.total}</b> 条「不感兴趣」，这些不只不再出现，还会让<b>同一作者</b>与<b>同一类型</b>
                  往后沉（除 <b>1 + 0.8×作者划过数</b>，再除 <b>1 + 0.4×同类型划过数</b>）——
                  只影响排序，不隐藏、不改作品，恢复在{" "}
                  <Link href="/me/mutes">我的 → 不感兴趣的</Link>。
                </>
              ) : null}
            </span>
          </div>

          {recAuthors.length > 0 ? (
            <>
              <div className="sec-head">
                <h2 className="sec-title">值得关注</h2>
                <span className="sec-sub">点「＋ 关注」，他们的新片就进「关注」那一栏</span>
              </div>
              <div className="fauthors">
                {recAuthors.map((a) => (
                  <span key={a.id} className="fauthor">
                    <Link href={`/u/${a.id}`} className="fauthor-id">
                      <Avatar nickname={a.nickname} avatarUrl={a.avatarUrl} size={26} />
                      <span>
                        {a.nickname}
                        <em className="fauthor-n">{a.works} 条片</em>
                      </span>
                    </Link>
                    <FollowButton userId={a.id} initialFollowing={false} />
                  </span>
                ))}
              </div>
            </>
          ) : null}

          <div className="sec-head">
            <h2 className="sec-title">值得点开</h2>
            <span className="sec-sub">
              {recFeed.length} 条{recHooks > 0 ? ` · 每 6 条插一张学习卡（共 ${recHooks} 张）` : ""} · 每条都写了它为什么排在这
            </span>
          </div>

          {recFeed.length === 0 ? (
            <div className="card" style={{ padding: 20 }}>
              <p className="muted" style={{ margin: 0, lineHeight: 1.85 }}>
                能推的都推完了 —— 剩下的要么是你自己的片，要么你已经关注了。去创作精选翻翻，或者点上面的作者关注几个。
              </p>
              <div className="row" style={{ marginTop: 14 }}>
                <Link href="/reels" className="btn btn-ghost">
                  去创作精选
                </Link>
                <Link href="/following" className="btn btn-ghost">
                  看关注的作者
                </Link>
              </div>
            </div>
          ) : (
            <ul className="fwlist">
              {recRows.map((row) =>
                row.type === "hook" ? (
                  <FeedHookCard key={row.hook.key} hook={row.hook} />
                ) : (
                  <li key={row.item.id}>
                    <Link href={`/watch/${row.item.id}`} className="fwrow">
                      <span className="fwthumb">
                        {row.item.coverAssetId ? (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img src={`/api/media/${row.item.coverAssetId}`} alt="" loading="lazy" />
                        ) : (
                          <span className="fwthumb-none">无封面</span>
                        )}
                      </span>
                      <span className="fwmain">
                        <span className="fwtitle">{row.item.title}</span>
                        <span className="fwmeta">
                          <span className="fwauthor">
                            <Avatar nickname={row.item.authorName} avatarUrl={row.item.authorAvatar} size={16} />
                            {row.item.authorName}
                          </span>
                          <span>{fmtDuration(row.item.durationSec)}</span>
                          <span>{scoreNote(row.item)}</span>
                          {row.item.topicTitle ? <span className="fwtag">{row.item.topicTitle}</span> : null}
                        </span>
                      </span>
                    </Link>
                  </li>
                ),
              )}
            </ul>
          )}
        </>
      ) : !me ? (
        <section className="card" style={{ padding: 24 }}>
          <h1 style={{ fontFamily: "var(--serif)", fontSize: 22, margin: "0 0 10px" }}>关注</h1>
          <p className="muted" style={{ margin: 0, lineHeight: 1.85 }}>
            登录后就能关注认得的作者，他们的新片会按时间排在这一页，不用在精选里翻。
          </p>
          <div className="row" style={{ marginTop: 16 }}>
            <Link href="/login" className="btn btn-primary">
              登录 / 注册
            </Link>
            <Link href="/following?tab=recommend" className="btn btn-ghost">
              先看推荐
            </Link>
          </div>
        </section>
      ) : (
        <>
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
                <Link href="/following?tab=recommend" className="btn btn-primary">
                  去推荐里认人
                </Link>
                <Link href="/reels" className="btn btn-ghost">
                  去精选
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
                <span className="sec-sub">
                  按发布时间倒序 · 只算公开作品
                  {followHooks > 0 ? ` · 每 6 条插一张学习卡` : ""}
                </span>
              </div>

              {feed.length === 0 ? (
                <div className="card" style={{ padding: 20 }}>
                  <p className="muted" style={{ margin: 0, lineHeight: 1.85 }}>
                    你关注的作者还没交公开作品。等他们发第一条，这里就会有。
                  </p>
                </div>
              ) : (
                <ul className="fwlist">
                  {followRows.map((row) =>
                    row.type === "hook" ? (
                      <FeedHookCard key={row.hook.key} hook={row.hook} />
                    ) : (
                      <li key={row.item.id}>
                        <Link href={`/watch/${row.item.id}`} className="fwrow">
                          <span className="fwthumb">
                            {row.item.coverAssetId ? (
                              // eslint-disable-next-line @next/next/no-img-element
                              <img src={`/api/media/${row.item.coverAssetId}`} alt="" loading="lazy" />
                            ) : (
                              <span className="fwthumb-none">无封面</span>
                            )}
                          </span>
                          <span className="fwmain">
                            <span className="fwtitle">{row.item.title}</span>
                            <span className="fwmeta">
                              <span className="fwauthor">
                                <Avatar nickname={row.item.authorName} avatarUrl={row.item.authorAvatar} size={16} />
                                {row.item.authorName}
                              </span>
                              <span>{fmtDuration(row.item.durationSec)}</span>
                              <span>{row.item.commentCount} 条互评</span>
                              <span>{fmtDate(row.item.publishedAt ?? row.item.createdAt)}</span>
                            </span>
                          </span>
                        </Link>
                      </li>
                    ),
                  )}
                </ul>
              )}
            </>
          )}
        </>
      )}
    </>
  );
}
