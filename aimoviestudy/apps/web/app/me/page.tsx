import Link from "next/link";
import { and, desc, eq, inArray, ne, sql } from "drizzle-orm";
import { db } from "@repo/db";
import { clips, comments, diagnoses, follows, shotExports, users, videos } from "@repo/db/schema";
import { getCurrentUser } from "@/lib/auth";
import { ProfileEdit } from "@/components/profile-edit";
import { VideoPinToggle } from "@/components/video-pin-toggle";
import { tagLabel } from "@/content/tag-dict";
import { safeLinks } from "@/lib/profile-links";
import { CoverArt } from "@/components/cover-art";
import { nicknameLock } from "@/lib/nickname";
import { AvatarPicker } from "@/components/avatar-picker";
import { ThemePicker } from "@/components/theme-picker";
import { DeleteAccount } from "@/components/delete-account";
import { Avatar } from "@/components/avatar";

export const metadata = { title: "我的 · 取景" };
export const dynamic = "force-dynamic";

const STATUS_LABEL: Record<string, string> = {
  draft: "草稿",
  processing: "渲染中",
  published: "已发布",
  rejected: "未过审",
  removed: "已下架",
};

const VIS_LABEL: Record<string, string> = {
  public: "公开",
  unlisted: "不公开可搜",
  private: "仅自己可见",
};

const DIAG_LABEL: Record<string, string> = {
  queued: "排队中",
  running: "正在看片",
  done: "已完成",
  failed: "失败",
};

function fmtDuration(sec?: number | null): string {
  if (!sec) return "--:--";
  const s = Math.round(sec);
  return `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
}

function fmtDate(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function timeLabel(d: Date): string {
  const diff = Date.now() - d.getTime();
  const min = Math.round(diff / 60000);
  if (min < 1) return "刚刚";
  if (min < 60) return `${min} 分钟前`;
  const h = Math.round(min / 60);
  if (h < 24) return `${h} 小时前`;
  const day = Math.round(h / 24);
  if (day < 30) return `${day} 天前`;
  return fmtDate(d);
}

function problemsOf(score: unknown): number {
  const p = (score as { problems?: unknown[] } | null)?.problems;
  return Array.isArray(p) ? p.length : 0;
}

function planShotsOf(shotPlan: unknown): number {
  return Array.isArray(shotPlan) ? shotPlan.length : 0;
}

function pct(n: number, d: number): number {
  return d > 0 ? Math.round((n / d) * 100) : 0;
}

export default async function MePage() {
  const me = await getCurrentUser();
  // 擅长风格存的是逗号串，页面上一律按标签字典还原成「A4 韩剧 · 柔光人像」这种写法
  const goodAtCodes = (me?.goodAt ?? "")
    .split(",")
    .map((s) => s.trim().toUpperCase())
    .filter(Boolean);
  // 外链存的是 [{kind,url}]，渲染前统一洗一遍（只放行 http(s)、最多 2 条）
  const myLinks = safeLinks(me?.links);

  if (!me) {
    return (
      <>
        <div className="crumb">
          <Link href="/">首页</Link>
          <span>/</span>
          <span>我的</span>
        </div>
        <div className="topic-hero">
          <h1>我的</h1>
          <p className="muted" style={{ maxWidth: "32em", marginTop: 0, marginBottom: 16, lineHeight: 1.85 }}>
            登录后这里放你自己的东西：交了哪些片、每条被评成什么样、诊断跑了几次、积分还剩多少。
          </p>
          <div className="row">
            <Link href="/login" className="btn btn-primary">
              登录 / 注册
            </Link>
          </div>
        </div>
      </>
    );
  }

  const myVideos = await db
    .select({
      id: videos.id,
      title: videos.title,
      coverAssetId: videos.coverAssetId,
      outputAssetId: videos.outputAssetId,
      status: videos.status,
      visibility: videos.visibility,
      durationSec: videos.durationSec,
      commentCount: videos.commentCount,
      boostUntil: videos.boostUntil,
      shotPlan: videos.shotPlan,
      pinPosition: videos.pinPosition,
      publishedAt: videos.publishedAt,
      createdAt: videos.createdAt,
    })
    .from(videos)
    .where(eq(videos.authorId, me.id))
    // 置顶的排最前（1→3），其余按时间倒序
    .orderBy(
      sql`case when ${videos.pinPosition} is null then 1 else 0 end`,
      videos.pinPosition,
      desc(sql`coalesce(${videos.publishedAt}, ${videos.createdAt})`),
    )
    .limit(60);

  const ids = myVideos.map((v) => v.id);

  const [clipRows, diagRows, receivedRows, givenRows, exportRows, myDiagRows, receivedList, givenList, followRows, fanRows] = await Promise.all([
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
    db
      .select({ n: sql<number>`count(*)::int` })
      .from(comments)
      .innerJoin(videos, eq(videos.id, comments.videoId))
      .where(and(eq(videos.authorId, me.id), eq(comments.status, "pass"))),
    db
      .select({ n: sql<number>`count(*)::int` })
      .from(comments)
      .where(and(eq(comments.userId, me.id), eq(comments.status, "pass"))),
    // 分镜包导出打点（点「导出分镜包」时前端回打的一笔）
    db
      .select({
        n: sql<number>`count(*)::int`,
        lastAt: sql<string | null>`max(${shotExports.createdAt})::text`,
      })
      .from(shotExports)
      .where(eq(shotExports.userId, me.id)),
    db
      .select({
        id: diagnoses.id,
        status: diagnoses.status,
        score: diagnoses.score,
        createdAt: diagnoses.createdAt,
        videoId: diagnoses.videoId,
        videoTitle: videos.title,
      })
      .from(diagnoses)
      .leftJoin(videos, eq(videos.id, diagnoses.videoId))
      .where(eq(diagnoses.userId, me.id))
      .orderBy(desc(diagnoses.createdAt))
      .limit(12),
    // 别人给我片子的互评（最近 20 条）
    db
      .select({
        id: comments.id,
        content: comments.content,
        createdAt: comments.createdAt,
        videoId: videos.id,
        videoTitle: videos.title,
        coverAssetId: videos.coverAssetId,
        fromName: users.nickname,
        fromAvatar: users.avatarUrl,
        fromId: users.id,
      })
      .from(comments)
      .innerJoin(videos, eq(videos.id, comments.videoId))
      .innerJoin(users, eq(users.id, comments.userId))
      .where(and(eq(videos.authorId, me.id), eq(comments.status, "pass"), ne(comments.userId, me.id)))
      .orderBy(desc(comments.createdAt))
      .limit(20),
    // 我给别人的互评（最近 20 条）
    db
      .select({
        id: comments.id,
        content: comments.content,
        createdAt: comments.createdAt,
        videoId: videos.id,
        videoTitle: videos.title,
        coverAssetId: videos.coverAssetId,
        toName: users.nickname,
        toAvatar: users.avatarUrl,
        toId: users.id,
      })
      .from(comments)
      .innerJoin(videos, eq(videos.id, comments.videoId))
      .innerJoin(users, eq(users.id, videos.authorId))
      .where(and(eq(comments.userId, me.id), eq(comments.status, "pass")))
      .orderBy(desc(comments.createdAt))
      .limit(20),
    db.select({ n: sql<number>`count(*)::int` }).from(follows).where(eq(follows.followerId, me.id)),
    db.select({ n: sql<number>`count(*)::int` }).from(follows).where(eq(follows.followeeId, me.id)),
  ]);

  const followCount = Number(followRows[0]?.n ?? 0);
  const fansCount = Number(fanRows[0]?.n ?? 0);

  const clipMap = new Map(clipRows.map((r) => [r.videoId, r.n]));
  // 一条片子可能诊断过多次，只取最新那次的问题条数
  const diagMap = new Map<string, number>();
  for (const d of diagRows) {
    if (!d.videoId || diagMap.has(d.videoId)) continue;
    diagMap.set(d.videoId, problemsOf(d.score));
  }

  const received = Number(receivedRows[0]?.n ?? 0);
  const given = Number(givenRows[0]?.n ?? 0);
  const publishedCount = myVideos.filter((v) => v.status === "published").length;
  const diagDoneCount = myDiagRows.filter((d) => d.status === "done").length;

  // M2 链路指标：拆镜交片率 / 回填完成率 / 平均回填率
  const plannedVideos = myVideos.filter((v) => planShotsOf(v.shotPlan) > 0);
  const plannedCount = plannedVideos.length;
  const shotRate = pct(plannedCount, myVideos.length);
  const filledFullCount = plannedVideos.filter((v) => (clipMap.get(v.id) ?? 0) >= planShotsOf(v.shotPlan)).length;
  const fillDoneRate = pct(filledFullCount, plannedCount);
  let sumPlan = 0;
  let sumFilled = 0;
  for (const v of plannedVideos) {
    const plan = planShotsOf(v.shotPlan);
    sumPlan += plan;
    sumFilled += Math.min(clipMap.get(v.id) ?? 0, plan);
  }
  const avgFillRate = pct(sumFilled, sumPlan);
  const gap = plannedCount - filledFullCount;
  const exportCount = Number(exportRows[0]?.n ?? 0);
  const exportToVideoRate = pct(Math.min(plannedCount, exportCount), exportCount);

  return (
    <>
      <div className="crumb">
        <Link href="/">首页</Link>
        <span>/</span>
        <span>我的</span>
      </div>

      <div className="me-head">
        <CoverArt url={me.coverUrl} crop={me.coverCrop} template={me.coverTemplate} />
        <Avatar nickname={me.nickname} avatarUrl={me.avatarUrl} size={62} ring />
        <div className="me-id">
          <h1 className="me-name">{me.nickname}</h1>
          <div className="me-sub">
            <span>{me.email}</span>
            <span className="me-tier">{me.tier === "pro" ? "会员" : "免费版"}</span>
            {me.tier === "pro" ? null : (
              <Link href="/pro" className="me-hint-link">
                升级 ↗
              </Link>
            )}
            <span>L{me.level}</span>
          </div>
          <p className="me-bio">{me.bio || "还没写简介 —— 在下面写好，别人在互评里就能看到你在练什么。"}</p>
          {goodAtCodes.length ? (
            <div className="me-goodat">
              <span className="mg-label">擅长</span>
              {goodAtCodes.map((c) => (
                <span key={c} className="mg-chip">
                  {tagLabel(c)}
                </span>
              ))}
            </div>
          ) : (
            <p className="me-goodat-empty">还没标擅长风格 —— 在下面选 2–4 个，别人点开主页就知道你拍什么路数。</p>
          )}
          {myLinks.length ? (
            <div className="me-links">
              {myLinks.map((l) => (
                <a key={l.kind} className="ml-chip" href={l.url} target="_blank" rel="noopener noreferrer nofollow ugc">
                  {l.label} ↗
                </a>
              ))}
            </div>
          ) : null}
        </div>
        <div className="me-stats">
          <span>
            <b>{me.points}</b>积分
          </span>
          <span>
            <b>{myVideos.length}</b>我的片子
          </span>
          <span>
            <b>{received}</b>收到互评
          </span>
          <span>
            <b>{followCount}</b>关注
          </span>
          <span>
            <b>{fansCount}</b>粉丝
          </span>
        </div>
      </div>

      <p className="me-hint">
        积分是拿认真互评换的：评满 10 个字算一条，3 分换 1 次 24 小时推荐位。你现在给过 <b>{given}</b> 条。
        <Link href="/following" className="me-hint-link">
          关注的作者 ↗
        </Link>
        <Link href={`/u/${me.id}`} className="me-hint-link">
          别人看到的你 ↗
        </Link>
      </p>

      <p className="me-hint">
        赞过和收藏的片子单独收在一处：
        <Link href="/me/saved" className="me-hint-link">
          我赞过与收藏的 ↗
        </Link>
        <Link href="/me/reports" className="me-hint-link">
          我举报过的与处理结果 ↗
        </Link>
      </p>

      <p className="me-hint">
        看过什么也能翻回去，找不到了就移出去：
        <Link href="/me/watches" className="me-hint-link">
          我看过的片 ↗
        </Link>
        <Link href="/me/mutes" className="me-hint-link">
          我划过不感兴趣的 ↗
        </Link>
        <Link href="/me/diagnoses" className="me-hint-link">
          我的深度诊断记录 ↗
        </Link>
      </p>

      <p className="me-hint" data-my-orders>
        会员（{me.tier === "pro" ? "现在是会员" : "免费版"}）的账在这：
        <Link href="/me/orders" className="me-hint-link">
          我的会员订单 ↗
        </Link>
        <Link href="/pro" className="me-hint-link">
          看会员怎么买 ↗
        </Link>
      </p>

      <section className="me-sec">
        <div className="sec-head">
          <h2 className="sec-title">拆镜 → 交片 → 回填</h2>
          <span className="sec-sub">
            按最近 {myVideos.length} 条片子算 · 目标：拆镜 ≥60%、回填完成 ≥35%
          </span>
          <Link href="/upload" className="sec-more">
            去拆下一支
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <path d="m9 6 6 6-6 6" />
            </svg>
          </Link>
        </div>

        {myVideos.length === 0 ? (
          <div className="card" style={{ padding: 18 }}>
            <p className="muted" style={{ margin: 0, lineHeight: 1.85 }}>
              交第一条片子之后，这里会算三件事：有多少支是拆完镜才交的、有多少支把分镜全拍回来了、逐个分镜算下来填了多少。
            </p>
          </div>
        ) : (
          <>
            <div className="m2grid">
              <div className="m2card">
                <div className="m2top">
                  <span className={`m2num ${exportToVideoRate >= 60 ? "hit" : "miss"}`}>
                    {exportToVideoRate}
                    <i className="pct">%</i>
                  </span>
                  <span className="m2tag">导出 {exportCount} 次</span>
                </div>
                <div className="m2name">导出 → 交片</div>
                <div className="m2bar">
                  <i className={exportToVideoRate >= 60 ? "hit" : ""} style={{ width: `${exportToVideoRate}%` }} />
                </div>
                <p className="m2desc">
                  {exportCount === 0
                    ? "还没点过「导出分镜包」，这里等第一笔打点"
                    : `导出的包里有 ${Math.min(plannedCount, exportCount)} 次最终交回了带稿的片`}
                </p>
              </div>

              <div className="m2card">
                <div className="m2top">
                  <span className={`m2num ${shotRate >= 60 ? "hit" : "miss"}`}>
                    {shotRate}
                    <i className="pct">%</i>
                  </span>
                  <span className="m2tag">目标 ≥60%</span>
                </div>
                <div className="m2name">拆镜交片率</div>
                <div className="m2bar">
                  <i className={shotRate >= 60 ? "hit" : ""} style={{ width: `${shotRate}%` }} />
                </div>
                <p className="m2desc">
                  {plannedCount} / {myVideos.length} 条片子是先写了分镜稿才交的
                </p>
              </div>

              <div className="m2card">
                <div className="m2top">
                  <span className={`m2num ${fillDoneRate >= 35 ? "hit" : "miss"}`}>
                    {fillDoneRate}
                    <i className="pct">%</i>
                  </span>
                  <span className="m2tag">目标 ≥35%</span>
                </div>
                <div className="m2name">回填完成率</div>
                <div className="m2bar">
                  <i className={fillDoneRate >= 35 ? "hit" : ""} style={{ width: `${fillDoneRate}%` }} />
                </div>
                <p className="m2desc">
                  有分镜稿的 {plannedCount} 条里，{filledFullCount} 条把每一镜都拍齐回填了
                </p>
              </div>

              <div className="m2card">
                <div className="m2top">
                  <span className="m2num">
                    {avgFillRate}
                    <i className="pct">%</i>
                  </span>
                  <span className="m2tag">宽松口径</span>
                </div>
                <div className="m2name">平均回填率</div>
                <div className="m2bar">
                  <i style={{ width: `${avgFillRate}%` }} />
                </div>
                <p className="m2desc">
                  逐个分镜累加算：{sumFilled} / {sumPlan} 镜回了素材，少一两镜不算全废
                </p>
              </div>
            </div>

            <p className="m2foot">
              点「导出分镜包」时会打一笔点到服务端（只记镜数、秒数和风格，不记你写的文案）。所以第一项是真漏斗：导出过多少次、其中多少次真把片交回来了 —— 导出多、交片少，说明卡在「拍不出来」那一步。
              {gap > 0 ? (
                <>
                  {" "}
                  有 {gap} 条片子规划了却没回填完，
                  <Link href={`/watch/${plannedVideos.find((v) => (clipMap.get(v.id) ?? 0) < planShotsOf(v.shotPlan))?.id ?? ""}`} className="me-hint-link">
                    打开最近那条看差在哪 ↗
                  </Link>
                </>
              ) : plannedCount > 0 ? (
                " 有分镜稿的片子都拍齐了，接着拼下一条。"
              ) : (
                " 现在一条都没拆过镜 —— 去创作台第一步写两三镜再交片，这里才有数。"
              )}
            </p>
          </>
        )}
      </section>

      <section className="me-sec">
        <div className="sec-head">
          <h2 className="sec-title">我的片子</h2>
          <span className="sec-sub">
            {publishedCount} 条已发布 · 私密片只有你自己能打开
          </span>
          <Link href="/upload" className="sec-more">
            去创作台
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <path d="m9 6 6 6-6 6" />
            </svg>
          </Link>
        </div>

        {myVideos.length === 0 ? (
          <div className="card" style={{ padding: 18 }}>
            <p className="muted" style={{ margin: 0, lineHeight: 1.85 }}>
              还没交过片。去创作台把几段素材拼成一条，交完这里就有记录了。
            </p>
            <div className="row" style={{ marginTop: 12 }}>
              <Link href="/upload" className="btn btn-primary btn-sm">
                去交第一条
              </Link>
            </div>
          </div>
        ) : (
          <ul className="me-list">
            {myVideos.map((v) => {
              const boosted = !!v.boostUntil && v.boostUntil.getTime() > Date.now();
              const boostH = boosted && v.boostUntil ? Math.max(1, Math.round((v.boostUntil.getTime() - Date.now()) / 3600000)) : 0;
              const problemCount = diagMap.get(v.id);
              return (
                <li key={v.id} className="me-row-wrap">
                  <Link href={`/watch/${v.id}`} className="me-row">
                    <span className="me-thumb">
                      {v.coverAssetId ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img src={`/api/media/${v.coverAssetId}`} alt="" loading="lazy" />
                      ) : (
                        <span className="me-thumb-none">无封面</span>
                      )}
                      <span className="me-thumb-dur">{fmtDuration(v.durationSec)}</span>
                    </span>
                    <span className="me-main">
                      <span className="me-title">{v.title}</span>
                      <span className="me-line">
                        <i className={`me-badge ${v.visibility}`}>{VIS_LABEL[v.visibility] ?? v.visibility}</i>
                        <i className="me-badge">{STATUS_LABEL[v.status] ?? v.status}</i>
                        <i className="me-badge">{clipMap.get(v.id) ?? 0} 镜</i>
                        {planShotsOf(v.shotPlan) > 0 ? (
                          <i
                            className={`me-badge ${(clipMap.get(v.id) ?? 0) >= planShotsOf(v.shotPlan) ? "fill-ok" : "fill-short"}`}
                          >
                            回填 {Math.min(clipMap.get(v.id) ?? 0, planShotsOf(v.shotPlan))}/{planShotsOf(v.shotPlan)}
                          </i>
                        ) : null}
                        {boosted ? <i className="me-badge boost">★ 推荐 {boostH}h</i> : null}
                      </span>
                      <span className="me-line dim">
                        {problemCount === undefined ? "还没跑过看片诊断" : `诊断 · ${problemCount} 条待改`}
                        <span>·</span>
                        {v.commentCount} 条互评
                        <span>·</span>
                        {timeLabel(v.publishedAt ?? v.createdAt)}
                      </span>
                    </span>
                    <span className="me-go" aria-hidden>
                      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                        <path d="m9 6 6 6-6 6" />
                      </svg>
                    </span>
                  </Link>
                  <VideoPinToggle
                    videoId={v.id}
                    pinned={v.pinPosition !== null}
                    disabled={v.status !== "published" || v.visibility !== "public"}
                    disabledHint="只有公开已发布的片子能置顶"
                  />
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <section className="me-sec">
        <div className="sec-head">
          <h2 className="sec-title">我的看片诊断</h2>
          <span className="sec-sub">近 12 次 · {diagDoneCount} 次已出结论</span>
        </div>

        {myDiagRows.length === 0 ? (
          <div className="card" style={{ padding: 18 }}>
            <p className="muted" style={{ margin: 0, lineHeight: 1.85 }}>
              还没跑过诊断。随便打开一条自己的片，点「看片诊断」就能拆镜头、挑问题。
            </p>
          </div>
        ) : (
          <ul className="me-diag">
            {myDiagRows.map((d) => (
              <li key={d.id}>
                <span className={`me-diag-status ${d.status}`}>{DIAG_LABEL[d.status] ?? d.status}</span>
                <span className="me-diag-main">
                  {d.videoId ? (
                    <Link href={`/watch/${d.videoId}`}>{d.videoTitle ?? "未命名成片"}</Link>
                  ) : (
                    <span>{d.videoTitle ?? "未绑定成片的素材"}</span>
                  )}
                  <span className="me-diag-meta">
                    {d.status === "done" ? `挑出 ${problemsOf(d.score)} 条待改` : "等 worker 跑完"}
                    <span>·</span>
                    {timeLabel(d.createdAt)}
                  </span>
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="me-sec">
        <div className="sec-head">
          <h2 className="sec-title">我的互评</h2>
          <span className="sec-sub">
            收到 {received} 条 · 给出 {given} 条 · 下面各列最近 20 条
          </span>
        </div>

        <div className="me-cm-cols">
          <div className="me-cm-col">
            <h3 className="me-cm-title">
              收到的 <i>{received}</i>
            </h3>
            {receivedList.length === 0 ? (
              <p className="me-cm-empty">还没人评你的片。第一条片子交出去，互评才会来。</p>
            ) : (
              <ul className="me-cm">
                {receivedList.map((c) => (
                  <li key={c.id}>
                    <Avatar nickname={c.fromName} avatarUrl={c.fromAvatar} size={22} />
                    <div className="me-cm-body">
                      <div className="me-cm-top">
                        <Link href={`/u/${c.fromId}`}>
                          <b>{c.fromName}</b>
                        </Link>
                        <span>评了</span>
                        <Link href={`/watch/${c.videoId}`} className="me-cm-video">
                          《{c.videoTitle}》
                        </Link>
                        <span className="me-cm-time">{timeLabel(c.createdAt)}</span>
                      </div>
                      <p className="me-cm-text">{c.content}</p>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div className="me-cm-col">
            <h3 className="me-cm-title">
              给过的 <i>{given}</i>
            </h3>
            {givenList.length === 0 ? (
              <p className="me-cm-empty">
                还没评过别人的片。评满 10 个字算一条，攒 3 条换 1 次 24 小时推荐位。
              </p>
            ) : (
              <ul className="me-cm">
                {givenList.map((c) => (
                  <li key={c.id}>
                    <Avatar nickname={c.toName} avatarUrl={c.toAvatar} size={22} />
                    <div className="me-cm-body">
                      <div className="me-cm-top">
                        <span>评了</span>
                        <Link href={`/u/${c.toId}`}>
                          <b>{c.toName}</b>
                        </Link>
                        <span>的</span>
                        <Link href={`/watch/${c.videoId}`} className="me-cm-video">
                          《{c.videoTitle}》
                        </Link>
                        <span className="me-cm-time">{timeLabel(c.createdAt)}</span>
                      </div>
                      <p className="me-cm-text">{c.content}</p>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      </section>

      <section className="me-sec">
        <div className="sec-head">
          <h2 className="sec-title">外观</h2>
          <span className="sec-sub">换皮肤是整站换色，不只是头像</span>
        </div>
        <ThemePicker
          current={me.skin}
          coverLayout={me.coverLayout}
          bgTexture={me.bgTexture}
          canUsePro={me.tier === "pro" || me.role === "admin"}
        />
      </section>

      <section className="me-sec">
        <div className="sec-head">
          <h2 className="sec-title">账户与资料</h2>
          <span className="sec-sub">昵称、简介、密码都能自己改</span>
        </div>
        <div className="me-account">
          <div className="me-account-row">
            <span>邮箱</span>
            <b>{me.email}</b>
          </div>
          <div className="me-account-row">
            <span>版本</span>
            <b>{me.tier === "pro" ? "会员（皮肤 + AI 深度诊断）" : "免费版：学习、分镜、交片、互评全免费"}</b>
          </div>
          <div className="me-account-row">
            <span>学习等级</span>
            <b>L{me.level}</b>
          </div>
          <div className="me-account-row">
            <span>会员钩子</span>
            <b className="me-soft">
              会员只多两样：皮肤、AI 深度诊断。支付还没接 ——{" "}
              <Link href="/pro" className="me-hint-link">
                看会员权益 ↗
              </Link>
            </b>
          </div>
          <div className="me-account-row">
            <span>我的数据</span>
            <b className="me-soft">
              一个 zip 装走资料、作品清单、互评、诊断与自己的成片 ——{" "}
              <a href="/api/me/export" className="me-hint-link">
                全部导出 ⤓
              </a>{" "}
              /{" "}
              <a href="/api/me/export?media=0" className="me-hint-link">
                只要清单
              </a>
            </b>
          </div>
          <AvatarPicker avatarUrl={me.avatarUrl} nickname={me.nickname} isPro={me.tier === "pro"} />
          <ProfileEdit
          nickname={me.nickname}
          bio={me.bio ?? ""}
          goodAt={me.goodAt ?? ""}
          links={myLinks}
          coverUrl={me.coverUrl ?? null}
          coverCrop={me.coverCrop ?? "center"}
          coverTemplate={me.coverTemplate ?? null}
          profileVisibility={me.profileVisibility}
          nicknameLockedDays={nicknameLock(me.nicknameChangedAt).daysLeft}
        />
          <form action="/api/auth/logout" method="post" className="me-logout">
            <button type="submit" className="btn btn-ghost btn-sm">
              退出登录
            </button>
          </form>
          <DeleteAccount email={me.email} />
        </div>
      </section>
    </>
  );
}
