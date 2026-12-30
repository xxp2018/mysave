import { eq } from "drizzle-orm";
import { db } from "@repo/db";
import { users } from "@repo/db/schema";
import { getCurrentUser, hashPassword, requireUser, verifyPassword } from "@/lib/auth";
import { AVATAR_PREFIX, findSkin } from "@/lib/avatar-presets";
import { removeAvatarFile } from "@/lib/avatar-store";
import { BadRequest, fail, ok, readJson, toErrorResponse } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface PatchBody {
  nickname?: string;
  bio?: string;
  avatar?: string;
  currentPassword?: string;
  newPassword?: string;
}

export async function GET() {
  try {
    return ok({ user: await getCurrentUser() });
  } catch (err) {
    return toErrorResponse(err);
  }
}

/**
 * 改自己的资料：昵称、一句简介、密码。
 * 改密码必须带当前密码校验，避免拿到别人 cookie 就能把密码换掉。
 */
export async function PATCH(req: Request) {
  try {
    const me = await requireUser();
    const body = await readJson<PatchBody>(req);
    const patch: Record<string, unknown> = {};

    if (body.nickname !== undefined) {
      const nickname = body.nickname.trim();
      if (!nickname) throw new BadRequest("昵称不能空着");
      if (nickname.length > 20) throw new BadRequest("昵称最多 20 个字");
      patch.nickname = nickname;
    }

    if (body.bio !== undefined) {
      const bio = body.bio.trim();
      if (bio.length > 120) throw new BadRequest("简介最多 120 个字");
      patch.bio = bio || null;
    }

    if (body.avatar !== undefined) {
      const raw = body.avatar.trim();
      if (raw === "") {
        patch.avatarUrl = null;
        await removeAvatarFile(me.id);
      } else if (raw.startsWith(AVATAR_PREFIX)) {
        const skin = findSkin(raw.slice(AVATAR_PREFIX.length));
        if (!skin) throw new BadRequest("没有这个皮肤");
        if (skin.pro && me.tier !== "pro") return fail("这是会员皮肤，支付还没接", 403);
        patch.avatarUrl = raw;
        await removeAvatarFile(me.id);
      } else {
        throw new BadRequest("头像参数不对");
      }
    }

    if (body.newPassword !== undefined || body.currentPassword !== undefined) {
      const currentPassword = body.currentPassword ?? "";
      const newPassword = body.newPassword ?? "";
      if (!currentPassword) throw new BadRequest("先填当前密码");
      if (newPassword.length < 8) throw new BadRequest("新密码至少 8 位");
      if (newPassword === currentPassword) throw new BadRequest("新密码和当前密码一样");

      const rows = await db
        .select({ passwordHash: users.passwordHash })
        .from(users)
        .where(eq(users.id, me.id))
        .limit(1);
      const stored = rows[0]?.passwordHash;
      if (!stored || !verifyPassword(currentPassword, stored)) {
        return fail("当前密码不对", 400);
      }
      patch.passwordHash = hashPassword(newPassword);
    }

    if (Object.keys(patch).length === 0) throw new BadRequest("没有要改的内容");
    patch.updatedAt = new Date();

    const updated = await db
      .update(users)
      .set(patch)
      .where(eq(users.id, me.id))
      .returning({ id: users.id, nickname: users.nickname, bio: users.bio, avatarUrl: users.avatarUrl });

    return ok({ user: updated[0] ?? null });
  } catch (err) {
    return toErrorResponse(err);
  }
}
