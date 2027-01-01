import Link from "next/link";
import type { DeepDiagnosisResult } from "@repo/shared";

const LEVEL_LABEL: Record<DeepDiagnosisResult["shotNotes"][number]["level"], string> = {
  fix: "建议改",
  watch: "看一眼",
  ok: "不用动",
};

function fmt(n: number | null | undefined, digits = 1): string {
  if (n == null || !Number.isFinite(n)) return "—";
  return digits === 0 ? String(Math.round(n)) : n.toFixed(digits);
}

/**
 * 深度诊断卡（会员）：逐镜判定 + 与上一次逐镜对齐 + 200 字改进计划。
 * 和免费卡的分工写死在卡片里：免费卡判结构（整片），这张卡判每一镜。
 */
export function DeepDiagnosisCard({
  result,
  videoId,
  reportHref,
}: {
  result: DeepDiagnosisResult;
  videoId: string;
  reportHref: string;
}) {
  const notes = result.shotNotes ?? [];
  const pairs = result.pairDeltas ?? [];
  const fixes = notes.filter((n) => n.level === "fix");
  // score 是 jsonb，老行/占位行可能缺字段：缺了就当没额度信息，别让整页 500
  const quota = result.quota ?? { used: 0, limit: 30 };

  return (
    <section id="deep-diagnosis" data-deep style={{ marginTop: 28, scrollMarginTop: 72 }}>
      <div className="sec-head">
        <h2 className="sec-title">深度诊断</h2>
        <span className="sec-sub">
          会员 · 逐镜 · 本月 {quota.used}/{quota.limit} 次
        </span>
      </div>

      <div className="card fbcard">
        <div className="fbhead">
          <b>这份结论按每一镜给</b>
          <span>
            {notes.length} 镜 · {fixes.length} 镜建议改
          </span>
        </div>
        <p style={{ margin: "10px 0 0", lineHeight: 1.9, fontSize: 13.5 }} data-deep-headline>
          {result.headline}
        </p>

        {/* 逐镜判定表 */}
        <div className="fbhead" style={{ borderTop: "1px solid var(--line)", marginTop: 10 }}>
          <b>逐镜：这一镜在干什么、要不要动</b>
          <span>按播放顺序</span>
        </div>
        <div className="dglist">
          {notes.map((n) => (
            <div className={`dgrow lv-${n.level}`} key={n.index} data-deep-shot={n.index}>
              <div className="dgno">
                <b>{String(n.index).padStart(2, "0")}</b>
                <span>
                  {fmt(n.start)}–{fmt(n.end)}s
                </span>
              </div>
              <div className="dgmain">
                <div className="dgmeta">
                  <span>{fmt(n.dur, 2)}s</span>
                  <span>{n.bandLabel}</span>
                  <span>亮 {fmt(n.luma, 0)}</span>
                  <span>差 {fmt(n.contrast, 0)}</span>
                  <span className="dglv">{LEVEL_LABEL[n.level]}</span>
                </div>
                <p className="dgverdict">{n.verdict}</p>
                <p className="dgadvice">改法：{n.advice}</p>
              </div>
            </div>
          ))}
        </div>

        {/* 与上一次逐镜对齐 */}
        <div className="fbhead" style={{ borderTop: "1px solid var(--line)", marginTop: 4 }}>
          <b>跟上一次逐镜对一遍</b>
          <span>{pairs.length ? `${pairs.length} 镜能对上` : "还没有上一次"}</span>
        </div>
        <p style={{ margin: "10px 0 0", fontSize: 13, lineHeight: 1.85 }} data-deep-pairsum>
          {result.pairSummary}
        </p>
        {pairs.length ? (
          <div className="dgpairs" data-deep-pair>
            {pairs.map((p) => (
              <div className={`dgpair${p.note === "跟上次一样" ? " same" : ""}`} key={p.index}>
                <span className="pno">{String(p.index).padStart(2, "0")}</span>
                <span className="pdur">
                  {fmt(p.durPrev, 2)}→{fmt(p.durNow, 2)}s
                </span>
                <span className="pluma">
                  亮 {fmt(p.lumaPrev, 0)}→{fmt(p.lumaNow, 0)}
                </span>
                <span className="pband">
                  {p.bandPrev === p.bandNow ? p.bandNow : `${p.bandPrev}→${p.bandNow}`}
                </span>
                <span className="pnote">{p.note}</span>
              </div>
            ))}
          </div>
        ) : null}

        {/* 200 字改进计划 */}
        <div className="fbhead" style={{ borderTop: "1px solid var(--line)", marginTop: 4 }}>
          <b>下一支只改这两件事</b>
          <span data-deep-planlen>{result.plan200Len} 字</span>
        </div>
        <p className="dgplan" data-deep-plan>
          {result.plan200}
        </p>

        {/* 测了什么、没测什么 */}
        <div className="fbhead" style={{ borderTop: "1px solid var(--line)", marginTop: 4 }}>
          <b>这份报告测了什么</b>
          <span>没测什么也写在这儿</span>
        </div>
        <div className="dgscope" data-deep-scope>
          <div className="dgscope-col ok">
            <h4>测了</h4>
            <ul>
              {result.scope.measured.map((m) => (
                <li key={m}>{m}</li>
              ))}
            </ul>
          </div>
          <div className="dgscope-col no">
            <h4>没测（别当成结论）</h4>
            <ul>
              {result.scope.notMeasured.map((m) => (
                <li key={m}>{m}</li>
              ))}
            </ul>
          </div>
        </div>

        <div className="dgfoot">
          <Link href={reportHref} className="btn btn-ghost btn-sm" data-deep-report>
            导出诊断报告（可打印 / 存为 PDF）→
          </Link>
          <Link href="/me/diagnoses" className="btn btn-ghost btn-sm" data-deep-history>
            我跑过的每一版 →
          </Link>
          <span className="muted">
            报告里带这一页的全部内容与逐镜明细；机器结论，仅供参考。作品 {videoId.slice(0, 6)}…
          </span>
        </div>
      </div>
    </section>
  );
}
