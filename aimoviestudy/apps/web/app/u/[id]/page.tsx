import Link from "next/link";
import { notFound } from "next/navigation";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { db } from "@repo/db";
import { clips, comments, diagnoses, follows, users, videos } from "@repo/db/schema";
import { getCurrentUser } from "@/lib/auth";
import { Avatar } from "@/components/avatar";
import { FollowButton } from "@/components/follow-button";
import { tagLabel } from "@/content/tag-dict";
import { safeLinks } from "@/lib/profile-links";
import "../../me.css";

export const dynamic = "force-dynamic";

function fmtDuration(sec?: number | null): string {
  if (!sec) return "--:--";
  const s = Math.round(sec);
  return `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
}

function fmtDate(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const rows = await db.select({ nickname: users.nickname }).from(users).where(eq(users.id, id)).limit(1);
  const name = rows[0]?.nickname;
  return { title: name ? `${name} · 取景` : "同学 · 取景" };
}

/** 公开主页：只放公开已发布的作品，私密片和邮箱一律不出现 */
export default async function UserPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const me = await getCurrentUser();

  const rows = await db
    .select({
      id: users.id,
      nickname: users.nickname,
      avatarUrl: users.avatarUrl,
      bio: users.bio,
      coverUrl: users.coverUrl,
      coverCrop: users.coverCrop,
      goodAt: users.goodAt,
      links: users.links,
      tier: users.tier,
      level: users.level,
      createdAt: users.createdAt,
    })
    .from(users)
    .where(eq(users.id, id))
    .limit(1);
  const person = rows[0];
  if (!person) notFound();

  const isMe = me?.id === person.id;
  const goodAtCodes = (person.goodAt ?? "")
    .split(",")
    .map((s) => s.trim().toUpperCase())
    .filter(Boolean);
  const personLinks = safeLinks(person.links);

  const [works, receivedRows, followRows, followingRows, myFollowRows] = await Promise.all([
    db
      .select({
        id: videos.id,
        title: videos.title,
        coverAssetId: videos.coverAssetId,
        durationSec: videos.durationSec,
        publishedAt: videos.publishedAt,
        createdAt: videos.createdAt,
      })
      .from(videos)
      .where(and(eq(videos.authorId, person.id), eq(videos.status, "published"), eq(videos.visibility, "public")))
      .orderBy(desc(sql`coalesce(${videos.publishedAt}, ${videos.createdAt})`))
      .limit(30),
    db
      .select({ n: sql<number>`count(*)::int` })
      .from(comments)
      .innerJoin(videos, eq(videos.id, comments.videoId))
      .where(and(eq(videos.authorId, person.id), eq(comments.status, "pass"))),
    db.select({ n: sql<number>`count(*)::int` }).from(follows).where(eq(follows.followeeId, person.id)),
    db.select({ n: sql<number>`count(*)::int` }).from(follows).where(eq(follows.followerId, person.id)),
    me && !isMe
      ? db
          .select({ followerId: follows.followerId })
          .from(follows)
          .where(and(eq(follows.followerId, me.id), eq(follows.followeeId, person.id)))
          .limit(1)
      : Promise.resolve([] as { followerId: string }[]),
  ]);

  const followers = Number(followRows[0]?.n ?? 0);
  const followingCount = Number(followingRows[0]?.n ?? 0);
  const iFollow = myFollowRows.length > 0;

  const ids = works.map((w) => w.id);
  const [clipRows, diagRows] = await Promise.all([
    ids.length
      ? db
          .select({ videoId: clips.videoId, n: sql<number>`count(*)::int` })
          .from(clips)
          .where(inArray(clips.videoId, ids))
          .groupBy(clips.videoId)
      : Promise.resolve([] as { videoId: string; n: number }[]),
    ids.length
      ? db
          .select({ videoId: diagnoses.videoId, score: diagnoses.score, createdAt: diagnoses.createdAt })
          .from(diagnoses)
          .where(and(inArray(diagnoses.videoId, ids), eq(diagnoses.status, "done")))
          .orderBy(desc(diagnoses.createdAt))
      : Promise.resolve([] as { videoId: string | null; score: unknown; createdAt: Date }[]),
  ]);

  const clipMap = new Map(clipRows.map((r) => [r.videoId, r.n]));
  // 同一条片子诊断过多次，只取最新那次的待改条数
  const diagMap = new Map<string, number>();
  for (const d of diagRows) {
    if (!d.videoId || diagMap.has(d.videoId)) continue;
    const problems = (d.score as { problems?: unknown[] } | null)?.problems;
    diagMap.set(d.videoId, Array.isArray(problems) ? problems.length : 0);
  }
  const received = Number(receivedRows[0]?.n ?? 0);

  return (
    <>
      <div className="crumb">
        <Link href="/">首页</Link>
        <span>/</span>
        <span>{isMe ? "我的主页" : "同学主页"}</span>
      </div>

      <div className="me-head">
        <div
          className="me-cover"
          style={
            person.coverUrl
              ? {
                  backgroundImage: `url(${person.coverUrl})`,
                  backgroundPosition:
                    person.coverCrop === "top" ? "center 12%" : person.coverCrop === "bottom" ? "center 88%" : "center 45%",
                }
              : undefined
          }
          aria-hidden
        />
        <Avatar nickname={person.nickname} avatarUrl={person.avatarUrl} size={62} ring />
        <div className="me-id">
          <h1 className="me-name">{person.nickname}</h1>
          <div className="me-sub">
            <span className="me-tier">{person.tier === "pro" ? "会员" : "免费版"}</span>
            <span>L{person.level}</span>
            <span>{fmtDate(person.createdAt)} 加入</span>
          </div>
          <p className="me-bio">
            {person.bio || (isMe ? "还没写简介 —— 回「我的」写一句，别人来这里就能看到你在练什么。" : "这位同学还没写简介。")}
          </p>
          {goodAtCodes.length ? (
            <div className="me-goodat">
              <span className="mg-label">擅长</span>
              {goodAtCodes.map((c) => (
                <span key={c} className="mg-chip">
                  {tagLabel(c)}
                </span>
              ))}
            </div>
          ) : null}
          {personLinks.length ? (
            <div className="me-links">
              {personLinks.map((l) => (
                <a key={l.kind} className="ml-chip" href={l.url} target="_blank" rel="noopener noreferrer nofollow ugc">
                  {l.label} ↗
                </a>
              ))}
            </div>
          ) : null}
        </div>
        <div className="me-stats">
          <span>
            <b>{works.length}</b>公开作品
          </span>
          <span>
            <b>{followers}</b>粉丝
          </span>
          <span>
            <b>{followingCount}</b>关注
          </span>
          <span>
            <b>{received}</b>收到互评
          </span>
        </div>
      </div>

      {isMe ? (
        <p className="me-hint">
          这是别人看到的你 —— 只有公开作品出现在这里，私密片和邮箱都不会露。想改资料回{" "}
          <Link href="/me">「我的」</Link>，想看关注的作者回 <Link href="/following">「关注」</Link>。
        </p>
      ) : (
        <div className="me-hint me-hint-row">
          <span>认真评一条（≥10 字）能帮 TA 改下一版，也给你攒 1 分；3 分换 1 次推荐位。</span>
          {me ? (
            <FollowButton userId={person.id} initialFollowing={iFollow} />
          ) : (
            <Link href="/login" className="btn btn-ghost btn-sm">
              登录后关注
            </Link>
          )}
        </div>
      )}

      <section className="me-sec">
        <div className="sec-head">
          <h2 className="sec-title">{isMe ? "我公开的片子" : "TA 公开的片子"}</h2>
          <span className="sec-sub">{works.length} 条 · 按发布时间倒序</span>
        </div>

        {works.length === 0 ? (
          <div className="card" style={{ padding: 18 }}>
            <p className="muted" style={{ margin: 0, lineHeight: 1.85 }}>
              {isMe ? "还没有公开的片子。交一条、可见性设成公开，这里就出来了。" : "TA 还没有公开的片子。"}
            </p>
          </div>
        ) : (
          <ul className="me-list">
            {works.map((w) => (
              <li key={w.id}>
                <Link href={`/watch/${w.id}`} className="me-row">
                  <span className="me-thumb">
                    {w.coverAssetId ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={`/api/media/${w.coverAssetId}`} alt="" loading="lazy" />
                    ) : (
                      <span className="me-thumb-none">无封面</span>
                    )}
                    <span className="me-thumb-dur">{fmtDuration(w.durationSec)}</span>
                  </span>
                  <span className="me-main">
                    <span className="me-title">{w.title}</span>
                    <span className="me-line dim">
                      <i className="me-badge">{clipMap.get(w.id) ?? 0} 镜</i>
                      <span>·</span>
                      {diagMap.has(w.id) ? `诊断 · ${diagMap.get(w.id)} 条待改` : "未诊断"}
                      <span>·</span>
                      {fmtDate(w.publishedAt ?? w.createdAt)}
                    </span>
                  </span>
                  <span className="me-go" aria-hidden>
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                      <path d="m9 6 6 6-6 6" />
                    </svg>
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </section>
    </>
  );
}
