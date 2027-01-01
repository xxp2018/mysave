import Link from "next/link";
import { notFound } from "next/navigation";
import { and, desc, eq } from "drizzle-orm";
import { db } from "@repo/db";
import { diagnoses, users, videos } from "@repo/db/schema";
import type { DeepDiagnosisResult } from "@repo/shared";
import { PrintButton } from "@/components/print-button";
import { getCurrentUser } from "@/lib/auth";

export const dynamic = "force-dynamic";

/**
 * 深度诊断报告（可打印 / 存为 PDF）。
 *
 * 为什么是「打印成 PDF」而不是服务端生成 PDF：中文 PDF 要嵌字体子集，
 * 现在没有这套依赖；浏览器打印出来的是矢量的、可搜索的、带页码的真 PDF，
 * 而且分数一个人都不用装东西就能交作业。报告页本身就把打印样式写死了（@media print）。
 */
export default async function DiagnosisReportPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ d?: string }>;
}) {
  const { id } = await params;
  const sp = await searchParams;

  const rows = await db
    .select({ video: videos, nickname: users.nickname })
    .from(videos)
    .innerJoin(users, eq(users.id, videos.authorId))
    .where(eq(videos.id, id))
    .limit(1);

  const row = rows[0];
  if (!row) notFound();
  const { video } = row;

  const me = await getCurrentUser();
  const mine = me?.id === video.authorId;
  const openable = video.status === "published" && video.visibility === "public";
  if (!mine && !openable) notFound();

  // v81：这条片跑过的每一版都取出来（最多 30 版），默认渲染最新一版；
  // 作者可以带 ?d=<诊断id> 翻到任意一版，旁人只能看最新那份（别人的练手版本不往外露）。
  const diagRows = await db
    .select({ id: diagnoses.id, score: diagnoses.score, createdAt: diagnoses.createdAt })
    .from(diagnoses)
    .where(and(eq(diagnoses.videoId, id), eq(diagnoses.depth, "deep"), eq(diagnoses.status, "done")))
    .orderBy(desc(diagnoses.createdAt))
    .limit(30);

  const wanted = mine && sp.d && diagRows.some((r) => r.id === sp.d) ? sp.d : null;
  const at = wanted ? diagRows.findIndex((r) => r.id === wanted) : 0;
  const diag = diagRows[at] ?? null;
  const deep = (diag?.score as unknown as DeepDiagnosisResult | null) ?? null;
  const totalVersions = diagRows.length;
  const versionNo = totalVersions - at;
  const newer = at > 0 ? diagRows[at - 1]! : null;
  const older = diagRows[at + 1] ?? null;

  if (!deep) {
    return (
      <>
        <div className="crumb">
          <Link href={`/watch/${video.id}`}>← 回作品</Link>
          <span>/</span>
          <span>诊断报告</span>
        </div>
        <div className="card fbcard" data-report-empty style={{ marginTop: 18 }}>
          <div className="fbhead">
            <b>这条片还没有深度诊断报告</b>
            <span>免费版结构反馈不限额</span>
          </div>
          <p style={{ margin: "10px 0 0", lineHeight: 1.9, fontSize: 13.5 }}>
            深度诊断按每一镜给判定、跟上一版对齐、再给一段 200 字的改进计划，跑完就有这份报告
            {mine ? "——回作品页点「跑一次深度诊断」。" : `。这条片是 ${row.nickname} 的，报告要他自己跑。`}
          </p>
          <p style={{ marginTop: 14 }}>
            <Link href={`/watch/${video.id}`} className="btn btn-ghost btn-sm">
              回作品页
            </Link>
          </p>
        </div>
      </>
    );
  }

  const notes = deep.shotNotes ?? [];
  const pairs = deep.pairDeltas ?? [];
  const fixes = notes.filter((n) => n.level === "fix");
  const watches = notes.filter((n) => n.level === "watch");
  const reportAt = new Date(deep.reportAt);
  const fmtTime = (d: Date) =>
    `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")} ${String(
      d.getHours(),
    ).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;

  return (
    <div className="rptwrap" data-report>
      <div className="rptbar">
        <Link href={`/watch/${video.id}`} className="btn btn-ghost btn-sm">
          ← 回作品
        </Link>
        <PrintButton />
        <span className="muted" style={{ fontSize: 12 }}>
          打印对话框里选「另存为 PDF」就是报告文件；页边距用默认就够
        </span>
      </div>

      {/* v81：版本条 —— 只有作者能看到、也只有跑过不止一版时才出现 */}
      {mine && totalVersions > 1 ? (
        <div className="rptver" data-report-ver data-ver-now={versionNo} data-ver-count={totalVersions}>
          <span className="rptver-now">
            第 {versionNo} 版 <em>/ 共 {totalVersions} 版</em>
          </span>
          {older ? (
            <Link href={`/watch/${video.id}/report?d=${older.id}`} className="wl-btn" data-ver-older>
              ← 看更早的第 {versionNo - 1} 版
            </Link>
          ) : (
            <span className="wl-btn off">已经是最早那版</span>
          )}
          {newer ? (
            <Link href={`/watch/${video.id}/report?d=${newer.id}`} className="wl-btn" data-ver-newer>
              更新一版（第 {versionNo + 1} 版）→
            </Link>
          ) : (
            <span className="wl-btn off">这是最新一版</span>
          )}
          {at > 0 ? (
            <Link href={`/watch/${video.id}/report`} className="wl-btn" data-ver-latest>
              回最新一版
            </Link>
          ) : null}
          <span className="rptver-tip">换版只是换看哪一份结论，不改作品、不消耗额度</span>
        </div>
      ) : null}

      <article className="rpt">
        <header className="rpthead">
          <div className="rptbrand">取景 · AI 深度诊断报告</div>
          <h1>{video.title}</h1>
          <p className="rptsub">
            {row.nickname} · {video.durationSec ? `${Math.round(video.durationSec)}s` : "时长未知"} ·{" "}
            {notes.length} 镜 · 生成于 {fmtTime(reportAt)}
            {totalVersions > 1 ? ` · 第 ${versionNo} 版（共 ${totalVersions} 版）` : ""}
          </p>
          <p className="rptai">
            <span className="ai-tag">AI 生成</span>
            本报告是机器按时长、亮度、明暗差、画面变化量算出来的结构结论，仅供参考，不构成专业意见。
          </p>
        </header>

        <section className="rptsec">
          <h2>一、一句话结论</h2>
          <p className="rptlead">{deep.headline}</p>
          <p className="rptkv">
            <span>建议改 {fixes.length} 镜</span>
            <span>值得看一眼 {watches.length} 镜</span>
            <span>不用动 {notes.length - fixes.length - watches.length} 镜</span>
            {/* score 是 jsonb，老行可能缺 quota：缺了就不写这一项，别让整页 500 */}
            {deep.quota ? (
              <span>本次用量 {deep.quota.used}/{deep.quota.limit}</span>
            ) : null}
          </p>
        </section>

        <section className="rptsec">
          <h2>二、逐镜诊断</h2>
          <div className="rpttablewrap">
            <table className="rpttable">
              <thead>
                <tr>
                  <th>镜</th>
                  <th>时间码</th>
                  <th>时长</th>
                  <th>亮度 / 明暗差</th>
                  <th>变化量</th>
                  <th>判定</th>
                  <th>改法</th>
                </tr>
              </thead>
              <tbody>
                {notes.map((n) => (
                  <tr key={n.index} className={`lv-${n.level}`} data-report-shot={n.index}>
                    <td className="c" data-label="镜">{String(n.index).padStart(2, "0")}</td>
                    <td className="c" data-label="时间码">
                      {n.start.toFixed(1)}–{n.end.toFixed(1)}
                    </td>
                    <td className="c" data-label="时长">{n.dur.toFixed(2)}s</td>
                    <td className="c" data-label="亮度 / 明暗差">
                      {n.luma == null ? "—" : Math.round(n.luma)} / {n.contrast == null ? "—" : Math.round(n.contrast)}
                    </td>
                    <td className="c" data-label="变化量">{n.bandLabel}</td>
                    <td className="t-verdict" data-label="判定">{n.verdict}</td>
                    <td className="t-advice" data-label="改法">{n.advice}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        <section className="rptsec">
          <h2>三、跟上一次逐镜对一遍</h2>
          {pairs.length ? <p className="rptlead">{deep.pairSummary}</p> : null}
          {pairs.length ? (
            <div className="rpttablewrap">
              <table className="rpttable">
                <thead>
                  <tr>
                    <th>镜</th>
                    <th>时长</th>
                    <th>亮度</th>
                    <th>变化量档位</th>
                    <th>这一镜变了什么</th>
                  </tr>
                </thead>
                <tbody>
                  {pairs.map((p) => (
                    <tr key={p.index} className={p.note === "跟上次一样" ? "same" : ""}>
                      <td className="c" data-label="镜">{String(p.index).padStart(2, "0")}</td>
                      <td className="c" data-label="时长">
                        {p.durPrev.toFixed(2)}→{p.durNow.toFixed(2)}s
                      </td>
                      <td className="c" data-label="亮度">
                        {p.lumaPrev == null ? "—" : Math.round(p.lumaPrev)}→{p.lumaNow == null ? "—" : Math.round(p.lumaNow)}
                      </td>
                      <td className="c" data-label="变化量档位">{p.bandPrev === p.bandNow ? p.bandNow : `${p.bandPrev}→${p.bandNow}`}</td>
                      <td className="t-verdict" data-label="这一镜变了什么">{p.note}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="rptmuted">这是第一条片的第一份深度诊断，改完素材重渲后重跑，这里就会出现逐镜对比。</p>
          )}
        </section>

        <section className="rptsec">
          <h2>四、下一支只改这两件事</h2>
          <p className="rptplan" data-report-plan>
            {deep.plan200}
          </p>
        </section>

        <section className="rptsec">
          <h2>五、这份报告测了什么、没测什么</h2>
          <div className="rptscope">
            <div>
              <h3>测了</h3>
              <ul>
                {deep.scope.measured.map((m) => (
                  <li key={m}>{m}</li>
                ))}
              </ul>
            </div>
            <div>
              <h3>没测（别当成结论）</h3>
              <ul>
                {deep.scope.notMeasured.map((m) => (
                  <li key={m}>{m}</li>
                ))}
              </ul>
            </div>
          </div>
        </section>

        <footer className="rptfoot">
          <p>
            取景 · 个人学导演与 AI 短片社区 · 不提供视频生成，只提供学习、分镜工具与点评。
            <br />
            报告 id {diag!.id.slice(0, 8)} · 作品 {video.id.slice(0, 8)} · 指标取自 {deep.metricsAt ?? "—"}
          </p>
        </footer>
      </article>
    </div>
  );
}
