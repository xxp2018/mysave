import type { CSSProperties } from "react";

/**
 * 播放器跟着成片画幅走。
 *
 * 以前所有片子都塞进「手机大小」的 430px 竖框里：9:16 的要被 `max-height` 压扁（上下补黑边），
 * 16:9 的更惨 —— 只有 242px 高，看起来像缩略图。这里按 `videos.width/height` 反推：
 * - 横屏 / 方画幅：宽度放到内容列，最高 880px，高度自然跟着画幅
 * - 竖屏：仍然「手机大小」（≤430px），但宽度同时受 `74dvh * 宽高比` 约束，
 *   这样高度不会超过视口，也就不需要 `max-height` 去裁，黑边自然消失
 */
export interface FrameFit {
  width: number | null;
  height: number | null;
  /** 宽 / 高 */
  ar: number;
  /** 人话画幅，如 "9:16"、"16:9"、"4:3" */
  ratioLabel: string;
  orientation: "竖屏" | "横屏" | "方画幅";
  landscape: boolean;
  /** 给播放器外壳的内联样式（只设 maxWidth） */
  style: CSSProperties;
}

function gcd(a: number, b: number): number {
  return b === 0 ? a : gcd(b, a % b);
}

function ratioLabelOf(w: number | null, h: number | null, ar: number): string {
  if (w && h) {
    const g = gcd(w, h);
    const rw = w / g;
    const rh = h / g;
    // 1080×1920 → 9:16；1920×1080 → 16:9；只有约到小数不太离谱时才用整数比
    if (rw <= 64 && rh <= 64) return `${rw}:${rh}`;
  }
  if (Math.abs(ar - 1) < 0.02) return "1:1";
  return ar >= 1 ? `${ar.toFixed(2)}:1` : `1:${(1 / ar).toFixed(2)}`;
}

export function fitFrame(
  width?: number | null,
  height?: number | null,
  opts: { portraitMax?: number; landscapeMax?: number; heightBudget?: string } = {},
): FrameFit {
  const { portraitMax = 430, landscapeMax = 880, heightBudget = "74dvh" } = opts;
  const w = width && width > 0 ? Math.round(width) : null;
  const h = height && height > 0 ? Math.round(height) : null;
  const ar = w && h ? w / h : 9 / 16;
  const landscape = ar >= 1.15;
  const square = Math.abs(ar - 1) < 0.15;

  const maxWidth = landscape
    ? `min(100%, ${landscapeMax}px)`
    : `min(100%, ${portraitMax}px, calc(${heightBudget} * ${ar.toFixed(4)}))`;

  return {
    width: w,
    height: h,
    ar,
    ratioLabel: ratioLabelOf(w, h, ar),
    orientation: landscape ? "横屏" : square ? "方画幅" : "竖屏",
    landscape,
    style: { maxWidth },
  };
}
