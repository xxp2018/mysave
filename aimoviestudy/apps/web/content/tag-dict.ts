/**
 * 四维受控标签（需求文档 6.8）：A 视觉 / B 题材 / C 技法 / D 情绪。
 *
 * 一条作品每个维度只挂一个，禁止自由输入 —— 否则三个月后平台上一千个同义标签，筛选直接报废。
 * 维度 A 的全量定义在 content/styles.ts（STYLES，14 种，风格馆就是它）；
 * 这里放 B / C / D 各先上 5 个（需求文档 M2 口径：各先上 3–5 个）。
 *
 * 约定：tags.slug 一律等于 code 的小写（a1 / b4 / c3 / d5），
 * 所以「这条标签属于哪个维度」看首字母就够，不需要额外建字段。
 */

import { STYLES } from "@/content/styles";

export type TagDim = "A" | "B" | "C" | "D";

export type TagDef = {
  code: string;
  /** 中文名，存进 tags.name 的就是「B4 犯罪 / 悬疑」这种写法 */
  name: string;
  dim: TagDim;
  /** 一句话告诉用户「怎么算这一档」 */
  note: string;
};

export const TAG_DIMS: { dim: TagDim; label: string; q: string; hint: string }[] = [
  { dim: "A", label: "视觉", q: "画面长什么样", hint: "写实、动画、复古、类型片，14 种" },
  { dim: "B", label: "题材", q: "故事是什么", hint: "先定类型，再想怎么拍" },
  { dim: "C", label: "技法", q: "怎么拍", hint: "机位、运动、剪辑节奏" },
  { dim: "D", label: "情绪", q: "什么感觉", hint: "观众看完心里剩下什么" },
];

/** B / C / D 三个维度各 5 个（A 见 STYLES） */
export const TAG_DICT: TagDef[] = [
  // ── B 题材 ─────────────────────────────────────────────
  { code: "B1", name: "武打 / 武侠", dim: "B", note: "有招式、有对打、胜负靠身体解决；爽点在节奏与招式清晰" },
  { code: "B4", name: "犯罪 / 悬疑", dim: "B", note: "有秘密、有追查、结尾翻一次；爽点在信息差" },
  { code: "B5", name: "爱情 / 青春", dim: "B", note: "两个人的距离比事件更重要；爽点在克制与遗憾" },
  { code: "B9", name: "奇幻 / 神话", dim: "B", note: "世界规则和现实不同，但规则要自洽；爽点在想象" },
  { code: "B10", name: "纪实 / 家庭", dim: "B", note: "像真发生过，情绪不外露；爽点在真实感" },

  // ── C 技法 ─────────────────────────────────────────────
  { code: "C1", name: "手持纪实", dim: "C", note: "呼吸感晃动、跟拍、允许构图不完美，换代入感" },
  { code: "C2", name: "固定机位", dim: "C", note: "机器不动，靠人在画面里进出制造变化" },
  { code: "C3", name: "一镜到底", dim: "C", note: "不剪，靠调度和走位换景别，最考验分镜" },
  { code: "C7", name: "第一人称 POV", dim: "C", note: "镜头就是角色的眼睛，观众被放进身体里" },
  { code: "C10", name: "慢动作", dim: "C", note: "放大的时间，用来放大一个动作或一个情绪点" },

  // ── D 情绪 ─────────────────────────────────────────────
  { code: "D1", name: "治愈", dim: "D", note: "看完松一口气，愿意相信明天还行" },
  { code: "D2", name: "压抑窒息", dim: "D", note: "看完胸口闷，空间挤、出口少" },
  { code: "D3", name: "荒诞", dim: "D", note: "逻辑正常但整体不对，笑完有点凉" },
  { code: "D4", name: "热血", dim: "D", note: "想起来干点什么，节奏推着你往前" },
  { code: "D5", name: "疏离孤独", dim: "D", note: "人在人群里但没连上，安静、留白多" },
];

/** 「视觉」维度的选项直接取风格馆的 14 种，标签与风格卡共用同一套 code */
export function optionsOfDim(dim: TagDim): { code: string; name: string; note: string }[] {
  if (dim === "A") return STYLES.map((s) => ({ code: s.code, name: s.name, note: s.mood }));
  return TAG_DICT.filter((t) => t.dim === dim).map((t) => ({ code: t.code, name: t.name, note: t.note }));
}

export function dimOfCode(code: string): TagDim | null {
  const c = code.trim().toUpperCase();
  if (/^A\d{1,2}$/.test(c)) return "A";
  return TAG_DICT.some((t) => t.code === c) ? (c[0] as TagDim) : null;
}

/** 按 code（B4）或 slug（b4）查一条标签；查不到返回 null，调用方据此忽略非法值 */
export function tagByCodeOrSlug(key: string): TagDef | null {
  const c = key.trim().toUpperCase();
  return TAG_DICT.find((t) => t.code === c) ?? null;
}

/** slug → 中文名（含维度 A，A 取 STYLES） */
export function labelOfSlug(slug: string): string | null {
  const s = slug.trim().toLowerCase();
  const style = STYLES.find((x) => x.code.toLowerCase() === s);
  if (style) return `${style.code} ${style.name}`;
  const def = TAG_DICT.find((t) => t.code.toLowerCase() === s);
  return def ? `${def.code} ${def.name}` : null;
}

/** 一条作品最多四个标签，每个维度一个；多余的按维度去重丢掉 */
export function normalizeTagCodes(input: unknown): string[] {
  const raw = Array.isArray(input) ? input : [];
  const seen = new Set<TagDim>();
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const code = item.trim().toUpperCase();
    const dim = dimOfCode(code);
    if (!dim || seen.has(dim)) continue;
    // A 维度必须在风格馆里真实存在
    if (dim === "A" && !STYLES.some((s) => s.code === code)) continue;
    if (dim !== "A" && !TAG_DICT.some((t) => t.code === code)) continue;
    seen.add(dim);
    out.push(code);
  }
  return out;
}

/** 标签 slug 列表 → 「A1 真人写实 · 电影数字」这种可读串 */
export function tagLabel(code: string): string {
  const c = code.trim().toUpperCase();
  const style = STYLES.find((s) => s.code === c);
  if (style) return `${style.code} ${style.name}`;
  const def = TAG_DICT.find((t) => t.code === c);
  return def ? `${def.code} ${def.name}` : c;
}
