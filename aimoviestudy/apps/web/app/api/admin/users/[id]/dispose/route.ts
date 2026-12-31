import { eq } from "drizzle-orm";
import { db } from "@repo/db";
import { auditLogs, sessions, users, videos } from "@repo/db/schema";
import { requireUser } from "@/lib/auth";
import { BadRequest, Forbidden, ok, readJson, toErrorResponse } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface Body {
  /** mute：禁言 N 天；unmute：解除禁言；ban：封禁；unban：解封 */
  action?: "mute" | "unmute" | "ban" | "unban";
  /** 禁言天数，只允许 1 / 3 / 7 / 30，防手滑按年 */
  days?: number;
  reason?: string;
}

const MUTE_DAYS = [1, 3, 7, 30] as const;

/** 只有 admin / moderator 能动处置；admin 自己不能被别人封，避免把后台锁死 */
async function requireModerator() {
  const me = await requireUser();
  if (me.role !== "admin" && me.role !== "moderator") throw new Forbidden("没有权限");
  return me;
}

export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    await requireModerator();
    const { id } = await ctx.params;
    const rows = await db
      .select({
        id: users.id,
        nickname: users.nickname,
        role: users.role,
        muteUntil: users.muteUntil,
        bannedAt: users.bannedAt,
        banReason: users.banReason,
      })
      .from(users)
      .where(eq(users.id, id))
      .limit(1);
    if (!rows[0]) throw new BadRequest("没有这个用户");
    const r = rows[0];
    return ok({
      user: {
        ...r,
        muteUntil: r.muteUntil ? r.muteUntil.toISOString() : null,
        bannedAt: r.bannedAt ? r.bannedAt.toISOString() : null,
      },
    });
  } catch (err) {
    return toErrorResponse(err);
  }
}

/**
 * 处置一个人。
 * - mute：写 mute_until = now + days，互动接口立刻 403，看片投稿不受影响
 * - unmute：清空 mute_until
 * - ban：写 banned_at + ban_reason，同时删掉此人全部会话（已登录的立刻掉线）、公开作品转 private
 * - unban：清空 banned_at / ban_reason，作品保持 private，要恢复得逐条走作品处置，避免一键全放出来
 * 每一步都写 audit_logs：谁、什么时候、对谁、什么理由。
 */
export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    const me = await requireModerator();
    const { id } = await ctx.params;
    const body = await readJson<Body>(req);
    const action = body.action;
    if (!action || !["mute", "unmute", "ban", "unban"].includes(action)) throw new BadRequest("动作不对");

    const rows = await db
      .select({ id: users.id, nickname: users.nickname, role: users.role, deletedAt: users.deletedAt })
      .from(users)
      .where(eq(users.id, id))
      .limit(1);
    const target = rows[0];
    if (!target) throw new BadRequest("没有这个用户");
    if (target.deletedAt) throw new BadRequest("这个账号已注销");
    if (target.role === "admin" && action === "ban") throw new BadRequest("不能封禁管理员");
    if (target.id === me.id && action === "ban") throw new BadRequest("不能封自己");

    const now = new Date();
    const reason = (body.reason ?? "").trim().slice(0, 200) || null;

    if (action === "mute") {
      const days = Number(body.days ?? 3);
      if (!(MUTE_DAYS as readonly number[]).includes(days)) {
        throw new BadRequest(`禁言天数只能是 ${MUTE_DAYS.join(" / ")}`);
      }
      const until = new Date(now.getTime() + days * 24 * 3600 * 1000);
      await db.update(users).set({ muteUntil: until, updatedAt: now }).where(eq(users.id, id));
      await db.insert(auditLogs).values({
        actorId: me.id,
        action: "user_mute",
        targetType: "user",
        targetId: id,
        detail: { days, until: until.toISOString(), reason },
      });
      return ok({ action, muteUntil: until.toISOString(), daysLeft: days });
    }

    if (action === "unmute") {
      await db.update(users).set({ muteUntil: null, updatedAt: now }).where(eq(users.id, id));
      await db.insert(auditLogs).values({
        actorId: me.id,
        action: "user_unmute",
        targetType: "user",
        targetId: id,
        detail: { reason },
      });
      return ok({ action });
    }

    if (action === "ban") {
      await db.transaction(async (tx) => {
        await tx.update(users).set({ bannedAt: now, banReason: reason, muteUntil: null, updatedAt: now }).where(eq(users.id, id));
        // 已有会话全部作废：被处置的人下一次请求就是 401，不会带着旧 cookie 继续发言
        await tx.delete(sessions).where(eq(sessions.userId, id));
        // 公开作品先转 private，避免封了账号内容还在外面挂着
        await tx.update(videos).set({ visibility: "private", updatedAt: now }).where(eq(videos.authorId, id));
        await tx.insert(auditLogs).values({
          actorId: me.id,
          action: "user_ban",
          targetType: "user",
          targetId: id,
          detail: { reason },
        });
      });
      return ok({ action });
    }

    await db.update(users).set({ bannedAt: null, banReason: null, updatedAt: now }).where(eq(users.id, id));
    await db.insert(auditLogs).values({
      actorId: me.id,
      action: "user_unban",
      targetType: "user",
      targetId: id,
      detail: { reason },
    });
    return ok({ action, note: "已解封，但作品仍是 private，要上架请逐条恢复" });
  } catch (err) {
    return toErrorResponse(err);
  }
}
