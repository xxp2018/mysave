import { randomBytes, scryptSync, timingSafeEqual, createHash } from "node:crypto";
import { cookies } from "next/headers";
import { and, eq, gt } from "drizzle-orm";
import { db } from "@repo/db";
import { sessions, users } from "@repo/db/schema";

export const SESSION_COOKIE = "dy_session";
const SESSION_TTL_DAYS = 30;

/* ---------------------------- 密码 ---------------------------- */

/** scrypt(password, salt, 64) → s1$<saltHex>$<hashHex>；不引第三方库，node 自带足够 */
export function hashPassword(password: string): string {
  const salt = randomBytes(16);
  const hash = scryptSync(password, salt, 64);
  return `s1$${salt.toString("hex")}$${hash.toString("hex")}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  const [version, saltHex, hashHex] = stored.split("$");
  if (version !== "s1" || !saltHex || !hashHex) return false;
  const expected = Buffer.from(hashHex, "hex");
  const actual = scryptSync(password, Buffer.from(saltHex, "hex"), expected.length);
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

/* ---------------------------- 会话 ---------------------------- */

function digest(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export async function createSession(userId: string, userAgent?: string | null): Promise<void> {
  const token = randomBytes(32).toString("base64url");
  const expiresAt = new Date(Date.now() + SESSION_TTL_DAYS * 24 * 3600 * 1000);

  await db.insert(sessions).values({
    userId,
    tokenHash: digest(token),
    userAgent: userAgent?.slice(0, 200) ?? null,
    expiresAt,
  });

  const store = await cookies();
  store.set(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    // 只有对外真的是 https 时才加 Secure；本机 http://localhost 加了会导致浏览器不收这个 cookie
    secure: (process.env.NEXT_PUBLIC_APP_URL ?? "").startsWith("https://"),
    path: "/",
    expires: expiresAt,
  });
}

export async function destroySession(): Promise<void> {
  const store = await cookies();
  const token = store.get(SESSION_COOKIE)?.value;
  if (token) {
    await db.delete(sessions).where(eq(sessions.tokenHash, digest(token)));
  }
  store.delete(SESSION_COOKIE);
}

export interface CurrentUser {
  id: string;
  email: string;
  nickname: string;
  /** 上次改昵称的时间（没改过是 null） */
  nicknameChangedAt: Date | null;
  avatarUrl: string | null;
  /** 外观皮肤 code（免费 noir/film/paper，会员 mono/neon/news），null = 默认夜场放映 */
  skin: string | null;
  /** 作品页封面版式 code（c1–c8），null = 标准版式 */
  coverLayout: string | null;
  /** 背景纹理 code（auto/none/grain/grid/dots/glow/diag），null = 跟随皮肤 */
  bgTexture: string | null;
  bio: string | null;
  coverUrl: string | null;
  coverCrop: string;
  /** 现成背景模板 id（t01–t12），null = 用自己的图 */
  coverTemplate: string | null;
  /** 主页可见性：public = 谁都能看；friends = 仅互关好友 */
  profileVisibility: string;
  goodAt: string;
  links: { kind: string; url: string }[];
  tier: "free" | "pro";
  /** 会员到期时间：null = 不过期；早于现在就等于已经回到 free（见 entitlements） */
  tierExpiresAt: Date | null;
  role: "user" | "moderator" | "admin";
  level: number;
  points: number;
  /** 禁言到期时刻：晚于当前时间就不能评论/点赞/收藏/举报 */
  muteUntil: Date | null;
  /** 封禁时刻：非空即封禁（登录已被拦，这里只是让页面能显示原因） */
  bannedAt: Date | null;
  banReason: string | null;
}

/** 从 cookie 还原当前用户；未登录/过期返回 null（不抛错，方便页面直接判断） */
export async function getCurrentUser(): Promise<CurrentUser | null> {
  const store = await cookies();
  const token = store.get(SESSION_COOKIE)?.value;
  if (!token) return null;

  const rows = await db
    .select({
      id: users.id,
      email: users.email,
      nickname: users.nickname,
      nicknameChangedAt: users.nicknameChangedAt,
      avatarUrl: users.avatarUrl,
      skin: users.skin,
      coverLayout: users.coverLayout,
      bgTexture: users.bgTexture,
      bio: users.bio,
      coverUrl: users.coverUrl,
      coverCrop: users.coverCrop,
      coverTemplate: users.coverTemplate,
      profileVisibility: users.profileVisibility,
      goodAt: users.goodAt,
      links: users.links,
      tier: users.tier,
      tierExpiresAt: users.tierExpiresAt,
      role: users.role,
      level: users.level,
      points: users.points,
      muteUntil: users.muteUntil,
      bannedAt: users.bannedAt,
      banReason: users.banReason,
    })
    .from(sessions)
    .innerJoin(users, eq(users.id, sessions.userId))
    .where(and(eq(sessions.tokenHash, digest(token)), gt(sessions.expiresAt, new Date())))
    .limit(1);

    // 老账号没有外链，读出来一律给空数组，页面不用处处判 null
    const row = rows[0];
    return row ? { ...row, links: row.links ?? [] } : null;
}

export class Unauthorized extends Error {
  constructor() {
    super("未登录");
    this.name = "Unauthorized";
  }
}

export async function requireUser(): Promise<CurrentUser> {
  const user = await getCurrentUser();
  if (!user) throw new Unauthorized();
  return user;
}
