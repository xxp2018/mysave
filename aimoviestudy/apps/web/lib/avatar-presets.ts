/**
 * 头像皮肤：纯 CSS 渐变，不占存储、不用上传也能用。
 * 存在 users.avatar_url 里，格式 `preset:<key>`；自定义上传则存 `/api/avatar/<userId>?v=...`。
 */

export interface AvatarSkin {
  key: string;
  label: string;
  bg: string;
  /** 会员皮肤：支付没接之前只展示、不可选 */
  pro: boolean;
  /** 亮底皮肤用深色字，避免白字糊掉 */
  darkGlyph?: boolean;
}

export const AVATAR_SKINS: AvatarSkin[] = [
  { key: "cinnabar", label: "朱砂", bg: "linear-gradient(135deg,#e2542f,#8a3320)", pro: false },
  { key: "ink", label: "墨", bg: "linear-gradient(135deg,#43434c,#141416)", pro: false },
  { key: "dusk", label: "暮", bg: "linear-gradient(135deg,#ff9f7a,#7a3b2e)", pro: false },
  { key: "sea", label: "海", bg: "linear-gradient(135deg,#2f6f8a,#123042)", pro: false },
  { key: "moss", label: "苔", bg: "linear-gradient(135deg,#3f6b4a,#1a2f22)", pro: false },
  { key: "sand", label: "沙", bg: "linear-gradient(135deg,#d8b98a,#8a6b42)", pro: false, darkGlyph: true },
  { key: "aurora", label: "极光", bg: "linear-gradient(135deg,#7ad0ff,#7a5cff 55%,#ff5c9e)", pro: true },
  { key: "gelato", label: "冰淇淋", bg: "linear-gradient(135deg,#ffd3a5,#fd6585)", pro: true, darkGlyph: true },
  { key: "chrome", label: "铬", bg: "linear-gradient(135deg,#e8ecf1,#8f9aa6 45%,#dfe6ec)", pro: true, darkGlyph: true },
  { key: "noir", label: "暗夜金", bg: "linear-gradient(135deg,#1b1b1f,#4a3a1f 60%,#c9a24a)", pro: true },
];

export const DEFAULT_SKIN = AVATAR_SKINS[0]!;

export const AVATAR_PREFIX = "preset:";

export function findSkin(key: string): AvatarSkin | undefined {
  return AVATAR_SKINS.find((s) => s.key === key);
}

/** avatar_url → 该怎么画 */
export function resolveAvatar(avatarUrl: string | null | undefined): {
  kind: "upload" | "preset";
  url?: string;
  skin: AvatarSkin;
} {
  if (avatarUrl && avatarUrl.startsWith("/api/avatar/")) {
    return { kind: "upload", url: avatarUrl, skin: DEFAULT_SKIN };
  }
  if (avatarUrl && avatarUrl.startsWith(AVATAR_PREFIX)) {
    return { kind: "preset", skin: findSkin(avatarUrl.slice(AVATAR_PREFIX.length)) ?? DEFAULT_SKIN };
  }
  return { kind: "preset", skin: DEFAULT_SKIN };
}

export function skinValue(key: string): string {
  return `${AVATAR_PREFIX}${key}`;
}
