import Link from "next/link";
import type { DiagnosisResult } from "@repo/shared";
import { ruleLink } from "@/content/diagnosis-links";
import { glossify } from "@/lib/glossify";

const SEVERITY_LABEL: Record<string, string> = { high: "影响大", mid: "值得改", low: "小问题" };

const FLAG_META: Record<string, { label: string; tip: string }> = {
  dark: { label: "偏暗", tip: "提亮约 1 档，别让主体埋在阴影里" },
  blown: { label: "过曝", tip: "降半档曝光，先把最亮处的高光收回来" },
  flat: { label: "发灰", tip: "把黑场压下去、白点提上来，先做出明暗差" },
  static: { label: "不动", tip: "镜头里补一次变化，或者把这一镜切短" },
  busy: { label: "变化猛", tip: "确认是刻意运动还是手抖，手抖就上稳定器重拍" },
};

/** 免费版结构反馈卡：四段式（结构判定 / 3 问题 / 2 改法 / 1 参考片）+ 节奏曲线 + 逐镜清单 + 命题契合度 */
export function DiagnosisCard({ result }: { result: DiagnosisResult }) {
  const shots = result.shots ?? [];
  const maxDur = Math.max(...shots.map((s) => s.dur), 1);
  const total = shots.reduce((a, s) => a + s.dur, 0);
  const flagged = shots.filter((s) => (s.flags ?? []).length > 0);

  return (
    <section id="diagnosis" style={{ marginTop: 28, scrollMarginTop: 72 }}>
      <div className="sec-head">
        <h2 className="sec-title">结构反馈</h2>
        <span className="sec-sub">免费 · 规则版 · {result.engine}</span>
      </div>

      <div className="card fbcard">
        <div className="fbhead">
          <b>它在结构上是一条什么片</b>
          <span>{shots.length} 镜 · {total.toFixed(1)}s</span>
        </div>
        <p style={{ margin: "10px 0 0", lineHeight: 1.9, fontSize: 13.5 }}>{glossify(result.headline, { max: 2 })}</p>

        <div className="rhythm">
          {shots.map((s) => {
            const h = Math.max(8, Math.round((s.dur / maxDur) * 100));
            const alpha = s.luma == null ? 0 : 0.22 + 0.68 * (s.luma / 255);
            const pct = Math.round(alpha * 100);
            return (
              <div className="rbar-w" key={s.index}>
                <div
                  className="rbar"
                  style={{
                    height: `${h}%`,
                    background: s.luma == null ? "var(--s3)" : `color-mix(in srgb, var(--accent) ${pct}%, transparent)`,
                  }}
                  title={`镜头 ${s.index}：${s.dur}s${s.luma != null ? ` · 亮度 ${s.luma}` : ""}`}
                />
                <span>{s.index}</span>
              </div>
            );
          })}
        </div>
        <div className="fbfoot" style={{ borderTop: "1px solid var(--line)", paddingTop: 10 }}>
          每根柱＝一个镜头的时长，越高越长；颜色越亮＝该镜平均亮度越高。从左到右是播放顺序。
        </div>

        <div className="fblist" style={{ marginTop: 4 }}>
          {result.problems.length ? (
            result.problems.map((p, i) => {
              const link = ruleLink(result.rules?.[i]);
              return (
                <div className="fbitem" key={p.title} style={{ alignItems: "flex-start" }}>
                  <i>{String(i + 1).padStart(2, "0")}</i>
                  <div>
                    <b>{p.title}</b>
                    {p.severity === "high" ? <span className="tag accent" style={{ marginLeft: 6 }}>先改这条</span> : null}
                    <br />
                    <span className="muted">证据：{glossify(p.evidence, { max: 2 })}</span>
                    <br />
                    <span className="muted">为什么是问题：{glossify(p.why, { max: 2 })}</span>
                    <br />
                    <span className="muted" style={{ opacity: 0.7 }}>{SEVERITY_LABEL[p.severity]}</span>
                    {link ? (
                      <div className="learnlink">
                        <span className="lllabel">这条去学：</span>
                        {link.cardSlug ? (
                          <Link href={`/learn/${link.cardSlug}`}>
                            {link.cardCode} {link.cardTitle}
                          </Link>
                        ) : null}
                        {link.termId ? (
                          <Link href={`/glossary#${link.termId}`} className="llterm">
                            术语 · {link.termLabel}
                          </Link>
                        ) : null}
                        <em>{link.why}</em>
                      </div>
                    ) : null}
                  </div>
                </div>
              );
            })
          ) : (
            <div className="fbitem">
              <i>✓</i>
              <span>
                <b>这次只测到 0 条结构硬问题</b>
                <br />
                <span className="muted">镜头长度、节奏、光线、声音都没有明显断层。再往下就是叙事和表演层面，规则判断不了。</span>
              </span>
            </div>
          )}
        </div>

        <div className="fbhead" style={{ borderTop: "1px solid var(--line)", marginTop: 4 }}>
          <b>现在就能做的两个动作</b>
          <span>{result.fixes.length} 条</span>
        </div>
        <div className="fblist">
          {result.fixes.map((f, i) => (
            <div className="fbitem" key={f.action}>
              <i>{`改${i + 1}`}</i>
              <span>
                {glossify(f.action, { max: 1 })}
                <br />
                <span className="muted" style={{ opacity: 0.75 }}>针对：{f.forProblem}</span>
              </span>
            </div>
          ))}
        </div>

        {result.diff ? (
          <>
            <div className="fbhead" style={{ borderTop: "1px solid var(--line)", marginTop: 4 }}>
              <b>这一版比上一版</b>
              <span className={`diffbadge ${result.diff.verdict}`}>
                {result.diff.verdict === "better" ? "变好了" : result.diff.verdict === "worse" ? "变差了" : "基本持平"}
              </span>
            </div>
            <p style={{ margin: "10px 0 2px", lineHeight: 1.85, fontSize: 13 }}>{result.diff.summary}</p>
            <div className="difflist">
              {result.diff.rows.map((r) => (
                <div className={`diffrow ${r.verdict}`} key={r.key}>
                  <span className="dl">{r.label}</span>
                  <span className="dv">
                    {r.prev ?? "—"}
                    <em>→</em>
                    {r.now ?? "—"}
                    {r.unit}
                  </span>
                  <span className="dd">
                    {r.verdict === "same" ? "—" : `${r.diff > 0 ? "+" : ""}${r.diff}${r.unit}`}
                  </span>
                </div>
              ))}
            </div>
            {result.diff.solved.length || result.diff.introduced.length ? (
              <div className="difftags">
                {result.diff.solved.map((s) => (
                  <span className="dtag ok" key={`ok-${s}`}>已解决 · {s}</span>
                ))}
                {result.diff.introduced.map((s) => (
                  <span className="dtag bad" key={`bad-${s}`}>新出现 · {s}</span>
                ))}
              </div>
            ) : null}
            <div className="fbfoot" style={{ borderTop: "1px solid var(--line)", paddingTop: 10 }}>
              对比只动用同一套规则算出来的数字（时长、镜头、亮度、静音、黑场），算的是同一批指标，不是凭感觉。
            </div>
          </>
        ) : (
          <div className="fbfoot" style={{ borderTop: "1px solid var(--line)", marginTop: 4, paddingTop: 10 }}>
            这是这条片的第一版指标。改完素材重新上传、或点「重新诊断这条片」，这里就会出现前后对比。
          </div>
        )}

        {result.plan?.length ? (
          <>
            <div className="fbhead" style={{ borderTop: "1px solid var(--line)", marginTop: 4 }}>
              <b>下一步改什么</b>
              <span>{result.plan.length} 步 · 按顺序做</span>
            </div>
            <div className="planlist">
              {result.plan.map((p) => (
                <div className="planrow" key={p.step}>
                  <i>{p.step}</i>
                  <div>
                    <b>{p.action}</b>
                    <span className="muted">
                      {p.target}　{p.why}
                    </span>
                  </div>
                </div>
              ))}
            </div>
          </>
        ) : null}

        <div className="fbhead" style={{ borderTop: "1px solid var(--line)", marginTop: 4 }}>
          <b>看这一场</b>
          <span>参考片</span>
        </div>
        {result.refFilm ? (
          <p style={{ margin: "10px 0 0", lineHeight: 1.9, fontSize: 13.5 }}>
            <b>{result.refFilm.title}</b>　<span className="muted">{result.refFilm.scene}</span>
            <br />
            <span className="muted">{glossify(result.refFilm.why, { max: 1 })}</span>
          </p>
        ) : (
          <p style={{ margin: "10px 0 0", fontSize: 12.5 }} className="muted">
            这版没给参考片，先按上面的改法动手。
          </p>
        )}

        <div className="fbhead" style={{ borderTop: "1px solid var(--line)", marginTop: 4 }}>
          <b>与命题的结构契合度</b>
          <span>
            {result.checks.filter((c) => c.pass).length}/{result.checks.length}
            {result.topicScope?.bound ? ` · ${result.topicScope.title}` : " · 通用口径"}
          </span>
        </div>
        {!result.topicScope?.bound ? (
          <p style={{ margin: "8px 0 0", fontSize: 12.5, lineHeight: 1.8 }} className="muted">
            这条片子没挂命题，所以按全站通用口径判（1–8 镜 / 3–60 秒）。投稿时选一个命题，这里就换成命题自己的约束。
          </p>
        ) : null}
        <div className="fblist">
          {result.checks.map((c) => (
            <div className="fbitem" key={c.label}>
              <i style={{ color: c.pass ? "var(--ink)" : "var(--accent)" }}>{c.pass ? "✓" : "✕"}</i>
              <span>
                {c.label}
                <span className="muted">　{c.pass ? "" : c.detail}</span>
              </span>
            </div>
          ))}
        </div>

        <div className="fbhead" style={{ borderTop: "1px solid var(--line)", marginTop: 4 }}>
          <b>逐镜清单</b>
          <span>{shots.length} 镜 · {flagged.length} 镜有标记</span>
        </div>
        <div className="shotlist">
          {shots.map((s) => (
            <div className={`shotrow${(s.flags ?? []).length ? " flagged" : ""}`} key={s.index}>
              <span className="si">{s.index}</span>
              <span className="st">
                {s.start.toFixed(1)}–{(s.end ?? s.start + s.dur).toFixed(1)}s
              </span>
              <span className="sd">{s.dur}s</span>
              <span className="sm">
                {s.luma == null ? "亮度 —" : `亮 ${Math.round(s.luma)}`}
                {s.contrast != null ? ` / 差 ${Math.round(s.contrast)}` : ""}
                {s.motion != null ? ` / 变 ${s.motion.toFixed(3)}` : ""}
              </span>
              <span className="sf">
                {(s.flags ?? []).map((f) => (
                  <em key={f} title={FLAG_META[f]?.tip}>
                    {FLAG_META[f]?.label ?? f}
                  </em>
                ))}
              </span>
            </div>
          ))}
        </div>
        {flagged.length ? (
          <div className="fbfoot" style={{ borderTop: "1px solid var(--line)", paddingTop: 10 }}>
            {flagged.slice(0, 4).map((s) => (
              <div key={`tip-${s.index}`}>
                第 {s.index} 镜：{(s.flags ?? []).map((f) => FLAG_META[f]?.tip).filter(Boolean).join("；")}
              </div>
            ))}
          </div>
        ) : (
          <div className="fbfoot" style={{ borderTop: "1px solid var(--line)", paddingTop: 10 }}>
            每一镜的亮度、明暗差、画面变化量都在正常区间，没有需要单独改的镜头。
          </div>
        )}

        <div className="fbfoot">
          规则版说明：本卡由镜头时长、亮度、明暗差、画面变化量、静音、黑场算出来，只判结构，不做{glossify("越轴", { max: 1 })}/表演/叙事判断（越轴误报率高，宁可不判）。
          前后对比与改进计划都已经在免费版里，不额外收费；{glossify("景别与机位", { max: 2 })}判定（需要看画面里的人和物）免费版和深度版都不做 —— 深度版逐镜给的是「时长 × 变化量 × 明暗」三项配不配。
        </div>
      </div>
    </section>
  );
}
