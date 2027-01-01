import { and, desc, eq, gte } from "drizzle-orm";
import { db } from "@repo/db";
import { diagnoses, videos } from "@repo/db/schema";
import type { DeepDiagnosisResult } from "@repo/shared";

/**
 * 深度诊断历史（v81）。
 *
 * 每次深诊断都在 `diagnoses` 里留一行（v80 的额度就是按行数算的），
 * 但作品页只渲染最新一份 —— 之前跑过的那几版在库里躺着，用户看不到。
 * 这里把它们按「一条片一组、组内按版本倒序」摆出来，报告页再给 `?d=<id>` 直达某一版。
 *
 * 不做新表：版本号是算出来的（同一 video 的深诊行按时间升序数第几行），
 * 排序口径和 report 页一致（created_at desc），不额外开字段。
 */
export interface DeepAttempt {
  diagId: string;
  /** 第几版：1 = 这条片最早那份 */
  version: number;
  /** 这条片一共跑了几版 */
  total: number;
  createdAt: Date;
  /** 这一版判了几镜 */
  shots: number;
  /** 其中建议改的镜数 */
  fixes: number;
  headline: string;
  /** 与上一版的对比结论；这一版没有可比对象就是 null */
  pairSummary: string | null;
  planLen: number;
}

export interface DeepGroup {
  videoId: string;
  title: string;
  kind: string;
  coverAssetId: string | null;
  durationSec: number | null;
  /** 这条片现在还能不能打开：被下架 / 转私密后报告仍可读，但入口标出来 */
  playable: boolean;
  stateNote: string | null;
  /** 最近一版的生成时间，用来给组排序 */
  latestAt: Date;
  /** 组内版本，新版在前 */
  attempts: DeepAttempt[];
}

export interface DeepHistory {
  groups: DeepGroup[];
  /** 一共几份报告（行数，不是片数） */
  reports: number;
  /** 覆盖几条片 */
  videos: number;
  /** 其中改过不止一版的片数 */
  revised: number;
  /** 本月已经跑了几次（额度口径与接口一致：深诊行数） */
  usedThisMonth: number;
}

export const MY_DIAG_LIMIT = 60;

function monthStart(): Date {
  const now = new Date();
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
}

const KIND_LABEL: Record<string, string> = { video: "成片", gallery: "图集", text: "文字" };

/** 我的深度诊断：按片分组，组内版本倒序；只认 depth=deep 且 status=done 的行 */
export async function fetchMyDeepDiagnoses(userId: string, limit = MY_DIAG_LIMIT): Promise<DeepHistory> {
  const cap = Math.min(Math.max(limit, 1), MY_DIAG_LIMIT);

  const rows = await db
    .select({
      diagId: diagnoses.id,
      createdAt: diagnoses.createdAt,
      score: diagnoses.score,
      videoId: diagnoses.videoId,
      title: videos.title,
      kind: videos.kind,
      coverAssetId: videos.coverAssetId,
      durationSec: videos.durationSec,
      status: videos.status,
      visibility: videos.visibility,
    })
    .from(diagnoses)
    // 作品被硬删时诊断行也跟着走（外键 cascade），inner join 不会漏掉"有报告但作品没了"的错觉
    .innerJoin(videos, eq(videos.id, diagnoses.videoId))
    .where(and(eq(diagnoses.userId, userId), eq(diagnoses.depth, "deep"), eq(diagnoses.status, "done")))
    .orderBy(desc(diagnoses.createdAt))
    .limit(cap);

  // 本月用量单独数一遍：列表只取最近 cap 条，跨月时用它算额度才准
  const monthRows = await db
    .select({ id: diagnoses.id })
    .from(diagnoses)
    .where(and(eq(diagnoses.userId, userId), eq(diagnoses.depth, "deep"), gte(diagnoses.createdAt, monthStart())));

  const order: string[] = [];
  const byVideo = new Map<string, DeepGroup>();

  for (const r of rows) {
    const vid = r.videoId;
    if (!vid) continue;
    const deep = (r.score as unknown as DeepDiagnosisResult | null) ?? null;
    const notes = deep?.shotNotes ?? [];
    const gone = r.status !== "published" || r.visibility === "private";

    let g = byVideo.get(vid);
    if (!g) {
      g = {
        videoId: vid,
        title: r.title ?? "（无标题）",
        kind: KIND_LABEL[r.kind ?? ""] ?? r.kind ?? "作品",
        coverAssetId: r.coverAssetId ?? null,
        durationSec: r.durationSec ?? null,
        playable: !gone,
        stateNote: gone ? (r.status === "removed" ? "已下架" : r.visibility === "private" ? "转私密了" : "暂不可看") : null,
        latestAt: r.createdAt,
        attempts: [],
      };
      byVideo.set(vid, g);
      order.push(vid);
    }
    g.attempts.push({
      diagId: r.diagId,
      version: 0, // 下面按总数补
      total: 0,
      createdAt: r.createdAt,
      shots: notes.length,
      fixes: notes.filter((n) => n.level === "fix").length,
      headline: deep?.headline ?? "这一版结果没存全（老数据），点开报告看能读到的那部分",
      pairSummary: deep?.pairAgainst ? (deep?.pairSummary ?? null) : null,
      planLen: deep?.plan200Len ?? 0,
    });
  }

  const groups = order.map((id) => {
    const g = byVideo.get(id)!;
    const total = g.attempts.length;
    // 组内是「新版在前」，所以第 i 条的版本号 = total - i（i=0 是最新一版）
    g.attempts = g.attempts.map((a, i) => ({ ...a, version: total - i, total }));
    return g;
  });

  return {
    groups,
    reports: rows.length,
    videos: groups.length,
    revised: groups.filter((g) => g.attempts.length > 1).length,
    usedThisMonth: monthRows.length,
  };
}
