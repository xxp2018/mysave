import Link from "next/link";
import { and, desc, eq, ilike, or, sql } from "drizzle-orm";
import { db } from "@repo/db";
import { topics, users, videos } from "@repo/db/schema";
import { L1_CARDS, TERMS } from "@/content/learn";
import { STYLES } from "@/content/styles";
import { Avatar } from "@/components/avatar";

export const metadata = { title: "搜索 · 取景" };
export const dynamic = "force-dynamic";

function fmtDuration(sec?: number | null): string {
  if (!sec) return "--:--";
  const s = Math.round(sec);
  return `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
}

export default async function SearchPage({ searchParams }: { searchParams: Promise<{ q?: string }> }) {
  const { q: rawQ } = await searchParams;
  const q = (rawQ ?? "").trim();
  const like = `%${q.replace(/[%_]/g, (m) => `\\${m}`)}%`;

  if (!q) {
    return (
      <>
        <div className="crumb">
          <Link href="/">首页</Link>
          <span>/</span>
          <span>搜索</span>
        </div>
        <div className="topic-hero">
          <h1>搜什么</h1>
          <p className="muted" style={{ maxWidth: "34em", marginTop: 0, marginBottom: 16, lineHeight: 1.85 }}>
            一次搜四类东西：命题、公开的片子、L1 知识卡、20 条术语。输入关键词回车即可。
          </p>
          <div className="chiprow">
            <Link href="/search?q=运镜" className="chip">
              运镜
            </Link>
            <Link href="/search?q=俯拍" className="chip">
              俯拍
            </Link>
            <Link href="/search?q=焦虑" className="chip">
              焦虑
            </Link>
            <Link href="/search?q=光比" className="chip">
              光比
            </Link>
            <Link href="/search?q=轴线" className="chip">
              轴线
            </Link>
          </div>
          <div className="row">
            <Link href="/reels" className="btn btn-ghost">
              先去精选
            </Link>
            <Link href="/glossary" className="btn btn-ghost">
              术语词典
            </Link>
          </div>
        </div>
      </>
    );
  }

  const [topicRows, videoRows] = await Promise.all([
    db
      .select({
        id: topics.id,
        title: topics.title,
        brief: topics.brief,
        activeDate: topics.activeDate,
        isFallback: topics.isFallback,
      })
      .from(topics)
      .where(or(ilike(topics.title, like), ilike(topics.brief, like)))
      .orderBy(desc(topics.activeDate))
      .limit(6),
    db
      .select({
        id: videos.id,
        title: videos.title,
        description: videos.description,
        durationSec: videos.durationSec,
        coverAssetId: videos.coverAssetId,
        commentCount: videos.commentCount,
        publishedAt: videos.publishedAt,
        createdAt: videos.createdAt,
        authorId: videos.authorId,
        nickname: users.nickname,
        avatarUrl: users.avatarUrl,
      })
      .from(videos)
      .innerJoin(users, eq(users.id, videos.authorId))
      .where(
        and(
          eq(videos.status, "published"),
          eq(videos.visibility, "public"),
          or(ilike(videos.title, like), ilike(videos.description, like)),
        ),
      )
      .orderBy(desc(sql`coalesce(${videos.publishedAt}, ${videos.createdAt})`))
      .limit(18),
  ]);

  const lower = q.toLowerCase();
  const hitTerms = TERMS.filter((t) =>
    [t.term, t.en, t.short, t.watch, t.group].join(" ").toLowerCase().includes(lower),
  ).slice(0, 8);
  const hitCards = L1_CARDS.filter((c) =>
    [c.code, c.title, c.tag, c.lead, c.points.map((p) => `${p.h}${p.p}`).join(""), c.terms.join("")]
      .join(" ")
      .toLowerCase()
      .includes(lower),
  ).slice(0, 8);
  const hitStyles = STYLES.filter((s) =>
    [s.code, s.name, s.en, s.group, s.mood, s.fits, s.trap, s.prompt].join(" ").toLowerCase().includes(lower),
  ).slice(0, 6);

  const total = topicRows.length + videoRows.length + hitTerms.length + hitCards.length + hitStyles.length;

  return (
    <>
      <div className="crumb">
        <Link href="/">首页</Link>
        <span>/</span>
        <span>搜索</span>
      </div>

      <div className="topic-hero">
        <h1>「{q}」的搜索结果</h1>
        <p className="muted" style={{ maxWidth: "34em", marginTop: 0, marginBottom: 16, lineHeight: 1.85 }}>
          共 {total} 条：命题 {topicRows.length} · 片子 {videoRows.length} · 风格 {hitStyles.length} · 知识卡{" "}
          {hitCards.length} · 术语 {hitTerms.length}
        </p>
        <div className="chiprow">
          <span className="chip">只搜公开片子</span>
          <span className="chip">私密片与草稿不出现在这里</span>
        </div>
      </div>

      {total === 0 ? (
        <div className="card" style={{ padding: 24 }}>
          <p style={{ margin: 0, lineHeight: 1.9 }}>
            没搜到。换个说法试试：搜「运镜」不如搜「推」「摇」；搜具体名词比搜句子更容易命中。
          </p>
          <div className="row" style={{ marginTop: 14 }}>
            <Link href="/search" className="btn btn-ghost">
              重新搜
            </Link>
          </div>
        </div>
      ) : null}

      {videoRows.length > 0 ? (
        <section className="me-sec">
          <div className="sec-head">
            <h2 className="sec-title">片子</h2>
            <span className="sec-sub">{videoRows.length} 条 · 公开已发布</span>
          </div>
          <ul className="me-list">
            {videoRows.map((v) => (
              <li key={v.id}>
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
                    <span className="me-line dim">
                      <span className="row" style={{ gap: 6, alignItems: "center" }}>
                        <Avatar nickname={v.nickname} avatarUrl={v.avatarUrl} size={18} />
                        <Link href={`/u/${v.authorId}`} style={{ color: "inherit" }}>
                          {v.nickname}
                        </Link>
                      </span>
                      <span>·</span>
                      {v.commentCount} 条互评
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
        </section>
      ) : null}

      {topicRows.length > 0 ? (
        <section style={{ marginTop: 28 }}>
          <div className="sec-head">
            <h2 className="sec-title">命题</h2>
            <span className="sec-sub">{topicRows.length} 条</span>
          </div>
          <div className="stack" style={{ gap: 10 }}>
            {topicRows.map((t) => (
              <Link key={t.id} href="/topic" className="card" style={{ padding: 16, display: "block" }}>
                <strong style={{ fontSize: "var(--text-sm)" }}>{t.title}</strong>
                {t.isFallback ? <span className="tag" style={{ marginLeft: 8 }}>常驻题</span> : null}
                {t.brief ? (
                  <span className="muted" style={{ display: "block", marginTop: 4, fontSize: "var(--text-xs)", lineHeight: 1.8 }}>
                    {t.brief}
                  </span>
                ) : null}
              </Link>
            ))}
          </div>
        </section>
      ) : null}

      {hitStyles.length > 0 ? (
        <section style={{ marginTop: 28 }}>
          <div className="sec-head">
            <h2 className="sec-title">风格</h2>
            <span className="sec-sub">{hitStyles.length} 种 · 风格馆</span>
          </div>
          <div className="stack" style={{ gap: 10 }}>
            {hitStyles.map((s) => (
              <Link key={s.code} href={`/style#${s.code}`} className="card" style={{ padding: 16, display: "block" }}>
                <span className="tag" style={{ marginRight: 8 }}>{s.code}</span>
                <strong style={{ fontSize: "var(--text-sm)" }}>{s.name}</strong>
                <span className="muted" style={{ display: "block", marginTop: 6, fontSize: "var(--text-xs)", lineHeight: 1.8 }}>
                  {s.mood}
                </span>
              </Link>
            ))}
          </div>
        </section>
      ) : null}

      {hitCards.length > 0 ? (
        <section style={{ marginTop: 28 }}>
          <div className="sec-head">
            <h2 className="sec-title">知识卡</h2>
            <span className="sec-sub">{hitCards.length} 张 · L1 用镜头说话</span>
          </div>
          <div className="stack" style={{ gap: 10 }}>
            {hitCards.map((c) => (
              <Link key={c.slug} href={`/learn/${c.slug}`} className="card" style={{ padding: 16, display: "block" }}>
                <span className="tag" style={{ marginRight: 8 }}>{c.code}</span>
                <strong style={{ fontSize: "var(--text-sm)" }}>{c.title}</strong>
                <span className="muted" style={{ display: "block", marginTop: 6, fontSize: "var(--text-xs)", lineHeight: 1.8 }}>
                  {c.lead}
                </span>
              </Link>
            ))}
          </div>
        </section>
      ) : null}

      {hitTerms.length > 0 ? (
        <section style={{ marginTop: 28 }}>
          <div className="sec-head">
            <h2 className="sec-title">术语</h2>
            <span className="sec-sub">{hitTerms.length} 条</span>
          </div>
          <div className="stack" style={{ gap: 10 }}>
            {hitTerms.map((t) => (
              <Link key={t.id} href={`/glossary#${t.id}`} className="card" style={{ padding: 16, display: "block" }}>
                <strong style={{ fontSize: "var(--text-sm)" }}>{t.term}</strong>
                <span className="muted" style={{ marginLeft: 6, fontSize: "var(--text-xs)" }}>{t.en}</span>
                <span className="muted" style={{ display: "block", marginTop: 6, fontSize: "var(--text-xs)", lineHeight: 1.8 }}>
                  {t.short}
                </span>
              </Link>
            ))}
          </div>
        </section>
      ) : null}
    </>
  );
}
