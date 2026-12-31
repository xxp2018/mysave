import type { CurrentUser } from "@/lib/auth";
import { Forbidden } from "@/lib/http";

/**
 * 用户处置（禁言 / 封禁）的唯一判定入口。
 *
 * 口径（需求 12.1 M4「用户与内容处置」）：
 * - 禁言 mute_until：只掐互动（评论 / 点赞 / 收藏 / 举报），看片、学习、投稿都不受影响。
 * - 封禁 banned_at：拦登录（`/api/auth/login` 403）、踢掉已有会话、公开作品转 private。
 *
 * 所有判定都在服务端做一遍，前端提示只是省一次往返，不作为权限依据。
 */

function fmtMoment(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export interface MuteState {
  muted: boolean;
  until: Date | null;
  /** 还剩几天（向上取整），不禁言时为 0 */
  daysLeft: number;
}

export function muteStateOf(user: Pick<CurrentUser, "muteUntil"> | null | undefined): MuteState {
  const until = user?.muteUntil ? new Date(user.muteUntil) : null;
  if (!until || until.getTime() <= Date.now()) return { muted: false, until: null, daysLeft: 0 };
  return { muted: true, until, daysLeft: Math.ceil((until.getTime() - Date.now()) / (24 * 3600 * 1000)) };
}

export function isBanned(user: Pick<CurrentUser, "bannedAt"> | null | undefined): boolean {
  return !!user?.bannedAt;
}

/**
 * 互动前的门禁：评论、点赞、收藏、举报都先过这一道。
 * 抛 Forbidden（403），前端能拿到 until / daysLeft 显示「还能说话的时间」。
 */
export function assertCanInteract(user: CurrentUser): void {
  if (user.bannedAt) {
    throw new Forbidden(
      user.banReason ? `账号已封禁：${user.banReason}` : "账号已封禁，只能浏览",
      { banned: true },
    );
  }
  const s = muteStateOf(user);
  if (s.muted && s.until) {
    throw new Forbidden(`你被禁言到 ${fmtMoment(s.until)}（还剩 ${s.daysLeft} 天），期间可以看片、投稿，但不能评论、点赞、收藏、举报`, {
      muted: true,
      until: s.until.toISOString(),
      daysLeft: s.daysLeft,
    });
  }
}

/** 投稿前的门禁：禁言不挡投稿，封禁挡 */
export function assertNotBanned(user: CurrentUser): void {
  if (user.bannedAt) {
    throw new Forbidden(user.banReason ? `账号已封禁：${user.banReason}` : "账号已封禁，不能再投稿", { banned: true });
  }
}
