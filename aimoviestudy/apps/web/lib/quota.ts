import { and, eq, gte, sql } from "drizzle-orm";
import { db } from "@repo/db";
import { videoAssets } from "@repo/db/schema";

/**
 * 上传风控（服务端前置校验）。
 *
 * 为什么不卖条数：本站不卖算力，成本是存储与带宽，所以要卡的闸门是「体积和搬运」，
 * 不是「你这个月能练几支」。数字取需求文档 10 章的初始值：单条 60 秒、单日 5 条、单月 10 分钟。
 * 这几条只是默认值，先按它上线盯账单，比一上来就限到没人用更划算。
 */
export const UPLOAD_QUOTA = {
  /** 单个素材最长秒数 */
  maxAssetSec: 60,
  /** 单日最多交几条素材（防搬运党一次性刷库） */
  perDay: 5,
  /** 单月素材总时长上限（秒） */
  perMonthSec: 10 * 60,
} as const;

export type QuotaSnapshot = {
  todayCount: number;
  monthSec: number;
};

function startOfToday(): Date {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  return d;
}

function startOfMonth(): Date {
  const d = new Date();
  return new Date(d.getFullYear(), d.getMonth(), 1, 0, 0, 0, 0);
}

/** 当前用户今天交了几条、这个月一共多少秒 */
export async function quotaSnapshot(userId: string): Promise<QuotaSnapshot> {
  const [row] = await db
    .select({
      todayCount: sql<number>`count(*) filter (where ${videoAssets.createdAt} >= ${startOfToday().toISOString()})`.mapWith(Number),
      monthSec: sql<number>`coalesce(sum(${videoAssets.durationSec}) filter (where ${videoAssets.createdAt} >= ${startOfMonth().toISOString()}), 0)`.mapWith(Number),
    })
    .from(videoAssets)
    .where(and(eq(videoAssets.ownerId, userId), eq(videoAssets.kind, "upload")));
  return { todayCount: row?.todayCount ?? 0, monthSec: row?.monthSec ?? 0 };
}

/**
 * 上传前先问一句「还能不能传」。
 * 返回 null 表示放行；返回字符串就是给用户看的原因。
 */
export function precheckQuota(q: QuotaSnapshot): string | null {
  if (q.todayCount >= UPLOAD_QUOTA.perDay) {
    return `今天已经传了 ${q.todayCount} 条，到这里先停一停 —— 把手上这条剪完、交掉，明天再传。`;
  }
  if (q.monthSec >= UPLOAD_QUOTA.perMonthSec) {
    const m = Math.floor(q.monthSec / 60);
    return `这个月素材已经攒了 ${m} 分钟（上限 ${UPLOAD_QUOTA.perMonthSec / 60} 分钟）。先把手上的素材用掉，下个月再传。`;
  }
  return null;
}

/** 单条时长超限时说清「这条多长、上限多少」 */
export function durationReason(sec: number): string | null {
  if (sec > UPLOAD_QUOTA.maxAssetSec + 0.5) {
    return `这条 ${Math.round(sec)} 秒，单条上限 ${UPLOAD_QUOTA.maxAssetSec} 秒 —— 长素材先切出你要用的那几段再传。`;
  }
  return null;
}

/** 上传后额度是否被这一条吃掉 */
export function monthReason(q: QuotaSnapshot, addSec: number): string | null {
  if (q.monthSec + addSec > UPLOAD_QUOTA.perMonthSec) {
    const left = Math.max(0, UPLOAD_QUOTA.perMonthSec - q.monthSec);
    return `这个月只剩 ${Math.floor(left / 60)} 分 ${Math.round(left % 60)} 秒额度，这条 ${Math.round(addSec)} 秒放不下。`;
  }
  return null;
}
