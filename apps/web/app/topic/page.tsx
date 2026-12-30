import Link from "next/link";
import { and, desc, eq, gte, sql } from "drizzle-orm";
import { db } from "@repo/db";
import { topics, users, videos } from "@repo/db/schema";

export const dynamic = "force-dynamic";

function fmtDuration(sec?: number | null): string {
  if (!sec) return "--:--";
  const s = Math.round(sec);
  return `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
}

async function getTopic() {
  const today = new Date().toISOString().slice(0, 10);
  try {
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

async function getWall(limit = 24) {
  try {
    return await db
      .select({
        id: videos.id,
        title: videos.title,
        durationSec: videos.durationSec,
        coverAssetId: videos.coverAssetId,
        commentCount: videos.commentCount,
        authorNickname: users.nickname,
        publishedAt: videos.publishedAt,
        boostUntil: videos.boostUntil,
      })
      .from(videos)
      .innerJoin(users, eq(users.id, videos.authorId))
      .where(and(eq(videos.status, "published"), eq(videos.visibility, "public")))
      .orderBy(sql`${videos.boostUntil} desc nulls last`, desc(sql`coalesce(${videos.publishedAt}, ${videos.createdAt})`))
      .limit(limit);
  } catch {
    return [];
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

export default async function TopicPage() {
  const [topic, wall, stats] = await Promise.all([getTopic(), getWall(), getStats()]);
  const boostedCount = wall.filter((v) => v.boostUntil && v.boostUntil.getTime() > Date.now()).length;

  return (
    <>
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
          <span className="chip">1～3 个镜头</span>
          <span className="chip">3～15 秒</span>
          <span className="chip">1080×1920 竖屏</span>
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
          <Link href="/upload" className="btn btn-primary">
            我也要交
          </Link>
          <Link href="/reels" className="btn btn-ghost">
            进刷片模式
          </Link>
        </div>
      </div>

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
            </small>
            <div className="upload-state">单段 ≤300MB · 最多 12 段 · 总长 ≤10 分钟</div>
          </div>
          <div className="upload-actions">
            <Link href="/upload" className="btn btn-primary btn-sm">
              选择素材开拍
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
          <span className="sec-sub">{wall.length} 条作品 · 推荐位优先</span>
        </div>

        <div className="filter">
          <span className="fchip on">最新提交</span>
          <span className="fchip">最多互评</span>
          <span className="fchip">推荐位</span>
          <span className="fchip">只看三镜以内</span>
        </div>

        {wall.length === 0 ? (
          <div className="card" style={{ padding: 20 }}>
            <p className="muted" style={{ margin: 0 }}>
              墙上还空着。你是第一个交的人，后面的人就有参照了。
            </p>
          </div>
        ) : (
          <div className="wall">
            {wall.map((v) => {
              const boosted = v.boostUntil && v.boostUntil.getTime() > Date.now();
              return (
                <Link key={v.id} href={`/watch/${v.id}`} className="wcard">
                  <div className="wcard-media">
                    {v.coverAssetId ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={`/api/media/${v.coverAssetId}`} alt={v.title} />
                    ) : (
                      <div className="wcard-media ph">
                        <span>渲染中</span>
                      </div>
                    )}
                    {boosted ? <span className="wcard-fb">★ 推荐位</span> : null}
                  </div>
                  <div className="wcard-body">
                    <div className="wcard-title">{v.title}</div>
                    <div className="wcard-meta">
                      <span className="av" />
                      {v.authorNickname}
                      <span className="num">
                        <span>{v.commentCount} 评</span>
                        <span>{fmtDuration(v.durationSec)}</span>
                      </span>
                    </div>
                  </div>
                </Link>
              );
            })}
          </div>
        )}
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
