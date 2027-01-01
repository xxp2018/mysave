import Link from "next/link";
import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth";
import { MY_WATCH_LIMIT, fetchMyWatches } from "@/lib/watches";
import { WatchRemove } from "@/components/watch-remove";

export const metadata = { title: "看过什么 · 取景" };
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

const KIND_LABEL: Record<string, string> = { video: "成片", gallery: "图集", text: "文字" };

/**
 * v78 观看历史：看过哪条片，按最近一次看的时间倒序。
 * 只收「点进作品页」这种明确动作（刷片流里滑过一屏不算），所以这里列出来的都是真看过的。
 */
export default async function MyWatchesPage() {
  const me = await getCurrentUser();
  if (!me) redirect("/login");

  const list = await fetchMyWatches(me.id);
  const replay = list.filter((w) => w.watchCount > 1).length;
  const gone = list.filter((w) => !w.playable).length;

  return (
    <>
      <div className="crumb">
        <Link href="/me">我的</Link>
        <span>/</span>
        <span>看过的</span>
      </div>

      <h1 className="rp-title">看过的</h1>
      <p className="rp-intro">
        你点进作品页看过的片子都在这，最近看的在最上面。刷片流里一滑而过的不算 —— 那不算「看过」。同一条反复点开会累加次数，但只占一行。
      </p>

      <div className="rp-sum">
        <span>
          <b>{list.length}</b>条片子
        </span>
        <span>
          <b>{replay}</b>条看过不止一次
        </span>
        <span className={gone ? "rp-sum-wait" : ""}>
          <b>{gone}</b>条现在打不开
        </span>
      </div>

      {list.length === 0 ? (
        <div className="card" style={{ padding: 18 }}>
          <p className="muted" style={{ margin: 0, lineHeight: 1.85 }}>
            还没看过任何片子。从首页「创作精选」或刷片流点进任意一条，这里就会开始记。
          </p>
          <div className="row" style={{ marginTop: 12 }}>
            <Link href="/reels" className="btn btn-primary btn-sm">
              去创作精选
            </Link>
            <Link href="/feed" className="btn btn-ghost btn-sm">
              进刷片流
            </Link>
          </div>
        </div>
      ) : (
        <>
          <div className="wl-head">
            <span className="wl-head-sub">一共 {list.length} 条 · 只列最近 {MY_WATCH_LIMIT} 条</span>
            <WatchRemove all />
          </div>
          <ul className="rplist" data-watch-list>
            {list.map((w) => (
              <li key={w.videoId} className="rprow" data-watch={w.videoId} data-count={w.watchCount}>
                {w.playable ? (
                  <Link href={`/watch/${w.videoId}`} className="rpthumb">
                    {w.coverAssetId ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={`/api/media/${w.coverAssetId}`} alt="" loading="lazy" />
                    ) : (
                      <span className="rpthumb-none">{KIND_LABEL[w.kind] ?? "作品"}</span>
                    )}
                    {/* 只有真视频才有秒数；图文作品不摆一个「--:--」骗人 */}
                    {w.durationSec ? <i className="rpthumb-tag">{fmtDuration(w.durationSec)}</i> : null}
                  </Link>
                ) : (
                  <span className="rpthumb">
                    {w.coverAssetId ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={`/api/media/${w.coverAssetId}`} alt="" loading="lazy" />
                    ) : (
                      <span className="rpthumb-none">{KIND_LABEL[w.kind] ?? "作品"}</span>
                    )}
                    <i className="rpthumb-tag">{w.stateNote}</i>
                  </span>
                )}

                <div className="rpmain">
                  <div className="rptop">
                    {w.playable ? (
                      <Link href={`/watch/${w.videoId}`} className="rptitle">
                        {w.title}
                      </Link>
                    ) : (
                      <span className="rptitle dim">{w.title}</span>
                    )}
                    {w.watchCount > 1 ? <span className="wl-count">看过 {w.watchCount} 次</span> : null}
                  </div>
                  <div className="rpmeta">
                    {w.authorName ? <span>作者 {w.authorName}</span> : null}
                    <span>{KIND_LABEL[w.kind] ?? w.kind}</span>
                    <span>最近一次 {timeLabel(w.watchedAt)}</span>
                    {w.stateNote ? <span className="wl-gone">{w.stateNote}，点不开了</span> : null}
                  </div>
                  <div className="wl-row">
                    {w.playable ? (
                      <Link href={`/watch/${w.videoId}`} className="wl-btn">
                        再看一遍 →
                      </Link>
                    ) : (
                      <span className="wl-btn off">已不可看</span>
                    )}
                    <WatchRemove videoId={w.videoId} />
                  </div>
                </div>
              </li>
            ))}
          </ul>
          <p className="rp-foot">
            历史只你自己看得见，也不进别人的主页。移出只是从这份清单里拿掉，不影响作品的播放数。
          </p>
        </>
      )}
    </>
  );
}
