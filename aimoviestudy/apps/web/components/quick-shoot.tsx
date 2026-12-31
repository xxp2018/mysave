"use client";

import { useState } from "react";
import type { ShotDraft } from "./shot-plan";

/**
 * 一键开拍（需求 F-9.3）：只填「谁 / 在哪 / 什么情绪」三个空，
 * 按模板拆出 1–3 镜、总时长 ≤15 秒的分镜，写进下面的分镜稿。
 *
 * 这里是**规则拼装**，不调模型：三个空填进固定句式，好处是稳定、即时、零成本；
 * 提示词、复制、导出长图那些仍然交给分镜稿里那套工具（每套工具写法不同，不能重复一套）。
 */

const LEVELS = [
  { n: 1, label: "1 镜 · 8 秒", note: "第一次拍就用这个" },
  { n: 2, label: "2 镜 · 12 秒", note: "有一个转折" },
  { n: 3, label: "3 镜 · 14 秒", note: "交代 → 靠近 → 落点" },
];

function trimWord(v: string, max: number): string {
  return v.trim().replace(/\s+/g, " ").slice(0, max);
}

/** 三个空 → 分镜。时长刻意压在 15 秒以内，镜数越多单镜越短 */
export function buildQuickPlan(who: string, where: string, mood: string, n: number): ShotDraft[] {
  const W = who || "一个人";
  const P = where || "一个地方";
  const M = mood || "说不上来的情绪";
  if (n <= 1) {
    return [{ size: "近景", move: "固定", dur: 8, action: `${W}在${P}，${M}；一个镜头里把「人在哪」和「什么情绪」都交代完` }];
  }
  if (n === 2) {
    return [
      { size: "中景", move: "固定", dur: 6, action: `${W}站在${P}，先让人看清这个人和这个地方` },
      { size: "近景", move: "推", dur: 6, action: `镜头慢慢推向${W}的脸，${M}从眼神里露出来` },
    ];
  }
  return [
    { size: "全景", move: "固定", dur: 5, action: `${W}在${P}，先把空间和位置关系交代清楚` },
    { size: "近景", move: "推", dur: 5, action: `推近到${W}，${M}一点一点浮上来` },
    { size: "特写", move: "固定", dur: 4, action: `特写${W}的眼睛或手，把${M}停在这个画面上` },
  ];
}

export function QuickShoot({ onApply }: { onApply: (plan: ShotDraft[], title?: string) => void }) {
  const [who, setWho] = useState("");
  const [where, setWhere] = useState("");
  const [mood, setMood] = useState("");
  const [n, setN] = useState(3);
  const [plan, setPlan] = useState<ShotDraft[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [applied, setApplied] = useState(false);

  function make() {
    if (!who.trim()) {
      setError("先写上「谁」——哪怕只写「一个刚下班的男人」也行");
      return;
    }
    setError(null);
    setApplied(false);
    setPlan(buildQuickPlan(trimWord(who, 40), trimWord(where, 40), trimWord(mood, 40), n));
  }

  function apply() {
    if (!plan) return;
    onApply(plan);
    setApplied(true);
  }

  const total = plan ? plan.reduce((s, x) => s + x.dur, 0) : 0;

  return (
    <section className="card quickshoot">
      <div className="qs-head">
        <strong>一键开拍</strong>
        <span className="muted">不会写分镜？只填三个空，剩下的按模板拆给你，能改能删</span>
      </div>

      <div className="qs-grid">
        <label className="qs-field">
          <span>谁</span>
          <input
            className="input"
            value={who}
            onChange={(e) => setWho(e.target.value)}
            maxLength={40}
            placeholder="一个刚下班的男人"
          />
        </label>
        <label className="qs-field">
          <span>在哪</span>
          <input
            className="input"
            value={where}
            onChange={(e) => setWhere(e.target.value)}
            maxLength={40}
            placeholder="便利店门口"
          />
        </label>
        <label className="qs-field">
          <span>什么情绪</span>
          <input
            className="input"
            value={mood}
            onChange={(e) => setMood(e.target.value)}
            maxLength={40}
            placeholder="想走又不想走"
          />
        </label>
      </div>

      <div className="qs-row">
        <div className="qs-level" role="group" aria-label="几镜">
          {LEVELS.map((l) => (
            <button
              key={l.n}
              type="button"
              className={`qs-lv${n === l.n ? " on" : ""}`}
              onClick={() => {
                setN(l.n);
                setPlan(null);
                setApplied(false);
              }}
              title={l.note}
            >
              {l.label}
            </button>
          ))}
        </div>
        <button className="btn btn-primary" onClick={make}>
          {plan ? "重新拆一次" : "帮我拆分镜"}
        </button>
      </div>

      {error ? <p className="error">{error}</p> : null}

      {plan ? (
        <div className="qs-out">
          <div className="qs-out-head">
            <span className="muted">
              {plan.length} 镜 · 合计 {total} 秒
            </span>
            <button className="btn btn-ghost btn-sm" onClick={apply}>
              {applied ? "已写进分镜稿 ✓" : "写进分镜稿"}
            </button>
          </div>
          <ol className="qs-list">
            {plan.map((s, i) => (
              <li key={i}>
                <b>
                  {s.size} · {s.move} · {s.dur}s
                </b>
                <span>{s.action}</span>
              </li>
            ))}
          </ol>
          <p className="muted qs-tip">
            写进分镜稿后，下面每一镜都会生成对应工具的提示词，复制就能用。
          </p>
        </div>
      ) : null}

      <ol className="qs-order">
        <li>
          <b>1</b>
          <span>在这儿拆好分镜，复制第一镜的提示词</span>
        </li>
        <li>
          <b>2</b>
          <span>切到你常用的那个 App 生成，一镜生成一条</span>
        </li>
        <li>
          <b>3</b>
          <span>回来在下面的「回填素材」按镜序上传，交片拿诊断</span>
        </li>
      </ol>
    </section>
  );
}
