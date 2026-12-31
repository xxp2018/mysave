/**
 * 背景图取景位置（需求 F-3.11：上传后直接拖拽裁切，实时预览手机/桌面）。
 *
 * 库里只存一个参数，不存裁好的图 —— 换视口比例、换模板都不会毁构图。
 * 取值两种：
 *   - 老数据 / 预设：top / center / bottom（存量的三段式，仍然认）
 *   - 拖拽结果：y0 – y100，纵向取景百分比（y0 = 图顶对齐容器顶）
 */

const PRESET_Y: Record<string, number> = { top: 12, center: 45, bottom: 88 };

const clamp = (n: number) => Math.max(0, Math.min(100, n));

export const CROP_PRESETS = [
  { key: "top", label: "上部" },
  { key: "center", label: "居中" },
  { key: "bottom", label: "下部" },
] as const;

/** 取景位置 → 纵向百分比；脏值一律退回居中，主页不能因为一个坏参数就歪掉 */
export function cropY(crop: string | null | undefined): number {
  const raw = (crop ?? "").trim().toLowerCase();
  const m = /^y(\d{1,3})$/.exec(raw);
  if (m) return clamp(Number(m[1]));
  return PRESET_Y[raw] ?? 45;
}

/** 纵向百分比 → 入库值 */
export function cropValue(y: number): string {
  return `y${clamp(Math.round(y))}`;
}

/** 给 background-position / object-position 用 */
export function coverPosition(crop: string | null | undefined): string {
  return `center ${cropY(crop)}%`;
}

/** 资料页上的一句话读数，让用户知道「现在取的是图哪一段」 */
export function cropReadout(crop: string | null | undefined): string {
  const y = cropY(crop);
  if (y <= 20) return "取图上段";
  if (y >= 75) return "取图下段";
  if (y >= 40 && y <= 55) return "取图中段";
  return `纵向 ${Math.round(y)}%`;
}
