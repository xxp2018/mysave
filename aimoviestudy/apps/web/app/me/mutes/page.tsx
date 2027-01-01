import Link from "next/link";
import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth";
import { fetchMyMutes, MY_MUTE_LIMIT } from "@/lib/mutes";
import { MuteRestore } from "@/components/mute-restore";

export const metadata = { title: "不感兴趣的 · 取景" };
export const dynamic = "force-dynamic";

const KIND_LABEL: Record<string, string> = { video: "成片", gallery: "图集", text: "文字" };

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
 * v79 「不感兴趣的」：刷片流里划掉的那些。
 * 这里存在的作用是「别让它变成单向操作」——划错了能找回来，划多了能看见自己划了多少。
 */
export default async function MyMutesPage() {
  const me = await getCurrentUser();
  if (!me) redirect("/login");

  const list = await fetchMyMutes(me.id);

  return (
    <>
      <div className="crumb">
        <Link href="/me">我的</Link>
        <span>/</span>
        <span>不感兴趣的</span>
      </div>

      <h1 className="rp-title">不感兴趣的</h1>
      <p className="rp-intro">
        刷片流里标了「不感兴趣」的片子都在这，刷片流和推荐里不再出现它们。不改任何计数、也不通知作者 —— 这只是你的观感。划错了就在这儿恢复，恢复后照常会推。
      </p>

      <div className="rp-sum">
        <span>
          <b>{list.length}</b>条划掉了
        </span>
        <span>最多留最近 {MY_MUTE_LIMIT} 条</span>
      </div>

      {list.length === 0 ? (
        <div className="card" style={{ padding: 18 }}>
          <p className="muted" style={{ margin: 0, lineHeight: 1.85 }}>
            还没划过任何片子。刷片流右下角有一枚「不感兴趣」，点了它就从这个列表开始记账，也不再出现在你的流里。
          </p>
          <div className="row" style={{ marginTop: 12 }}>
            <Link href="/feed" className="btn btn-primary btn-sm">
              进刷片流
            </Link>
          </div>
        </div>
      ) : (
        <>
          <div className="wl-head">
            <span className="wl-head-sub">这些不再推给你 · 恢复后照常出现</span>
            <MuteRestore all />
          </div>
          <ul className="rplist" data-mute-list>
            {list.map((m) => (
              <li key={m.videoId} className="rprow" data-mute={m.videoId}>
                <Link href={`/watch/${m.videoId}`} className="rpthumb">
                  {m.coverAssetId ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={`/api/media/${m.coverAssetId}`} alt="" loading="lazy" />
                  ) : (
                    <span className="rpthumb-none">{KIND_LABEL[m.kind] ?? "作品"}</span>
                  )}
                  <i className="rpthumb-tag">{KIND_LABEL[m.kind] ?? "作品"}</i>
                </Link>
                <div className="rpmain">
                  <div className="rptop">
                    <Link href={`/watch/${m.videoId}`} className="rptitle">
                      {m.title}
                    </Link>
                  </div>
                  <div className="rpmeta">
                    {m.authorName ? <span>作者 {m.authorName}</span> : null}
                    <span>划于 {timeLabel(m.createdAt)}</span>
                  </div>
                  <div className="wl-row">
                    <MuteRestore videoId={m.videoId} />
                  </div>
                </div>
              </li>
            ))}
          </ul>
          <p className="rp-foot">划掉的片子仍在它自己的详情页能打开，只是不再出现在你的刷片流与推荐里。</p>
        </>
      )}
    </>
  );
}
