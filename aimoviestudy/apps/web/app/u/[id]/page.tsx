import Link from "next/link";
import { notFound } from "next/navigation";
import { and, desc, eq, inArray, or, sql } from "drizzle-orm";
import { db } from "@repo/db";
import { blocks, clips, comments, diagnoses, favorites, follows, shotExports, users, videos } from "@repo/db/schema";
import { getCurrentUser } from "@/lib/auth";
import { Avatar } from "@/components/avatar";
import { FollowButton } from "@/components/follow-button";
import { CoverArt } from "@/components/cover-art";
import { BlockButton } from "@/components/block-button";
import { tagLabel } from "@/content/tag-dict";
import { safeLinks } from "@/lib/profile-links";
import { profileStylesheet, resolveSkin, resolveTexture, findSkin, findTexture } from "@/lib/skins";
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
export default async function UserPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ tab?: string }>;
}) {
  const { id } = await params;
  const { tab: tabRaw } = await searchParams;
  const me = await getCurrentUser();

  const rows = await db
    .select({
      id: users.id,
      nickname: users.nickname,
      avatarUrl: users.avatarUrl,
      bio: users.bio,
      coverUrl: users.coverUrl,
      coverCrop: users.coverCrop,
      coverTemplate: users.coverTemplate,
      goodAt: users.goodAt,
      links: users.links,
      tier: users.tier,
      level: users.level,
      profileVisibility: users.profileVisibility,
      skin: users.skin,
      bgTexture: users.bgTexture,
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
  // 主页主题（v51）：访客看到的是作者自己挑的皮肤 + 纹理，不是自己的
  const authorSkin = resolveSkin(person.skin);
  const authorTexture = resolveTexture(person.bgTexture);
  const authorSkinName = findSkin(authorSkin)?.name ?? authorSkin;
  const authorTextureName = findTexture(authorTexture)?.name ?? authorTexture;

  // 需求 F-3.16：拉黑（双向）与「仅好友可见」都在这道闸口拦下，后面的作品/收藏一律不查
  const blockedEither = !isMe && me
    ? (
        await db
          .select({ userId: blocks.userId })
          .from(blocks)
          .where(
            or(
              and(eq(blocks.userId, me.id), eq(blocks.blockedId, person.id)),
              and(eq(blocks.userId, person.id), eq(blocks.blockedId, me.id)),
            ),
          )
          .limit(1)
      ).length > 0
    : false;

  // 好友 = 互关；自己看自己永远放行
  let mutual = false;
  let iFollowForGate = false;
  if (!isMe && me && !blockedEither) {
    const pair = await db
      .select({ followerId: follows.followerId, followeeId: follows.followeeId })
      .from(follows)
      .where(
        or(
          and(eq(follows.followerId, me.id), eq(follows.followeeId, person.id)),
          and(eq(follows.followerId, person.id), eq(follows.followeeId, me.id)),
        ),
      );
    mutual = pair.length === 2;
    iFollowForGate = pair.some((f) => f.followerId === me.id);
  }

  const friendsOnly = person.profileVisibility === "friends" && !isMe;
  const gated = blockedEither ? "blocked" : friendsOnly && !mutual ? "friends" : null;

  if (gated) {
    return (
      <div className="pskin" data-skin={authorSkin} data-texture={authorTexture}>
        <style dangerouslySetInnerHTML={{ __html: profileStylesheet() }} />
        <div className="crumb">
          <Link href="/">首页</Link>
          <span>/</span>
          <span>同学主页</span>
        </div>
        <div className="gate">
          <div className="gate-face">
            <Avatar nickname={person.nickname} avatarUrl={person.avatarUrl} size={56} ring />
            <div>
              <h1 className="me-name">{person.nickname}</h1>
              <span className="gate-sub">
                {gated === "blocked" ? "这位同学的主页现在看不到" : "TA 把主页设成了仅好友可见"}
              </span>
            </div>
          </div>
          <p className="gate-note">
            {gated === "blocked"
              ? "拉黑是双向的：你们互相都看不到对方的主页和作品。想恢复就解除拉黑。"
              : mutual
                ? "你们已经是互关好友，刷新一下就能看。"
                : "互关之后才能看到 TA 的作品、分镜和收藏。先关注一下，等对方回关。"}
          </p>
          <div className="gate-acts">
            {me && !isMe ? (
              gated === "friends" ? (
                <FollowButton userId={person.id} initialFollowing={iFollowForGate} />
              ) : (
                <BlockButton userId={person.id} initialBlocked={true} />
              )
            ) : (
              <Link href="/login" className="btn btn-ghost btn-sm">
                登录后查看
              </Link>
            )}
            <Link href="/" className="btn btn-ghost btn-sm">
              回首页
            </Link>
          </div>
        </div>
      </div>
    );
  }

  const [works, receivedRows, followRows, followingRows, myFollowRows] = await Promise.all([
    db
      .select({
        id: videos.id,
        title: videos.title,
        coverAssetId: videos.coverAssetId,
        durationSec: videos.durationSec,
        pinPosition: videos.pinPosition,
        publishedAt: videos.publishedAt,
        createdAt: videos.createdAt,
      })
      .from(videos)
      .where(and(eq(videos.authorId, person.id), eq(videos.status, "published"), eq(videos.visibility, "public")))
      // 置顶作品排最前（需求 F-3.13），其余按发布时间倒序
      .orderBy(
        sql`case when ${videos.pinPosition} is null then 1 else 0 end`,
        videos.pinPosition,
        desc(sql`coalesce(${videos.publishedAt}, ${videos.createdAt})`),
      )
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

  // 三个 Tab（需求 F-3.12）：作品 / 分镜 / 收藏。收藏是私人的，只给本人看
  const tab: "works" | "clips" | "faves" = tabRaw === "clips" ? "clips" : tabRaw === "faves" ? "faves" : "works";
  const shotTotal = [...clipMap.values()].reduce((a, b) => a + b, 0);

  const [exportRows, exportCountRows, favCountRows, favRows] = await Promise.all([
    db
      .select({
        id: shotExports.id,
        styleCode: shotExports.styleCode,
        shots: shotExports.shots,
        totalSec: shotExports.totalSec,
        createdAt: shotExports.createdAt,
      })
      .from(shotExports)
      .where(eq(shotExports.userId, person.id))
      .orderBy(desc(shotExports.createdAt))
      .limit(20),
    db.select({ n: sql<number>`count(*)::int` }).from(shotExports).where(eq(shotExports.userId, person.id)),
    isMe
      ? db.select({ n: sql<number>`count(*)::int` }).from(favorites).where(eq(favorites.userId, person.id))
      : Promise.resolve([] as { n: number }[]),
    isMe && tab === "faves"
      ? db
          .select({
            id: videos.id,
            title: videos.title,
            coverAssetId: videos.coverAssetId,
            durationSec: videos.durationSec,
            visibility: videos.visibility,
            status: videos.status,
            savedAt: favorites.createdAt,
          })
          .from(favorites)
          .innerJoin(videos, eq(videos.id, favorites.videoId))
          .where(eq(favorites.userId, person.id))
          .orderBy(desc(favorites.createdAt))
          .limit(30)
      : Promise.resolve(
          [] as {
            id: string;
            title: string;
            coverAssetId: string | null;
            durationSec: number | null;
            visibility: string;
            status: string;
            savedAt: Date;
          }[],
        ),
  ]);

  const exportCount = Number(exportCountRows[0]?.n ?? 0);
  const favCount = Number(favCountRows[0]?.n ?? 0);
  const tabHref = (key: "works" | "clips" | "faves") => (key === "works" ? `/u/${person.id}` : `/u/${person.id}?tab=${key}`);

  return (
    <div className="pskin" data-skin={authorSkin} data-texture={authorTexture}>
      <style dangerouslySetInnerHTML={{ __html: profileStylesheet() }} />
      <div className="crumb">
        <Link href="/">首页</Link>
        <span>/</span>
        <span>{isMe ? "我的主页" : "同学主页"}</span>
        {isMe ? null : (
          <span className="pskin-note">
            TA 的主题 · {authorSkinName}
            {authorTexture === "auto" ? "" : ` · ${authorTextureName}`}
          </span>
        )}
      </div>

      <div className="me-head">
        <CoverArt url={person.coverUrl} crop={person.coverCrop} template={person.coverTemplate} />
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
            <span className="me-hint-acts">
              <FollowButton userId={person.id} initialFollowing={iFollow} />
              <BlockButton userId={person.id} initialBlocked={false} />
            </span>
          ) : (
            <Link href="/login" className="btn btn-ghost btn-sm">
              登录后关注
            </Link>
          )}
        </div>
      )}

      <nav className="me-tabs" aria-label="主页分区">
        <Link href={tabHref("works")} className={`me-tab${tab === "works" ? " on" : ""}`} aria-current={tab === "works" ? "page" : undefined}>
          作品 <b>{works.length}</b>
        </Link>
        <Link href={tabHref("clips")} className={`me-tab${tab === "clips" ? " on" : ""}`} aria-current={tab === "clips" ? "page" : undefined}>
          分镜 <b>{shotTotal}</b>
        </Link>
        <Link href={tabHref("faves")} className={`me-tab${tab === "faves" ? " on" : ""}`} aria-current={tab === "faves" ? "page" : undefined}>
          收藏 <b>{isMe ? favCount : "私"}</b>
        </Link>
        <span className="me-tabs-hint">
          {tab === "clips" ? `分镜包 ${exportCount} 份` : tab === "faves" ? (isMe ? "只有你自己看得到" : "收藏是私人抽屉") : "置顶优先 · 其余按时间"}
        </span>
      </nav>

      {tab === "works" ? (
        <section className="me-sec">
          <div className="sec-head">
            <h2 className="sec-title">{isMe ? "我公开的片子" : "TA 公开的片子"}</h2>
            <span className="sec-sub">{works.length} 条 · 置顶优先，其余按发布时间倒序</span>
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
                        {w.pinPosition !== null ? <i className="me-badge pin">置顶</i> : null}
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
      ) : null}

      {tab === "clips" ? (
        <section className="me-sec">
          <div className="sec-head">
            <h2 className="sec-title">分镜</h2>
            <span className="sec-sub">
              作品里共 {shotTotal} 镜 · 导出过 {exportCount} 份分镜包
            </span>
          </div>
          {exportRows.length === 0 ? (
            <div className="card" style={{ padding: 18 }}>
              <p className="muted" style={{ margin: 0, lineHeight: 1.85 }}>
                {isMe
                  ? "还没导出过分镜包。看片诊断完、进「分镜」把待改的点拆成镜头，就能导出一份。"
                  : "TA 还没导出过分镜包。"}
              </p>
            </div>
          ) : (
            <ul className="me-shots">
              {exportRows.map((x) => (
                <li key={x.id} className="me-shot">
                  <span className="ms-style">{x.styleCode ?? "通用"}</span>
                  <span className="ms-main">
                    <b>{x.shots} 镜</b>
                    <span className="dim">合计 {x.totalSec} 秒 · 平均 {x.shots ? Math.round(x.totalSec / x.shots) : 0} 秒/镜</span>
                  </span>
                  <span className="ms-time">{fmtDate(x.createdAt)}</span>
                </li>
              ))}
            </ul>
          )}
          {shotTotal > 0 ? (
            <p className="me-note">
              镜头明细在各片的观看页里 —— 分镜是按片子组织的，这里只汇总导出记录。
            </p>
          ) : null}
        </section>
      ) : null}

      {tab === "faves" ? (
        <section className="me-sec">
          <div className="sec-head">
            <h2 className="sec-title">收藏</h2>
            <span className="sec-sub">{isMe ? `${favCount} 条 · 只有你自己看得到` : "私人抽屉"}</span>
          </div>
          {!isMe ? (
            <div className="card" style={{ padding: 18 }}>
              <p className="muted" style={{ margin: 0, lineHeight: 1.85 }}>
                收藏是给自己攒的片单，别人看不到。想看片子直接翻「{works.length} 条公开作品」那一栏。
              </p>
            </div>
          ) : favRows.length === 0 ? (
            <div className="card" style={{ padding: 18 }}>
              <p className="muted" style={{ margin: 0, lineHeight: 1.85 }}>
                还没收藏。刷片时点收藏，好的构图就留在这里当参考。
              </p>
            </div>
          ) : (
            <ul className="me-list">
              {favRows.map((w) => (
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
                        {w.status !== "published" ? <i className="me-badge">未发布</i> : null}
                        {w.visibility !== "public" ? <i className="me-badge">私密</i> : null}
                        <span>收藏于 {fmtDate(w.savedAt)}</span>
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
      ) : null}
    </div>
  );
}
