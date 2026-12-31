import Link from "next/link";
import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth";
import { fetchMyReports, reportStatus, MINE_REPORT_LIMIT } from "@/lib/reports";

export const metadata = { title: "我的举报 · 取景" };
export const dynamic = "force-dynamic";

function pad(n: number): string {
  return String(n).padStart(2, "0");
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
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

const TARGET_LABEL: Record<string, string> = { video: "片子", comment: "互评" };

export default async function MyReportsPage() {
  const me = await getCurrentUser();
  if (!me) redirect("/login");

  const list = await fetchMyReports(me.id);
  const pending = list.filter((r) => !r.handled).length;
  const removed = list.filter((r) => r.resolution === "removed").length;
  const ignored = list.filter((r) => r.resolution === "ignored").length;

  return (
    <>
      <div className="crumb">
        <Link href="/me">我的</Link>
        <span>/</span>
        <span>我的举报</span>
      </div>

      <h1 className="rp-title">我的举报</h1>
      <p className="rp-intro">
        你报过的每一条都在这里，连处理结果一起。审核把片子下架、或者判定不违规，状态都会变；不再靠「这条片还在不在」去猜。
      </p>

      <div className="rp-sum">
        <span>
          <b>{list.length}</b>条记录
        </span>
        <span className={pending ? "rp-sum-wait" : ""}>
          <b>{pending}</b>条排队中
        </span>
        <span>
          <b>{removed}</b>条已下架
        </span>
        <span>
          <b>{ignored}</b>条判定不违规
        </span>
      </div>

      {list.length === 0 ? (
        <div className="card" style={{ padding: 18 }}>
          <p className="muted" style={{ margin: 0, lineHeight: 1.85 }}>
            还没举报过任何东西。看到违规或明显 AI 未标识的内容，在播放页和评论区都有「举报」入口。
          </p>
        </div>
      ) : (
        <>
          <ul className="rplist">
            {list.map((r) => {
              const st = reportStatus(r);
              const href = r.videoId ? `/watch/${r.videoId}` : null;
              return (
                <li key={r.id} className="rprow">
                  <span className="rpthumb">
                    {r.coverAssetId ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={`/api/media/${r.coverAssetId}`} alt="" loading="lazy" />
                    ) : (
                      <span className="rpthumb-none">{TARGET_LABEL[r.targetType] ?? "对象"}</span>
                    )}
                    <i className="rpthumb-tag">{TARGET_LABEL[r.targetType] ?? r.targetType}</i>
                  </span>

                  <div className="rpmain">
                    <div className="rptop">
                      {href ? (
                        <Link href={href} className="rptitle">
                          {r.videoTitle ?? "（作品已不可见）"}
                        </Link>
                      ) : (
                        <span className="rptitle">{r.videoTitle ?? "（对象已删除）"}</span>
                      )}
                      <span className={`rpbadge ${st.tone}`}>{st.label}</span>
                    </div>

                    <div className="rpmeta">
                      {r.authorName ? <span>作者 {r.authorName}</span> : null}
                      <span>原因 · {r.reason}</span>
                      <span>举报于 {timeLabel(r.createdAt)}</span>
                      {r.handled && r.handledAt ? <span>结案 {timeLabel(r.handledAt)}</span> : null}
                    </div>

                    {r.commentExcerpt ? (
                      <p className="rpexcerpt">
                        <i>被举报的互评</i>
                        {r.commentExcerpt}
                      </p>
                    ) : null}

                    {r.detail ? <p className="rpdetail">你补充的说明：{r.detail}</p> : null}

                    <p className={`rpnote ${st.tone}`}>{st.note}</p>
                  </div>
                </li>
              );
            })}
          </ul>
          <p className="rp-foot">
            只列最近 {MINE_REPORT_LIMIT} 条。同一个对象 24 小时内重复举报只记一次，免得队列里堆重复单。
          </p>
        </>
      )}
    </>
  );
}
