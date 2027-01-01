import { notFound } from "next/navigation";
import Link from "next/link";
import { and, desc, eq, gte, inArray, isNull, sql } from "drizzle-orm";
import { db } from "@repo/db";
import { auditLogs, comments, reports, users, videos } from "@repo/db/schema";
import { getCurrentUser } from "@/lib/auth";
import { AdminModerate, type AuditRow, type ReportRow, type VideoRow } from "@/components/admin-moderate";
import { AdminPeople, type PeopleRow } from "@/components/admin-people";
import { AdminDashboard } from "@/components/admin-dashboard";
import { CostBoard } from "@/components/cost-board";
import { AdminStorage } from "@/components/admin-storage";
import { getDashboard } from "@/lib/admin-metrics";
import { getCostBoard } from "@/lib/ai-cost";
import { auditStorage } from "@/lib/storage-audit";
import "../storage-audit.css";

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

export default async function AdminPage() {
  const me = await getCurrentUser();
  if (!me || (me.role !== "admin" && me.role !== "moderator")) notFound();

  const [reportRows, videoRows, auditRows, todayVideos, pendingCount, dashboard, costBoard, storageAudit, peopleRows] =
    await Promise.all([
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
    db.select({ n: sql<number>`count(*)::int` }).from(reports).where(eq(reports.handled, false)),
    getDashboard(),
    getCostBoard(),
    // v84 存储对账：桶里的对象 vs 库里登记的成片/封面，不一屏看不清
    auditStorage(),
    // 用户处置面板：最近 20 个没注销的账号 + 各自的公开作品数
    db
      .select({
        id: users.id,
        nickname: users.nickname,
        role: users.role,
        muteUntil: users.muteUntil,
        bannedAt: users.bannedAt,
        banReason: users.banReason,
        createdAt: users.createdAt,
        publicCount: sql<number>`count(${videos.id})::int`,
      })
      .from(users)
      .leftJoin(videos, and(eq(videos.authorId, users.id), eq(videos.visibility, "public")))
      .where(isNull(users.deletedAt))
      .groupBy(users.id)
      .orderBy(desc(users.createdAt))
      .limit(20),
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

  const peopleList: PeopleRow[] = peopleRows.map((p) => ({
    id: p.id,
    nickname: p.nickname,
    role: p.role,
    muteUntil: p.muteUntil && p.muteUntil.getTime() > Date.now() ? fmt(p.muteUntil) : null,
    bannedAt: p.bannedAt ? fmt(p.bannedAt) : null,
    banReason: p.banReason,
    publicCount: p.publicCount,
    joined: fmt(p.createdAt),
  }));

  const auditList: AuditRow[] = auditRows.map((a) => ({    id: a.id,
    action: a.action,
    targetId: a.targetId ?? "",
    actor: a.actor ?? "--",
    createdAt: fmt(a.createdAt),
  }));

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
        <div className="adm-links">
          <Link href="/admin/topics" className="btn btn-ghost btn-sm">
            专题配置 →
          </Link>
          <Link href="/admin/orders" className="btn btn-ghost btn-sm">
            会员订单审核 →
          </Link>
        </div>
      </div>

      <AdminDashboard data={dashboard} />

      <CostBoard data={costBoard} />
      <AdminStorage audit={storageAudit} />
      <AdminPeople people={peopleList} />
      <AdminModerate reports={reportList} videos={videoList} audits={auditList} />
    </>
  );
}
