/**
 * 设计 token 与皮肤
 *
 * 皮肤 = 一组 CSS 变量覆盖（data-skin 切换），不是复制一套组件。
 * 首发 3 套（后续 12 个月扩到 12 套），全部 free，tier 字段留着以后分层。
 */

export interface Skin {
  code: string;
  name: string;
  tier: "free" | "pro";
  /** 落地页/首页一句话卖点 */
  pitch: string;
  vars: Record<string, string>;
}

/** 所有皮肤共用的结构 token（颜色以外的尺寸、圆角、字重等） */
export const BASE_TOKENS: Record<string, string> = {
  "--radius-sm": "6px",
  "--radius-md": "12px",
  "--radius-lg": "20px",
  "--space-1": "4px",
  "--space-2": "8px",
  "--space-3": "12px",
  "--space-4": "16px",
  "--space-6": "24px",
  "--space-8": "32px",
  "--font-sans":
    '"PingFang SC","Microsoft YaHei","Hiragino Sans GB","Source Han Sans SC",system-ui,sans-serif',
  "--font-display": '"Source Han Serif SC","Songti SC",serif',
  "--text-xs": "12px",
  "--text-sm": "14px",
  "--text-base": "16px",
  "--text-lg": "20px",
  "--text-xl": "28px",
  "--text-2xl": "40px",
  "--maxw": "1120px",
};

export const SKINS: Skin[] = [
  {
    code: "noir",
    name: "夜场放映",
    tier: "free",
    pitch: "黑底 + 一盏放映灯，最像剪辑房的默认皮肤",
    vars: {
      "--bg": "#0b0b0f",
      "--bg-soft": "#141420",
      "--surface": "#16161f",
      "--border": "#26263a",
      "--text": "#f2f2f5",
      "--text-dim": "#9a9ab0",
      "--accent": "#ffd166",
      "--accent-ink": "#1a1200",
      "--danger": "#ff6b6b",
      "--ok": "#4ade80",
    },
  },
  {
    code: "film",
    name: "胶片暖调",
    tier: "free",
    pitch: "柯达颗粒感的暖黄纸色，适合剧作与分镜阅读",
    vars: {
      "--bg": "#f6efe2",
      "--bg-soft": "#efe4d2",
      "--surface": "#fffaf0",
      "--border": "#dfd0b6",
      "--text": "#221c14",
      "--text-dim": "#7a6a54",
      "--accent": "#c2410c",
      "--accent-ink": "#fffaf0",
      "--danger": "#b91c1c",
      "--ok": "#3f6212",
    },
  },
  {
    code: "paper",
    name: "极简纸张",
    tier: "free",
    pitch: "纯白留白 + 细线，信息密度最高，写文档时最舒服",
    vars: {
      "--bg": "#ffffff",
      "--bg-soft": "#f5f6f8",
      "--surface": "#ffffff",
      "--border": "#e3e6ea",
      "--text": "#111318",
      "--text-dim": "#6b7280",
      "--accent": "#2563eb",
      "--accent-ink": "#ffffff",
      "--danger": "#dc2626",
      "--ok": "#16a34a",
    },
  },
];

export const DEFAULT_SKIN = SKINS[0]!.code;

export function skinVarsCss(skin: Skin): string {
  return Object.entries(skin.vars)
    .map(([k, v]) => `${k}: ${v};`)
    .join("\n  ");
}

export function baseVarsCss(): string {
  return Object.entries(BASE_TOKENS)
    .map(([k, v]) => `${k}: ${v};`)
    .join("\n  ");
}
