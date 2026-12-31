import { notFound } from "next/navigation";
import Link from "next/link";
import { and, desc, eq, gte, inArray, sql } from "drizzle-orm";
import { db } from "@repo/db";
import { auditLogs, comments, events, reports, users, videos } from "@repo/db/schema";
import { getCurrentUser } from "@/lib/auth";
import { AdminModerate, type AuditRow, type ReportRow, type VideoRow } from "@/components/admin-moderate";

export const metadata = { title: "审核与数据 · 取景" };
export const dynamic = "force-dynamic";

const REASON_LABEL: Record<string, string> = {
  违法违规: "违法违规",
  色情低俗: "色情低俗",
  血腥暴力: "血腥暴力",
  侵权盗用: "侵权盗用",
  "AI 内容未标识": "AI 未标识",
  广告引流: "广告引流",
  其他: "其他",
};

function fmt(ts: Date | null | undefined): string {
  if (!ts) return "--";
  const d = new Date(ts);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** 最近 7 天的埋点：曝光 → 点击 → 打开 → 播了多久，用来盯 M3 那条验收线 */
async function getFunnel() {
  const since = new Date(Date.now() - 7 * 24 * 3600 * 1000);
  const rows = await db
    .select({ name: events.name, n: sql<number>`count(*)::int` })
    .from(events)
    .where(gte(events.createdAt, since))
    .groupBy(events.name);
  const map = new Map(rows.map((r) => [r.name, r.n]));

  const prog = await db
    .select({
      n: sql<number>`count(*)::int`,
      avgRatio: sql<number>`coalesce(avg(nullif(${events.meta} ->> 'ratio', '')::numeric), 0)::float`,
      done: sql<number>`count(*) filter (where nullif(${events.meta} ->> 'ratio', '')::numeric >= 0.9)::int`,
      avgMs: sql<number>`coalesce(avg(nullif(${events.meta} ->> 'ms', '')::numeric), 0)::int`,
    })
    .from(events)
    .where(and(eq(events.name, "watch_progress"), gte(events.createdAt, since)));

  const p = prog[0];
  return {
    impression: map.get("reels_impression") ?? 0,
    click: map.get("reels_click") ?? 0,
    followingView: map.get("following_view") ?? 0,
    watchOpen: map.get("watch_open") ?? 0,
    progressCount: p?.n ?? 0,
    avgRatio: p?.avgRatio ?? 0,
    avgMs: p?.avgMs ?? 0,
    done: p?.done ?? 0,
  };
}

export default async function AdminPage() {
  const me = await getCurrentUser();
  if (!me || (me.role !== "admin" && me.role !== "moderator")) notFound();

  const since = new Date(Date.now() - 7 * 24 * 3600 * 1000);

  const [reportRows, videoRows, auditRows, todayVideos, funnel, pendingCount] = await Promise.all([
    db
      .select({
        id: reports.id,
        targetType: reports.targetType,
        targetId: reports.targetId,
        reason: reports.reason,
        detail: reports.detail,
        createdAt: reports.createdAt,
        reporter: users.nickname,
      })
      .from(reports)
      .leftJoin(users, eq(users.id, reports.reporterId))
      .where(eq(reports.handled, false))
      .orderBy(desc(reports.createdAt))
      .limit(40),
    db
      .select({
        id: videos.id,
        title: videos.title,
        status: videos.status,
        visibility: videos.visibility,
        createdAt: videos.createdAt,
        author: users.nickname,
      })
      .from(videos)
      .leftJoin(users, eq(users.id, videos.authorId))
      .orderBy(desc(videos.createdAt))
      .limit(16),
    db
      .select({
        id: auditLogs.id,
        action: auditLogs.action,
        targetId: auditLogs.targetId,
        createdAt: auditLogs.createdAt,
        actor: users.nickname,
      })
      .from(auditLogs)
      .leftJoin(users, eq(users.id, auditLogs.actorId))
      .orderBy(desc(auditLogs.createdAt))
      .limit(10),
    db
      .select({ n: sql<number>`count(*)::int` })
      .from(videos)
      .where(and(gte(videos.createdAt, new Date(new Date().setHours(0, 0, 0, 0))), eq(videos.status, "published"))),
    getFunnel(),
    db.select({ n: sql<number>`count(*)::int` }).from(reports).where(eq(reports.handled, false)),
  ]);

  // 举报目标的标题/内容：视频取标题，评论取正文
  const videoIds = reportRows.filter((r) => r.targetType === "video").map((r) => r.targetId);
  const commentIds = reportRows.filter((r) => r.targetType === "comment").map((r) => r.targetId);
  const [hitVideos, hitComments] = await Promise.all([
    videoIds.length
      ? db
          .select({ id: videos.id, title: videos.title, visibility: videos.visibility })
          .from(videos)
          .where(inArray(videos.id, videoIds))
      : Promise.resolve([]),
    commentIds.length
      ? db
          .select({ id: comments.id, content: comments.content, videoId: comments.videoId, status: comments.status })
          .from(comments)
          .where(inArray(comments.id, commentIds))
      : Promise.resolve([]),
  ]);
  const videoMap = new Map(hitVideos.map((v) => [v.id, v]));
  const commentMap = new Map(hitComments.map((c) => [c.id, c]));

  const reportList: ReportRow[] = reportRows.map((r) => {
    const v = videoMap.get(r.targetId);
    const c = commentMap.get(r.targetId);
    return {
      id: r.id,
      targetType: r.targetType,
      targetId: r.targetId,
      reason: REASON_LABEL[r.reason] ?? r.reason,
      detail: r.detail,
      reporter: r.reporter ?? "已注销用户",
      createdAt: fmt(r.createdAt),
      targetLabel:
        r.targetType === "video"
          ? v?.title ?? "（作品已删除）"
          : c?.content ?? "（评论已删除）",
      targetNote:
        r.targetType === "video"
          ? v
            ? v.visibility === "private"
              ? "已下架"
              : "在架"
            : "--"
          : c
            ? c.status === "pass"
              ? "在架"
              : "已隐藏"
            : "--",
    };
  });

  const videoList: VideoRow[] = videoRows.map((v) => ({
    id: v.id,
    title: v.title,
    author: v.author ?? "已注销用户",
    status: v.status,
    visibility: v.visibility,
    createdAt: fmt(v.createdAt),
  }));

  const auditList: AuditRow[] = auditRows.map((a) => ({
    id: a.id,
    action: a.action,
    targetId: a.targetId ?? "",
    actor: a.actor ?? "--",
    createdAt: fmt(a.createdAt),
  }));

  const ctr = funnel.impression ? Math.round((funnel.click / funnel.impression) * 1000) / 10 : null;
  const completion = funnel.watchOpen
    ? Math.round((funnel.done / funnel.watchOpen) * 1000) / 10
    : null;

  return (
    <>
      <div className="crumb">
        <Link href="/">首页</Link>
        <span>/</span>
        <span>审核与数据</span>
      </div>

      <div className="adm-head">
        <h1>审核与数据</h1>
        <p className="adm-lead">
          先看几个数，再看举报队列。下架是「转 private」，内容不删、可恢复，每一步都写进 audit_logs。
        </p>
      </div>

      <div className="adm-kpi">
        <div className="adm-cell">
          <b>{pendingCount[0]?.n ?? 0}</b>
          <span>待处理举报</span>
        </div>
        <div className="adm-cell">
          <b>{todayVideos[0]?.n ?? 0}</b>
          <span>今日交片</span>
        </div>
        <div className="adm-cell">
          <b>{funnel.impression}</b>
          <span>7 日精选曝光</span>
        </div>
        <div className="adm-cell">
          <b>{funnel.click}</b>
          <span>7 日精选点击</span>
        </div>
        <div className="adm-cell">
          <b>{ctr === null ? "--" : `${ctr}%`}</b>
          <span>曝光→点击</span>
        </div>
        <div className="adm-cell">
          <b>{completion === null ? "--" : `${completion}%`}</b>
          <span>完播率（≥90%）</span>
        </div>
        <div className="adm-cell">
          <b>{funnel.progressCount ? `${Math.round(funnel.avgRatio * 100)}%` : "--"}</b>
          <span>平均看完占比</span>
        </div>
      </div>
      <p className="adm-note">
        完播率 = 播到 90% 以上的次数 ÷ 播放页打开次数（{funnel.done} / {funnel.watchOpen}）。播放页只记真的播过的时长，
        拖进度条和点了就走都不计入；7 日窗口从 {fmt(since)} 起，平均单次播了{" "}
        {funnel.progressCount ? (funnel.avgMs / 1000).toFixed(1) + "s" : "--"}。
      </p>

      <AdminModerate reports={reportList} videos={videoList} audits={auditList} />
    </>
  );
}
