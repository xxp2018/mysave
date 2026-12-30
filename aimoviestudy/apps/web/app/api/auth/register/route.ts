import { eq } from "drizzle-orm";
import { db } from "@repo/db";
import { users } from "@repo/db/schema";
import { createSession, hashPassword } from "@/lib/auth";
import { BadRequest, fail, ok, readJson, toErrorResponse } from "@/lib/http";

interface Body {
  email?: string;
  password?: string;
  nickname?: string;
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

export async function POST(req: Request) {
  try {
    const body = await readJson<Body>(req);
    const email = body.email?.trim().toLowerCase() ?? "";
    const password = body.password ?? "";
    const nickname = body.nickname?.trim() || email.split("@")[0] || "新同学";

    if (!EMAIL_RE.test(email)) throw new BadRequest("邮箱格式不对");
    if (password.length < 8) throw new BadRequest("密码至少 8 位");
    if (nickname.length > 20) throw new BadRequest("昵称最多 20 个字");

    const exists = await db.select({ id: users.id }).from(users).where(eq(users.email, email)).limit(1);
    if (exists.length) return fail("这个邮箱已经注册过了", 409);

    const inserted = await db
      .insert(users)
      .values({
        email,
        nickname,
        passwordHash: hashPassword(password),
      })
      .returning({ id: users.id, email: users.email, nickname: users.nickname });

    const user = inserted[0]!;
    await createSession(user.id, req.headers.get("user-agent"));
    return ok({ user });
  } catch (err) {
    return toErrorResponse(err);
  }
}
