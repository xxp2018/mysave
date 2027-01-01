import Link from "next/link";
import { redirect } from "next/navigation";
import { limitOf } from "@repo/shared";
import { getCurrentUser } from "@/lib/auth";
import { MY_DIAG_LIMIT, fetchMyDeepDiagnoses } from "@/lib/diagnosis-history";

export const metadata = { title: "深度诊断记录 · 取景" };
export const dynamic = "force-dynamic";

function fmtDuration(sec?: number | null): string {
  if (!sec) return "--:--";
  const s = Math.round(sec);
  return `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
}

function timeLabel(d: Date): string {
  const diff = Date.now() - d.getTime();
  const min = Math.round(diff / 60000);
  if (min < 1) return "刚刚";
  if (min < 60) return `${min} 分钟前`;
  const h = Math.round(min / 60);
  if (h < 24) return `${h} 小时前`;
  const day = Math.round(h / 24);
  if (day < 30) return `${day} 天前`;
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/**
 * v81 深度诊断记录：跑过的每一版都在这。
 *
 * 作品页只摆最新一版（那是「现在怎么改」），这一页是「我改过几轮、改动到底起没起作用」。
 * 一条片一组，组内按版本倒序；每一版都能直达那份报告（`?d=<诊断id>`）。
 */
export default async function MyDiagnosesPage() {
  const me = await getCurrentUser();
  if (!me) redirect("/login");

  const history = await fetchMyDeepDiagnoses(me.id);
  const limit = limitOf(me, "diagnosis:deep");
  const member = limit > 0;
  const left = member ? Math.max(limit - history.usedThisMonth, 0) : 0;

  return (
    <>
      <div className="crumb">
        <Link href="/me">我的</Link>
        <span>/</span>
        <span>深度诊断</span>
      </div>

      <h1 className="rp-title">深度诊断记录</h1>
      <p className="rp-intro">
        跑过的每一版都在这里 —— 作品页只摆最新那份，这一页才是「我改过几轮、改完到底变没变」。一条片一组，组里从新到旧排；点「看这一版报告」能直接翻到那一版的逐镜明细。
      </p>

      <div className="rp-sum" data-dh-sum>
        <span>
          <b>{history.reports}</b>份报告
        </span>
        <span>
          <b>{history.videos}</b>条片
        </span>
        <span className={history.revised ? "rp-sum-wait" : ""}>
          <b>{history.revised}</b>条改过不止一版
        </span>
        {member ? (
          <span data-dh-quota>
            本月已用 <b>{history.usedThisMonth}</b>/{limit} 次，还能跑 {left} 次
          </span>
        ) : (
          <span className="rp-sum-wait" data-dh-nomember>
            深度诊断是会员权益（30 次/月）
          </span>
        )}
      </div>

      {!member ? (
        <div className="card fbcard" data-dh-gate style={{ marginBottom: 18 }}>
          <div className="fbhead">
            <b>你现在看到的是会员权益的记录页</b>
            <span>免费版照样每条片子都有结构反馈</span>
          </div>
          <p style={{ margin: "10px 0 0", lineHeight: 1.9, fontSize: 13.5 }}>
            免费的基础结构反馈不限额、也不进这个列表（它挂在每条作品页上）。深度诊断是逐镜判定 + 跟上一版逐镜对比 + 200 字计划，
            每月 30 次，属于会员。下面这些是你在会员期内跑出来的记录，不会因为到期就消失。
          </p>
          <p style={{ marginTop: 14 }}>
            <Link href="/pro" className="btn btn-primary btn-sm">
              看看会员权益
            </Link>
          </p>
        </div>
      ) : null}

      {history.groups.length === 0 ? (
        <div className="card" style={{ padding: 18 }} data-dh-empty>
          <p className="muted" style={{ margin: 0, lineHeight: 1.85 }}>
            还没跑过深度诊断。挑一条自己已经出片的作品，在作品页点「跑一次深度诊断」，跑完这里就会开始记；改完素材重渲再跑一次，就是第二版，报告里会逐镜对齐。
          </p>
          <div className="row" style={{ marginTop: 12 }}>
            <Link href="/me/watches" className="btn btn-ghost btn-sm">
              我看过的片
            </Link>
            <Link href="/upload" className="btn btn-primary btn-sm">
              去投稿
            </Link>
          </div>
        </div>
      ) : (
        <>
          <div className="wl-head">
            <span className="wl-head-sub">
              一共 {history.reports} 份 · 覆盖 {history.videos} 条片 · 只列最近 {MY_DIAG_LIMIT} 份
            </span>
          </div>

          <ul className="rplist" data-dh-list>
            {history.groups.map((g) => (
              <li
                key={g.videoId}
                className="rprow dhgroup"
                data-dh-group={g.videoId}
                data-dh-vers={g.attempts.length}
              >
                <span className="rpthumb">
                  {g.coverAssetId ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={`/api/media/${g.coverAssetId}`} alt="" loading="lazy" />
                  ) : (
                    <span className="rpthumb-none">{g.kind}</span>
                  )}
                  {g.durationSec ? <i className="rpthumb-tag">{fmtDuration(g.durationSec)}</i> : null}
                </span>

                <div className="rpmain">
                  <div className="rptop">
                    {g.playable ? (
                      <Link href={`/watch/${g.videoId}`} className="rptitle">
                        {g.title}
                      </Link>
                    ) : (
                      <span className="rptitle dim">{g.title}</span>
                    )}
                    {g.attempts.length > 1 ? (
                      <span className="wl-count">改过 {g.attempts.length} 版</span>
                    ) : null}
                    {g.stateNote ? <span className="wl-gone">{g.stateNote}，作品打不开了</span> : null}
                  </div>
                  <div className="rpmeta">
                    <span>{g.kind}</span>
                    <span>最近一版 {timeLabel(g.latestAt)}</span>
                  </div>

                  <div className="dhvers">
                    {g.attempts.map((a) => (
                      <div className="dhver" key={a.diagId} data-dh-attempt={a.diagId} data-dh-ver={a.version}>
                        <div className="dhv-top">
                          <b className="dhv-no">
                            第 {a.version} 版
                            {a.total > 1 ? <em> / 共 {a.total} 版</em> : null}
                          </b>
                          <span className="dhv-when">{timeLabel(a.createdAt)}</span>
                          {a.version === a.total && a.total > 1 ? <span className="dhv-new">最新</span> : null}
                        </div>
                        <div className="dhv-meta">
                          <span>{a.shots} 镜</span>
                          <span>建议改 {a.fixes} 镜</span>
                          <span>计划 {a.planLen} 字</span>
                        </div>
                        <p className="dhv-head">{a.headline}</p>
                        {a.pairSummary ? <p className="dhv-pair">vs 上一版：{a.pairSummary}</p> : null}
                        <Link
                          href={`/watch/${g.videoId}/report?d=${a.diagId}`}
                          className="wl-btn dhv-link"
                          data-dh-report={a.diagId}
                        >
                          看这一版报告 →
                        </Link>
                      </div>
                    ))}
                  </div>
                </div>
              </li>
            ))}
          </ul>

          <p className="rp-foot">
            记录只你自己看得见。别人打开你已发布的作品，报告页只给最新那一版；下架或转私密后报告仍可读，但入口会标出来。
          </p>
        </>
      )}
    </>
  );
}
