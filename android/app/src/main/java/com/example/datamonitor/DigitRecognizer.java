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
 * 现实场景：用户框的是一条横跨「蓝色面板 / 白色牌面 / 红色面板」的窄条，
 * 里面除了要的两个数字，还有「点」字、花色图标、中文「闲/庄」。
 * 这种图用全局阈值（Otsu）二值化必然崩：整块面板会被当成前景。
 *
 * 因此这里走「局部自适应 + 连通域 + 逐字置信筛选」：
 *   1) 每个像素跟「邻域均值」比较，只保留显著偏离局部背景的像素 → 文字笔画。
 *      与底色深浅无关，蓝底白字、红底橙字都能提出来；平滑面板不会被标。
 *   2) 连通域标记，按形状（高度/宽度/面积）筛掉面板边界与大色块。
 *   3) 每个候选字单独放大后交给 Tesseract，只保留「高置信度认成数字」的结果；
 *      「点」「闲」「庄」「花色」被迫认成数字时置信度很低，会被过滤。
 *   4) 在通过的字里挑置信度高且横向相距较远的一对 → 左=蓝、右=红。
 *   5) 全部失败才退回整行识别兜底。
 */
final class DigitRecognizer {

    /** 逐字识别可接受的最低置信度 */
    private static final int CONF_ACCEPT = 68;
    private static final int CONF_RELAX = 52;
    /** 单字归一化目标高度（像素） */
    private static final int GLYPH_TARGET_H = 100;
    /** 局部窗口半径（像素） */
    private static final int LOCAL_R = 10;
    /** 局部偏离系数与偏移：经真实框选图调参，offset 过大时细笔画会被切碎（如「2」断成两截） */
    private static final float LOCAL_K = 1.15f;
    private static final int LOCAL_OFFSET = 6;
    /** 单周期最多尝试识别的候选字数，控制耗时 */
    private static final int MAX_CANDIDATES = 10;

    static final class Result {
        final int blue;       // 左
        final int red;        // 右
        final int confidence;
        final String via;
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

        // 选区很大时先降采样，控制内存与耗时（局部二值化要开整图积分图）
        Bitmap working = crop;
        try {
            long px = (long) W * H;
            if (px > 1200000L) {
                float s = (float) Math.sqrt(1200000.0 / px);
                int nw = Math.max(8, Math.round(W * s));
                int nh = Math.max(6, Math.round(H * s));
                working = Bitmap.createScaledBitmap(crop, nw, nh, true);
                W = nw; H = nh;
            }
            Gray g = Gray.from(working);
            if (g == null) return null;

            boolean[] ink = localInk(g);
            if (ink != null) {
                List<Box> boxes = sameLine(components(ink, W, H));
                if (boxes.size() < 2) {
                    // 细笔画被切碎时用 1 像素膨胀把断开的笔画接回来，再切一次
                    boolean[] fat = dilate(ink, W, H);
                    List<Box> more = sameLine(components(fat, W, H));
                    if (more.size() > boxes.size()) { ink = fat; boxes = more; }
                }
                if (!boxes.isEmpty()) {
                    Result r = pickDigits(api, ink, W, H, boxes);
                    if (r != null) return r;
                }
            }
            return lineFallback(api, g, ink, W, H);
        } finally {
            if (working != crop) try { working.recycle(); } catch (Throwable ignored) {}
        }
    }

    // ==================== 灰度 ====================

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
                    int r = (c >> 16) & 0xFF, g2 = (c >> 8) & 0xFF, b = c & 0xFF;
                    out[i] = (r * 299 + g2 * 587 + b * 114) / 1000;
                }
                return new Gray(w, h, out);
            } catch (Throwable t) {
                return null;
            }
        }
    }

    // ==================== 局部自适应二值化 ====================

    private static boolean[] localInk(Gray g) {
        int W = g.W, H = g.H, n = W * H;
        int sw = W + 1;
        long[] sum = new long[sw * (H + 1)];
        long[] sumSq = new long[sw * (H + 1)];
        for (int y = 1; y <= H; y++) {
            long rs = 0, rsq = 0;
            for (int x = 1; x <= W; x++) {
                int v = g.v[(y - 1) * W + (x - 1)];
                rs += v;
                rsq += (long) v * v;
                int i = y * sw + x;
                sum[i] = sum[i - sw] + rs;
                sumSq[i] = sumSq[i - sw] + rsq;
            }
        }

        boolean[] m = new boolean[n];
        int inkCount = 0;
        for (int y = 0; y < H; y++) {
            int y0 = Math.max(0, y - LOCAL_R), y1 = Math.min(H - 1, y + LOCAL_R);
            for (int x = 0; x < W; x++) {
                int x0 = Math.max(0, x - LOCAL_R), x1 = Math.min(W - 1, x + LOCAL_R);
                long area = (long) (x1 - x0 + 1) * (y1 - y0 + 1);
                int i00 = y0 * sw + x0;
                int i11 = (y1 + 1) * sw + (x1 + 1);
                int i01 = y0 * sw + (x1 + 1);
                int i10 = (y1 + 1) * sw + x0;
                long s = sum[i11] - sum[i01] - sum[i10] + sum[i00];
                long sq = sumSq[i11] - sumSq[i01] - sumSq[i10] + sumSq[i00];
                double mean = s / (double) area;
                double var = sq / (double) area - mean * mean;
                if (var < 0) var = 0;
                double std = Math.sqrt(var);
                int v = g.v[y * W + x];
                if (Math.abs(v - mean) > LOCAL_K * std + LOCAL_OFFSET) {
                    m[y * W + x] = true;
                    inkCount++;
                }
            }
        }
        double ratio = inkCount / (double) n;
        if (ratio < 0.004 || ratio > 0.55) return null;
        denoise(m, W, H);
        return m;
    }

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

    // ==================== 连通域 ====================

    private static final class Box {
        final int x, y, w, h, area;
        int digit = -1, conf = -1;
        Box(int x, int y, int w, int h, int area) {
            this.x = x; this.y = y; this.w = w; this.h = h; this.area = area;
        }
    }

    /** 1 像素膨胀：把被阈值切碎的细笔画接回来 */
    private static boolean[] dilate(boolean[] m, int W, int H) {
        boolean[] out = m.clone();
        for (int y = 0; y < H; y++) {
            for (int x = 0; x < W; x++) {
                if (!m[y * W + x]) continue;
                for (int dy = -1; dy <= 1; dy++) {
                    int ny = y + dy;
                    if (ny < 0 || ny >= H) continue;
                    for (int dx = -1; dx <= 1; dx++) {
                        int nx = x + dx;
                        if (nx < 0 || nx >= W) continue;
                        out[ny * W + nx] = true;
                    }
                }
            }
        }
        return out;
    }

    /**
     * 只保留「和最大字高一致」的候选：同一行的数字高度接近，
     * 而「点」被阈值切出来的碎片高度只有半个字，会在这里被筛掉。
     */
    private static List<Box> sameLine(List<Box> boxes) {
        if (boxes.isEmpty()) return boxes;
        int maxH = 0;
        for (Box b : boxes) if (b.h > maxH) maxH = b.h;
        int minH = Math.max(7, Math.round(maxH * 0.55f));
        List<Box> out = new ArrayList<>();
        for (Box b : boxes) if (b.h >= minH && b.h <= maxH) out.add(b);
        return out;
    }

    private static List<Box> components(boolean[] m, int W, int H) {
        List<Box> out = new ArrayList<>();
        boolean[] seen = new boolean[W * H];
        int[] stack = new int[Math.max(64, Math.min(W * H, 1 << 20))];
        for (int start = 0; start < m.length; start++) {
            if (!m[start] || seen[start]) continue;
            int sp = 0;
            stack[sp++] = start;
            seen[start] = true;
            int minX = W, minY = H, maxX = -1, maxY = -1, area = 0;
            while (sp > 0) {
                int p = stack[--sp];
                int py = p / W, px = p - py * W;
                area++;
                if (px < minX) minX = px;
                if (px > maxX) maxX = px;
                if (py < minY) minY = py;
                if (py > maxY) maxY = py;
                for (int dy = -1; dy <= 1; dy++) {
                    int ny = py + dy;
                    if (ny < 0 || ny >= H) continue;
                    for (int dx = -1; dx <= 1; dx++) {
                        int nx = px + dx;
                        if (nx < 0 || nx >= W) continue;
                        int q = ny * W + nx;
                        if (m[q] && !seen[q]) {
                            seen[q] = true;
                            if (sp < stack.length) stack[sp++] = q;
                        }
                    }
                }
            }
            int bw = maxX - minX + 1, bh = maxY - minY + 1;
            if (area < 18) continue;
            if (bh < Math.max(7, H / 8)) continue;
            if (bh > H) continue;
            if (bw < 2 || bw > Math.max(4, (int) (H * 1.4))) continue;
            // 极细长的竖直色带（面板之间、卡牌边框的颜色边界）会被局部阈值提出来，
            // 它不是字：宽高比过大或填充率过低的一律丢掉。
            if (bh / (float) bw > 10f) continue;
            if (area / (float) (bw * bh) < 0.09f) continue;
            out.add(new Box(minX, minY, bw, bh, area));
        }
        Collections.sort(out, new Comparator<Box>() {
            @Override public int compare(Box a, Box b) { return b.area - a.area; }
        });
        if (out.size() > MAX_CANDIDATES) return new ArrayList<>(out.subList(0, MAX_CANDIDATES));
        return out;
    }

    // ==================== 选字 + 识别 ====================

    private static int lastConf = 0;

    private static Result pickDigits(TessBaseAPI api, boolean[] ink, int W, int H, List<Box> boxes) {
        List<Box> good = new ArrayList<>();
        List<Box> relaxed = new ArrayList<>();
        for (Box b : boxes) {
            Integer d = readGlyph(api, ink, W, H, b, false);
            if (d == null) continue;
            b.digit = d;
            b.conf = lastConf;
            if (b.conf >= CONF_ACCEPT) good.add(b);
            else if (b.conf >= CONF_RELAX) relaxed.add(b);
        }
        if (good.size() < 2) {
            for (Box b : relaxed) if (!good.contains(b)) good.add(b);
        }
        if (good.size() < 2) return null;

        // 挑一对：置信度之和 + 横向距离（左右两个数字相距较远），
        // 同时惩罚高度/纵向位置差异（同一行的两个数字应当等高、同基线）
        Box ba = null, bc = null;
        double bestScore = -1;
        for (int i = 0; i < good.size(); i++) {
            for (int j = i + 1; j < good.size(); j++) {
                Box p = good.get(i), q = good.get(j);
                double score = (p.conf + q.conf)
                        + 0.18 * Math.abs(p.x - q.x)
                        - 1.6 * Math.abs(p.h - q.h)
                        - 0.8 * Math.abs(p.y - q.y);
                if (score > bestScore) { bestScore = score; ba = p; bc = q; }
            }
        }
        if (ba == null) return null;
        Box left = ba.x <= bc.x ? ba : bc;
        Box right = ba.x <= bc.x ? bc : ba;

        // 对最终选中的两个字做一次精细识别（多种切分模式取最优）
        Integer dl = readGlyph(api, ink, W, H, left, true);
        int cl = lastConf;
        Integer dr = readGlyph(api, ink, W, H, right, true);
        int cr = lastConf;

        int blue = dl != null ? dl : left.digit;
        int red = dr != null ? dr : right.digit;
        int conf = Math.max(0, Math.min(cl, cr));
        return new Result(blue, red, conf, "切字");
    }

    private static Integer readGlyph(TessBaseAPI api, boolean[] ink, int W, int H, Box b, boolean refine) {
        int pad = Math.max(2, Math.round(Math.max(b.w, b.h) * 0.18f));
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
            Integer d = firstDigit(api.getUTF8Text());
            int conf = api.meanConfidence();

            if (refine && (d == null || conf < 80)) {
                api.setPageSegMode(TessBaseAPI.PageSegMode.PSM_SINGLE_WORD);
                api.setImage(canvasBmp);
                Integer d2 = firstDigit(api.getUTF8Text());
                int c2 = api.meanConfidence();
                if (d2 != null && c2 > conf) { d = d2; conf = c2; }
            }

            lastConf = conf;
            if (d == null) return null;
            return conf >= CONF_RELAX ? d : null;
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

    private static Result lineFallback(TessBaseAPI api, Gray g, boolean[] ink, int W, int H) {
        List<boolean[]> masks = new ArrayList<>();
        if (ink != null) masks.add(ink);
        int t = otsu(g.v);
        boolean[] light = new boolean[g.v.length];
        boolean[] dark = new boolean[g.v.length];
        for (int i = 0; i < g.v.length; i++) {
            light[i] = g.v[i] > t;
            dark[i] = g.v[i] <= t;
        }
        masks.add(light);
        masks.add(dark);

        Result best = null;
        for (boolean[] m : masks) {
            Result r = tryLine(api, m, W, H);
            if (r == null) continue;
            if (best == null || r.confidence > best.confidence) best = r;
        }
        return best;
    }

    private static Result tryLine(TessBaseAPI api, boolean[] ink, int W, int H) {
        int[] buf = new int[W * H];
        for (int i = 0; i < buf.length; i++) buf[i] = ink[i] ? Color.BLACK : Color.WHITE;
        Bitmap small = null, scaled = null, canvasBmp = null;
        try {
            small = Bitmap.createBitmap(buf, W, H, Bitmap.Config.ARGB_8888);
            float scale = Math.max(1f, 96f / H);
            int bw = Math.max(16, Math.min(4000, Math.round(W * scale)));
            int bh = Math.max(16, Math.round(H * scale));
            scaled = Bitmap.createScaledBitmap(small, bw, bh, false);
            canvasBmp = Bitmap.createBitmap(bw + 32, bh + 32, Bitmap.Config.ARGB_8888);
            Canvas c = new Canvas(canvasBmp);
            c.drawColor(Color.WHITE);
            c.drawBitmap(scaled, 16, 16, new Paint(Paint.FILTER_BITMAP_FLAG));

            api.setPageSegMode(TessBaseAPI.PageSegMode.PSM_SINGLE_LINE);
            api.setImage(canvasBmp);
            String digits = onlyDigits(api.getUTF8Text());
            int conf = api.meanConfidence();
            if (digits.length() < 2) {
                api.setPageSegMode(TessBaseAPI.PageSegMode.PSM_SPARSE_TEXT);
                api.setImage(canvasBmp);
                digits = onlyDigits(api.getUTF8Text());
                conf = api.meanConfidence();
            }
            if (digits.length() < 2) return null;
            return new Result(digits.charAt(0) - '0', digits.charAt(1) - '0', conf, "整行兜底");
        } catch (Throwable t) {
            return null;
        } finally {
            if (canvasBmp != null) try { canvasBmp.recycle(); } catch (Throwable ignored) {}
            if (scaled != null) try { scaled.recycle(); } catch (Throwable ignored) {}
            if (small != null) try { small.recycle(); } catch (Throwable ignored) {}
            try { api.clear(); } catch (Throwable ignored) {}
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
