import Link from "next/link";
import { TERMS, TERM_GROUPS, L1_CARDS } from "@/content/learn";
import { GlossaryList, type GlossaryEntry } from "@/components/glossary-list";

export const metadata = { title: "术语词典 · 取景" };

const CARD_BY_CODE = new Map(L1_CARDS.map((c) => [c.code, c]));

export default function GlossaryPage() {
  const entries: GlossaryEntry[] = TERMS.map((t) => ({
    id: t.id,
    term: t.term,
    en: t.en,
    short: t.short,
    watch: t.watch,
    group: t.group,
    cards: t.cards
      .map((code) => CARD_BY_CODE.get(code))
      .filter((c): c is (typeof L1_CARDS)[number] => Boolean(c))
      .map((c) => ({ slug: c.slug, label: `${c.code} ${c.title}` })),
  }));

  return (
    <>
      <div className="crumb">
        <Link href="/">首页</Link>
        <span>/</span>
        <span>术语词典</span>
      </div>

      <div className="topic-hero">
        <h1>术语词典</h1>
        <p className="muted" style={{ maxWidth: "34em", marginTop: 0, marginBottom: 16, lineHeight: 1.85 }}>
          20 个词，每个 3 行讲清：什么意思、看片时看哪里、对应哪张知识卡。看不懂别人点评时，先来这查。
        </p>
        <div className="chiprow">
          <span className="chip">
            <b>{TERMS.length}</b> 条
          </span>
          {TERM_GROUPS.map((g) => (
            <span key={g} className="chip">
              {g}
            </span>
          ))}
        </div>
        <div className="row">
          <Link href="/learn" className="btn btn-ghost">
            回 L1 学习路径
          </Link>
        </div>
      </div>

      <section style={{ marginTop: 24 }}>
        <GlossaryList entries={entries} groups={[...TERM_GROUPS]} />
      </section>
    </>
  );
}
