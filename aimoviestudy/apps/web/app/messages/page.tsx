import Link from "next/link";
import { and, desc, eq, isNull, sql } from "drizzle-orm";
import { db } from "@repo/db";
import { notifications } from "@repo/db/schema";
import { getCurrentUser } from "@/lib/auth";
import { NotificationFeed, type FeedItem } from "@/components/notification-feed";

export const metadata = { title: "消息 · 取景" };
export const dynamic = "force-dynamic";

type Payload = {
  kind?: "comment" | "reply";
  videoId?: string;
  videoTitle?: string;
  jobId?: string;
  verdict?: "better" | "worse" | "same";
  solved?: string[];
  introduced?: string[];
  problems?: number;
  summary?: string;
  commentId?: string;
  fromUserId?: string;
  fromNickname?: string;
  fromAvatar?: string | null;
  snippet?: string;
  reason?: string;
  note?: string;
};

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

export default async function MessagesPage() {
  const me = await getCurrentUser();

  if (!me) {
    return (
      <>
        <div className="topic-hero">
          <h1>消息</h1>
          <p className="muted" style={{ maxWidth: "32em", marginTop: 0, marginBottom: 16, lineHeight: 1.85 }}>
            片子改完、重新诊断完成、有人认真评了你的片，都会出现在这里。登录后才能看。
          </p>
          <div className="row">
            <Link href="/login" className="btn btn-primary">
              登录 / 注册
            </Link>
          </div>
        </div>
      </>
    );
  }

  const rows = await db
    .select({
      id: notifications.id,
      type: notifications.type,
      payload: notifications.payload,
      readAt: notifications.readAt,
      createdAt: notifications.createdAt,
    })
    .from(notifications)
    .where(eq(notifications.userId, me.id))
    .orderBy(desc(notifications.createdAt))
    .limit(50);

  const unread = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(notifications)
    .where(and(eq(notifications.userId, me.id), isNull(notifications.readAt)));

  const items: FeedItem[] = rows.map((r) => {
    const p = (r.payload ?? {}) as Payload;
    return {
      id: r.id,
      type: r.type,
      read: r.readAt != null,
      time: timeLabel(r.createdAt),
      createdAt: r.createdAt.toISOString(),
      videoId: p.videoId ?? null,
      videoTitle: p.videoTitle ?? "你的片子",
      verdict: p.verdict ?? null,
      solved: p.solved ?? [],
      introduced: p.introduced ?? [],
      problems: p.problems ?? 0,
      summary: p.summary ?? "",
      kind: p.kind ?? null,
      fromUserId: p.fromUserId ?? null,
      fromNickname: p.fromNickname ?? null,
      fromAvatar: p.fromAvatar ?? null,
      snippet: p.snippet ?? "",
      note: p.note ?? "",
      reason: p.reason ?? "",
    };
  });

  const commentCount = items.filter((i) => i.type === "comment").length;
  const followPostCount = items.filter((i) => i.type === "follow_post").length;
  const offlineCount = items.filter((i) => i.type === "video_offline").length;

  return (
    <>
      <div className="crumb">
        <Link href="/">首页</Link>
        <span>/</span>
        <span>消息</span>
      </div>

      <div className="topic-hero">
        <h1>消息</h1>
        <p className="muted" style={{ maxWidth: "34em", marginTop: 0, marginBottom: 16, lineHeight: 1.85 }}>
          有人认真评了你的片、回复了你的互评，你关注的作者交了新片，或者你点的「重新诊断这条片」跑完了，都会汇总到这里。
          源文件丢失、别人点开会黑屏的作品被转为私密时，也会在这里告诉你一声。
        </p>
        <div className="chiprow">
          <span className="chip">
            <b>{items.length}</b> 条
          </span>
          <span className="chip">
            互评 <b>{commentCount}</b>
          </span>
          <span className="chip">
            关注新片 <b>{followPostCount}</b>
          </span>
          {offlineCount > 0 && (
            <span className="chip">
              转私密 <b>{offlineCount}</b>
            </span>
          )}
          <span className="chip">
            未读 <b>{Number(unread[0]?.n ?? 0)}</b>
          </span>
        </div>
      </div>

      <NotificationFeed items={items} />
    </>
  );
}
