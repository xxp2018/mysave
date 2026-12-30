"use client";

import Link from "next/link";
import { useState } from "react";
import type { StylePreset } from "@/content/styles";

/** 风格卡：点「复制提示词」直接抄走，提示词只在那一条展开，避免整页噪音 */
export function StyleCard({ s, count = 0 }: { s: StylePreset; count?: number }) {
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState(false);

  async function copy() {
    try {
      await navigator.clipboard.writeText(s.prompt);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {
      setCopied(false);
    }
  }

  return (
    <article id={s.code} className="scard">
      <div className={`scard-top ${s.g}`}>
        <small>{s.code}</small>
        <span>{s.name}</span>
      </div>
      <div className="scard-body">
        <p className="scard-mood">{s.mood}</p>
        <dl className="scard-params">
          {s.params.map((p) => (
            <div key={p.k}>
              <dt>{p.k}</dt>
              <dd>{p.v}</dd>
            </div>
          ))}
        </dl>

        <div className="scard-actions">
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => setOpen((v) => !v)}>
            {open ? "收起提示词" : "看提示词"}
          </button>
          <button type="button" className="btn btn-primary btn-sm" onClick={copy}>
            {copied ? "已复制" : "复制提示词"}
          </button>
        </div>

        {open ? (
          <div className="scard-prompt">
            <p>{s.prompt}</p>
            <p className="scard-trap">
              <b>最容易翻车：</b>
              {s.trap}
            </p>
            <p className="scard-fits">
              <b>适合：</b>
              {s.fits}
            </p>
          </div>
        ) : null}

        <div className="scard-foot">
          {count > 0 ? (
            <Link href={`/reels?style=${s.code}`}>
              用这个风格交的片 {count} 条 →
            </Link>
          ) : (
            <span className="muted">
              <Link href="/upload">还没人交 · 我也交一条 →</Link>
            </span>
          )}
        </div>
      </div>
    </article>
  );
}
