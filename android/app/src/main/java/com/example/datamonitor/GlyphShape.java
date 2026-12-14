package com.example.datamonitor;

import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Paint;
import android.graphics.Rect;

import java.util.ArrayList;
import java.util.Collections;
import java.util.Comparator;
import java.util.List;

/**
 * 单字结构分析（不依赖 OCR）。
 *
 * 为什么需要它：
 * 用户框选的区域往往不只是「一个数字」，而是「0点」「8点」这种数字 + 中文的组合。
 * 把整块图丢给 OCR 时，「点」的四点底会被读成 4、卜字头会被读成 1，于是同一帧既出现
 * 「0」又出现「4」，投票平票 → 整期判「需复核」不写数据。真机上红 0 反复失败就是这个原因。
 *
 * 做法：
 *   1) 先算「相对邻域均值的偏差」，用 |偏差| 的 80% 分位当阈值（只保留对比最强的笔画），
 *      亮字/暗字两种极性都试，谁的判读更自信就用谁；
 *   2) 连通域 + 碎片合并，剔除贴边的大块背景、过宽的块；
 *   3) 只挑「置信度接近最高」的字里最左边那个（数字总在「点」的左边）；
 *   4) 用闭合环的数量与位置判数字：0 一个居中大环、6 环偏上、9 环偏下、8 两个环、4 没有环。
 *
 * 这套规则用真机截图的「8点」「0点」两种选区（紧框/松框）实际跑过，结果稳定。
 */
final class GlyphShape {

    private GlyphShape() {}

    /** 一个字的结构特征与判读结果 */
    static final class Glyph {
        Rect box = new Rect();     // 在入参 wide 里的坐标
        int w, h;
        boolean[] mask;            // true = 笔画（box 大小）
        int holes;                 // 闭合孔洞数
        double holeRatio;          // 最大孔洞面积 / box 面积
        double holeCx, holeCy;     // 最大孔洞质心（相对 box 的 0..1）
        double fill;               // 笔画占 box 的比例
        boolean loop;              // 至少有一个闭合环
        int digit = -1;            // 结构判读的数字，-1 = 不敢判
        int confidence = 0;        // 0..100
        boolean[] inkRef;          // 这张掩码来自哪一版极性（仅内部用）
    }

    private static final class Comp {
        int l, t, r, b, area;
        int h() { return b - t + 1; }
        int w() { return r - l + 1; }
    }

    static Glyph pick(Bitmap wide, Rect exact) {
        if (wide == null) return null;
        Rect ex = exact == null ? new Rect(0, 0, wide.getWidth(), wide.getHeight()) : new Rect(exact);
        if (!ex.intersect(0, 0, wide.getWidth(), wide.getHeight())) return null;
        final int w = ex.width(), h = ex.height();
        if (w < 8 || h < 8) return null;

        int[] px = new int[w * h];
        try {
            wide.getPixels(px, 0, w, ex.left, ex.top, w, h);
        } catch (Throwable t) {
            return null;
        }

        int minSide = Math.min(w, h);
        int radius = Math.max(5, Math.min(24, Math.round(minSide * 0.14f)));
        int[] sdev = devMap(px, w, h, radius);
        final int k = Math.max(9, Math.min(30, quantileDev(sdev, 0.80)));

        Glyph best = null;
        for (int pass = 0; pass < 2; pass++) {
            boolean bright = pass == 0;
            boolean[] ink = new boolean[px.length];
            int inkN = 0;
            for (int i = 0; i < px.length; i++) {
                boolean on = bright ? sdev[i] >= k : -sdev[i] >= k;
                ink[i] = on;
                if (on) inkN++;
            }
            if (inkN < 12) continue;

            Glyph g = analyze(ink, w, h);
            if (g == null) continue;
            if (best == null || g.confidence > best.confidence) {
                best = g;
                best.inkRef = ink;
            }
        }
        if (best == null) return null;

        // 还原到 wide 坐标系
        best.box.offset(ex.left, ex.top);
        return best;
    }

    /** 在给定极性的墨迹图里挑「最像数字」的那个字 */
    private static Glyph analyze(boolean[] ink, int w, int h) {
        List<Comp> comps = components(ink, w, h);
        if (comps.isEmpty()) return null;

        List<Comp> parts = new ArrayList<>();
        int maxH = 0;
        for (Comp c : comps) {
            if (c.area < 8 || c.h() < 4 || c.w() < 2) continue;
            // 贴边的基本都是背景色块/面板边框
            if (c.l <= 0 || c.t <= 0 || c.r >= w - 1 || c.b >= h - 1) continue;
            if (c.w() / (float) c.h() > 1.35f) continue;         // 太宽，不是单个字
            if ((long) c.w() * c.h() > (long) w * h * 0.65) continue;  // 太大，是背景
            if (c.h() > maxH) maxH = c.h();
            parts.add(c);
        }
        if (parts.isEmpty()) return null;

        // 只合并「明显是同一个字的碎片」；合并后不能变成过宽的一条
        Collections.sort(parts, new Comparator<Comp>() {
            @Override public int compare(Comp a, Comp b) { return a.l - b.l; }
        });
        List<Comp> glyphs = new ArrayList<>();
        for (Comp c : parts) {
            Comp hit = null;
            for (Comp g : glyphs) {
                int ovx = Math.min(g.r, c.r) - Math.max(g.l, c.l) + 1;
                int ovy = Math.min(g.b, c.b) - Math.max(g.t, c.t) + 1;
                if (ovx <= 0 || ovy <= 0) continue;
                int small = Math.min(c.area, g.area), big = Math.max(c.area, g.area);
                int hDiff = Math.abs(c.h() - g.h());
                boolean fragment = small <= big * 0.5 || hDiff >= Math.max(3, Math.round(0.30f * Math.max(c.h(), g.h())));
                if (!fragment) continue;
                int nl = Math.min(g.l, c.l), nr = Math.max(g.r, c.r);
                int nt = Math.min(g.t, c.t), nb = Math.max(g.b, c.b);
                if ((nr - nl + 1) > 1.35f * (nb - nt + 1)) continue;   // 合起来太宽 → 不合并
                hit = g;
                break;
            }
            if (hit == null) {
                Comp g = new Comp();
                g.l = c.l; g.t = c.t; g.r = c.r; g.b = c.b; g.area = c.area;
                glyphs.add(g);
            } else {
                hit.l = Math.min(hit.l, c.l);
                hit.r = Math.max(hit.r, c.r);
                hit.t = Math.min(hit.t, c.t);
                hit.b = Math.max(hit.b, c.b);
                hit.area += c.area;
            }
        }

        List<Glyph> cands = new ArrayList<>();
        int maxConf = -1;
        for (Comp g : glyphs) {
            if (g.h() < maxH * 0.6f || g.w() < 3 || g.h() < 6) continue;
            Glyph gl = features(ink, w, g);
            if (gl == null) continue;
            gl.inkRef = ink;
            cands.add(gl);
            if (gl.confidence > maxConf) maxConf = gl.confidence;
        }
        if (cands.isEmpty()) return null;

        // 置信度接近最高的字里取最左（数字总在「点」左边）
        Glyph best = null;
        for (Glyph g : cands) {
            if (g.confidence < maxConf - 5) continue;
            if (best == null || g.box.left < best.box.left) best = g;
        }
        return best;
    }

    /**
     * 把某个字单独裁出来：白底黑字 + 四周留白 + 放大。
     * 留白很关键——ML Kit / Tesseract 对「贴着图像边界的字形」都容易漏读。
     */
    static Bitmap isolate(Bitmap wide, Glyph g, float scale, int padPct) {
        if (wide == null || g == null || g.mask == null) return null;
        try {
            int bw = g.w, bh = g.h;
            if (bw < 2 || bh < 2) return null;
            int[] src = new int[bw * bh];
            for (int i = 0; i < src.length; i++) {
                src[i] = (i < g.mask.length && g.mask[i]) ? 0xFF000000 : 0xFFFFFFFF;
            }
            Bitmap raw = Bitmap.createBitmap(src, bw, bh, Bitmap.Config.ARGB_8888);
            float s = Math.max(1f, Math.min(scale, 6f));
            int sw = Math.max(4, Math.round(bw * s)), sh = Math.max(4, Math.round(bh * s));
            Bitmap scaled = Bitmap.createScaledBitmap(raw, sw, sh, true);
            if (scaled != raw) raw.recycle();

            int pad = Math.max(6, Math.round(sh * (Math.max(10, Math.min(padPct, 80)) / 100f)));
            Bitmap out = Bitmap.createBitmap(sw + pad * 2, sh + pad * 2, Bitmap.Config.ARGB_8888);
            Canvas cv = new Canvas(out);
            cv.drawColor(Color.WHITE);
            cv.drawBitmap(scaled, pad, pad, new Paint(Paint.FILTER_BITMAP_FLAG));
            scaled.recycle();
            return out;
        } catch (Throwable t) {
            return null;
        }
    }

    // ---------------------------------------------------------------- 结构特征

    private static List<Comp> components(boolean[] ink, int w, int h) {
        List<Comp> comps = new ArrayList<>();
        int[] label = new int[ink.length];
        int[] stack = new int[ink.length];
        for (int i = 0; i < ink.length; i++) {
            if (!ink[i] || label[i] != 0) continue;
            int id = comps.size() + 1;
            int sp = 0;
            stack[sp++] = i;
            label[i] = id;
            Comp c = new Comp();
            c.l = w; c.t = h; c.r = -1; c.b = -1;
            while (sp > 0) {
                int p = stack[--sp];
                int x = p % w, y = p / w;
                c.area++;
                if (x < c.l) c.l = x;
                if (x > c.r) c.r = x;
                if (y < c.t) c.t = y;
                if (y > c.b) c.b = y;
                for (int dy = -1; dy <= 1; dy++) {
                    int ny = y + dy;
                    if (ny < 0 || ny >= h) continue;
                    for (int dx = -1; dx <= 1; dx++) {
                        int nx = x + dx;
                        if (nx < 0 || nx >= w) continue;
                        int q = ny * w + nx;
                        if (ink[q] && label[q] == 0) { label[q] = id; stack[sp++] = q; }
                    }
                }
            }
            comps.add(c);
        }
        return comps;
    }

    private static Glyph features(boolean[] ink, int w, Comp box) {
        int bw = box.w(), bh = box.h();
        if (bw < 3 || bh < 3) return null;

        Glyph g = new Glyph();
        g.box = new Rect(box.l, box.t, box.r + 1, box.b + 1);
        g.w = bw;
        g.h = bh;
        g.mask = new boolean[bw * bh];
        int inkN = 0;
        for (int y = 0; y < bh; y++) {
            for (int x = 0; x < bw; x++) {
                boolean on = ink[(box.t + y) * w + (box.l + x)];
                g.mask[y * bw + x] = on;
                if (on) inkN++;
            }
        }
        g.fill = inkN / (double) (bw * bh);

        // 孔洞 = 从边界灌不进去的背景区域
        boolean[] seen = new boolean[bw * bh];
        int[] stack = new int[bw * bh];
        int sp = 0;
        for (int x = 0; x < bw; x++) {
            int a = x, b = (bh - 1) * bw + x;
            if (!g.mask[a] && !seen[a]) { seen[a] = true; stack[sp++] = a; }
            if (!g.mask[b] && !seen[b]) { seen[b] = true; stack[sp++] = b; }
        }
        for (int y = 0; y < bh; y++) {
            int a = y * bw, b = y * bw + bw - 1;
            if (!g.mask[a] && !seen[a]) { seen[a] = true; stack[sp++] = a; }
            if (!g.mask[b] && !seen[b]) { seen[b] = true; stack[sp++] = b; }
        }
        while (sp > 0) {
            int p = stack[--sp];
            int x = p % bw, y = p / bw;
            if (x > 0) { int q = p - 1; if (!g.mask[q] && !seen[q]) { seen[q] = true; stack[sp++] = q; } }
            if (x < bw - 1) { int q = p + 1; if (!g.mask[q] && !seen[q]) { seen[q] = true; stack[sp++] = q; } }
            if (y > 0) { int q = p - bw; if (!g.mask[q] && !seen[q]) { seen[q] = true; stack[sp++] = q; } }
            if (y < bh - 1) { int q = p + bw; if (!g.mask[q] && !seen[q]) { seen[q] = true; stack[sp++] = q; } }
        }

        int minHole = Math.max(3, Math.round(bw * bh * 0.012f));
        int holes = 0, bigArea = 0;
        double bigCx = 0, bigCy = 0;
        for (int i = 0; i < g.mask.length; i++) {
            if (g.mask[i] || seen[i]) continue;
            int cnt = 0;
            double sx = 0, sy = 0;
            int ls = 0;
            stack[ls++] = i;
            seen[i] = true;
            while (ls > 0) {
                int p = stack[--ls];
                int x = p % bw, y = p / bw;
                cnt++;
                sx += x;
                sy += y;
                if (x > 0) { int q = p - 1; if (!g.mask[q] && !seen[q]) { seen[q] = true; stack[ls++] = q; } }
                if (x < bw - 1) { int q = p + 1; if (!g.mask[q] && !seen[q]) { seen[q] = true; stack[ls++] = q; } }
                if (y > 0) { int q = p - bw; if (!g.mask[q] && !seen[q]) { seen[q] = true; stack[ls++] = q; } }
                if (y < bh - 1) { int q = p + bw; if (!g.mask[q] && !seen[q]) { seen[q] = true; stack[ls++] = q; } }
            }
            if (cnt < minHole) continue;
            holes++;
            if (cnt > bigArea) {
                bigArea = cnt;
                bigCx = sx / cnt / bw;
                bigCy = sy / cnt / bh;
            }
        }
        g.holes = holes;
        g.loop = holes > 0;
        g.holeRatio = bigArea / (double) (bw * bh);
        g.holeCx = bigCx;
        g.holeCy = bigCy;

        classify(g);
        return g;
    }

    /**
     * 结构判读。只判「结构足够明确」的情况，模棱两可就返回 -1 交给 OCR 投票。
     *   0 / 6 / 9：各 1 个闭合环，区别在环的位置（0 居中、6 偏上、9 偏下）
     *   8：2 个闭合环
     *   4 / 2 / 3 / 5 / 7：没有闭合环，本方法不判；但「有没有环」足以在 0 与 4 平票时定案
     */
    private static void classify(Glyph g) {
        double aspect = g.w / (double) Math.max(1, g.h);
        if (g.holes >= 2) {
            g.digit = 8;
            g.confidence = g.holeRatio > 0.03 ? 72 : 55;
            return;
        }
        if (g.holes == 1) {
            boolean big = g.holeRatio >= 0.14;
            boolean centeredX = Math.abs(g.holeCx - 0.5) <= 0.26;
            if (big && centeredX && g.holeCy >= 0.40 && g.holeCy <= 0.62) {
                g.digit = 0;
                g.confidence = g.holeRatio >= 0.24 ? 86 : 74;
                return;
            }
            if (g.holeCy < 0.42) { g.digit = 6; g.confidence = 60; return; }
            if (g.holeCy > 0.58) { g.digit = 9; g.confidence = 60; return; }
            if (big && centeredX) { g.digit = 0; g.confidence = 70; return; }
            return;
        }
        if (aspect <= 0.42 && g.fill >= 0.35) {
            g.digit = 1;
            g.confidence = 55;
        }
    }

    // ---------------------------------------------------------------- 工具

    private static int[] devMap(int[] px, int w, int h, int radius) {
        int[] lum = new int[px.length];
        for (int i = 0; i < px.length; i++) {
            int c = px[i];
            lum[i] = (((c >> 16) & 0xFF) * 299 + ((c >> 8) & 0xFF) * 587 + (c & 0xFF) * 114) / 1000;
        }
        int pad = radius;
        int pw = w + 2 * pad, ph = h + 2 * pad, stride = pw + 1;
        long[] integral = new long[(pw + 1) * (ph + 1)];
        for (int py = 0; py < ph; py++) {
            int sy = py - pad;
            if (sy < 0) sy = 0; else if (sy >= h) sy = h - 1;
            long rowSum = 0;
            int rowBase = (py + 1) * stride;
            int prevBase = py * stride;
            for (int pxx = 0; pxx < pw; pxx++) {
                int sx = pxx - pad;
                if (sx < 0) sx = 0; else if (sx >= w) sx = w - 1;
                rowSum += lum[sy * w + sx];
                integral[rowBase + pxx + 1] = integral[prevBase + pxx + 1] + rowSum;
            }
        }
        int[] dev = new int[px.length];
        int area = (2 * radius + 1) * (2 * radius + 1);
        for (int y = 0; y < h; y++) {
            int cy = y + pad, rTop = cy - radius, rBot = cy + radius + 1;
            for (int x = 0; x < w; x++) {
                int cx = x + pad, cL = cx - radius, cR = cx + radius + 1;
                long sum = integral[rBot * stride + cR]
                        - integral[rTop * stride + cR]
                        - integral[rBot * stride + cL]
                        + integral[rTop * stride + cL];
                double mean = sum / (double) area;
                int i = y * w + x;
                dev[i] = (int) Math.round((lum[i] - mean) * 100.0 / Math.max(8.0, mean));
            }
        }
        return dev;
    }

    /** |偏差| 的分位值：只保留对比最强的那部分像素当笔画 */
    private static int quantileDev(int[] sdev, double q) {
        int[] hist = new int[128];
        for (int d : sdev) hist[Math.min(127, Math.abs(d))]++;
        double goal = sdev.length * q;
        int run = 0;
        for (int k = 0; k < 128; k++) {
            run += hist[k];
            if (run >= goal) return k;
        }
        return 127;
    }
}
