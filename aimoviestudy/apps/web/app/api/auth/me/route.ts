import { eq } from "drizzle-orm";
import { db } from "@repo/db";
import { users } from "@repo/db/schema";
import { getCurrentUser, hashPassword, requireUser, verifyPassword } from "@/lib/auth";
import { AVATAR_PREFIX, findSkin } from "@/lib/avatar-presets";
import { findSkin as findThemeSkin, findTexture } from "@/lib/skins";
import { removeAvatarFile } from "@/lib/avatar-store";
import { BadRequest, fail, ok, readJson, toErrorResponse } from "@/lib/http";
import { STYLES } from "@/content/styles";
import { TAG_DICT } from "@/content/tag-dict";
import { isLinkKind } from "@/lib/profile-links";
import { nicknameLock } from "@/lib/nickname";
import { COVER_TEMPLATE_IDS } from "@/lib/cover-templates";
import { findCoverLayout } from "@/lib/cover-layouts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface PatchBody {
  nickname?: string;
  bio?: string;
  avatar?: string;
  /** 擅长风格：四维标签 code 数组，最多 4 个；传空数组表示清空 */
  goodAt?: unknown;
  /** 背景图取景位置：top / center / bottom / y0–y100 */
  coverCrop?: string;
  /** 现成背景模板 id（t01–t12）；传 null 或空串回到自己的图 */
  coverTemplate?: string | null;
  /** 主页可见性（F-3.16）：public | friends */
  profileVisibility?: string;
  /** 外观皮肤 code：免费 noir/film/paper，会员 mono/neon/news（见 packages/shared/src/tokens.ts） */
  skin?: string;
  /** 作品页封面版式 code：c1–c8（见 lib/cover-layouts.ts） */
  coverLayout?: string;
  /** 背景纹理 code：auto/none/grain/grid/dots/glow/diag（见 packages/shared/src/tokens.ts） */
  bgTexture?: string;
  /** 外链最多 2 条：[{ kind: "site" | "xhs" | "bili", url }]，传空数组表示清空 */
  links?: unknown;
  currentPassword?: string;
  newPassword?: string;
}

/** 从四维词表里挑 code：视觉取风格馆、其余取 TAG_DICT，非法值直接拒（资料页不该静默丢用户的选择） */
function parseGoodAt(raw: unknown): string[] {
  const list = Array.isArray(raw)
    ? raw
    : typeof raw === "string"
      ? raw.split(",")
      : [];
  const out: string[] = [];
  for (const item of list) {
    if (typeof item !== "string") continue;
    const code = item.trim().toUpperCase();
    if (!code) continue;
    const ok = STYLES.some((s) => s.code === code) || TAG_DICT.some((t) => t.code === code);
    if (!ok) throw new BadRequest(`没有 ${code} 这个标签`);
    if (!out.includes(code)) out.push(code);
  }
  if (out.length > 4) throw new BadRequest("擅长风格最多选 4 个");
  return out;
}

/**
 * 外链：最多 2 条，只收 http(s)，同一种去处不能挂两条。
 * 存 kind 不存标题 —— 标题文案归前端，运营想改成「作品集」「主页」都不用动数据。
 */
function parseLinks(raw: unknown): { kind: string; url: string }[] {
  if (!Array.isArray(raw)) throw new BadRequest("外链要传数组");
  const out: { kind: string; url: string }[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const kind = String((item as { kind?: unknown }).kind ?? "").trim().toLowerCase();
    const url = String((item as { url?: unknown }).url ?? "").trim();
    if (!kind && !url) continue; // 空行直接忽略，用户没填
    if (!isLinkKind(kind)) throw new BadRequest("外链只能选个人站 / 小红书 / B站");
    if (!/^https?:\/\/[^\s]+$/i.test(url)) throw new BadRequest("外链要写完整的 http(s) 地址");
    if (url.length > 200) throw new BadRequest("外链太长了，200 字符以内");
    if (out.some((l) => l.kind === kind)) throw new BadRequest("同一种外链只能挂 1 条");
    out.push({ kind, url });
  }
  if (out.length > 2) throw new BadRequest("外链最多 2 条");
  return out;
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
      // 需求 F-3.10：昵称 30 天内只能改 1 次，防冒充；没改过的不受限
      if (nickname !== me.nickname) {
        const lock = nicknameLock(me.nicknameChangedAt);
        if (lock.locked) throw new BadRequest(`昵称 30 天只能改 1 次，还有 ${lock.daysLeft} 天`);
        patch.nickname = nickname;
        patch.nicknameChangedAt = new Date();
      }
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

    if (body.skin !== undefined) {
      // 外观皮肤：只收词表里的 code，非法值直接拒（免得前端一改就整站白底）
      const code = String(body.skin ?? "").trim().toLowerCase();
      const skin = findThemeSkin(code);
      if (!skin) throw new BadRequest("没有这个外观皮肤");
      // 会员皮肤（mono/neon/news）：支付还没接，只放行会员本人与管理员预览
      if (skin.tier === "pro" && me.tier !== "pro" && me.role !== "admin") {
        return fail("这是会员皮肤，支付还没接", 403);
      }
      patch.skin = skin.code;
    }

    if (body.bgTexture !== undefined) {
      // 背景纹理：只收词表里的 code，auto 表示跟随皮肤
      const code = String(body.bgTexture ?? "").trim().toLowerCase();
      const tex = findTexture(code);
      if (!tex) throw new BadRequest("没有这个背景纹理");
      patch.bgTexture = tex.code === "auto" ? null : tex.code;
    }

    if (body.coverLayout !== undefined) {
      // 作品页封面版式：c1–c8，非法值直接拒
      const code = String(body.coverLayout ?? "").trim().toLowerCase();
      const layout = findCoverLayout(code);
      if (layout.code !== code) throw new BadRequest("没有这个封面版式");
      patch.coverLayout = layout.code;
    }

    if (body.goodAt !== undefined) {
      patch.goodAt = parseGoodAt(body.goodAt).join(",");
    }

    if (body.coverCrop !== undefined) {
      const crop = body.coverCrop.trim().toLowerCase();
      // 三段式预设（存量）或拖拽出来的 y0–y100；越界的 y 直接拒，不静默钳
      const preset = ["top", "center", "bottom"].includes(crop);
      const dragged = /^y(\d{1,3})$/.exec(crop);
      if (!preset && !dragged) throw new BadRequest("背景取景位置只能是 top / center / bottom / y0–y100");
      if (dragged && Number(dragged[1]) > 100) throw new BadRequest("背景取景位置只能是 top / center / bottom / y0–y100");
      patch.coverCrop = crop;
    }

    if (body.profileVisibility !== undefined) {
      const v = String(body.profileVisibility).trim().toLowerCase();
      if (v !== "public" && v !== "friends") throw new BadRequest("主页可见性只能是公开或仅好友可见");
      patch.profileVisibility = v;
    }

    if (body.coverTemplate !== undefined) {
      // 一键套模板（需求 F-3.15）：只收词表里的 id，清空就置 null
      const raw = body.coverTemplate;
      if (raw === null || raw === "") {
        patch.coverTemplate = null;
      } else if (typeof raw === "string") {
        const id = raw.trim().toLowerCase();
        if (!COVER_TEMPLATE_IDS.includes(id)) throw new BadRequest("没有这张背景模板");
        patch.coverTemplate = id;
      } else {
        throw new BadRequest("没有这张背景模板");
      }
    }

    if (body.links !== undefined) {
      patch.links = parseLinks(body.links);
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

    // 全是原值（比如只把昵称原样提交一次）：按无事发生处理，别报错打扰用户
    if (Object.keys(patch).length === 0) return ok({ user: me });
    patch.updatedAt = new Date();

    const updated = await db
      .update(users)
      .set(patch)
      .where(eq(users.id, me.id))
      .returning({ id: users.id, nickname: users.nickname, bio: users.bio, avatarUrl: users.avatarUrl, coverUrl: users.coverUrl, coverCrop: users.coverCrop, goodAt: users.goodAt, links: users.links, nicknameChangedAt: users.nicknameChangedAt, coverTemplate: users.coverTemplate, profileVisibility: users.profileVisibility });

    return ok({ user: updated[0] ?? null });
  } catch (err) {
    return toErrorResponse(err);
  }
}
