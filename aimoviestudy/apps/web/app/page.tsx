import Link from "next/link";
import { and, desc, eq, gte, or, sql } from "drizzle-orm";
import { db } from "@repo/db";
import { topics, users, videos } from "@repo/db/schema";
import { getCurrentUser } from "@/lib/auth";
import { HomeTrack } from "@/components/home-track";

export const dynamic = "force-dynamic";

const HERO_IMG = "/hero.jpg";

function fmtDuration(sec?: number | null): string {
  if (!sec) return "--:--";
  const s = Math.round(sec);
  return `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
}

/** 今日命题：优先当天命题，没有就落兜底常驻题（F-2.9） */
async function getTodayTopic() {
  const today = new Date().toISOString().slice(0, 10);
  try {
    const rows = await db
      .select()
      .from(topics)
      .where(or(and(eq(topics.activeDate, today), eq(topics.isFallback, false)), eq(topics.isFallback, true)))
      .orderBy(desc(topics.activeDate))
      .limit(1);
    return rows[0] ?? null;
  } catch {
    return null;
  }
}

async function getCounts() {
  try {
    const [row] = await db
      .select({
        videos: sql<number>`count(*)::int`,
        comments: sql<number>`coalesce(sum(${videos.commentCount}), 0)::int`,
      })
      .from(videos)
      .where(and(eq(videos.status, "published"), eq(videos.visibility, "public")));
    return { videos: row?.videos ?? 0, comments: row?.comments ?? 0 };
  } catch {
    return { videos: 0, comments: 0 };
  }
}

async function getFeed(limit = 8) {
  try {
    return await db
      .select({
        id: videos.id,
        title: videos.title,
        durationSec: videos.durationSec,
        coverAssetId: videos.coverAssetId,
        authorNickname: users.nickname,
        commentCount: videos.commentCount,
      })
      .from(videos)
      .innerJoin(users, eq(users.id, videos.authorId))
      .where(and(eq(videos.status, "published"), eq(videos.visibility, "public")))
      .orderBy(desc(sql`coalesce(${videos.publishedAt}, ${videos.createdAt})`))
      .limit(limit);
  } catch {
    return [];
  }
}

async function getBoosted(limit = 3) {
  try {
    return await db
      .select({
        id: videos.id,
        title: videos.title,
        durationSec: videos.durationSec,
        coverAssetId: videos.coverAssetId,
        authorNickname: users.nickname,
        commentCount: videos.commentCount,
      })
      .from(videos)
      .innerJoin(users, eq(users.id, videos.authorId))
      .where(
        and(eq(videos.status, "published"), eq(videos.visibility, "public"), gte(videos.boostUntil, new Date())),
      )
      .orderBy(desc(videos.boostUntil))
      .limit(limit);
  } catch {
    return [];
  }
}

const PATH_NODES = [
  { state: "done", dot: "✓", name: "看懂\n一个镜头", tag: "L0", href: null },
  { state: "now", dot: "1/5", name: "用镜头\n说话", tag: "L1", href: "/learn" },
  { state: "lock", dot: "3", name: "画分镜", tag: "L2", href: "/learn#l2" },
  { state: "lock", dot: "4", name: "用 AI\n拍出来", tag: "L3", href: null },
  { state: "lock", dot: "5", name: "组叙事", tag: "L4", href: null },
  { state: "lock", dot: "6", name: "形成风格", tag: "L5", href: null },
] as const;

const STYLES = [
  { g: "g1", code: "A1", name: "真人写实\n电影数字" },
  { g: "g2", code: "A2", name: "胶片颗粒\n富士色" },
  { g: "g3", code: "A3", name: "日漫\n赛璐璐" },
  { g: "g4", code: "A5", name: "国风\n水墨" },
  { g: "g5", code: "A7", name: "3D\n卡通渲染" },
  { g: "g6", code: "A9", name: "港片\n90s" },
  { g: "g7", code: "A11", name: "赛博\n霓虹" },
  { g: "g8", code: "A14", name: "黑白\n表现主义" },
];

export default async function Home() {
  const [topic, feed, boosted, user, counts] = await Promise.all([
    getTodayTopic(),
    getFeed(),
    getBoosted(),
    getCurrentUser(),
    getCounts(),
  ]);
  const thumbs = [...boosted, ...feed].slice(0, 3);
  const reels = feed.slice(0, 3);

  return (
    <>
      <HomeTrack />
      <div className="hero">
        <div className="hero-media">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={HERO_IMG} alt="剧场走廊，一束光落在人影上" />
        </div>
        <div className="hero-veil" />
        <div className="hero-inner">
          <div className="hero-eyebrow">个人学导演 · 自带 AI 工具</div>
          <h1>
            别学了，
            <br />
            直接<em>拍</em>。
          </h1>
          <p>从看懂一个镜头，到交出一支有人认真看的短片。画面用你手上的 AI 工具出，判断力我们教你。</p>
          <p className="hero-note">本站不代你生成视频 —— 只教你拍，帮你看，让你被看见。</p>
          <div className="hero-actions">
            <Link href="/upload" className="btn btn-primary">
              3 分钟交第一支
            </Link>
            <Link href="/topic" className="btn btn-ghost">
              看别人怎么拍
            </Link>
          </div>
        </div>
      </div>

      {/* ③ 我的进度：桌面在右栏已有，这里只在窄屏出现（右栏被收起时不能什么都不显示） */}
      {user ? (
        <section className="home-progress" aria-label="我的进度">
          <div className="hp-main">
            <div className="hp-text">
              <b>L{user.level} 关卡进行中</b>
              <span>
                已解锁 {user.level}/6 关 · 互评积分 {user.points}
              </span>            </div>
            <div className="hp-bar" role="progressbar" aria-valuenow={user.level} aria-valuemin={0} aria-valuemax={6}>
              <i style={{ width: `${Math.min(100, Math.round((user.level / 6) * 100))}%` }} />
            </div>
          </div>
          <Link href="/learn" className="btn btn-ghost btn-sm">
            继续 L{user.level} →
          </Link>
        </section>
      ) : null}

      <section id="topic" style={{ marginTop: 32 }}>
        <div className="topic-card">
          <div className="topic-star">
            <svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor">
              <path d="m12 2 2.9 6.3 6.9.8-5.1 4.7 1.4 6.8L12 17.3 5.9 20.6l1.4-6.8L2.2 9.1l6.9-.8z" />
            </svg>
            {topic && topic.isFallback === false ? "今日命题" : "今日命题 · 常驻兜底题"}
          </div>
          <div className="topic-body">
            <h2 className="topic-title">{topic?.title ?? "用一个镜头讲清一次犹豫"}</h2>
            <div className="topic-meta">
              <span className="mono">{counts.videos}</span>
              <span>人已交</span>
              <span className="sep" />
              <span>{topic && topic.isFallback === false ? "当日命题" : "长期有效"}</span>
              <span className="sep" />
              <span>1～3 个镜头 · 3～15 秒</span>
            </div>
            {thumbs.length > 0 ? (
              <div className="thumbs">
                {thumbs.map((v) => (
                  <Link key={v.id} href={`/watch/${v.id}`} className="thumb">
                    {v.coverAssetId ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={`/api/media/${v.coverAssetId}`} alt={v.title} />
                    ) : null}
                    <span className="thumb-label">{v.authorNickname}</span>
                  </Link>
                ))}
              </div>
            ) : null}
            <div className="topic-actions">
              <Link href="/upload" className="btn btn-primary btn-sm">
                我也要交
              </Link>
              <Link href="/topic" className="btn btn-ghost btn-sm">
                先看别人怎么解
              </Link>
            </div>
          </div>
        </div>
      </section>

      <section>
        <div className="sec-head">
          <h2 className="sec-title">刚交的</h2>
          <span className="sec-sub">
            {counts.videos} 条成片 · {counts.comments} 条互评
          </span>
          <Link href="/topic" className="sec-more">
            全部
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <path d="m9 6 6 6-6 6" />
            </svg>
          </Link>
        </div>
        {feed.length === 0 ? (
          <div className="card" style={{ padding: 18 }}>
            <p className="muted" style={{ margin: 0 }}>
              还没有人交片。第一条由你来定调 —— 上传几段手机素材，排好顺序点发布。
            </p>
          </div>
        ) : (
          <div className="hscroll">
            {feed.map((v) => (
              <Link key={v.id} href={`/watch/${v.id}`} className="hcard">
                <div className="hcard-media">
                  {v.coverAssetId ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={`/api/media/${v.coverAssetId}`} alt="作品封面" />
                  ) : null}
                  <span className="hcard-time">{fmtDuration(v.durationSec)}</span>
                </div>
                <div className="hcard-title">{v.title}</div>
                <div className="hcard-sub">
                  {v.authorNickname} · {v.commentCount} 条互评
                </div>
              </Link>
            ))}
          </div>
        )}
      </section>

      <section>
        <div className="sec-head">
          <h2 className="sec-title">学习路径</h2>
          <span className="sec-sub">6 关 · 32 个知识点</span>
          <Link href="/learn" className="sec-more">
            L1 五张卡 + L2 三张已上线
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <path d="m9 6 6 6-6 6" />
            </svg>
          </Link>
        </div>
        <div className="path">
          {PATH_NODES.map((n, i) => {
            const inner = (
              <>
                <div className="node-dot">{n.dot}</div>
                <div className="node-name" style={{ whiteSpace: "pre-line" }}>
                  {n.name}
                </div>
                <div className="node-state">{n.tag}</div>
              </>
            );
            return (
              <div key={n.tag} style={{ display: "contents" }}>
                {n.href ? (
                  <Link href={n.href} className={`node ${n.state}`} style={{ color: "inherit" }}>
                    {inner}
                  </Link>
                ) : (
                  <div className={`node ${n.state}`}>{inner}</div>
                )}
                {i < PATH_NODES.length - 1 ? <div className="path-line" /> : null}
              </div>
            );
          })}
        </div>
      </section>

      <section>
        <div className="sec-head">
          <h2 className="sec-title">风格馆</h2>
          <span className="sec-sub">先选感觉，再动手</span>
          <Link href="/style" className="sec-more">
            看全部 14 种
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <path d="m9 6 6 6-6 6" />
            </svg>
          </Link>
        </div>
        <div className="styles">
          {STYLES.map((s) => (
            <Link key={s.g} href={`/style#${s.code}`} className={`style-tile ${s.g}`}>
              <small>{s.code}</small>
              <span style={{ whiteSpace: "pre-line" }}>{s.name}</span>
            </Link>
          ))}
        </div>
      </section>

      <section>
        <div className="sec-head">
          <h2 className="sec-title">创作精选</h2>
          <span className="sec-sub">封面一悬停就能预览</span>
          <Link href="/feed" className="sec-more sec-feed">
            刷片流
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <path d="m9 6 6 6-6 6" />
            </svg>
          </Link>
          <Link href="/reels" className="sec-more">
            看全部
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <path d="m9 6 6 6-6 6" />
            </svg>
          </Link>
        </div>
        {reels.length === 0 ? (
          <div className="card" style={{ padding: 18 }}>
            <p className="muted" style={{ margin: 0 }}>
              精选区暂时空着，等第一批成片。
            </p>
          </div>
        ) : (
          <div className="reels-grid">
            {reels.map((v) => (
              <Link key={v.id} href={`/watch/${v.id}`} className="reel">
                {v.coverAssetId ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={`/api/media/${v.coverAssetId}`} alt="精选封面" />
                ) : null}
                <span className="reel-play">
                  <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="#fff" strokeWidth="1.4" opacity=".9">
                    <circle cx="12" cy="12" r="10" />
                    <path d="m10 8 6 4-6 4z" fill="#fff" stroke="none" />
                  </svg>
                </span>
                <div className="reel-info">
                  <div className="reel-title">{v.title}</div>
                  <div className="reel-meta">
                    {v.commentCount} 条互评 · {fmtDuration(v.durationSec)}
                  </div>
                </div>
              </Link>
            ))}
          </div>
        )}
      </section>

      <section>
        <div className="card mirror">
          <div className="mirror-num">01</div>
          <div className="mirror-txt">
            <b>今日一镜 · 用俯拍表现压迫感</b>
            <small>30 秒可完成 · 连拍 3 天可解锁「构图手感」徽章</small>
          </div>
          <span className="tag">下一期</span>
        </div>
      </section>

      <section>
        <div className="sec-head">
          <h2 className="sec-title">新手急救</h2>
          <span className="sec-sub">卡住的时候先来这</span>
        </div>
        <div className="grid4">
          <Link href="/glossary" className="mini" style={{ color: "inherit" }}>
            <b>术语词典</b>
            <small>越轴、景别、J Cut… 20 个词，3 行讲清</small>
          </Link>
          <div className="mini">
            <b>崩坏急救包</b>
            <small>脸崩 / 手崩 / 闪烁 / 接不上，每条给 2 个改法</small>
          </div>
          <div className="mini">
            <b>工具适配</b>
            <small>即梦 / 可灵 / Veo / Sora 的提示词写法差异</small>
          </div>
          <div className="mini">
            <b>常见问题</b>
            <small>为什么导出的片子横着播、为什么回填不上去</small>
          </div>
        </div>
      </section>

      <section>
        <div className="sec-head">
          <h2 className="sec-title">会员只多两样</h2>
          <span className="sec-sub">皮肤 · AI 诊断｜其余全部免费</span>
        </div>
        <div
          className="card"
          style={{
            padding: "16px 20px",
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 16,
            flexWrap: "wrap",
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
            <span
              style={{ width: 34, height: 34, borderRadius: 9, background: "linear-gradient(140deg,#2b2118,#0d0a07)", border: "1px solid #3a2f24" }}
            />
            <span
              style={{ width: 34, height: 34, borderRadius: 9, background: "linear-gradient(140deg,#12282a,#08110f)", border: "1px solid #234a44" }}
            />
            <span
              style={{ width: 34, height: 34, borderRadius: 9, background: "linear-gradient(140deg,#3a1420,#150608)", border: "1px solid #5b2130" }}
            />
            <div style={{ fontSize: 12.5, color: "var(--ink2)", lineHeight: 1.6 }}>
              12 套皮肤全开 · 封面版式 8 种
              <br />
              AI 深度诊断 30 次/月（逐镜头 · 与上一版对比）
            </div>
          </div>
          <span className="tag accent">付费下一期开放 · 现在全部免费</span>
        </div>
      </section>

      {user ? (
        <p className="muted" style={{ marginTop: 28, fontSize: 12 }}>
          你当前 {user.points} 积分 · 评别人的片每条 ≥10 字 +1，24 小时最多 5 分，3 分换 1 次推荐位。
        </p>
      ) : null}
    </>
  );
}
