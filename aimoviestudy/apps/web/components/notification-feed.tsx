"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";

export interface FeedItem {
  id: string;
  type: string;
  read: boolean;
  time: string;
  createdAt: string;
  videoId: string | null;
  videoTitle: string;
  verdict: "better" | "worse" | "same" | null;
  solved: string[];
  introduced: string[];
  problems: number;
  summary: string;
  kind: "comment" | "reply" | null;
  fromUserId: string | null;
  fromNickname: string | null;
  fromAvatar: string | null;
  snippet: string;
  /** v88：源文件缺失被转私密时，payload 里带的说明与原因 */
  note: string;
  reason: string;
}

const VERDICT: Record<string, { cls: string; label: string }> = {
  better: { cls: "better", label: "比上一版好" },
  worse: { cls: "worse", label: "比上一版退步" },
  same: { cls: "same", label: "和上一版一样" },
};

async function markRead(ids?: string[]) {
  try {
    await fetch("/api/notifications/read", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(ids ? { ids } : {}),
    });
  } catch {
    /* 已读打点失败不影响阅读 */
  }
}

export function NotificationFeed({ items }: { items: FeedItem[] }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const unread = items.filter((i) => !i.read).length;

  if (items.length === 0) {
    return (
      <div className="card" style={{ padding: 28 }}>
        <p style={{ margin: 0, color: "var(--ink2)", lineHeight: 1.9 }}>
          还没有消息。去精选页认真评一条别人的片，或者在自己的播放页点一次「重新诊断这条片」，有动静这里就会有提示。
        </p>
        <div className="row" style={{ marginTop: 18 }}>
          <Link href="/reels" className="btn btn-ghost">
            先去精选
          </Link>
        </div>
      </div>
    );
  }

  const open = (item: FeedItem) => {
    void markRead([item.id]);
    if (item.type === "comment" || item.type === "follow_post") {
      router.push(item.videoId ? `/watch/${item.videoId}#comments` : "/reels");
      return;
    }
    if (item.type === "video_offline") {
      router.push("/me");
      return;
    }
    router.push(item.videoId ? `/watch/${item.videoId}#diagnosis` : "/reels");
  };

  return (
    <>
      <div className="row" style={{ justifyContent: "space-between", marginBottom: 12 }}>
        <div className="muted" style={{ fontSize: 13 }}>
          {unread > 0 ? `${unread} 条未读 · 点开即已读` : "都读完了"}
        </div>
        <button
          type="button"
          className="btn btn-ghost btn-sm"
          disabled={busy || unread === 0}
          onClick={async () => {
            setBusy(true);
            await markRead();
            router.refresh();
            setBusy(false);
          }}
        >
          全部标为已读
        </button>
      </div>

      <div className="msglist">
        {items.map((item) => {
          if (item.type === "comment") {
            const isReply = item.kind === "reply";
            return (
              <div key={item.id} className={`msgrow${item.read ? "" : " unread"}`}>
                <div className="msgdot" aria-hidden />
                <div className="msgbody">
                  <div className="msgtop">
                    <span className="msgkind">{isReply ? "有人回复你" : "收到新互评"}</span>
                    <span className="msgtarball">{item.time}</span>
                  </div>
                  <button type="button" className="msgtitle" onClick={() => open(item)}>
                    <strong>{item.fromNickname ?? "一位同学"}</strong>
                    {isReply ? " 回复了你在" : " 评了你的"}
                    《{item.videoTitle}》
                    {isReply ? "下的互评" : ""}
                  </button>
                  {item.snippet ? (
                    <p
                      style={{
                        margin: "6px 0 0",
                        padding: "8px 10px",
                        borderLeft: "2px solid var(--border)",
                        color: "var(--ink2)",
                        fontSize: 13,
                        lineHeight: 1.75,
                      }}
                    >
                      {item.snippet}
                    </p>
                  ) : null}
                  <div className="row" style={{ marginTop: 10, gap: 8 }}>
                    <button type="button" className="btn btn-primary btn-sm" onClick={() => open(item)}>
                      去看并回一句
                    </button>
                    {item.fromUserId ? (
                      <Link href={`/u/${item.fromUserId}`} className="btn btn-ghost btn-sm">
                        看 TA 的主页
                      </Link>
                    ) : null}
                  </div>
                </div>
              </div>
            );
          }
          if (item.type === "follow_post") {
            return (
              <div key={item.id} className={`msgrow${item.read ? "" : " unread"}`}>
                <div className="msgdot" aria-hidden />
                <div className="msgbody">
                  <div className="msgtop">
                    <span className="msgkind">关注的作者有新片</span>
                    <span className="msgtarball">{item.time}</span>
                  </div>
                  <button type="button" className="msgtitle" onClick={() => open(item)}>
                    <strong>{item.fromNickname ?? "你关注的作者"}</strong>
                    {" 交了《"}
                    {item.videoTitle}
                    {"》"}
                  </button>
                  <div className="row" style={{ marginTop: 10, gap: 8 }}>
                    <button type="button" className="btn btn-primary btn-sm" onClick={() => open(item)}>
                      去看这条片
                    </button>
                    {item.fromUserId ? (
                      <Link href={`/u/${item.fromUserId}`} className="btn btn-ghost btn-sm">
                        看 TA 的主页
                      </Link>
                    ) : null}
                    <Link href="/following" className="btn btn-ghost btn-sm">
                      关注的作者
                    </Link>
                  </div>
                </div>
              </div>
            );
          }
          if (item.type === "video_offline") {
            return (
              <div key={item.id} className={`msgrow${item.read ? "" : " unread"}`}>
                <div className="msgdot" aria-hidden />
                <div className="msgbody">
                  <div className="msgtop">
                    <span className="msgkind">作品已转为私密</span>
                    <span className="msgtarball">{item.time}</span>
                  </div>
                  <button type="button" className="msgtitle" onClick={() => open(item)}>
                    《{item.videoTitle}》的源文件找不到了，先帮你转成私密
                  </button>
                  <p
                    style={{
                      margin: "6px 0 0",
                      padding: "8px 10px",
                      borderLeft: "2px solid var(--border)",
                      color: "var(--ink2)",
                      fontSize: 13,
                      lineHeight: 1.75,
                    }}
                  >
                    {item.note || `${item.reason || "源文件缺失"}，这条片别人暂时打不开了。`}
                  </p>
                  <div className="msgmeta">
                    <span className="dtag t-worse">别人点开会是黑屏，所以先摘下来</span>
                  </div>
                  <div className="row" style={{ marginTop: 10, gap: 8 }}>
                    <Link href="/me" className="btn btn-primary btn-sm">
                      去我的作品重新上传
                    </Link>
                    <Link href="/upload/post" className="btn btn-ghost btn-sm">
                      去创作台
                    </Link>
                  </div>
                </div>
              </div>
            );
          }
          const v = item.verdict ? VERDICT[item.verdict] : null;
          return (
            <div key={item.id} className={`msgrow${item.read ? "" : " unread"}`}>
              <div className="msgdot" aria-hidden />
              <div className="msgbody">
                <div className="msgtop">
                  <span className="msgkind">诊断完成</span>
                  {v ? <span className={`diffbadge ${v.cls}`}>{v.label}</span> : null}
                  <span className="msgtarball">{item.time}</span>
                </div>
                <button type="button" className="msgtitle" onClick={() => open(item)}>
                  《{item.videoTitle}》诊断跑完了 —— {item.summary}
                </button>
                <div className="msgmeta">
                  {item.solved.length > 0 ? <span className="dtag t-better">解决 {item.solved.length} 条</span> : null}
                  {item.introduced.length > 0 ? (
                    <span className="dtag t-worse">新出现 {item.introduced.length} 条</span>
                  ) : null}
                  <span className="dtag">还剩 {item.problems} 条问题</span>
                </div>
                <div className="row" style={{ marginTop: 10, gap: 8 }}>
                  <button type="button" className="btn btn-primary btn-sm" onClick={() => open(item)}>
                    看对比与下一步
                  </button>
                  {item.videoId ? (
                    <Link href={`/watch/${item.videoId}`} className="btn btn-ghost btn-sm">
                      回到播放页
                    </Link>
                  ) : null}
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </>
  );
}
