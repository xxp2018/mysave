package com.example.datamonitor;

import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Paint;
import android.graphics.Rect;
import android.graphics.Typeface;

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
 *   4) 用闭合环的数量与位置判数字：0 一个居中大环、**9 环偏上、6 环偏下**（9 就是 6 的上下翻转）、
 *      8 两个环、4 没有环（个别字体 4 的三角孔也是环，用模板匹配排除）；
 *   5) 没有环的 2/3/5/7 交给模板匹配（18×24 覆盖率网格与三种粗体模板比 IoU）。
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
        int matchDigit = -1;       // 模板匹配的数字
        int matchSecond = -1;      // 模板匹配第二像的数字
        float[] per = null;        // 每个数字的最佳相似度（0..9）
        float matchScore = 0f;     // 与最佳模板的相似度（0..1）
        float matchMargin = 0f;    // 最佳与次佳的差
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

        // 选字：数字永远比「点」窄，也从不是一块实心方片。
        //   ① 只留「竖着的、不是实心块」的候选（「点」的宽高比通常 >1.2，色条/边框填得很满）；
        //   ② 其中取够高的（≥ 最大字高 70%）；
        //   ③ 最后取最左的那个 —— 「3点」里数字在左、点在右。
        Glyph best = null;
        for (Glyph g : cands) {
            double aspect = g.w / (double) Math.max(1, g.h);
            if (aspect > 1.0) continue;
            if (g.fill > 0.86) continue;
            if (g.h < maxH * 0.70f) continue;
            if (best == null || g.box.left < best.box.left) best = g;
        }
        if (best != null) return best;

        // 兜底：老规则（判读最自信的那批里取最左）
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

        // 孔洞：原掩码 + 「膨胀 1px」的掩码各算一次，取环数多的那次。
        // 笔画细、有抗锯齿时，环上只要缺一个像素就不算「闭合」，8 会被当成无环的 3/2/5；
        // 膨胀一下正好补上这种 1px 的缝（0 的大环哪怕缩了一圈也还是环）。
        HoleStats hs = holeStats(g.mask, bw, bh);
        HoleStats hd = holeStats(dilate(g.mask, bw, bh), bw, bh);
        HoleStats use = hd.holes > hs.holes ? hd : hs;
        g.holes = use.holes;
        g.loop = use.holes > 0;
        g.holeRatio = use.bigArea / (double) (bw * bh);
        g.holeCx = use.cx;
        g.holeCy = use.cy;

        matchDigit(g);   // 模板匹配：与 OCR 完全独立的第二条判读路径
        classify(g);
        return g;
    }

    /** 孔洞统计结果 */
    private static final class HoleStats {
        int holes;
        int bigArea;
        double cx, cy;
    }

    /** 从边界灌不进去的背景区域就是孔洞（闭合环的内部） */
    private static HoleStats holeStats(boolean[] mask, int bw, int bh) {
        HoleStats out = new HoleStats();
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

        int minHole = Math.max(3, Math.round(bw * bh * 0.012f));
        for (int i = 0; i < mask.length; i++) {
            if (mask[i] || seen[i]) continue;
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
                if (x > 0) { int q = p - 1; if (!mask[q] && !seen[q]) { seen[q] = true; stack[ls++] = q; } }
                if (x < bw - 1) { int q = p + 1; if (!mask[q] && !seen[q]) { seen[q] = true; stack[ls++] = q; } }
                if (y > 0) { int q = p - bw; if (!mask[q] && !seen[q]) { seen[q] = true; stack[ls++] = q; } }
                if (y < bh - 1) { int q = p + bw; if (!mask[q] && !seen[q]) { seen[q] = true; stack[ls++] = q; } }
            }
            if (cnt < minHole) continue;
            out.holes++;
            if (cnt > out.bigArea) {
                out.bigArea = cnt;
                out.cx = sx / cnt / bw;
                out.cy = sy / cnt / bh;
            }
        }
        return out;
    }

    /** 3×3 膨胀：把断开的笔画连起来，缝隙里的环才认得出来 */
    private static boolean[] dilate(boolean[] mask, int bw, int bh) {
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

    // ---------------------------------------------------------------- 模板匹配

    private static final int GW = 18, GH = 24;        // 归一化网格
    private static volatile float[][][] TPL;          // [数字][字体][GW*GH]

    /**
     * 数字模板：用三种粗体把 0~9 画出来，裁到字框、归一化成 GW×GH 的覆盖率网格。
     * 只建一次（首次调用几毫秒），之后就是数组比大小。
     */
    private static float[][][] templates() {
        float[][][] t = TPL;
        if (t != null) return t;
        synchronized (GlyphShape.class) {
            t = TPL;
            if (t != null) return t;
            String[] fams = {"sans-serif", "serif", "monospace"};
            float[][][] out = new float[10][][];
            for (int d = 0; d <= 9; d++) {
                List<float[]> per = new ArrayList<>();
                for (String fam : fams) {
                    float[] g = renderTemplate(String.valueOf(d), fam);
                    if (g != null) per.add(g);
                }
                out[d] = per.toArray(new float[0][]);
            }
            t = out;
            TPL = t;
            return t;
        }
    }

    /** 把某个数字用指定字体画到 200×200 画布上，二值化后归一化 */
    private static float[] renderTemplate(String s, String family) {
        try {
            final int S = 200;
            Bitmap b = Bitmap.createBitmap(S, S, Bitmap.Config.ARGB_8888);
            Canvas c = new Canvas(b);
            c.drawColor(Color.WHITE);
            Paint p = new Paint(Paint.ANTI_ALIAS_FLAG);
            p.setTypeface(Typeface.create(family, Typeface.BOLD));
            p.setTextSize(158f);
            p.setColor(Color.BLACK);
            p.setTextAlign(Paint.Align.CENTER);
            c.drawText(s, S / 2f, S * 0.78f, p);
            int[] px = new int[S * S];
            b.getPixels(px, 0, S, 0, 0, S, S);
            b.recycle();
            boolean[] ink = new boolean[S * S];
            int l = S, t = S, r = -1, bo = -1;
            for (int y = 0; y < S; y++) {
                for (int x = 0; x < S; x++) {
                    int col = px[y * S + x];
                    int lum = (((col >> 16) & 0xFF) * 299 + ((col >> 8) & 0xFF) * 587 + (col & 0xFF) * 114) / 1000;
                    if (lum < 128) {
                        ink[y * S + x] = true;
                        if (x < l) l = x;
                        if (x > r) r = x;
                        if (y < t) t = y;
                        if (y > bo) bo = y;
                    }
                }
            }
            if (r < 0) return null;
            return grid(ink, S, l, t, r + 1, bo + 1);
        } catch (Throwable th) {
            return null;
        }
    }

    /** 把 [l,t,r,b) 范围内的墨迹按面积覆盖率压到 GW×GH */
    private static float[] grid(boolean[] ink, int stride, int l, int t, int r, int b) {
        int bw = r - l, bh = b - t;
        float[] g = new float[GW * GH];
        if (bw <= 0 || bh <= 0) return g;
        for (int gy = 0; gy < GH; gy++) {
            int y0 = t + (int) ((long) gy * bh / GH), y1 = t + (int) ((long) (gy + 1) * bh / GH);
            if (y1 <= y0) y1 = y0 + 1;
            for (int gx = 0; gx < GW; gx++) {
                int x0 = l + (int) ((long) gx * bw / GW), x1 = l + (int) ((long) (gx + 1) * bw / GW);
                if (x1 <= x0) x1 = x0 + 1;
                int c = 0, n = 0;
                for (int y = y0; y < y1; y++) {
                    for (int x = x0; x < x1; x++) { n++; if (ink[y * stride + x]) c++; }
                }
                g[gy * GW + gx] = n == 0 ? 0f : c / (float) n;
            }
        }
        return g;
    }

    /**
     * 和 0~9 的模板逐一比（IoU），取最像的那个。这一步完全不看 OCR 结果，
     * 所以能反过来纠正 OCR 的误读（例如 8 被读成 3、2 被读成 3）。
     * 每个数字取它三个字体模板里的最好成绩，避免字体数不同带来的偏袒。
     */
    private static void matchDigit(Glyph g) {
        float[][][] tpl = templates();
        if (g.mask == null) return;
        float[] v = grid(g.mask, g.w, 0, 0, g.w, g.h);
        float[] per = new float[10];
        for (int d = 0; d <= 9; d++) {
            float m = -1f;
            for (float[] t : tpl[d]) m = Math.max(m, iou(v, t));
            per[d] = m;
        }
        int d1 = -1, d2 = -1;
        float s1 = -1f, s2 = -1f;
        for (int d = 0; d <= 9; d++) {
            if (per[d] > s1) { s2 = s1; d2 = d1; s1 = per[d]; d1 = d; }
            else if (per[d] > s2) { s2 = per[d]; d2 = d; }
        }
        if (d1 < 0) return;
        g.matchDigit = d1;
        g.matchSecond = d2;
        g.per = per;
        g.matchScore = s1;
        g.matchMargin = Math.max(0f, s1 - Math.max(0f, s2));
    }

    private static float iou(float[] a, float[] b) {
        float inter = 0, uni = 0;
        for (int i = 0; i < a.length && i < b.length; i++) {
            float x = a[i], y = b[i];
            inter += Math.min(x, y);
            uni += Math.max(x, y);
        }
        return uni <= 0 ? 0 : inter / uni;
    }

    /**
     * 结构判读（先看环，再看模板匹配）：
     *   8：2 个闭合环（最硬的结构证据，可直接否掉 OCR 读出来的 3/0）
     *   0 / 6 / 9：1 个闭合环，区别在环的位置（0 居中、6 偏上、9 偏下）
     *   2 / 3 / 5 / 7：没有闭合环，靠模板匹配定（这两个数字 OCR 最容易互相读错）
     *   1：又窄又实心
     * 都不满足时返回 -1，把决定权交回 OCR 投票。
     */
    /**
     * 结构判读（闭合环 + 模板匹配互相校验）。
     *
     * 关键事实（之前搞反了，导致红 9 被读成红 6）：
     *   **9 的环在上面、6 的环在下面**（9 = 6 上下翻转），0 的环居中。
     *   真机「9点」实测：环质心 cy=0.33（偏上）、环面积占字框 0.175、模板 9 相似度 0.80（次佳差 0.13）。
     *
     * 另一处坑：亮字深底时，「暗极性」那一路会把数字周围的一圈背景当成墨迹，围出一个
     * 假环（环里正是数字本身），从而被误判成「居中大环 = 0」。所以判环前先看笔画占比
     * fill —— 真数字 0.4~0.65，光晕环只有 0.1~0.2，低于 0.28 就不认环。
     *
     * 判读顺序（越靠前越可信）：
     *   ① 两个环 → 8；
     *   ② 一个环 + 模板明确是 0/6/9 → 采模板（环只做佐证）；
     *   ③ 一个环 + 环居中且够大 → 0（但若模板的次佳是 4 且几乎打平，说明是「4 的三角孔」，不给意见）；
     *   ④ 一个环 + 环偏上 → 9、偏下 → 6（置信 72，低于覆写 OCR 的 78，只作旁证）；
     *   ⑤ 没有环 → 模板明确就用模板（2/3/5/7 只能靠它）。
     */
    private static void classify(Glyph g) {
        double aspect = g.w / (double) Math.max(1, g.h);
        boolean sure = g.matchDigit >= 0 && g.matchScore >= 0.58f && g.matchMargin >= 0.05f;
        // 笔画占比太低 = 反极性得到的「数字外圈光晕」，不是字
        boolean solid = g.fill >= 0.28;

        if (g.holes >= 2 && solid) {
            g.digit = 8;
            g.confidence = g.holeRatio > 0.03 ? 84 : 70;
            return;
        }
        if (g.holes == 1 && solid) {
            // ① 「大而居中的闭合环 = 0」必须先于模板匹配判定。
            // 0 的环面积占比明显大于 6/9（真机 9 约 0.175、0 通常 ≥0.20）且质心在字框正中；
            // 之前让模板先判，0 的环只要被裁/膨胀得稍偏上，模板 9 的 IoU 就会超过 0，
            // 直接把 0 判成 9 —— 这正是「蓝 0 偶发识别成 9」的根因。
            boolean centeredX = Math.abs(g.holeCx - 0.5) <= 0.26;
            boolean centeredY = g.holeCy >= 0.38 && g.holeCy <= 0.62;
            if (g.holeRatio >= 0.20 && centeredX && centeredY) {
                // 4 的三角孔也是一个环：模板 0 与 4 咬得很近时不硬判成 0
                if (sure && g.matchSecond == 4 && g.matchMargin < 0.06f) return;
                g.digit = 0;
                g.confidence = 84;
                return;
            }
            // ② 模板说 0/6/9 才采信：环偏上/偏下与模板结论一致才算数，
            //    避免模板把居中的 0 拉成 9/6。
            if (sure && (g.matchDigit == 0 || g.matchDigit == 6 || g.matchDigit == 9)) {
                boolean ringAgrees = (g.matchDigit == 0 && centeredY)   // 0 的环必须在中部，防止把偏上的 9 拉成 0
                        || (g.matchDigit == 9 && g.holeCy < 0.44)
                        || (g.matchDigit == 6 && g.holeCy > 0.56);
                if (ringAgrees) {
                    g.digit = g.matchDigit;
                    g.confidence = 62 + Math.min(26, Math.round(g.matchMargin * 120));
                    return;
                }
            }
            // ③ 环明显偏上 → 9、偏下 → 6（模板没给意见时）
            if (g.holeCy < 0.44) { g.digit = 9; g.confidence = 72; return; }
            if (g.holeCy > 0.56) { g.digit = 6; g.confidence = 72; return; }
            return;
        }
        // 没有环：模板匹配说了算
        if (sure) {
            g.digit = g.matchDigit;
            g.confidence = 58 + Math.min(26, Math.round(g.matchMargin * 110));
            return;
        }
        if (aspect <= 0.42 && g.fill >= 0.35 && (g.matchDigit < 0 || g.matchDigit == 1)) {
            g.digit = 1;
            g.confidence = 55;
        }
    }

    /**
     * 6 / 9 环位硬裁决。
     * 6 与 9 是同一个字形的上下翻转（9 的环在上、6 的环在下），OCR 和模板 IoU 对两者
     * 几乎一样像，都会把真 6 读成 9 —— 唯一可靠的硬事实是闭合环的位置。
     * 环明显偏下(cy≥0.60)→6、明显偏上(cy≤0.40)→9；中间区或证据不足返回 -1 交回投票。
     * 阈值比 classify 的 0.44/0.56 更严，避免把个别字体里环稍偏下的 9 误判成 6。
     */
    public static int ringVerdict69(Glyph g) {
        if (g == null || g.holes != 1 || g.holeRatio < 0.10) return -1;
        if (g.holeCy <= 0.40) return 9;
        if (g.holeCy >= 0.60) return 6;
        return -1;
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
