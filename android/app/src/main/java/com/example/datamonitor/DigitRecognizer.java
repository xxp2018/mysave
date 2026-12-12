package com.example.datamonitor;

import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Paint;

import com.googlecode.tesseract.android.TessBaseAPI;

import java.util.ArrayList;
import java.util.Collections;
import java.util.Comparator;
import java.util.List;

/**
 * 真机离线数字识别（Tesseract）。
 *
 * 为什么要自己预处理：
 *   Tesseract 直接吃原始彩色截图，对「深色面板上的浅色数字」「两个数字相隔很远」
 *   「框得比较紧把笔画切掉一点」这几类情况识别率极差。所以这里先做
 *   灰度 → Otsu 二值化（自动判极性）→ 去噪 → 列投影切字 → 每个字单独放大识别，
 *   最后才用整行识别兜底。
 *
 * 坐标语义沿用产品约定：左边数字=蓝色，右边数字=红色。
 */
final class DigitRecognizer {

    /** 单字识别的最低置信度，低于此值当作没认出来（宁可失败重试，也不写错误数据） */
    private static final int MIN_CONF = 40;
    /** 单字归一化后的目标高度（像素），Tesseract 在这个量级最准 */
    private static final int GLYPH_TARGET_H = 100;

    static final class Result {
        final int blue;       // 左
        final int red;        // 右
        final int confidence;
        final String via;     // 识别路径，用于界面展示/排障
        Result(int blue, int red, int confidence, String via) {
            this.blue = blue; this.red = red; this.confidence = confidence; this.via = via;
        }
    }

    private DigitRecognizer() {}

    // ==================== 对外入口 ====================

    static Result recognize(TessBaseAPI api, Bitmap crop) {
        if (api == null || crop == null) return null;
        int W = crop.getWidth(), H = crop.getHeight();
        if (W < 8 || H < 6) return null;

        Gray g = Gray.from(crop);
        if (g == null) return null;

        boolean[] ink = binarize(g);
        if (ink == null) return null;
        denoise(ink, W, H);

        List<Box> boxes = segment(ink, W, H);
        if (boxes.size() >= 2) {
            Box[] pair = pickTwo(boxes, W);
            if (pair != null) {
                Integer a = readGlyph(api, ink, W, H, pair[0]);
                Integer b = readGlyph(api, ink, W, H, pair[1]);
                if (a != null && b != null) {
                    return new Result(a, b, 80, "切字");
                }
            }
        }
        // 兜底：整行/稀疏文本识别，按文本从左到右取前两位数字
        return readLine(api, ink, W, H, boxes.size());
    }

    // ==================== 预处理 ====================

    private static final class Gray {
        final int W, H;
        final int[] v;
        private Gray(int w, int h, int[] v) { W = w; H = h; this.v = v; }

        static Gray from(Bitmap src) {
            try {
                int w = src.getWidth(), h = src.getHeight();
                int[] px = new int[w * h];
                src.getPixels(px, 0, w, 0, 0, w, h);
                int[] out = new int[w * h];
                for (int i = 0; i < px.length; i++) {
                    int c = px[i];
                    int r = (c >> 16) & 0xFF, gg = (c >> 8) & 0xFF, b = c & 0xFF;
                    out[i] = (r * 299 + gg * 587 + b * 114) / 1000;
                }
                return new Gray(w, h, out);
            } catch (Throwable t) {
                return null;
            }
        }
    }

    private static int otsu(int[] gray) {
        int[] hist = new int[256];
        for (int v : gray) hist[Math.max(0, Math.min(255, v))]++;
        int total = gray.length;
        double sum = 0;
        for (int i = 0; i < 256; i++) sum += (double) i * hist[i];
        double sumB = 0;
        int wB = 0;
        double best = -1;
        int bestT = 0;
        for (int t = 0; t < 256; t++) {
            wB += hist[t];
            if (wB == 0) continue;
            int wF = total - wB;
            if (wF == 0) break;
            sumB += (double) t * hist[t];
            double mB = sumB / wB;
            double mF = (sum - sumB) / wF;
            double var = (double) wB * wF * (mB - mF) * (mB - mF);
            if (var > best) { best = var; bestT = t; }
        }
        return bestT;
    }

    /**
     * Otsu 二值化并自动判极性：数字是「少数派」像素，
     * 不管它是深底浅字还是浅底深字，都把数字标成前景。
     */
    private static boolean[] binarize(Gray g) {
        int t = otsu(g.v);
        int n = g.v.length;
        int light = 0;
        for (int v : g.v) if (v > t) light++;
        int dark = n - light;
        boolean inkIsLight = light <= dark;
        int inkCount = Math.min(light, dark);
        // 前景占比异常：几乎没有墨迹（纯色块）或几乎全是墨迹（对比度不足）
        if (inkCount < Math.max(12, n / 500)) return null;
        if (inkCount > n * 6 / 10) return null;
        boolean[] m = new boolean[n];
        if (inkIsLight) {
            for (int i = 0; i < n; i++) m[i] = g.v[i] > t;
        } else {
            for (int i = 0; i < n; i++) m[i] = g.v[i] <= t;
        }
        return m;
    }

    /** 去掉完全孤立的噪点，避免把压缩噪点当成数字 */
    private static void denoise(boolean[] m, int W, int H) {
        boolean[] src = m.clone();
        for (int y = 1; y < H - 1; y++) {
            for (int x = 1; x < W - 1; x++) {
                int i = y * W + x;
                if (!src[i]) continue;
                int nb = 0;
                for (int dy = -1; dy <= 1; dy++) {
                    for (int dx = -1; dx <= 1; dx++) {
                        if (dx == 0 && dy == 0) continue;
                        if (src[(y + dy) * W + (x + dx)]) nb++;
                    }
                }
                if (nb == 0) m[i] = false;
            }
        }
    }

    // ==================== 切字 ====================

    private static final class Box {
        int x, y, w, h, area;
        Box(int x, int y, int w, int h, int area) { this.x = x; this.y = y; this.w = w; this.h = h; this.area = area; }
    }

    /** 列投影：数字之间会有明显空列，据此把左右两个数字分开 */
    private static List<Box> segment(boolean[] m, int W, int H) {
        int[] col = new int[W];
        for (int y = 0; y < H; y++) {
            int row = y * W;
            for (int x = 0; x < W; x++) if (m[row + x]) col[x]++;
        }
        List<Box> out = new ArrayList<>();
        int x = 0;
        while (x < W) {
            if (col[x] == 0) { x++; continue; }
            int x0 = x;
            int gap = 0;
            int x1 = x;
            while (x < W) {
                if (col[x] > 0) { gap = 0; x1 = x; x++; }
                else if (gap < 2) { gap++; x++; }
                else break;
            }
            int bw = x1 - x0 + 1;
            if (bw < 2) continue;
            int y0 = -1, y1 = -1, area = 0;
            for (int yy = 0; yy < H; yy++) {
                int row = yy * W;
                for (int xx = x0; xx <= x1; xx++) {
                    if (m[row + xx]) {
                        area++;
                        if (y0 < 0) y0 = yy;
                        y1 = yy;
                    }
                }
            }
            if (y0 < 0) continue;
            int bh = y1 - y0 + 1;
            if (bh < Math.max(5, H / 6) || area < 20) continue;
            out.add(new Box(x0, y0, bw, bh, area));
        }
        return out;
    }

    /** 选出「高度接近、最像同一行两个数字」的两个字形，按 x 从左到右返回 */
    private static Box[] pickTwo(List<Box> boxes, int W) {
        int maxH = 0;
        for (Box b : boxes) maxH = Math.max(maxH, b.h);
        List<Box> keep = new ArrayList<>();
        for (Box b : boxes) {
            if (b.h >= maxH * 0.55 && b.w <= W * 0.6) keep.add(b);
        }
        if (keep.size() < 2) {
            keep.clear();
            for (Box b : boxes) if (b.w <= W * 0.6) keep.add(b);
        }
        if (keep.size() < 2) return null;
        if (keep.size() > 2) {
            Collections.sort(keep, new Comparator<Box>() {
                @Override public int compare(Box a, Box b) { return b.area - a.area; }
            });
            keep = new ArrayList<>(keep.subList(0, 2));
        }
        Collections.sort(keep, new Comparator<Box>() {
            @Override public int compare(Box a, Box b) { return a.x - b.x; }
        });
        return new Box[]{keep.get(0), keep.get(1)};
    }

    // ==================== 单字识别 ====================

    private static Integer readGlyph(TessBaseAPI api, boolean[] ink, int W, int H, Box b) {
        int pad = Math.max(2, Math.round(Math.max(b.w, b.h) * 0.15f));
        int x0 = Math.max(0, b.x - pad);
        int y0 = Math.max(0, b.y - pad);
        int x1 = Math.min(W, b.x + b.w + pad);
        int y1 = Math.min(H, b.y + b.h + pad);
        int w = x1 - x0, h = y1 - y0;
        if (w < 2 || h < 2) return null;

        int[] buf = new int[w * h];
        for (int yy = 0; yy < h; yy++) {
            int src = (y0 + yy) * W + x0;
            int dst = yy * w;
            for (int xx = 0; xx < w; xx++) {
                buf[dst + xx] = ink[src + xx] ? Color.BLACK : Color.WHITE;
            }
        }

        Bitmap small = null, scaled = null, canvasBmp = null;
        try {
            small = Bitmap.createBitmap(buf, w, h, Bitmap.Config.ARGB_8888);
            float scale = Math.max(1f, GLYPH_TARGET_H / (float) h);
            int bw = Math.max(8, Math.round(w * scale));
            int bh = Math.max(8, Math.round(h * scale));
            scaled = Bitmap.createScaledBitmap(small, bw, bh, false);
            canvasBmp = Bitmap.createBitmap(bw + 32, bh + 32, Bitmap.Config.ARGB_8888);
            Canvas c = new Canvas(canvasBmp);
            c.drawColor(Color.WHITE);
            c.drawBitmap(scaled, 16, 16, new Paint(Paint.FILTER_BITMAP_FLAG));

            api.setPageSegMode(TessBaseAPI.PageSegMode.PSM_SINGLE_CHAR);
            api.setImage(canvasBmp);
            String txt = api.getUTF8Text();
            int conf = api.meanConfidence();
            Integer d = firstDigit(txt);

            // 单字模式下偶尔会认错（6/8、5/6、1/7 最典型）。置信度不高时换一种切分模式再认一次，
            // 取置信度更高的结果，比单一模式稳很多。
            if (conf < 70) {
                api.setPageSegMode(TessBaseAPI.PageSegMode.PSM_SINGLE_WORD);
                api.setImage(canvasBmp);
                String t2 = api.getUTF8Text();
                int c2 = api.meanConfidence();
                Integer d2 = firstDigit(t2);
                if (d2 != null && c2 > conf) { d = d2; conf = c2; }
            }

            if (d == null) return null;
            return conf >= MIN_CONF ? d : null;
        } catch (Throwable t) {
            return null;
        } finally {
            if (canvasBmp != null) try { canvasBmp.recycle(); } catch (Throwable ignored) {}
            if (scaled != null) try { scaled.recycle(); } catch (Throwable ignored) {}
            if (small != null) try { small.recycle(); } catch (Throwable ignored) {}
            try { api.clear(); } catch (Throwable ignored) {}
        }
    }

    // ==================== 整行兜底 ====================

    private static Result readLine(TessBaseAPI api, boolean[] ink, int W, int H, int glyphCount) {
        int[] buf = new int[W * H];
        for (int i = 0; i < buf.length; i++) buf[i] = ink[i] ? Color.BLACK : Color.WHITE;

        Bitmap small = null, scaled = null, canvasBmp = null;
        try {
            small = Bitmap.createBitmap(buf, W, H, Bitmap.Config.ARGB_8888);
            float scale = Math.max(1f, 96f / H);
            int bw = Math.max(16, Math.round(W * scale));
            int bh = Math.max(16, Math.round(H * scale));
            scaled = Bitmap.createScaledBitmap(small, bw, bh, false);
            canvasBmp = Bitmap.createBitmap(bw + 32, bh + 32, Bitmap.Config.ARGB_8888);
            Canvas c = new Canvas(canvasBmp);
            c.drawColor(Color.WHITE);
            c.drawBitmap(scaled, 16, 16, new Paint(Paint.FILTER_BITMAP_FLAG));

            String text = runOcr(api, canvasBmp, TessBaseAPI.PageSegMode.PSM_SINGLE_LINE);
            String digits = onlyDigits(text);
            int conf = api.meanConfidence();
            if (digits.length() < 2) {
                String sparse = runOcr(api, canvasBmp, TessBaseAPI.PageSegMode.PSM_SPARSE_TEXT);
                String d2 = onlyDigits(sparse);
                if (d2.length() >= 2) { digits = d2; conf = api.meanConfidence(); }
            }
            if (digits.length() < 2) return null;
            int blue = digits.charAt(0) - '0';
            int red = digits.charAt(1) - '0';
            return new Result(blue, red, Math.max(conf, 0), glyphCount > 0 ? "整行" : "整行(无切字)");
        } catch (Throwable t) {
            return null;
        } finally {
            if (canvasBmp != null) try { canvasBmp.recycle(); } catch (Throwable ignored) {}
            if (scaled != null) try { scaled.recycle(); } catch (Throwable ignored) {}
            if (small != null) try { small.recycle(); } catch (Throwable ignored) {}
            try { api.clear(); } catch (Throwable ignored) {}
        }
    }

    private static String runOcr(TessBaseAPI api, Bitmap bmp, int psm) {
        try {
            api.setPageSegMode(psm);
            api.setImage(bmp);
            String t = api.getUTF8Text();
            return t == null ? "" : t;
        } catch (Throwable t) {
            return "";
        }
    }

    private static String onlyDigits(String s) {
        if (s == null) return "";
        StringBuilder sb = new StringBuilder();
        for (int i = 0; i < s.length(); i++) {
            char ch = s.charAt(i);
            if (ch >= '0' && ch <= '9') sb.append(ch);
        }
        return sb.toString();
    }

    private static Integer firstDigit(String s) {
        String d = onlyDigits(s);
        return d.isEmpty() ? null : (d.charAt(0) - '0');
    }
}
