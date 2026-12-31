/**
 * 主页背景图模板（需求 F-3.15）：12 张现成的电影感背景，不想传图的用户一键用。
 *
 * 刻意全部用 CSS 渐变 / 条纹拼出来，不落图片文件：
 * - 不占存储、不加工图片、手机上也不用等下载；
 * - 换视口不糊，跟背景图取景百分比（lib/cover-crop.ts）天然兼容；
 * - 想改哪张的色，只动这里一处。
 *
 * 每张给三层以内的渐变：底层压色 → 中层氛围（月晕/光柱/霞光）→ 顶层纹理（颗粒/格纹/齿孔）。
 * ink 表示这张偏暗还是偏亮，页面拿它决定标题要不要换深色字。
 */

export type CoverTemplate = {
  id: string;
  name: string;
  /** 一句话交代这张适合什么片子，选的时候不用猜 */
  note: string;
  /** 多个渐变叠起来，直接喂给 background-image */
  image: string;
  /** 顶层纹理的重复尺寸；不需要就留 undefined */
  size?: string;
  ink: "dark" | "light";
};

const GRAIN =
  "repeating-linear-gradient(0deg, rgba(255,255,255,.028) 0 1px, transparent 1px 2px)";

export const COVER_TEMPLATES: CoverTemplate[] = [
  {
    id: "t01",
    name: "黑底留白",
    note: "最省心的黑场，字压上去就清楚",
    ink: "dark",
    image: [
      "radial-gradient(120% 90% at 50% 38%, rgba(255,255,255,.10), transparent 62%)",
      "linear-gradient(180deg, #0c0c0e 0%, #141416 46%, #08080a 100%)",
      GRAIN,
    ].join(", "),
  },
  {
    id: "t02",
    name: "胶片颗粒",
    note: "颗粒感底，像没调色的胶片扫描",
    ink: "dark",
    image: [
      "radial-gradient(100% 80% at 50% 30%, rgba(150,120,80,.22), transparent 70%)",
      "linear-gradient(160deg, #191410 0%, #241c14 55%, #120e0b 100%)",
      "repeating-linear-gradient(90deg, rgba(255,255,255,.035) 0 1px, transparent 1px 3px)",
    ].join(", "),
  },
  {
    id: "t03",
    name: "分镜格纹",
    note: "手绘分镜本的格线，适合讲分镜的片子",
    ink: "dark",
    image: [
      "linear-gradient(180deg, rgba(12,12,14,.2), rgba(12,12,14,.75))",
      "repeating-linear-gradient(0deg, rgba(244,242,238,.10) 0 1px, transparent 1px 46px)",
      "repeating-linear-gradient(90deg, rgba(244,242,238,.10) 0 1px, transparent 1px 46px)",
      "linear-gradient(150deg, #1b1a18, #232120 60%, #141312)",
    ].join(", "),
    size: "auto, 46px 46px, 46px 46px, auto",
  },
  {
    id: "t04",
    name: "夜蓝月光",
    note: "蓝黑压底、上面一团月晕，夜景通用",
    ink: "dark",
    image: [
      "radial-gradient(circle at 22% 24%, rgba(226,235,255,.42), rgba(226,235,255,0) 26%)",
      "linear-gradient(200deg, #0d1626 0%, #16233c 52%, #070c15 100%)",
      GRAIN,
    ].join(", "),
  },
  {
    id: "t05",
    name: "橙霞",
    note: "橙红压地平线，日落/情绪片好用",
    ink: "dark",
    image: [
      "radial-gradient(90% 70% at 78% 84%, rgba(226,84,47,.62), transparent 62%)",
      "linear-gradient(200deg, #2b1109 0%, #6b2a14 46%, #160806 100%)",
      GRAIN,
    ].join(", "),
  },
  {
    id: "t06",
    name: "青灰港风",
    note: "90 年代港片那种青灰冷调",
    ink: "dark",
    image: [
      "radial-gradient(70% 60% at 70% 20%, rgba(150,210,214,.24), transparent 66%)",
      "linear-gradient(170deg, #10201f 0%, #1b2f31 48%, #0a1313 100%)",
      "repeating-linear-gradient(0deg, rgba(0,0,0,.18) 0 1px, transparent 1px 4px)",
    ].join(", "),
  },
  {
    id: "t07",
    name: "暗房红光",
    note: "只有一点红的暗房，压得住悬疑",
    ink: "dark",
    image: [
      "radial-gradient(circle at 18% 86%, rgba(226,40,30,.55), transparent 44%)",
      "linear-gradient(160deg, #14090a, #230b0c 55%, #070404)",
      GRAIN,
    ].join(", "),
  },
  {
    id: "t08",
    name: "雨夜霓虹",
    note: "紫蓝光斑，赛博/现代都市调",
    ink: "dark",
    image: [
      "radial-gradient(circle at 78% 30%, rgba(126,88,255,.45), transparent 34%)",
      "radial-gradient(circle at 22% 68%, rgba(0,168,255,.36), transparent 36%)",
      "linear-gradient(180deg, #0b0a18 0%, #161233 55%, #05040c 100%)",
    ].join(", "),
  },
  {
    id: "t09",
    name: "沙尘黄",
    note: "沙色低对比，西部/公路片底子",
    ink: "light",
    image: [
      "radial-gradient(100% 60% at 50% 100%, rgba(120,88,44,.55), transparent 70%)",
      "linear-gradient(180deg, #cfb185 0%, #b1906a 52%, #6f5638 100%)",
      "repeating-linear-gradient(0deg, rgba(0,0,0,.03) 0 1px, transparent 1px 3px)",
    ].join(", "),
  },
  {
    id: "t10",
    name: "深海水下",
    note: "蓝黑加一道光柱，安静到压抑",
    ink: "dark",
    image: [
      "linear-gradient(105deg, transparent 40%, rgba(190,225,255,.20) 46%, transparent 55%)",
      "radial-gradient(80% 50% at 50% 0%, rgba(90,170,215,.30), transparent 68%)",
      "linear-gradient(180deg, #061820 0%, #0a2635 60%, #030a10 100%)",
    ].join(", "),
  },
  {
    id: "t11",
    name: "胶片齿孔",
    note: "上下带齿孔的底片，讲拍摄/素材最贴",
    ink: "light",
    image: [
      "repeating-linear-gradient(90deg, rgba(20,14,10,.92) 0 7px, transparent 7px 15px)",
      "linear-gradient(180deg, rgba(20,14,10,.92) 0 12px, transparent 12px calc(100% - 12px), rgba(20,14,10,.92) calc(100% - 12px) 100%)",
      "linear-gradient(180deg, #d9c7a6 0%, #c0ab88 55%, #8d7856 100%)",
    ].join(", "),
    size: "15px 100%, 100% 100%, 100% 100%",
  },
  {
    id: "t12",
    name: "剧场幕布",
    note: "暗红帷幕，作品集封面感强",
    ink: "dark",
    image: [
      "repeating-linear-gradient(90deg, rgba(0,0,0,.28) 0 6px, transparent 6px 26px)",
      "radial-gradient(90% 80% at 50% 0%, rgba(226,84,47,.20), transparent 66%)",
      "linear-gradient(180deg, #2a090c 0%, #4a0f14 58%, #150405 100%)",
    ].join(", "),
  },
];

export const COVER_TEMPLATE_IDS = COVER_TEMPLATES.map((t) => t.id);

export function findTemplate(id: string | null | undefined): CoverTemplate | null {
  if (!id) return null;
  return COVER_TEMPLATES.find((t) => t.id === id) ?? null;
}
