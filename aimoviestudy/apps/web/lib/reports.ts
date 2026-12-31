import { desc, eq, inArray } from "drizzle-orm";
import { db } from "@repo/db";
import { comments, reports, users, videos } from "@repo/db/schema";

/** 举报原因白名单：与 /api/reports 提交侧同一份，改一处两边都变 */
export const REPORT_REASONS = [
  "违法违规",
  "色情低俗",
  "血腥暴力",
  "侵权盗用",
  "AI 内容未标识",
  "广告引流",
  "其他",
] as const;

export type ReportTargetType = "video" | "comment";

/** 一条「我提交过的举报」，带上被举报对象现在长什么样，便于判断处理结果 */
export interface MyReport {
  id: string;
  targetType: ReportTargetType;
  targetId: string;
  reason: string;
  detail: string | null;
  handled: boolean;
  resolution: string | null;
  handledAt: Date | null;
  createdAt: Date;
  /** 被举报作品标题；互评举报时是互评所在作品的标题 */
  videoTitle: string | null;
  /** 被举报作品 ID，可点进详情（下架后点进去是 404 / 仅作者可见，这是有意的） */
  videoId: string | null;
  coverAssetId: string | null;
  /** 被举报作品的作者昵称 */
  authorName: string | null;
  /** 被举报互评的原文摘要（只有 targetType=comment 才有） */
  commentExcerpt: string | null;
  /** 被举报对象当前状态：published / private(已下架) / missing / rejected(评论已删) */
  targetState: "published" | "private" | "missing" | "rejected" | "pass" | "pending";
}

export const MINE_REPORT_LIMIT = 50;

/** 一条举报的处理进度：文案 + 语气（ok=已处置，wait=等处理，dim=不用管） */
export function reportStatus(r: MyReport): { label: string; tone: "ok" | "wait" | "dim"; note: string } {
  if (!r.handled) {
    return { label: "排队处理中", tone: "wait", note: "进人工队列了，结案后这里会变成结论" };
  }
  if (r.resolution === "removed") {
    return { label: "已下架", tone: "ok", note: "审核判定违规，对象已下架" };
  }
  if (r.resolution === "ignored") {
    return { label: "判定不违规", tone: "dim", note: "审核看过，没有达到下架标准" };
  }
  if (r.resolution === "restored") {
    return { label: "已恢复", tone: "ok", note: "复核后恢复了展示" };
  }
  return { label: "已结案", tone: "dim", note: r.resolution ?? "处理完成" };
}

function excerpt(s: string, n = 60): string {
  const t = s.replace(/\s+/g, " ").trim();
  return t.length > n ? `${t.slice(0, n)}…` : t;
}

/**
 * 我的举报列表：最近 50 条，带被举报对象快照。
 * 用几次小查询拼，不写 join——target_id 是多态的（作品 / 互评），join 反而绕。
 */
export async function fetchMyReports(userId: string): Promise<MyReport[]> {
  const rows = await db
    .select({
      id: reports.id,
      targetType: reports.targetType,
      targetId: reports.targetId,
      reason: reports.reason,
      detail: reports.detail,
      handled: reports.handled,
      resolution: reports.resolution,
      handledAt: reports.handledAt,
      createdAt: reports.createdAt,
    })
    .from(reports)
    .where(eq(reports.reporterId, userId))
    .orderBy(desc(reports.createdAt))
    .limit(MINE_REPORT_LIMIT);

  if (rows.length === 0) return [];

  const videoTargets = rows.filter((r) => r.targetType === "video").map((r) => r.targetId);
  const commentTargets = rows.filter((r) => r.targetType === "comment").map((r) => r.targetId);

  const [videoRows, commentRows] = await Promise.all([
    videoTargets.length
      ? db
          .select({
            id: videos.id,
            title: videos.title,
            coverAssetId: videos.coverAssetId,
            visibility: videos.visibility,
            status: videos.status,
            author: users.nickname,
          })
          .from(videos)
          .leftJoin(users, eq(users.id, videos.authorId))
          .where(inArray(videos.id, videoTargets))
      : Promise.resolve([] as { id: string; title: string; coverAssetId: string | null; visibility: string; status: string; author: string | null }[]),
    commentTargets.length
      ? db
          .select({ id: comments.id, content: comments.content, status: comments.status, videoId: comments.videoId })
          .from(comments)
          .where(inArray(comments.id, commentTargets))
      : Promise.resolve([] as { id: string; content: string; status: string; videoId: string }[]),
  ]);

  const videoMap = new Map(videoRows.map((v) => [v.id, v]));
  const commentMap = new Map(commentRows.map((c) => [c.id, c]));

  // 互评举报要显示「哪条片下面的评论」，补一次作品查询
  const commentVideoIds = [...new Set(commentRows.map((c) => c.videoId))];
  const commentVideoRows = commentVideoIds.length
    ? await db
        .select({ id: videos.id, title: videos.title, coverAssetId: videos.coverAssetId, author: users.nickname })
        .from(videos)
        .leftJoin(users, eq(users.id, videos.authorId))
        .where(inArray(videos.id, commentVideoIds))
    : [];
  const commentVideoMap = new Map(commentVideoRows.map((v) => [v.id, v]));

  return rows.map((r) => {
    if (r.targetType === "comment") {
      const c = commentMap.get(r.targetId);
      const v = c ? commentVideoMap.get(c.videoId) : undefined;
      return {
        ...r,
        targetType: "comment" as const,
        videoTitle: v?.title ?? null,
        videoId: c?.videoId ?? null,
        coverAssetId: v?.coverAssetId ?? null,
        authorName: v?.author ?? null,
        commentExcerpt: c ? excerpt(c.content) : null,
        targetState: c ? (c.status === "reject" ? ("rejected" as const) : ("pass" as const)) : ("missing" as const),
      };
    }

    const v = videoMap.get(r.targetId);
    return {
      ...r,
      targetType: "video" as const,
      videoTitle: v?.title ?? null,
      videoId: v?.id ?? null,
      coverAssetId: v?.coverAssetId ?? null,
      authorName: v?.author ?? null,
      commentExcerpt: null,
      targetState: v ? (v.visibility === "private" || v.status === "removed" ? ("private" as const) : ("published" as const)) : ("missing" as const),
    };
  });
}
