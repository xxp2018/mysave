/**
 * 权益判定层（付费墙的唯一开关）
 *
 * 约定（对应 M1–M4 里程碑）：
 * 1. 业务代码一律调用 can(user, feature) / limitOf(user, feature)，不直接判断 user.tier；
 * 2. M1–M4 期间所有 feature 都对 free 生效，等第 4 期真有用户要求时，只改这一张表；
 * 3. 任何一个 feature 从 free 改成 pro，只需要改 FREE_FEATURES 一处，不碰页面。
 */

export type Tier = "free" | "pro";

export type Feature =
  // 播放与创作
  | "video:upload"
  | "video:concat"
  | "video:export1080p"
  | "topic:submit"
  // 诊断
  | "diagnosis:shallow"
  | "diagnosis:deep"
  // 皮肤
  | "skin:premium"
  // 提示词
  | "prompt:publish";

/** 免费版能用的能力集合。把某项从里面删掉，它就自动变成付费能力。 */
const FREE_FEATURES: ReadonlySet<Feature> = new Set<Feature>([
  "video:upload",
  "video:concat",
  "video:export1080p", // 1080p 不分档，免费（v0.18 已锁定，不再做码率付费墙）
  "topic:submit",
  "diagnosis:shallow",
  "skin:premium", // 皮肤免费开放，仅保留 tier 字段便于以后分层
  "prompt:publish",
]);

/** 数值型配额，按 tier 给不同上限；null 表示不限 */
export const QUOTA = {
  "diagnosis:deep": { free: 0, pro: 30 }, // 深度诊断 30 次/月
  "video:upload": { free: 50, pro: 200 }, // 每日上传条数（防刷）
} as const satisfies Record<string, { free: number; pro: number }>;

export type QuotaFeature = keyof typeof QUOTA;

export interface EntitlementUser {
  tier: Tier;
  tierExpiresAt?: Date | string | null;
}

/** 有效档位：会员到期那天自动回落 free（不靠定时任务，读的时候算） */
export function effectiveTier(user: EntitlementUser | null | undefined, now = new Date()): Tier {
  if (!user) return "free";
  if (user.tier !== "pro") return "free";
  if (!user.tierExpiresAt) return "pro";
  const exp = typeof user.tierExpiresAt === "string" ? new Date(user.tierExpiresAt) : user.tierExpiresAt;
  return exp.getTime() > now.getTime() ? "pro" : "free";
}

export function can(user: EntitlementUser | null | undefined, feature: Feature): boolean {
  const tier = effectiveTier(user);
  if (tier === "pro") return true;
  return FREE_FEATURES.has(feature);
}

export function limitOf(user: EntitlementUser | null | undefined, feature: QuotaFeature): number {
  const tier = effectiveTier(user);
  return QUOTA[feature][tier];
}

/** 给 UI 用：某项能力是否需要升级才能用 */
export function requiresUpgrade(user: EntitlementUser | null | undefined, feature: Feature): boolean {
  return !can(user, feature);
}
