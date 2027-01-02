import Link from "next/link";
import { and, desc, eq, gte, sql } from "drizzle-orm";
import { db } from "@repo/db";
import { topics, users, videos } from "@repo/db/schema";
import { TopicViewTrack, TopicWorkLink } from "@/components/topic-track";
import { SortMemory } from "@/components/sort-memory";
import { deadlineOf, ruleOf } from "@/lib/topic-rules";

export const dynamic = "force-dynamic";

function fmtDuration(sec?: number | null): string {
  if (!sec) return "--:--";
  const s = Math.round(sec);
  return `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
}

// rules 与截止口径在 lib/topic-rules（v94 抽出：专题页 / 创作台深链 / 投稿接口共用一份，
// 免得「页面写着还剩 2 小时、接口却判已截止」）

async function getTopic(id?: string) {
  const today = new Date().toISOString().slice(0, 10);
  try {
    if (id) {
      const rows = await db.select().from(topics).where(eq(topics.id, id)).limit(1);
      if (rows[0]) return rows[0];
    }
    const rows = await db
      .select()
      .from(topics)
      .where(sql`(${topics.activeDate} = ${today} and ${topics.isFallback} = false) or ${topics.isFallback} = true`)
      .orderBy(desc(topics.activeDate))
      .limit(1);
    return rows[0] ?? null;
  } catch {
    return null;
  }
}

/** 专题目录：推荐位优先，然后按生效日期倒序；只列在线的 */
async function getDirectory(limit = 8) {
  try {
    return await db
      .select({
        id: topics.id,
        title: topics.title,
        featuredRank: topics.featuredRank,
        deadlineAt: topics.deadlineAt,
      })
      .from(topics)
      .where(eq(topics.status, "open"))
      .orderBy(sql`${topics.featuredRank} asc nulls last`, desc(topics.activeDate), desc(topics.createdAt))
      .limit(limit);
  } catch {
    return [];
  }
}

/**
 * v76 同题墙筛选：原来那排 chip 只是 `<span>`，点了什么都不发生——访客看到一排
 * 「看着能点、点了没反应」的按钮，比没有更糟。现在它们是真链接（服务端排序）：
 * `?sort=latest|comments|boost`、`?short=1`（只看三镜以内），且可以叠加。
 * 手排位（v75）永远排在筛选之上：运营把某条提上来，不因为换个排序就被冲掉。
 */
const SORTS = { latest: "最新提交", comments: "最多互评", boost: "推荐位" } as const;
type SortKey = keyof typeof SORTS;

const asSort = (s?: string): SortKey => (s === "comments" || s === "boost" ? s : "latest");

const newer = sql`coalesce(${videos.publishedAt}, ${videos.createdAt})`;

/** 三种排序：最新 / 最多互评 / 推荐位（同分都退到发布时间） */
function orderOf(sort: SortKey) {
  if (sort === "comments") return [desc(videos.commentCount), sql`${newer} desc`];
  if (sort === "boost") return [sql`${videos.boostUntil} desc nulls last`, sql`${newer} desc`];
  return [sql`${newer} desc`];
}

/** 一页 24 条：v76 之前是硬截断（第 25 条永远看不到），v77 起翻页看 */
const PAGE_SIZE = 24;

const asPage = (s: unknown): number => {
  const n = typeof s === "string" ? Number.parseInt(s, 10) : 1;
  return Number.isFinite(n) && n >= 1 && n <= 999 ? n : 1;
};

async function getWall(limit = PAGE_SIZE + 1, offset = 0, topicId?: string | null, sort: SortKey = "latest", shortOnly = false) {
  try {
    return await db
      .select({
        id: videos.id,
        title: videos.title,
        topicId: videos.topicId,
        // v95：图集 / 文字也能挂命题，卡片要按 kind 换右侧那一格（时长 / 图集 / 文字）
        kind: videos.kind,
        durationSec: videos.durationSec,
        coverAssetId: videos.coverAssetId,
        commentCount: videos.commentCount,
        authorNickname: users.nickname,
        publishedAt: videos.publishedAt,
        boostUntil: videos.boostUntil,
        topicRank: videos.topicRank,
      })
      .from(videos)
      .innerJoin(users, eq(users.id, videos.authorId))
      .where(
        and(
          eq(videos.status, "published"),
          eq(videos.visibility, "public"),
          topicId ? eq(videos.topicId, topicId) : sql`true`,
          // 「三镜以内」按交片时写的分镜稿段数算：没填过分镜稿的不知道几镜，宁可不显示也不瞎猜
          shortOnly ? sql`jsonb_array_length(coalesce(${videos.shotPlan}, '[]'::jsonb)) between 1 and 3` : sql`true`,
        ),
      )
      // v75：运营手排过的排最前（后台看到「哪条带得动人」能直接把它提上来），
      // 手排之外才轮到访客选的排序
      .orderBy(sql`${videos.topicRank} asc nulls last`, ...orderOf(sort))
      .limit(limit)
      .offset(offset);
  } catch (err) {
    // 别静默吞：查询炸了墙面会空一片，日志里得留下原因（v76 的 `desc desc` 就是这么被发现的）
    console.error("[topic] getWall failed", err);
    return [];
  }
}

/** 这一期（或全站）在推荐位上的作品条数：翻页不该改变这个数 */
async function getBoostedCount(topicId?: string | null) {
  try {
    const [row] = await db
      .select({ n: sql<number>`count(*)::int` })
      .from(videos)
      .where(
        and(
          eq(videos.status, "published"),
          eq(videos.visibility, "public"),
          topicId ? eq(videos.topicId, topicId) : sql`true`,
          sql`${videos.boostUntil} is not null and ${videos.boostUntil} > now()`,
        ),
      );
    return row?.n ?? 0;
  } catch (err) {
    console.error("[topic] getBoostedCount failed", err);
    return 0;
  }
}

async function getStats() {
  try {
    const [row] = await db
      .select({
        videos: sql<number>`count(*)::int`,
        comments: sql<number>`coalesce(sum(${videos.commentCount}), 0)::int`,
        authors: sql<number>`count(distinct ${videos.authorId})::int`,
      })
      .from(videos)
      .where(and(eq(videos.status, "published"), eq(videos.visibility, "public")));
    return { videos: row?.videos ?? 0, comments: row?.comments ?? 0, authors: row?.authors ?? 0 };
  } catch {
    return { videos: 0, comments: 0, authors: 0 };
  }
}

export default async function TopicPage({
  searchParams,
}: {
  searchParams: Promise<{ t?: string; sort?: string; short?: string; page?: string }>;
}) {
  const sp = await searchParams;
  const pickedId = typeof sp?.t === "string" && sp.t ? sp.t : null;
  const sort = asSort(typeof sp?.sort === "string" ? sp.sort : undefined);
  const shortOnly = sp?.short === "1";
  const page = asPage(sp?.page);
  const [topic, directory, stats] = await Promise.all([getTopic(pickedId ?? undefined), getDirectory(), getStats()]);
  // 指定了某一期就只看这一期的同题；没指定就走全站最新
  const wallTopicId = pickedId ?? null;
  // 多取一条只为判断「后面还有没有」，不显示出来
  const fetched = await getWall(PAGE_SIZE + 1, (page - 1) * PAGE_SIZE, wallTopicId, sort, shortOnly);
  const hasMore = fetched.length > PAGE_SIZE;
  const wall = fetched.slice(0, PAGE_SIZE);
  // 推荐位条数是这一期的总数，不能只数本页（翻了页就不该从 3 变 1）
  const boostedCount = await getBoostedCount(wallTopicId);
  const deadline = deadlineOf(topic?.deadlineAt ?? null);
  const closed = deadline.closed || topic?.status === "closed";

  /** 保留其他维参数换这一维：勾了「三镜以内」再换排序、翻了页再换排序，都不该把别的条件清掉 */
  const hrefWith = (patch: { sort?: SortKey | null; short?: boolean; page?: number | null }) => {
    const q = new URLSearchParams();
    if (pickedId) q.set("t", pickedId);
    const nextSort = patch.sort === undefined ? sort : patch.sort;
    if (nextSort) q.set("sort", nextSort);
    const nextShort = patch.short === undefined ? shortOnly : patch.short;
    if (nextShort) q.set("short", "1");
    const nextPage = patch.page === undefined ? page : patch.page;
    // 第 1 页不写 page，URL 干净
    if (nextPage && nextPage > 1) q.set("page", String(nextPage));
    return `/topic?${q.toString()}`;
  };

  return (
    <>
      <TopicViewTrack topicId={topic?.id ?? pickedId ?? null} />
      <SortMemory sort={sort} />
      <div className="crumb">
        <Link href="/">首页</Link>
        <span>/</span>
        <span>专题</span>
      </div>

      <div className="topic-hero">
        <h1>
          {topic?.title ?? "用一个镜头讲清一次犹豫"}
        </h1>
        {topic?.brief ? (
          <p className="muted" style={{ maxWidth: "34em", marginTop: 0, marginBottom: 16, lineHeight: 1.8 }}>
            {topic.brief}
          </p>
        ) : null}
        <div className="chiprow">
          <span className="chip">
            <b>{topic && topic.isFallback === false ? "当日命题" : "常驻命题"}</b>
          </span>
          <span className="chip">{ruleOf(topic?.rules as Record<string, unknown> | null, "shots", "1～3 个镜头")}</span>
          <span className="chip">{ruleOf(topic?.rules as Record<string, unknown> | null, "duration", "3～15 秒")}</span>
          <span className="chip">{ruleOf(topic?.rules as Record<string, unknown> | null, "ratio", "1080×1920 竖屏")}</span>
          <span className={`chip dl ${closed ? "closed" : ""}`}>{closed ? "本期已截止" : deadline.label}</span>
        </div>
        <div className="statrow">
          <span>
            <b>{stats.videos}</b>条成片
          </span>
          <span>
            <b>{stats.comments}</b>条互评
          </span>
          <span>
            <b>{stats.authors}</b>位作者
          </span>
          <span>
            <b>{boostedCount}</b>条在推荐位
          </span>
        </div>
        <div className="row">
          {closed ? (
            <span className="btn btn-ghost closed-btn" aria-disabled="true">
              本期已截止
            </span>
          ) : (
            <Link href={topic?.id ? `/upload?topic=${encodeURIComponent(topic.id)}` : "/upload"} className="btn btn-primary">
              我也要交
            </Link>
          )}
          <Link href="/reels" className="btn btn-ghost">
            进刷片模式
          </Link>
        </div>
      </div>

      {directory.length > 1 ? (
        <nav className="topic-dir" aria-label="专题目录">
          <span className="topic-dir-label">专题目录</span>
          {directory.map((t) => (
            <Link
              key={t.id}
              href={`/topic?t=${t.id}`}
              className={`topic-dir-item ${pickedId === t.id ? "on" : ""}`}
              title={t.featuredRank !== null ? `推荐位 ${t.featuredRank}` : undefined}
            >
              {t.featuredRank !== null ? <i>{t.featuredRank}</i> : null}
              {t.title}
            </Link>
          ))}
        </nav>
      ) : null}

      <section style={{ marginTop: 28 }}>
        <div className="card upload">
          <div className="upload-icon">
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6">
              <path d="M12 16V4m0 0L7 9m5-5 5 5" />
              <path d="M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2" />
            </svg>
          </div>
          <div className="upload-txt">
            <b>交片：三段以内，手机拍的也行</b>
            <small>
              多段素材按顺序拼成一条 1080×1920 成片，自动统一帧率与音量。交完会有一条基础结构反馈。
              {/* v95：命题不只有视频能参加，图集 / 文字也进这一期的同题墙 */}
              {topic?.id ? "没有成片也能交：一组图、一段字同样算参加这一期（不参与镜头数那几条约束）。" : null}
            </small>
            <div className="upload-state">单段 ≤300MB · 最多 12 段 · 总长 ≤10 分钟</div>
          </div>
          <div className="upload-actions">
            <Link
              href={topic?.id ? `/upload?topic=${encodeURIComponent(topic.id)}` : "/upload"}
              className="btn btn-primary btn-sm"
            >
              选择素材开拍
            </Link>
            <Link
              href={
                topic?.id
                  ? `/upload/post?kind=gallery&topic=${encodeURIComponent(topic.id)}`
                  : "/upload/post?kind=gallery"
              }
              className="btn btn-ghost btn-sm"
              data-post-join="gallery"
            >
              交一组图
            </Link>
            <Link
              href={topic?.id ? `/upload/post?kind=text&topic=${encodeURIComponent(topic.id)}` : "/upload/post?kind=text"}
              className="btn btn-ghost btn-sm"
              data-post-join="text"
            >
              交一段字
            </Link>
            <Link href="/reels" className="btn btn-ghost btn-sm">
              先看同题
            </Link>
          </div>
        </div>
      </section>

      <section>
        <div className="sec-head">
          <h2 className="sec-title">同题墙</h2>
          <span className="sec-sub" data-wall-sub>
            {wall.length} 条作品 · {pickedId ? "只这一期" : "全部专题"} · {SORTS[sort]}
            {shortOnly ? " · 三镜以内" : ""}
            {page > 1 ? ` · 第 ${page} 页` : ""}
          </span>
        </div>

        {/* v76：这里原来是四个不会响的 span，现在是真的筛选（服务端排序，可叠加） */}
        <nav className="filter" aria-label="同题墙筛选">
          {(Object.keys(SORTS) as SortKey[]).map((k) => (
            <Link
              key={k}
              href={hrefWith({ sort: k })}
              className={`fchip ${sort === k ? "on" : ""}`}
              data-chip={k}
              data-on={sort === k ? "1" : "0"}
              aria-current={sort === k ? "true" : undefined}
            >
              {SORTS[k]}
            </Link>
          ))}
          <Link
            href={hrefWith({ short: !shortOnly })}
            className={`fchip ${shortOnly ? "on" : ""}`}
            data-chip="short"
            data-on={shortOnly ? "1" : "0"}
            aria-current={shortOnly ? "true" : undefined}
          >
            只看三镜以内
          </Link>
        </nav>

        {wall.length === 0 ? (
          <div className="card" style={{ padding: 20 }}>
            <p className="muted" style={{ margin: 0 }}>
              {page > 1
                ? `第 ${page} 页没有作品了——这一期没有你想的那么多条。`
                : shortOnly
                  ? "这一期还没有三镜以内的作品（分镜稿没填的也算不出来）。去掉「只看三镜以内」看看全部。"
                  : pickedId
                    ? "这一期还没人交。你是第一个的话，后面的人就有参照了。"
                    : "墙上还空着。你是第一个交的人，后面的人就有参照了。"}
            </p>
            {page > 1 ? (
              <p style={{ margin: "12px 0 0" }}>
                <Link className="btn btn-ghost btn-sm" href={hrefWith({ page: 1 })} data-first>
                  回到第 1 页
                </Link>
              </p>
            ) : null}
          </div>
        ) : (
          <div className="wall">
            {wall.map((v) => {
              const boosted = v.boostUntil && v.boostUntil.getTime() > Date.now();
              return (
                <TopicWorkLink key={v.id} href={`/watch/${v.id}`} topicId={v.topicId ?? pickedId} videoId={v.id} kind={v.kind} className="wcard">
                  <div className="wcard-media">
                    {v.coverAssetId ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={`/api/media/${v.coverAssetId}`} alt={v.title} />
                    ) : (
                      // 图集一定有首图当封面，所以走到这里只可能是没配封面的文字作品
                      <div className="wcard-media ph">
                        <span>{v.kind === "text" ? "文字作品" : "渲染中"}</span>
                      </div>
                    )}
                    {boosted ? <span className="wcard-fb">★ 推荐位</span> : null}
                    {v.topicRank !== null ? <span className="wcard-rank">运营第 {v.topicRank} 位</span> : null}
                  </div>
                  <div className="wcard-body">
                    <div className="wcard-title">{v.title}</div>
                    <div className="wcard-meta">
                      <span className="av" />
                      {v.authorNickname}
                      <span className="num">
                        <span>{v.commentCount} 评</span>
                        {/* v95：图文没有时长，写 0:00 是假信息 */}
                        <span>{v.kind === "gallery" ? "图集" : v.kind === "text" ? "文字" : fmtDuration(v.durationSec)}</span>
                      </span>
                    </div>
                  </div>
                </TopicWorkLink>
              );
            })}
          </div>
        )}

        {/* v77：以前 24 条一刀切，第 25 条永远看不到。现在墙底能翻页，页码进 URL 可分享 */}
        {(hasMore || page > 1) && wall.length > 0 ? (
          <nav className="pager" aria-label="同题墙翻页" data-pager data-page={page}>
            {page > 1 ? (
              <Link className="btn btn-ghost btn-sm" href={hrefWith({ page: page - 1 })} data-prev>
                ← 上一页
              </Link>
            ) : null}
            <span className="pager-now">
              第 {page} 页{hasMore ? "" : "（最后一页）"}
            </span>
            {hasMore ? (
              <Link className="btn btn-ghost btn-sm" href={hrefWith({ page: page + 1 })} data-next>
                看更早的 24 条 →
              </Link>
            ) : null}
            {page > 1 ? (
              <Link className="btn btn-ghost btn-sm" href={hrefWith({ page: 1 })} data-first>
                回到最新
              </Link>
            ) : null}
          </nav>
        ) : null}
      </section>

      <section>
        <div className="sec-head">
          <h2 className="sec-title">结构反馈长什么样</h2>
          <span className="sec-sub">每条作品都会有一份</span>
        </div>
        <div className="card fbcard">
          <div className="fbhead">
            <b>示例 · 三段拼「焦躁」</b>
            <span className="tag accent">基础版免费</span>
          </div>
          <div className="fblist">
            <div className="fbitem">
              <i>01</i>
              <span>
                <b>开场的景别偏大。</b>
                第一个镜头是全景，情绪还没建立，观众先看到的是环境。把中近景提到第一镜，焦躁会更早落在人脸上。
              </span>
            </div>
            <div className="fbitem">
              <i>02</i>
              <span>
                <b>第二镜和第三镜的轴线反了。</b>
                人物从左往右走，切到下一镜变成从右往左，视线接不上。补一个过肩或换个机位就能连贯。
              </span>
            </div>
            <div className="fbitem">
              <i>03</i>
              <span>
                <b>声音比画面更抓人。</b>
                环境音层次是清楚的，但人声电平高了 3dB 左右，压一点会更有压迫感。
              </span>
            </div>
          </div>
          <div className="fbfoot">
            基础结构反馈每条免费；AI 深度诊断（逐镜头 · 与上一版对比 · 报告 PDF）属会员，30 次/月。
          </div>
        </div>
      </section>

      <section>
        <div className="sec-head">
          <h2 className="sec-title">会员只多两样</h2>
          <span className="sec-sub">¥29/月 · 年付 ¥268 · 其他全免费</span>
        </div>
        <div className="card" style={{ padding: "16px 20px", display: "flex", justifyContent: "space-between", gap: 16, flexWrap: "wrap", alignItems: "center" }}>
          <div style={{ fontSize: 12.5, color: "var(--ink2)", lineHeight: 1.7 }}>
            皮肤 12 套 · 封面版式 8 种 · AI 深度诊断 30 次/月
            <br />
            上传、拼片、互评、推荐位、作品集，全部免费且不限条数。
          </div>
          <span className="tag accent">付费下一期开放</span>
        </div>
      </section>
    </>
  );
}
