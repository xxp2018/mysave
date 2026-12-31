import { eq } from "drizzle-orm";
import { db } from "@repo/db";
import { users } from "@repo/db/schema";
import { createSession, verifyPassword } from "@/lib/auth";
import { BadRequest, fail, ok, readJson, toErrorResponse } from "@/lib/http";

interface Body {
  email?: string;
  password?: string;
}

export async function POST(req: Request) {
  try {
    const body = await readJson<Body>(req);
    const email = body.email?.trim().toLowerCase() ?? "";
    const password = body.password ?? "";
    if (!email || !password) throw new BadRequest("邮箱和密码都要填");

    const rows = await db
      .select({
        id: users.id,
        email: users.email,
        nickname: users.nickname,
        passwordHash: users.passwordHash,
        deletedAt: users.deletedAt,
        bannedAt: users.bannedAt,
        banReason: users.banReason,
      })
      .from(users)
      .where(eq(users.email, email))
      .limit(1);

    const user = rows[0];
    // 不区分"邮箱不存在"和"密码错误"，避免撞库枚举
    if (!user || !verifyPassword(password, user.passwordHash)) {
      return fail("邮箱或密码不对", 401);
    }
    // 已注销的账号不能再登：注销做的是匿名化，邮箱仍占位
    if (user.deletedAt) return fail("这个账号已注销", 403);
    // 封禁账号连登录都不给：403 而不是 401，本人能看清是「被封」不是「密码错」
    if (user.bannedAt) {
      return fail(user.banReason ? `账号已封禁：${user.banReason}` : "账号已封禁", 403, { banned: true });
    }

    await db.update(users).set({ lastActiveAt: new Date() }).where(eq(users.id, user.id));
    await createSession(user.id, req.headers.get("user-agent"));
    return ok({ user: { id: user.id, email: user.email, nickname: user.nickname } });
  } catch (err) {
    return toErrorResponse(err);
  }
}
