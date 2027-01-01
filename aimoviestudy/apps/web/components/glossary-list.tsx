"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { TermDiagram } from "@/content/term-diagrams";

export interface GlossaryEntry {
  id: string;
  term: string;
  en: string;
  short: string;
  watch: string;
  group: string;
  cards: { slug: string; label: string }[];
}

export function GlossaryList({ entries, groups }: { entries: GlossaryEntry[]; groups: string[] }) {
  const [q, setQ] = useState("");
  const kw = q.trim().toLowerCase();

  const filtered = useMemo(() => {
    if (!kw) return entries;
    return entries.filter(
      (e) =>
        e.term.toLowerCase().includes(kw) ||
        e.en.toLowerCase().includes(kw) ||
        e.short.toLowerCase().includes(kw),
    );
  }, [entries, kw]);

  const byGroup = groups
    .map((g) => ({ g, items: filtered.filter((e) => e.group === g) }))
    .filter((x) => x.items.length > 0);

  return (
    <>
      <label className="gsearch">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" style={{ color: "var(--ink3)", flex: "none" }}>
          <circle cx="11" cy="11" r="7" />
          <path d="m20 20-3.5-3.5" />
        </svg>
        <input
          type="search"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="搜术语或英文名，比如 越轴 / match cut"
          aria-label="搜索术语"
        />
        {kw ? (
          <button type="button" className="muted" onClick={() => setQ("")} style={{ flex: "none", fontSize: 12 }}>
            清空
          </button>
        ) : null}
      </label>

      {byGroup.length === 0 ? (
        <div className="card" style={{ padding: 20 }}>
          <p className="muted" style={{ margin: 0 }}>
            没找到「{q}」。这个词还没收进词典 —— 先在评论区问一句，被别人问三次就会加进来。
          </p>
        </div>
      ) : (
        byGroup.map(({ g, items }) => (
          <section key={g}>
            <div className="sec-head">
              <h2 className="sec-title">{g}</h2>
              <span className="sec-sub">{items.length} 条</span>
            </div>
            <div className="stack">
              {items.map((e) => (
                <article key={e.id} id={e.id} className="gcard">
                  <div className="gcard-top">
                    <div className="term-fig" data-term-id={e.id}>
                      <TermDiagram id={e.id} />
                    </div>
                    <div className="gcard-main">
                      <h3>
                        {e.term}
                        <em>{e.en}</em>
                      </h3>
                      <p>{e.short}</p>
                      <div className="watch">看片时看哪里：{e.watch}</div>
                    </div>
                  </div>
                  <div className="chiprow" style={{ gap: 6 }}>
                    {e.cards.map((c) => (
                      <Link key={c.slug} href={`/learn/${c.slug}`} className="termchip">
                        {c.label}
                      </Link>
                    ))}
                  </div>
                </article>
              ))}
            </div>
          </section>
        ))
      )}
    </>
  );
}
