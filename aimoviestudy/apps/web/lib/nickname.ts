/**
 * 昵称冷却（需求 F-3.10：昵称 30 天内限改 1 次，防冒充）。
 *
 * 只算「改过之后 30 天」这一条规则：从没改过的账号不受限，
 * 冷却期内提交同名（等于没改）也不该被拦，所以调用方要先比对新旧昵称。
 */

export const NICKNAME_COOLDOWN_DAYS = 30;

const DAY = 24 * 60 * 60 * 1000;

export type NicknameLock = {
  locked: boolean;
  /** 还剩几天能改（向上取整，最小 1） */
  daysLeft: number;
  /** 什么时候解禁 */
  until: Date | null;
};

export function nicknameLock(changedAt: Date | string | null | undefined, now: number = Date.now()): NicknameLock {
  if (!changedAt) return { locked: false, daysLeft: 0, until: null };
  const at = changedAt instanceof Date ? changedAt.getTime() : new Date(changedAt).getTime();
  if (!Number.isFinite(at)) return { locked: false, daysLeft: 0, until: null };
  const until = at + NICKNAME_COOLDOWN_DAYS * DAY;
  if (now >= until) return { locked: false, daysLeft: 0, until: new Date(until) };
  return { locked: true, daysLeft: Math.max(1, Math.ceil((until - now) / DAY)), until: new Date(until) };
}
