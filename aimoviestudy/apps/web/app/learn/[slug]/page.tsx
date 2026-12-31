import Link from "next/link";
import { notFound } from "next/navigation";
import { ALL_CARDS, cardsOfLevel, getCard, getTerm } from "@/content/learn";
import { rulesForCard } from "@/content/diagnosis-links";
import { glossify } from "@/lib/glossify";

export function generateStaticParams() {
  return ALL_CARDS.map((c) => ({ slug: c.slug }));
}

export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const card = getCard(slug);
  return { title: card ? `${card.title} · ${card.code.slice(0, 2)} 知识卡 · 取景` : "知识卡 · 取景" };
}

export default async function CardPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const card = getCard(slug);
  if (!card) notFound();

  // 上一张/下一张只在同一关里走，跨关会让「读完这关」的路径断掉
  const level = card.code.slice(0, 2);
  const siblings = cardsOfLevel(level);
  const idx = siblings.findIndex((c) => c.slug === card.slug);
  const prev = idx > 0 ? siblings[idx - 1] : null;
  const next = idx >= 0 && idx < siblings.length - 1 ? siblings[idx + 1] : null;
  const levelName = level === "L2" ? "L2 画分镜" : "L1 用镜头说话";

  return (
    <>
      <div className="crumb">
        <Link href="/">首页</Link>
        <span>/</span>
        <Link href="/learn">学习路径</Link>
        <span>/</span>
        <span>{card.code}</span>
      </div>

      <div className="topic-hero">
        <div className="hero-eyebrow" style={{ marginBottom: 10 }}>
          {card.code} · {card.tag} · 约 {card.minutes} 分钟
        </div>
        <h1>{card.title}</h1>
        <p className="muted" style={{ maxWidth: "34em", marginTop: 0, marginBottom: 0, lineHeight: 1.9 }}>
          {glossify(card.lead, { max: 3 })}
        </p>
      </div>

      <div className="card" style={{ padding: 0, overflow: "hidden", marginTop: 20 }}>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={card.cover} alt={card.title} style={{ width: "100%", aspectRatio: "16 / 9", objectFit: "cover" }} />
      </div>

      <section style={{ marginTop: 26 }}>
        <div className="sec-head">
          <h2 className="sec-title">要点</h2>
          <span className="sec-sub">{card.points.length} 条 · 每条都能直接用在下一支片子里</span>
        </div>
        <div className="card" style={{ padding: "16px 20px" }}>
          {card.points.map((p, i) => (
            <div key={p.h} className="point">
              <span className="point-no">{String(i + 1).padStart(2, "0")}</span>
              <div className="point-body">
                <h4>{p.h}</h4>
                <p>{glossify(p.p, { max: 3 })}</p>
              </div>
            </div>
          ))}
        </div>
      </section>

      <section>
        <div className="sec-head">
          <h2 className="sec-title">常见错误</h2>
          <span className="sec-sub">新手在这一镜上最容易踩的坑</span>
        </div>
        <div className="card fbcard">
          <div className="fblist">
            {card.mistakes.map((m, i) => (
              <div key={m} className="fbitem">
                <i>{String(i + 1).padStart(2, "0")}</i>
                <span>{glossify(m, { max: 1 })}</span>
              </div>
            ))}
          </div>
        </div>
      </section>

      <section>
        <div className="sec-head">
          <h2 className="sec-title">自检</h2>
          <span className="sec-sub">拍完自己先过一遍</span>
        </div>
        <div className="card" style={{ padding: "16px 20px" }}>
          {card.selfCheck.map((q) => (
            <div key={q} className="prose" style={{ display: "flex", gap: 10 }}>
              <span style={{ color: "var(--accent)", fontFamily: "var(--mono)", fontSize: 11, paddingTop: 4 }}>?</span>
              <p style={{ marginBottom: 8 }}>{glossify(q, { max: 1 })}</p>
            </div>
          ))}
        </div>
      </section>

      <section>
        <div className="sec-head">
          <h2 className="sec-title">小练习</h2>
          <span className="sec-sub">10 分钟内能完成</span>
        </div>
        <div className="card" style={{ padding: "16px 20px" }}>
          <p className="prose" style={{ margin: 0 }}>
            {glossify(card.practice, { max: 2 })}
          </p>
        </div>
      </section>

      <section>
        <div className="sec-head">
          <h2 className="sec-title">这张卡里的词</h2>
          <span className="sec-sub">点开是 3 行解释</span>
        </div>
        <div className="chiprow">
          {card.terms.map((id) => {
            const t = getTerm(id);
            if (!t) return null;
            return (
              <Link key={id} href={`/glossary#${id}`} className="termchip">
                {t.term}
                <span style={{ color: "var(--ink3)", fontFamily: "var(--mono)", fontSize: 10 }}>{t.en}</span>
              </Link>
            );
          })}
        </div>
      </section>

      {rulesForCard(card.slug).length ? (
        <section>
          <div className="sec-head">
            <h2 className="sec-title">看片诊断会指到这张卡</h2>
            <span className="sec-sub">{rulesForCard(card.slug).length} 条规则</span>
          </div>
          <div className="chiprow">
            {rulesForCard(card.slug).map((r) => (
              <span key={r.id} className="chip">
                {r.label}
              </span>
            ))}
          </div>
          <p className="muted" style={{ fontSize: 12.5, lineHeight: 1.8, marginTop: 10 }}>
            你自己的片子被诊断出这几条时，问题下面会有一个直接跳回这里的链接。
          </p>
        </section>
      ) : null}

      <section>
        <div className="card" style={{ padding: "14px 18px", display: "flex", justifyContent: "space-between", gap: 12, flexWrap: "wrap" }}>
          {prev ? (
            <Link href={`/learn/${prev.slug}`} className="btn btn-ghost btn-sm">
              ← {prev.code} {prev.title}
            </Link>
          ) : (
            <Link href="/learn" className="btn btn-ghost btn-sm">
              ← 回到{levelName}
            </Link>
          )}
          {next ? (
            <Link href={`/learn/${next.slug}`} className="btn btn-primary btn-sm">
              {next.code} {next.title} →
            </Link>
          ) : (
            <Link href="/upload" className="btn btn-primary btn-sm">
              去交作业 {level === "L2" ? "A2 · 8 格分镜稿" : "A1"}
            </Link>
          )}
        </div>
      </section>
    </>
  );
}
