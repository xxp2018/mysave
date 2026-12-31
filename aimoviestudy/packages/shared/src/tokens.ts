/**
 * 设计 token 与皮肤
 *
 * 皮肤 = 一组 CSS 变量覆盖（html[data-skin] 切换），不是复制一套组件。
 * 首发 3 套（后续 12 个月扩到 12 套），全部 free，tier 字段留着以后分层。
 *
 * 变量分两层：
 * 1. 站点真在用的调色板（--bg / --s1 / --s2 / --s3 / --ink… / --line… / --accent…），
 *    名字必须和 apps/web/app/proto.css 的 :root 对齐，否则换皮不生效；
 * 2. 叠加层用的 RGB 三段（--overlay / --accent-rgb）与玻璃底（--glass），
 *    css 里写 rgba(var(--overlay),.08) 才能在浅色皮肤下自动翻成深色描边。
 */

export interface Skin {
  code: string;
  name: string;
  tier: "free" | "pro";
  /** 明暗基调：决定缩略图上的文字色，也方便以后只给浅色皮肤做微调 */
  tone: "dark" | "light";
  /** 落地页/首页一句话卖点 */
  pitch: string;
  /** 选择器上的小色块预览：[底色, 卡面色, 字色, 主色] */
  swatch: [string, string, string, string];
  vars: Record<string, string>;
}

/** 所有皮肤共用的结构 token（颜色以外的尺寸、圆角、字重等） */
export const BASE_TOKENS: Record<string, string> = {
  "--radius-sm": "8px",
  "--radius-md": "12px",
  "--radius-lg": "14px",
  "--space-1": "4px",
  "--space-2": "8px",
  "--space-3": "12px",
  "--space-4": "16px",
  "--space-6": "24px",
  "--space-8": "32px",
  "--font-sans":
    '"Noto Sans SC",-apple-system,"PingFang SC","Microsoft YaHei",sans-serif',
  "--font-display": '"Noto Serif SC",Georgia,"Songti SC",serif',
  "--text-xs": "11.5px",
  "--text-sm": "13px",
  "--text-base": "15px",
  "--text-lg": "17px",
  "--text-xl": "20px",
  "--text-2xl": "26px",
  "--maxw": "760px",
};

export const SKINS: Skin[] = [
  {
    code: "noir",
    name: "夜场放映",
    tier: "free",
    tone: "dark",
    pitch: "黑底 + 一盏放映灯，最像剪辑房的默认皮肤",
    swatch: ["#0A0A0B", "#141416", "#F4F2EE", "#FF5A2C"],
    vars: {
      "--bg": "#0A0A0B",
      "--s1": "#111113",
      "--s2": "#17171A",
      "--s3": "#1F1F23",
      "--ink": "#F4F2EE",
      "--ink2": "#9D9A94",
      "--ink3": "#6A6863",
      "--line": "rgba(244,242,238,.08)",
      "--line2": "rgba(244,242,238,.16)",
      "--accent": "#FF5A2C",
      "--accent-2": "#FFB03A",
      "--gold": "#E0A13C",
      "--accent-rgb": "255,90,44",
      "--accent-soft": "rgba(255,90,44,.13)",
      "--accent-line": "rgba(255,90,44,.34)",
      "--btn-hi": "#FF7546",
      "--btn-lo": "#EC4A1C",
      "--overlay": "244,242,238",
      "--hi": "rgba(255,255,255,.05)",
      "--glass": "rgba(10,10,11,.86)",
      "--lift": "0 1px 0 rgba(255,255,255,.05) inset, 0 24px 48px -40px #000",
      "--glow": "0 10px 30px -16px rgba(255,90,44,.75)",
      "--on-accent": "#fff",
    },
  },
  {
    code: "film",
    name: "胶片暖调",
    tier: "free",
    tone: "light",
    pitch: "柯达颗粒感的暖黄纸色，适合剧作与分镜阅读",
    swatch: ["#F6EFE2", "#FFFAF0", "#221C14", "#C2410C"],
    vars: {
      "--bg": "#F6EFE2",
      "--s1": "#FFFAF0",
      "--s2": "#EFE4D2",
      "--s3": "#E6D7C0",
      "--ink": "#221C14",
      "--ink2": "#6B5B45",
      "--ink3": "#94836B",
      "--line": "rgba(34,28,20,.14)",
      "--line2": "rgba(34,28,20,.26)",
      "--accent": "#C2410C",
      "--accent-2": "#B45309",
      "--gold": "#B45309",
      "--accent-rgb": "194,65,12",
      "--accent-soft": "rgba(194,65,12,.12)",
      "--accent-line": "rgba(194,65,12,.32)",
      "--btn-hi": "#D9541D",
      "--btn-lo": "#A83A0A",
      "--overlay": "34,28,20",
      "--hi": "rgba(255,255,255,.5)",
      "--glass": "rgba(246,239,226,.9)",
      "--lift": "0 1px 0 rgba(255,255,255,.6) inset, 0 18px 34px -30px rgba(34,28,20,.45)",
      "--glow": "0 10px 26px -16px rgba(194,65,12,.55)",
      "--on-accent": "#fffaf0",
    },
  },
  {
    code: "paper",
    name: "极简纸张",
    tier: "free",
    tone: "light",
    pitch: "纯白留白 + 细线，信息密度最高，写文档时最舒服",
    swatch: ["#FFFFFF", "#F5F6F8", "#111318", "#2563EB"],
    vars: {
      "--bg": "#FFFFFF",
      "--s1": "#FFFFFF",
      "--s2": "#F5F6F8",
      "--s3": "#EDEFF3",
      "--ink": "#111318",
      "--ink2": "#5C6270",
      "--ink3": "#8A909E",
      "--line": "rgba(17,19,24,.12)",
      "--line2": "rgba(17,19,24,.22)",
      "--accent": "#2563EB",
      "--accent-2": "#1D4ED8",
      "--gold": "#1D4ED8",
      "--accent-rgb": "37,99,235",
      "--accent-soft": "rgba(37,99,235,.10)",
      "--accent-line": "rgba(37,99,235,.30)",
      "--btn-hi": "#3B7BF6",
      "--btn-lo": "#1D4FD7",
      "--overlay": "17,19,24",
      "--hi": "rgba(255,255,255,.7)",
      "--glass": "rgba(255,255,255,.92)",
      "--lift": "0 1px 0 rgba(255,255,255,.8) inset, 0 18px 34px -30px rgba(17,19,24,.28)",
      "--glow": "0 10px 26px -16px rgba(37,99,235,.45)",
      "--on-accent": "#fff",
    },
  },
];

export const DEFAULT_SKIN = SKINS[0]!.code;

export function findSkin(code: string | null | undefined): Skin | undefined {
  return SKINS.find((s) => s.code === code);
}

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
