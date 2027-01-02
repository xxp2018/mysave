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
        /** 最大孔洞「外接框」的上下边界与中心（相对 box 的 0..1）。
         *  质心会被孔洞形状带偏（环被笔画切掉一角就整体上移/下移），外接框中心稳定得多。 */
        double holeTopN = -1, holeBotN = -1, holeCyBox = -1;
        /** 环之外多出来的笔画：环以上的墨量 / 环以下的墨量。
         *  9 的圈在上、尾巴往下 → 下方墨多；6 的圈在下、提笔往上 → 上方墨多。
         *  这是与「环心高度」相互独立的第二份证据（一个看环、一个看环外的笔画）。 */
        int massAbove = 0, massBelow = 0;
        /** 字框顶部 20% / 底部 20% 两条横带里，墨迹的实际横向跨度（相对字宽 0..1）。
         *  9 的环顶横跨整个字宽、竖尾很窄 → 上宽下窄；6 正好反过来。
         *  这份证据与环的位置完全独立，用来防止「环心被抗锯齿/裁边带偏」时把 9 判成 6。 */
        double topBandW = 0, botBandW = 0;
        /** 最大孔洞的高度占字高比例（4 的三角孔很小，靠它排除） */
        double holeH = 0;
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

        Glyph best = pickChannel(px, w, h);
        if (best == null) return null;

        // 还原到 wide 坐标系
        best.box.offset(ex.left, ex.top);
        return best;
    }

    /** 在亮度通道的亮/暗极性里挑结构判读最自信的字形 */
    private static Glyph pickChannel(int[] px, int w, int h) {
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
        return best;
    }

    /**
     * 6/9 专用结构证据（v2.38 双向加固）：亮度通道之外再加「最大色道 max(R,G,B)」。
     * 黄色/红色数字在深色背景上亮度差很弱，亮度通道可能只切到边框残片（置信 0），
     * 最大色道对彩色墨迹天然敏感，能独立切出真实字形。只在两条通道给出一致的
     * 强 6/9 结构结论时采信；互相矛盾时返回 null（弃权交回 OCR），不硬猜。
     */
    static Glyph pick69(Bitmap wide, Rect exact) {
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
        int[] chroma = new int[px.length];
        for (int i = 0; i < px.length; i++) {
            int c = px[i];
            int v = Math.max((c >> 16) & 0xFF, Math.max((c >> 8) & 0xFF, c & 0xFF));
            chroma[i] = 0xFF000000 | (v << 16) | (v << 8) | v;
        }

        Glyph[] pool = new Glyph[]{
                pickChannel(px, w, h),
                pickChannel(chroma, w, h)
        };
        Glyph best = null;
        int verdict = -1;
        for (int i = 0; i < pool.length; i++) {
            Glyph g = pool[i];
            if (g == null || g.w < 8 || g.h < 8) continue;
            double aspect = g.w / (double) Math.max(1, g.h);
            if (aspect < 0.25 || aspect > 1.30) continue;
            int rv = ringVerdict69(g);
            if (rv < 0 || verdictStrength69(g, rv) < 2) continue;
            if (best == null) { best = g; verdict = rv; continue; }
            if (rv != verdict) return null;   // 通道结论冲突 → 弃权
            if (verdictStrength69(g, rv) > verdictStrength69(best, verdict)) best = g;
        }
        if (best != null) best.box.offset(ex.left, ex.top);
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
        // 优先选「结构判读有把握」的数字：左侧边框细条/色彩残片往往更高更靠左，
        // 却给不出 digit（conf=0），按最左选会把真数字挤掉（证据：期 82104 红、
        // 期 82105 蓝，黄 6 被读成 9）。在可信数字里仍保持「取最左」以兼容「3点」布局。
        Glyph sure = null;
        for (Glyph g : cands) {
            double aspect = g.w / (double) Math.max(1, g.h);
            if (aspect > 1.0 || g.fill > 0.86 || g.h < maxH * 0.70f) continue;
            if (g.confidence < 60 || g.digit < 0) continue;
            if (sure == null || g.box.left < sure.box.left) sure = g;
        }
        if (sure != null) return sure;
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

        // 孔洞（闭合环）：常规用「原图 / 膨胀 1px」各算一次（细笔画、抗锯齿时环上缺 1px 也能补上）；
        // 两级都没环时，RingDetector 会继续膨胀到 2~3px 给「开口环」（9 右下、6 左上收笔处留 2~3px 缝）
        // 封口 —— 否则真 9 会被当成「没环」，6/9 裁决整个缺席，只剩 OCR/模板猜（红 9 读成 6 的根因）。
        RingDetector.Stats use = RingDetector.detect(g.mask, bw, bh);
        g.holes = use.holes;
        g.loop = use.holes > 0;
        g.holeRatio = use.bigArea / (double) (bw * bh);
        g.holeCx = use.cx;
        g.holeCy = use.cy;
        if (use.bigArea > 0) {
            g.holeTopN = use.bigTop / (double) bh;
            g.holeBotN = (use.bigBot + 1) / (double) bh;
            g.holeCyBox = (g.holeTopN + g.holeBotN) / 2.0;
            g.holeH = (use.bigBot - use.bigTop + 1) / (double) bh;
            // 环上下两侧的墨量：环顶以上 vs 环底以下。
            // 9 的尾巴从环底往下伸 → 下方墨多；6 的提笔从环顶往上伸 → 上方墨多。
            for (int y = 0; y < bh; y++) {
                for (int x = 0; x < bw; x++) {
                    if (!g.mask[y * bw + x]) continue;
                    if (y < use.bigTop) g.massAbove++;
                    else if (y > use.bigBot) g.massBelow++;
                }
            }
        }
        // 顶/底横带的墨迹跨度：9 的上方是一整条圆弧、6 的下方是一整条圆弧，另一边只有窄竖笔
        bandSpan(g, bw, bh, 0.20, true);
        bandSpan(g, bw, bh, 0.20, false);

        matchDigit(g);   // 模板匹配：与 OCR 完全独立的第二条判读路径
        classify(g);
        return g;
    }

    /**
     * 量一条横带里的墨迹横向跨度（相对字宽 0..1）。
     * 取带内每一行最左/最右墨点的并集，再除以字宽：
     *   9 的顶部是完整的圆弧 → 跨度接近 1；底部只有一根竖尾 → 跨度小（约 0.2~0.4）。
     *   6 正好相反。遇到抗锯齿把环顶削掉一点时，这个比值几乎不变（环顶两端仍在）。
     */
    private static void bandSpan(Glyph g, int bw, int bh, double frac, boolean top) {
        int band = Math.max(1, (int) Math.round(bh * frac));
        int y0 = top ? 0 : Math.max(0, bh - band);
        int y1 = top ? Math.min(bh, band) : bh;
        int l = bw, r = -1;
        for (int y = y0; y < y1; y++) {
            for (int x = 0; x < bw; x++) {
                if (!g.mask[y * bw + x]) continue;
                if (x < l) l = x;
                if (x > r) r = x;
            }
        }
        double span = r < 0 ? 0 : (r - l + 1) / (double) bw;
        if (top) g.topBandW = span; else g.botBandW = span;
    }

    // 孔洞统计与膨胀已拆到 RingDetector（纯 Java，可在桌面 / CI 直接跑回归）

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
    /** 仅供单元测试调用：直接跑字形裁决，不依赖 pick() 的整条链路 */
    static void classifyForTest(Glyph g) { classify(g); }

    /**
     * 居中大环 = 0 的结构硬否决（修复「红 0 被识别成 1」）。
     *
     * 1/2/3/5/7 本身没有闭合环；当字形分析给出「单个闭合环 + 孔洞居中且够大 + 笔画占比正常」，
     * 并且结构判读已明确给出 0（置信 ≥80）时，结构证据比 OCR/模板可靠，必须把 OCR 的
     * 1/2/3/5/7 纠回 0。真机红 0 实测：fill≈0.33、holeRatio≈0.48、cx≈0.49、cy≈0.52。
     *
     * 为什么不能只靠模板推翻：OCR 与模板同时把 0 读成 1 时，per[1] 紧贴 per[0]，
     * 差值达不到 0.10 的门槛，「整块与单字一致」分支又直接采信 OCR，0 就会被写成 1。
     */
    static boolean zeroRingVeto(Glyph g, int picked) {
        if (g == null || picked < 0) return false;
        if ("12357".indexOf((char) ('0' + picked)) < 0) return false;
        if (g.holes != 1 || g.fill < 0.28) return false;
        if (g.holeRatio < 0.18) return false;
        if (Math.abs(g.holeCx - 0.5) > 0.28) return false;
        if (g.holeCy < 0.36 || g.holeCy > 0.64) return false;
        return g.digit == 0 && g.confidence >= 80;
    }

    /**
     * 「小环否决 6/9」（v2.21，修复「蓝 4 被识别成 6」，证据：期 82866）。
     *
     * 结构事实：6 / 9 的环面积占比 ≥0.10（votes69 自己的参与门槛 —— 低于它的一律按
     * 「4 的三角孔 / 噪点」处理）。因此当字形只有一个远小于该门槛的环、且环位与
     * 6/9 的环位特征相反时，OCR 读出的 6/9 在结构上不可能成立：
     *   - 6 的环在字框下部（外接框中心 ≥0.58）；
     *   - 9 的环在字框上部（外接框中心 ≤0.42）；
     *   - 4 的三角孔小且偏上（closed-top 4），正是「OCR 读 6 + 小环偏上」的典型来源。
     * 叠加环位约束是为了保护真 6/9：环被裁边/粘连缩小但仍在原半区时（裁掉真 6 的环
     * 通常整环消失 → holes=0，不会落到小环分支），本判据不动手。
     */
    static boolean tinyRingOn69(Glyph g, int picked) {
        if (g == null || (picked != 6 && picked != 9)) return false;
        if (g.holes != 1 || g.fill < 0.28) return false;
        if (g.holeRatio >= 0.10) return false;   // 环大小够格，交回 ringVerdict69 / 模板裁决
        double cy = g.holeCyBox >= 0 ? g.holeCyBox : g.holeCy;
        if (picked == 6) return cy <= 0.45;      // 小环偏上 → 不是 6
        return cy >= 0.55;                        // 小环偏下 → 不是 9
    }

    private static void classify(Glyph g) {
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
            // ② 模板说 0/6/9 才采信：环的位置必须与模板结论一致才算数，
            //    避免模板把居中的 0 拉成 9/6，也避免把 9 拉成 6。
            if (sure && (g.matchDigit == 0 || g.matchDigit == 6 || g.matchDigit == 9)) {
                boolean ringAgrees;
                if (g.matchDigit == 0) {
                    // 0 的环必须在中部，防止把偏上的 9 拉成 0
                    ringAgrees = centeredY;
                } else {
                    // 6/9 用与硬裁决完全相同的多证据逻辑，避免「classify 判 9、
                    // ringVerdict69 判 6」这种自相矛盾（旧代码两套阈值各写一遍就是这么打架的）
                    int v = ringVerdict69(g);
                    ringAgrees = v == g.matchDigit;
                }
                if (ringAgrees) {
                    g.digit = g.matchDigit;
                    g.confidence = 62 + Math.min(26, Math.round(g.matchMargin * 120));
                    return;
                }
            }
            // ③ 模板没给明确意见时，交给多证据裁决定 6/9（证据不足就不判）
            int ring = ringVerdict69(g);
            if (ring == 9) { g.digit = 9; g.confidence = 72; return; }
            if (ring == 6) { g.digit = 6; g.confidence = 72; return; }
            return;
        }
        // 没有环：模板匹配说了算
        if (sure) {
            g.digit = g.matchDigit;
            g.confidence = 58 + Math.min(26, Math.round(g.matchMargin * 110));
            return;
        }
        // 「窄且实 → 1」的兜底已删除，这是一个长期存在的误判源。
        //
        // 旧规则：aspect ≤ 0.42 且 fill ≥ 0.35 就判 1，完全不看形状。
        // 后果就是「蓝 6 被识别成 1」：6 的环被左侧裁掉一截后（选区偏右、或与上一个数字
        // 粘连被切走一块），环不再闭合、宽高比从 0.64 掉到 0.32~0.40、fill 仍在 0.35 以上，
        // 正好落进这条规则。实测 Arial Bold 左裁 40~55% 时稳定判 1。
        //
        // 试过加形状守卫（全高贯通 / 竖杆细 / 最宽处位置 / 左右墨量分布），
        // 但用真实字体做过量化对比后确认：被裁的 0/8/3/2 残片与真 1 在这些统计量上
        // 严重重叠（例如左右墨占比，真 1 在 0.14~0.57 之间随字体浮动，
        // 而残片在 0.27~0.43），任何阈值都会同时误伤真 1 或放过残片。
        // 这条规则本质上是在「信息不足时硬猜」，没有可靠判据支撑。
        //
        // 决定：删掉。真实的 1 由 OCR / 模板匹配正常识别即可（1 是最简单、最不易读错的
        // 字形之一），这条兜底带来的额外覆盖极小，而每一次误判都是往统计里写一个错数字。
        // 与 6/9 裁决的原则保持一致：证据不足时宁可这一帧不写，也不写错。
    }


    /**
     * 6 / 9 的多证据裁决（本次修复「蓝 9 被识别成 6」的核心）。
     *
     * 为什么原来会错：旧逻辑只看「孔洞质心高度 holeCy」一个阈值
     * （cy≥0.60→6、cy≤0.40→9），有两个结构性问题：
     *   ① 质心是孔洞所有像素的平均位置，会被环内像素分布带偏：环顶圆弧被抗锯齿削细
     *      或环底被笔画糊住，质心就整体下移，真 9 掉进 cy≥0.60 被硬翻成 6。
     *   ② 更糟的是它只覆盖「正中区间」以外的情况，一旦环没检出（实测约 9% 的单字样本
     *      找不到唯一闭合环），旧逻辑完全采信 OCR，没有任何纠错能力 —— 这就是「有概率」。
     *
     * 现在改用指标更稳的「孔洞外接框中心」并叠加两份互相独立的几何证据，加权投票：
     *   A. 孔洞外接框中心 cyBox（只看环的上下边界，不受环内像素分布影响）
     *      用 12 种系统字体 × 多字号 × 模糊/阈值退化共 1074 个单环样本实测：
     *      6 全部落在 [0.650, 0.722]，9 全部落在 [0.278, 0.350]，零重叠、零误判。
     *   B. 环外笔画量：9 的尾巴在环下方 → 下方墨多；6 的提笔在环上方 → 上方墨多（同样零误判）
     *   C. 顶/底横带跨度：9 顶部是完整圆弧、底部只有窄竖尾（样本少但从不投错，故权重最低）
     * 权重 A=B=2、C=1；同侧合计 ≥2 且严格领先才动手，否则弃权交回 OCR 投票。
     * 也就是说 A 或 B 任一单独成立即可定案，C 只能做辅证 —— 既不丢覆盖，也不靠单点硬猜。
     */
    public static int ringVerdict69(Glyph g) {
        int[] v = votes69(g);
        if (v == null) return -1;
        int nine = v[0], six = v[1];
        if (nine >= 2 && nine > six) return 9;
        if (six >= 2 && six > nine) return 6;
        return -1;
    }

    /** 返回 {像9的权重, 像6的权重}；无法参与判定时返回 null */
    private static int[] votes69(Glyph g) {
        if (g == null || g.holes != 1) return null;
        if (g.holeRatio < 0.10) return null;      // 太小的孔（4 的三角孔 / 噪点）不参与
        if (g.fill < 0.28) return null;           // 反极性光晕围出的假环

        // 字形模板明确指向「既不是 6 也不是 9」时，说明切到的可能不是这个数字，
        // 这时把 A 的权重降到 1（必须靠 B 或 C 佐证才敢动手），避免用错对象的环去翻正确 OCR。
        boolean looksOther = g.matchDigit >= 0 && g.matchDigit != 6 && g.matchDigit != 9
                && g.matchScore >= 0.72f;
        int wA = looksOther ? 1 : 2;

        int nine = 0, six = 0;
        // A. 孔洞外接框中心
        double cy = g.holeCyBox >= 0 ? g.holeCyBox : g.holeCy;
        if (cy <= 0.42) nine += wA;
        else if (cy >= 0.58) six += wA;

        // B. 环外笔画量（下方明显多 → 9；上方明显多 → 6）
        int above = g.massAbove, below = g.massBelow;
        if (above + below >= Math.max(6, Math.round(g.w * g.h * 0.02f))) {
            if (below >= above * 1.5) nine += 2;
            else if (above >= below * 1.5) six += 2;
        }

        // C. 顶/底横带跨度（权重 1：多数样本给不出意见，只在 A/B 打平时当辅证）
        if (g.topBandW > 0 && g.botBandW > 0) {
            if (g.topBandW >= g.botBandW * 1.45) nine += 1;
            else if (g.botBandW >= g.topBandW * 1.45) six += 1;
        }

        // D. 模板相对偏好（权重 2）：9 与 6 互为上下翻转，18×24 覆盖率网格对两者的区分
        //    完全不依赖「环是否闭合 / 环心在哪」，与 A/B/C 几何证据相互独立。
        //    只有两张模板相似度都够高（≥0.55）且相差 ≥0.07 时才投票，避免切错字形乱投。
        //    单独一项即可定案；任一项几何证据被裁边 / 粘连带偏时，另一项几何 + D 仍占多数，
        //    不会因为单一几何证据翻车把真 9 判成 6（或把真 6 判成 9）。
        if (g.per != null && g.per.length > 9) {
            float p9 = g.per[9], p6 = g.per[6];
            float best = Math.max(p9, p6);
            float diff = p9 - p6;
            if (best >= 0.55f && diff >= 0.07f) nine += 2;
            else if (best >= 0.55f && diff <= -0.07f) six += 2;
        }
        return new int[]{nine, six};
    }

    /**
     * 硬证据强度：0~3，≥2 表示几何证据足以推翻 OCR。
     * 供 ScreenCaptureManager 决定「是否允许改掉 OCR 读出的 6/9」。
     */
    static int verdictStrength69(Glyph g, int digit) {
        int[] v = votes69(g);
        if (v == null || (digit != 6 && digit != 9)) return 0;
        int mine = digit == 9 ? v[0] : v[1];
        int other = digit == 9 ? v[1] : v[0];
        if (mine < 2 || mine <= other) return 0;
        // 折算成 0~3 的强度：A/B 各算一份，C 算半份
        return Math.min(3, mine >= 4 ? 3 : mine >= 2 ? 2 : 1);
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
