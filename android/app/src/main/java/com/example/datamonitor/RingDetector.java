package com.example.datamonitor;

/**
 * 字形闭合环（孔洞）检测：从笔画掩码里量出闭合环的数量、大小与位置。
 *
 * 纯 Java、无 Android 依赖 —— 从 GlyphShape 拆出来是为了能在桌面 / CI 上直接编译跑回归
 * （tests/v209-open-ring-trend.test.js 会用真实截图掩码与合成掩码直接验证探测策略）。
 *
 * 为什么不能只看「原图 + 膨胀 1px」：
 *   圆体 / 粗体字形在环的收笔处（9 的右下、6 的左上、0 的收口）常常留一条 2~3px 的缝，
 *   笔画本身没连上 —— 原图围不出环，膨胀 1px 也封不住 3px 的缝。
 *   于是 9 被当成「没有环」，6/9 环位裁决整个缺席，只剩 OCR / 模板猜：
 *   真机红 9（67×99、fill 0.415、模板 9=0.655 / 6=0.481）就是这样被写成 6 的。
 *
 * 兜底策略（只在常规两级都找不到环时才触发，不改变已有判读）：
 *   继续膨胀到 2px、3px 把缝封上，但只认「孔洞面积 ≥ 字框 10%」的大孔。
 *   用闭运算（膨胀后再腐蚀）不行：环内白底会被一起填掉，环反而消失。
 *   用合成字体（3 字体 × 大小 28~120）实测：无环数字 1/2/3/5/7 在膨胀 2~3px 后
 *   就算挤出假孔，面积占比也 ≤ 4.5%；而真开口环封上后 ≥ 15%，10% 的门槛两边都留足余量。
 */
final class RingDetector {

    /** 一个掩码里的孔洞统计 */
    static final class Stats {
        int holes;                      // 面积达标的孔洞个数
        int bigArea;                    // 最大孔洞面积（像素）
        int bigTop = -1, bigBot = -1;   // 最大孔洞的上下边界（行号）
        double cx, cy;                  // 最大孔洞质心（相对字框 0..1）
    }

    /** 常规孔洞面积下限：字框的 1.2%（再小的当噪点） */
    static final double MIN_HOLE_RATIO = 0.012;
    /** 深层膨胀（封开口环）的孔洞面积下限：字框的 10% */
    static final double DEEP_HOLE_RATIO = 0.10;
    /** 常规两级（原图 / 膨胀 1px）找不到环时，最多继续膨胀到 3px */
    static final int DEEP_MAX_STEP = 3;

    private RingDetector() {}

    /**
     * 探测闭合环：原图与膨胀 1px 各算一次（取环数多的那次，补 1px 的缝）；
     * 两次都没环时继续膨胀到 2~3px 找「大孔」（补 2~3px 的收笔缝）。
     * 返回的 Stats 没有孔时 holes=0、bigArea=0。
     */
    static Stats detect(boolean[] mask, int bw, int bh) {
        if (mask == null || mask.length < bw * bh || bw < 3 || bh < 3) return new Stats();
        Stats raw = stats(mask, bw, bh, MIN_HOLE_RATIO);
        boolean[] one = dilate(mask, bw, bh);
        Stats d1 = stats(one, bw, bh, MIN_HOLE_RATIO);
        Stats use = d1.holes > raw.holes ? d1 : raw;
        if (use.holes > 0) return use;
        boolean[] cur = one;
        for (int step = 2; step <= DEEP_MAX_STEP; step++) {
            cur = dilate(cur, bw, bh);
            Stats deep = stats(cur, bw, bh, DEEP_HOLE_RATIO);
            if (deep.holes > 0) return deep;
        }
        return use;
    }

    /** 3×3 膨胀：把断开的笔画连起来，缝隙里的环才认得出来 */
    static boolean[] dilate(boolean[] mask, int bw, int bh) {
        boolean[] out = new boolean[mask.length];
        for (int y = 0; y < bh; y++) {
            for (int x = 0; x < bw; x++) {
                int i = y * bw + x;
                if (mask[i]) { out[i] = true; continue; }
                boolean on = false;
                for (int dy = -1; dy <= 1 && !on; dy++) {
                    int ny = y + dy;
                    if (ny < 0 || ny >= bh) continue;
                    for (int dx = -1; dx <= 1; dx++) {
                        int nx = x + dx;
                        if (nx < 0 || nx >= bw) continue;
                        if (mask[ny * bw + nx]) { on = true; break; }
                    }
                }
                out[i] = on;
            }
        }
        return out;
    }

    /**
     * 从边界灌不进去的背景连通块就是孔洞（闭合环的内部）。
     * 只统计面积 ≥ 字框面积 × minRatio 的块；最大的那块记录面积、上下边界与质心。
     */
    static Stats stats(boolean[] mask, int bw, int bh, double minRatio) {
        Stats out = new Stats();
        boolean[] seen = new boolean[mask.length];
        int[] stack = new int[mask.length];
        int sp = 0;
        for (int x = 0; x < bw; x++) {
            int a = x, b = (bh - 1) * bw + x;
            if (!mask[a] && !seen[a]) { seen[a] = true; stack[sp++] = a; }
            if (!mask[b] && !seen[b]) { seen[b] = true; stack[sp++] = b; }
        }
        for (int y = 0; y < bh; y++) {
            int a = y * bw, b = y * bw + bw - 1;
            if (!mask[a] && !seen[a]) { seen[a] = true; stack[sp++] = a; }
            if (!mask[b] && !seen[b]) { seen[b] = true; stack[sp++] = b; }
        }
        while (sp > 0) {
            int p = stack[--sp];
            int x = p % bw, y = p / bw;
            if (x > 0) { int q = p - 1; if (!mask[q] && !seen[q]) { seen[q] = true; stack[sp++] = q; } }
            if (x < bw - 1) { int q = p + 1; if (!mask[q] && !seen[q]) { seen[q] = true; stack[sp++] = q; } }
            if (y > 0) { int q = p - bw; if (!mask[q] && !seen[q]) { seen[q] = true; stack[sp++] = q; } }
            if (y < bh - 1) { int q = p + bw; if (!mask[q] && !seen[q]) { seen[q] = true; stack[sp++] = q; } }
        }

        int minHole = Math.max(3, (int) Math.round(bw * bh * minRatio));
        for (int i = 0; i < mask.length; i++) {
            if (mask[i] || seen[i]) continue;
            int cnt = 0;
            double sx = 0, sy = 0;
            int minY = bh, maxY = -1;
            int ls = 0;
            stack[ls++] = i;
            seen[i] = true;
            while (ls > 0) {
                int p = stack[--ls];
                int x = p % bw, y = p / bw;
                cnt++;
                sx += x;
                sy += y;
                if (y < minY) minY = y;
                if (y > maxY) maxY = y;
                if (x > 0) { int q = p - 1; if (!mask[q] && !seen[q]) { seen[q] = true; stack[ls++] = q; } }
                if (x < bw - 1) { int q = p + 1; if (!mask[q] && !seen[q]) { seen[q] = true; stack[ls++] = q; } }
                if (y > 0) { int q = p - bw; if (!mask[q] && !seen[q]) { seen[q] = true; stack[ls++] = q; } }
                if (y < bh - 1) { int q = p + bw; if (!mask[q] && !seen[q]) { seen[q] = true; stack[ls++] = q; } }
            }
            if (cnt < minHole) continue;
            out.holes++;
            if (cnt > out.bigArea) {
                out.bigArea = cnt;
                out.bigTop = minY;
                out.bigBot = maxY;
                out.cx = sx / cnt / bw;
                out.cy = sy / cnt / bh;
            }
        }
        return out;
    }
}
