import { randomBytes } from "node:crypto";
import { eq } from "drizzle-orm";
import { db } from "@repo/db";
import { sessions, users, videos } from "@repo/db/schema";
import { destroySession, hashPassword, requireUser, verifyPassword } from "@/lib/auth";
import { removeAvatarFile } from "@/lib/avatar-store";
import { BadRequest, fail, ok, readJson, toErrorResponse } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * 自助注销（PIPL 要求必须能自助注销）。
 *
 * 做法是「匿名化 + 停用」，不是物理删行：作品和评论引用了 users.id，
 * 真删会让别人的互评变成悬空外键。所以：
 *   - 邮箱换成占位（保留唯一索引，也防止用同一邮箱重新注册蹭回旧作品）
 *   - 密码换成随机值，任何人都无法再登进来
 *   - 昵称/简介/头像清空，站内显示「已注销用户」
 *   - 自己的作品转成 private，从精选与专题墙消失
 *   - 所有会话删掉，当前 cookie 立即失效
 */
export async function POST(req: Request) {
  try {
    const me = await requireUser();
    const body = await readJson<{ password?: string }>(req);
    const password = body.password ?? "";
    if (!password) throw new BadRequest("要输入密码确认");

    const rows = await db
      .select({ passwordHash: users.passwordHash })
      .from(users)
      .where(eq(users.id, me.id))
      .limit(1);
    const stored = rows[0]?.passwordHash;
    if (!stored || !verifyPassword(password, stored)) return fail("密码不对", 400);

    const now = new Date();

    await db.transaction(async (tx) => {
      await tx
        .update(users)
        .set({
          email: `deleted-${me.id}@deleted.invalid`,
          passwordHash: hashPassword(randomBytes(24).toString("base64url")),
          nickname: "已注销用户",
          bio: null,
          avatarUrl: null,
          deletedAt: now,
          updatedAt: now,
        })
        .where(eq(users.id, me.id));

      // 作品不删，但不再对外可见；作者主页会显示为空
      await tx
        .update(videos)
        .set({ visibility: "private", updatedAt: now })
        .where(eq(videos.authorId, me.id));

      await tx.delete(sessions).where(eq(sessions.userId, me.id));
    });

    // 头像文件是磁盘上的实体，注销时一并清掉
    await removeAvatarFile(me.id);
    await destroySession();

    return ok({ deleted: true });
  } catch (err) {
    return toErrorResponse(err);
  }
}
