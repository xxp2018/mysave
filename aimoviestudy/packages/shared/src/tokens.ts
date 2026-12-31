/**
 * 设计 token 与皮肤
 *
 * 皮肤 = 一组 CSS 变量覆盖（html[data-skin] 切换），不是复制一套组件。
 * 首发 6 套（3 免费 + 3 会员，见 PRD 15.3.1），12 个月扩到 12 套。
 *
 * 变量分三层：
 * 1. 站点真在用的调色板（--bg / --s1 / --s2 / --s3 / --ink… / --line… / --accent…），
 *    名字必须和 apps/web/app/proto.css 的 :root 对齐，否则换皮不生效；
 * 2. 叠加层用的 RGB 三段（--overlay / --accent-rgb）与玻璃底（--glass），
 *    css 里写 rgba(var(--overlay),.08) 才能在浅色皮肤下自动翻成深色描边；
 * 3. 质感层（--texture / --texture-opacity / --texture-size）：
 *    NOISE 那套 SVG 噪点是不透明黑，只有在深色底上才对；浅色皮肤必须给各自的纹理，
 *    否则整站盖一层灰。所有纹理都是 CSS 背景值，不额外请求图片。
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

/** 颗粒噪点（原来写在 polish.css 的 body::after 里，改成可被皮肤覆盖） */
const GRAIN =
  'url("data:image/svg+xml,%3Csvg xmlns=\'http://www.w3.org/2000/svg\' width=\'140\' height=\'140\'%3E%3Cfilter id=\'n\'%3E%3CfeTurbulence type=\'fractalNoise\' baseFrequency=\'0.85\' numOctaves=\'3\' stitchTiles=\'stitch\'/%3E%3C/filter%3E%3Crect width=\'140\' height=\'140\' filter=\'url(%23n)\'/%3E%3C/svg%3E")';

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
      /* 播放器外观（v50）：皮肤维度 —— 外壳底色 / 描边 / 聚焦发光 */
      "--player-frame": "linear-gradient(180deg, #141416, #0A0A0B)",
      "--player-edge": "rgba(244,242,238,.10)",
      "--player-glow": "rgba(255,90,44,.22)",
      "--texture": GRAIN,
      "--texture-opacity": ".035",
      "--texture-size": "140px 140px",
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
      /* 播放器外观（v50）：皮肤维度 —— 外壳底色 / 描边 / 聚焦发光 */
      "--player-frame": "linear-gradient(180deg, #FFFDF6, #EFE4D2)",
      "--player-edge": "rgba(34,28,20,.16)",
      "--player-glow": "rgba(194,65,12,.20)",
      // 胶片：细颗粒 + 极淡的暖色晕，压在纸底上像扫出来的片基
      "--texture": GRAIN,
      "--texture-opacity": ".045",
      "--texture-size": "120px 120px",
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
      /* 播放器外观（v50）：皮肤维度 —— 外壳底色 / 描边 / 聚焦发光 */
      "--player-frame": "linear-gradient(180deg, #FFFFFF, #F5F6F8)",
      "--player-edge": "rgba(17,19,24,.14)",
      "--player-glow": "rgba(37,99,235,.20)",
      // 纸张：28px 一格的稿纸细横线（不用噪点，白底上噪点就是灰）
      "--texture":
        "repeating-linear-gradient(0deg, rgba(17,19,24,.028) 0 1px, transparent 1px 28px)",
      "--texture-opacity": "1",
      "--texture-size": "auto",
    },
  },
  {
    code: "mono",
    name: "黑白",
    tier: "pro",
    tone: "dark",
    pitch: "只剩黑白灰，主色退到最淡，看片时眼睛不被颜色带走",
    swatch: ["#0D0D0D", "#161616", "#F5F5F5", "#D4D4D4"],
    vars: {
      "--bg": "#0D0D0D",
      "--s1": "#161616",
      "--s2": "#1D1D1D",
      "--s3": "#262626",
      "--ink": "#F5F5F5",
      "--ink2": "#A3A3A3",
      "--ink3": "#6B6B6B",
      "--line": "rgba(245,245,245,.10)",
      "--line2": "rgba(245,245,245,.20)",
      "--accent": "#F5F5F5",
      "--accent-2": "#D4D4D4",
      "--gold": "#D4D4D4",
      "--accent-rgb": "245,245,245",
      "--accent-soft": "rgba(245,245,245,.10)",
      "--accent-line": "rgba(245,245,245,.30)",
      "--btn-hi": "#E5E5E5",
      "--btn-lo": "#C4C4C4",
      "--overlay": "245,245,245",
      "--hi": "rgba(255,255,255,.06)",
      "--glass": "rgba(13,13,13,.88)",
      "--lift": "0 1px 0 rgba(255,255,255,.06) inset, 0 24px 48px -40px #000",
      "--glow": "0 10px 30px -16px rgba(245,245,245,.20)",
      // 按钮是浅灰底，字必须反过来用深色
      "--on-accent": "#111111",
      /* 播放器外观（v50）：皮肤维度 —— 外壳底色 / 描边 / 聚焦发光 */
      "--player-frame": "linear-gradient(180deg, #1D1D1D, #0D0D0D)",
      "--player-edge": "rgba(245,245,245,.14)",
      "--player-glow": "rgba(245,245,245,.20)",
      // 黑白：网点（halftone），像印刷网的灰阶
      "--texture": "radial-gradient(rgba(255,255,255,.10) 1px, transparent 1px)",
      "--texture-opacity": ".5",
      "--texture-size": "6px 6px",
    },
  },
  {
    code: "neon",
    name: "雨夜霓虹",
    tier: "pro",
    tone: "dark",
    pitch: "湿路面上的洋红与青，主色最冲的一套，适合夜戏与短片封面",
    swatch: ["#07060F", "#12102A", "#E9E6FF", "#FF3D8A"],
    vars: {
      "--bg": "#07060F",
      "--s1": "#0E0C1A",
      "--s2": "#151228",
      "--s3": "#1D1934",
      "--ink": "#E9E6FF",
      "--ink2": "#A8A2C9",
      "--ink3": "#6F6A8F",
      "--line": "rgba(233,230,255,.10)",
      "--line2": "rgba(233,230,255,.20)",
      "--accent": "#FF3D8A",
      "--accent-2": "#22D3EE",
      "--gold": "#22D3EE",
      "--accent-rgb": "255,61,138",
      "--accent-soft": "rgba(255,61,138,.14)",
      "--accent-line": "rgba(255,61,138,.36)",
      "--btn-hi": "#FF6BA6",
      "--btn-lo": "#D81B60",
      "--overlay": "233,230,255",
      "--hi": "rgba(255,255,255,.06)",
      "--glass": "rgba(7,6,15,.88)",
      "--lift": "0 1px 0 rgba(255,255,255,.06) inset, 0 24px 48px -40px #000",
      "--glow": "0 10px 30px -16px rgba(255,61,138,.65)",
      "--on-accent": "#fff",
      /* 播放器外观（v50）：皮肤维度 —— 外壳底色 / 描边 / 聚焦发光 */
      "--player-frame": "linear-gradient(180deg, #151228, #07060F)",
      "--player-edge": "rgba(233,230,255,.14)",
      "--player-glow": "rgba(255,61,138,.26)",
      // 霓虹：左上青色雾 + 右下洋红雾，像远处招牌的反光
      "--texture":
        "radial-gradient(45% 32% at 78% -6%, rgba(34,211,238,.12), transparent 70%), radial-gradient(45% 34% at 8% 104%, rgba(255,61,138,.14), transparent 70%)",
      "--texture-opacity": "1",
      "--texture-size": "auto",
    },
  },
  {
    code: "news",
    name: "报纸",
    tier: "pro",
    tone: "light",
    pitch: "米白新闻纸 + 粗黑线，标题用衬线，像一份自己办的早报",
    swatch: ["#F4F1EA", "#FFFFFF", "#14130F", "#14130F"],
    vars: {
      "--bg": "#F4F1EA",
      "--s1": "#FFFDF7",
      "--s2": "#ECE7DC",
      "--s3": "#E0D9CA",
      "--ink": "#14130F",
      "--ink2": "#4A463C",
      "--ink3": "#7C766B",
      // 报纸的描边本来就比网站重：一眼能看出"版面"
      "--line": "rgba(20,19,15,.20)",
      "--line2": "rgba(20,19,15,.36)",
      "--accent": "#14130F",
      "--accent-2": "#8A5A20",
      "--gold": "#8A5A20",
      "--accent-rgb": "20,19,15",
      "--accent-soft": "rgba(20,19,15,.08)",
      "--accent-line": "rgba(20,19,15,.30)",
      "--btn-hi": "#2E2C26",
      "--btn-lo": "#14130F",
      "--overlay": "20,19,15",
      "--hi": "rgba(255,255,255,.6)",
      "--glass": "rgba(244,241,234,.92)",
      "--lift": "0 1px 0 rgba(255,255,255,.6) inset, 0 16px 30px -28px rgba(20,19,15,.5)",
      "--glow": "0 10px 26px -16px rgba(20,19,15,.35)",
      "--on-accent": "#F4F1EA",
      /* 播放器外观（v50）：皮肤维度 —— 外壳底色 / 描边 / 聚焦发光 */
      "--player-frame": "linear-gradient(180deg, #FFFDF7, #ECE7DC)",
      "--player-edge": "rgba(20,19,15,.28)",
      "--player-glow": "rgba(20,19,15,.16)",
      // 新闻纸：比 film 更粗的颗粒，读起来有纸糙感
      "--texture": GRAIN,
      "--texture-opacity": ".06",
      "--texture-size": "96px 96px",
    },
  },
];

export const DEFAULT_SKIN = SKINS[0]!.code;

/**
 * 背景纹理（需求 15.3.1：皮肤包含「个人主页主题与背景纹理」）
 *
 * 皮肤自带一种纹理，这里让用户再单独挑一层盖上去：
 * auto = 跟随皮肤；none = 关掉；其余是 5 种质感。都只是 CSS 背景值，不发请求。
 */
export interface Texture {
  code: string;
  name: string;
  pitch: string;
  /** null = 跟随皮肤（不覆盖任何变量） */
  vars: Record<string, string> | null;
}

export const TEXTURES: Texture[] = [
  { code: "auto", name: "跟随皮肤", pitch: "用这套皮肤自带的那层质感，最省心", vars: null },
  {
    code: "none",
    name: "纯色",
    pitch: "完全关掉纹理，适合喜欢绝对干净的",
    vars: { "--texture": "none", "--texture-opacity": "0", "--texture-size": "auto" },
  },
  {
    code: "grain",
    name: "颗粒",
    pitch: "35mm 片基的细噪点，压住大面积纯色",
    vars: { "--texture": GRAIN, "--texture-opacity": ".05", "--texture-size": "120px 120px" },
  },
  {
    code: "grid",
    name: "稿纸",
    pitch: "28px 一格横线，写分镜稿时最像纸",
    vars: {
      "--texture": "repeating-linear-gradient(0deg, rgba(var(--overlay),.05) 0 1px, transparent 1px 28px)",
      "--texture-opacity": "1",
      "--texture-size": "auto",
    },
  },
  {
    code: "dots",
    name: "网点",
    pitch: "印刷网点，黑白皮肤配它最对味",
    vars: {
      "--texture": "radial-gradient(rgba(var(--overlay),.14) 1px, transparent 1px)",
      "--texture-opacity": ".55",
      "--texture-size": "6px 6px",
    },
  },
  {
    code: "glow",
    name: "双色光晕",
    pitch: "左上主色雾 + 右下副色雾，像远处招牌",
    vars: {
      "--texture":
        "radial-gradient(45% 30% at 80% -6%, rgba(var(--accent-rgb),.16), transparent 70%), radial-gradient(42% 30% at 6% 104%, rgba(var(--overlay),.08), transparent 70%)",
      "--texture-opacity": "1",
      "--texture-size": "auto",
    },
  },
  {
    code: "diag",
    name: "斜纹",
    pitch: "45° 细斜纹，像老电视的扫描线",
    vars: {
      "--texture": "repeating-linear-gradient(45deg, rgba(var(--overlay),.045) 0 1px, transparent 1px 6px)",
      "--texture-opacity": "1",
      "--texture-size": "auto",
    },
  },
];

export const DEFAULT_TEXTURE = "auto";

export function findTexture(code: string | null | undefined): Texture | undefined {
  return TEXTURES.find((t) => t.code === code);
}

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
