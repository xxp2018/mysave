package com.example.datamonitor;

import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Paint;

import com.googlecode.tesseract.android.TessBaseAPI;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.Comparator;
import java.util.List;

/**
 * 真机离线数字识别（Tesseract + 结构校验）。
 *
 * 现实场景：用户框的是一条横跨「蓝色面板 / 白色牌面 / 红色面板」的窄条，
 * 里面除了要的两个数字，还有「点」字、花色图标、中文「闲/庄」。
 * 这种图用全局阈值（Otsu）二值化必然崩：整块面板会被当成前景。
 *
 * 流程：
 *   1) 局部自适应二值化：每个像素与「邻域均值 ± K·标准差」比较，只留显著偏离局部背景的像素。
 *      与底色深浅无关，蓝底白字、红底橙字都能提出来，平滑面板不会被标。
 *   2) 连通域 + 形状过滤；被画面上下边缘切断的字形直接丢弃（切掉一半的「0」会被认成「7」）。
 *   3) 每个候选字单独放大后交给 Tesseract，多组预处理（原图/加粗/两种字号、单字/单词模式）投票，
 *      只保留「高置信度认成数字」的结果。
 *   4) 结构校验：数孔洞（Euler 数）。8 有 2 个洞；0/6/9/4 有 1 个；1/2/3/5/7 没有洞。
 *      用孔洞证据纠正 OCR 的经典误判（0↔7、8↔0、6↔9）。
 *   5) 在通过的字里挑等高、同基线、横向相距较远的一对 → 左=蓝、右=红；几何不自洽则判定失败。
 *   6) 全部失败才退回整行识别兜底。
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
    private static final int MAX_CANDIDATES = 14;

    static final class Result {
        final int blue;       // 左
        final int red;        // 右
        final int confidence;
        final String via;
        Result(int blue, int red, int confidence, String via) {
            this.blue = blue; this.red = red; this.confidence = confidence; this.via = via;
        }
    }

    /** 单区模式：每个选区只识别一个数字（左框=蓝、右框=红） */
    static final class SingleResult {
        final int digit;
        final int confidence;
        final String via;
        SingleResult(int digit, int confidence, String via) {
            this.digit = digit; this.confidence = confidence; this.via = via;
        }
    }

    /** 单个字的识别结果（多组投票 + 孔洞结构） */
    private static final class GlyphRead {
        int digit = -1;
        int conf = 0;
        int holes = -1;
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

    /**
     * 单区识别：一个选区里只有一个数字（另一个数字在另一个选区里）。
     * 因此不做「配对」，只在候选字里挑置信度最高的一个，再与整图兜底比较。
     */
    static SingleResult recognizeDigit(TessBaseAPI api, Bitmap crop) {
        if (api == null || crop == null) return null;
        int W = crop.getWidth(), H = crop.getHeight();
        if (W < 8 || H < 6) return null;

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
            SingleResult best = null;
            if (ink != null) {
                List<Box> boxes = sameLine(components(ink, W, H));
                if (boxes.size() < 1) {
                    boolean[] fat = dilate(ink, W, H);
                    List<Box> more = sameLine(components(fat, W, H));
                    if (more.size() > boxes.size()) { ink = fat; boxes = more; }
                }
                if (!boxes.isEmpty()) {
                    // 先用轻量变体筛出最像数字的 3 个候选，再用完整变体集精认
                    List<Box> top = new ArrayList<>();
                    for (Box b : boxes) {
                        GlyphRead r = readBox(api, ink, W, H, b, false);
                        if (r.digit < 0) continue;
                        b.digit = r.digit;
                        b.conf = r.conf;
                        top.add(b);
                    }
                    Collections.sort(top, new Comparator<Box>() {
                        @Override public int compare(Box a, Box b) { return b.conf - a.conf; }
                    });
                    int limit = Math.min(top.size(), 3);
                    for (int i = 0; i < limit; i++) {
                        Box b = top.get(i);
                        GlyphRead r = readBox(api, ink, W, H, b, true);
                        if (r.digit < 0) continue;
                        if (best == null || r.conf > best.confidence) {
                            best = new SingleResult(r.digit, r.conf, "单区切字");
                        }
                    }
                    if (best != null && best.confidence >= CONF_ACCEPT) return best;
                }
            }

            // 兜底：整图（局部阈值 / 亮字 / 暗字）放大后按单字/单词模式认一次
            List<boolean[]> masks = new ArrayList<>();
            if (ink != null) masks.add(ink);
            int t = otsu(g.v);
            boolean[] light = new boolean[g.v.length], dark = new boolean[g.v.length];
            for (int i = 0; i < g.v.length; i++) {
                light[i] = g.v[i] > t;
                dark[i] = g.v[i] <= t;
            }
            masks.add(light);
            masks.add(dark);
            for (boolean[] m : masks) {
                for (int psm : new int[]{TessBaseAPI.PageSegMode.PSM_SINGLE_CHAR,
                        TessBaseAPI.PageSegMode.PSM_SINGLE_WORD}) {
                    int[] r = ocrWhole(api, m, W, H, psm);
                    if (r == null || r[1] < 45) continue;
                    if (best == null || r[1] > best.confidence) {
                        best = new SingleResult(r[0], r[1], "单区整图兜底");
                    }
                }
            }
            return best;
        } finally {
            if (working != crop) try { working.recycle(); } catch (Throwable ignored) {}
        }
    }

    /** 把整张掩膜当成「一个字」放大后交给 Tesseract */
    private static int[] ocrWhole(TessBaseAPI api, boolean[] mask, int W, int H, int psm) {
        Bitmap bmp = buildCanvas(mask, W, H, new Box(0, 0, W, H, 0), 2, false, 100);
        if (bmp == null) return null;
        try {
            return ocrOne(api, bmp, psm);
        } finally {
            try { bmp.recycle(); } catch (Throwable ignored) {}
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
     * 只保留「高度和这一行主流字高一致」的候选：同一行的数字高度接近，
     * 而「点」被阈值切出来的碎片高度只有半个字，会在这里被筛掉。
     *
     * 用中位数而不是最大高度当基准：宽裁剪会带进大块卡牌图案，
     * 若按最大高度算，「点」的碎片和数字会被一起误杀。
     */
    private static List<Box> sameLine(List<Box> boxes) {
        if (boxes.isEmpty()) return boxes;
        int n = boxes.size();
        int[] hs = new int[n];
        for (int i = 0; i < n; i++) hs[i] = boxes.get(i).h;
        Arrays.sort(hs);
        int median = hs[n / 2];
        int minH = Math.max(7, Math.round(median * 0.50f));
        int maxH = Math.max(minH + 1, Math.round(median * 2.0f));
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
            // 被画面上/下边缘切断的字形是残字（切掉一半的「0」会被认成「7」），一律不用
            if (minY <= 0 || maxY >= H - 1) continue;
            if (bw < 2 || bw > Math.max(4, (int) (H * 1.4))) continue;
            // 极细长的竖直色带（面板之间、卡牌边框的颜色边界）会被局部阈值提出来，
            // 它不是字：宽高比过大或填充率过低的一律丢掉。
            if (bh / (float) bw > 10f) continue;
            if (area / (float) (bw * bh) < 0.09f) continue;
            out.add(new Box(minX, minY, bw, bh, area));
        }
        // 按「像不像数字」排序：高且窄的优先（数字是窄高的），方形/扁长的卡牌图案往后靠。
        // 识别用的裁剪比选区高出不少，会带进更多卡牌图案，靠这个排序保证两个数字仍在候选里。
        Collections.sort(out, new Comparator<Box>() {
            @Override public int compare(Box a, Box b) { return Double.compare(likeness(b), likeness(a)); }
        });
        if (out.size() > MAX_CANDIDATES) return new ArrayList<>(out.subList(0, MAX_CANDIDATES));
        return out;
    }

    private static double likeness(Box b) {
        double aspect = b.w / (double) b.h;
        boolean narrow = aspect >= 0.18 && aspect <= 0.92;
        return b.h * (narrow ? 3.0 : 1.0);
    }

    // ==================== 选字 + 识别 ====================

    private static Result pickDigits(TessBaseAPI api, boolean[] ink, int W, int H, List<Box> boxes) {
        List<Box> good = new ArrayList<>();
        List<Box> relaxed = new ArrayList<>();
        for (Box b : boxes) {
            GlyphRead g = readBox(api, ink, W, H, b, false);
            if (g.digit < 0) continue;
            b.digit = g.digit;
            b.conf = g.conf;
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

        // 几何自洽性检查：两个数字必须等高、同基线、横向拉开。
        // 不自洽说明配错对了（比如把卡牌花色当成了数字），宁可判定失败也不写错数据。
        int maxH = Math.max(left.h, right.h);
        if (Math.abs(left.h - right.h) > Math.max(7, Math.round(maxH * 0.38f))) return null;
        if (Math.abs(left.y - right.y) > Math.max(7, Math.round(maxH * 0.45f))) return null;
        if (Math.abs((left.x + left.w / 2) - (right.x + right.w / 2)) < Math.max(10, W / 8)) return null;

        // 对最终选中的两个字做一次更用力的识别（多组预处理投票 + 孔洞校验）
        GlyphRead gl = readBox(api, ink, W, H, left, true);
        GlyphRead gr = readBox(api, ink, W, H, right, true);

        int blue = gl.digit >= 0 ? gl.digit : left.digit;
        int red = gr.digit >= 0 ? gr.digit : right.digit;
        int cl = gl.digit >= 0 ? gl.conf : left.conf;
        int cr = gr.digit >= 0 ? gr.conf : right.conf;
        int conf = Math.max(0, Math.min(cl, cr));
        return new Result(blue, red, conf, "切字");
    }

    /**
     * 认一个字：多种预处理各跑一次 Tesseract 投票，再用「孔洞结构」纠正。
     *
     * @param strong 是否使用完整变体集（只对最终选中的两个字开启，省时间）
     */
    private static GlyphRead readBox(TessBaseAPI api, boolean[] ink, int W, int H, Box b, boolean strong) {
        GlyphRead out = new GlyphRead();
        int pad = Math.max(2, Math.round(Math.max(b.w, b.h) * 0.18f));

        // {psm 0=单字 1=单词, 是否加粗, 归一化高度}
        int[][] combos = strong
                ? new int[][]{{0, 0, GLYPH_TARGET_H}, {1, 0, GLYPH_TARGET_H}, {0, 1, GLYPH_TARGET_H}, {0, 0, 140}}
                : new int[][]{{0, 0, GLYPH_TARGET_H}, {0, 0, 140}};

        double[] score = new double[10];
        int[] cnt = new int[10];
        int[] csum = new int[10];

        for (int[] c : combos) {
            Bitmap bmp = buildCanvas(ink, W, H, b, pad, c[1] == 1, c[2]);
            if (bmp == null) continue;
            int[] r;
            try {
                r = ocrOne(api, bmp, c[0] == 1 ? TessBaseAPI.PageSegMode.PSM_SINGLE_WORD
                                               : TessBaseAPI.PageSegMode.PSM_SINGLE_CHAR);
            } finally {
                try { bmp.recycle(); } catch (Throwable ignored) {}
            }
            if (r == null || r[0] < 0 || r[1] < CONF_RELAX) continue;
            score[r[0]] += r[1];
            cnt[r[0]]++;
            csum[r[0]] += r[1];
        }

        int best = -1;
        double bestScore = 0;
        for (int d = 0; d < 10; d++) {
            if (score[d] > bestScore) { bestScore = score[d]; best = d; }
        }

        int[] hole = holeInfo(ink, W, H, b);
        out.holes = hole[0];
        if (best < 0) {
            // OCR 全灭时，只有「两个洞」这种铁证才敢直接判 8
            if (hole[0] >= 2) { out.digit = 8; out.conf = 74; }
            return out;
        }

        int voteConf = csum[best] / Math.max(1, cnt[best]);
        // 多个变体一致同意 → 加一点置信度
        if (cnt[best] >= 2 && cnt[best] == totalVotes(cnt)) voteConf = Math.min(97, voteConf + 5);

        int digit = best;
        int conf = voteConf;

        int shapeDigit = shapeDigit(hole, b);
        if (shapeDigit >= 0) {
            if (shapeDigit == best) {
                conf = Math.min(98, conf + 7);
            } else if (!compatible(best, hole[0]) || voteConf < 82 || totalVotes(cnt) < 2) {
                // 结构证据与 OCR 冲突，且 OCR 不够自信（或被孔洞证明不可能）→ 信结构
                digit = shapeDigit;
                conf = hole[0] >= 2 ? 92 : 76;
            }
        }
        if (!compatible(digit, hole[0])) conf -= 12;

        out.digit = digit;
        out.conf = Math.max(0, Math.min(99, conf));
        return out;
    }

    private static int totalVotes(int[] cnt) {
        int n = 0;
        for (int c : cnt) n += c;
        return n;
    }

    /** 数字与孔洞数的关系：8=2 个洞；0/6/9/4=1 个；1/2/3/5/7=0 个（4 两种写法都放过） */
    private static boolean compatible(int d, int holes) {
        if (holes < 0) return true;
        if (d == 4) return true;
        if (holes >= 2) return d == 8;
        if (holes == 1) return d == 0 || d == 6 || d == 9;
        return d == 1 || d == 2 || d == 3 || d == 5 || d == 7;
    }

    /**
     * 仅凭孔洞几何猜数字：洞很高很宽且居中 → 0；洞偏下 → 6；洞偏上 → 9；两个洞 → 8。
     * 拿不准返回 -1（交给 OCR 投票）。
     */
    private static int shapeDigit(int[] hole, Box b) {
        int holes = hole[0];
        if (holes >= 2) return 8;
        if (holes != 1) return -1;
        int hh = b.h, hw = b.w;
        double holeH = hole[1], holeW = hole[2], cy = hole[3];
        if (holeH >= 0.45 * hh && holeW >= 0.22 * hw) return 0;
        if (cy >= 0.56 * hh) return 6;
        if (cy <= 0.44 * hh) return 9;
        return -1;
    }

    /**
     * 数孔洞（Euler 数）：把字形从画面里裁出来， flooded 背景（与边界连通的）之外
     * 未被填充的区域就是「洞」。返回 {洞数, 最大洞高, 最大洞宽, 最大洞重心y}。
     */
    private static int[] holeInfo(boolean[] ink, int W, int H, Box b) {
        int gw = b.w, gh = b.h;
        if (gw < 4 || gh < 4) return new int[]{-1, 0, 0, 0};
        boolean[] fg = new boolean[gw * gh];
        for (int y = 0; y < gh; y++) {
            int src = (b.y + y) * W + b.x;
            for (int x = 0; x < gw; x++) fg[y * gw + x] = ink[src + x];
        }
        boolean[] seen = new boolean[gw * gh];
        int[] stack = new int[gw * gh];
        // 1) 从边界 flood fill 背景，标记外部空白
        int sp = 0;
        for (int x = 0; x < gw; x++) {
            if (!fg[x]) { seen[x] = true; stack[sp++] = x; }
            int p = (gh - 1) * gw + x;
            if (!fg[p] && !seen[p]) { seen[p] = true; stack[sp++] = p; }
        }
        for (int y = 0; y < gh; y++) {
            int p = y * gw;
            if (!fg[p] && !seen[p]) { seen[p] = true; stack[sp++] = p; }
            int q = y * gw + gw - 1;
            if (!fg[q] && !seen[q]) { seen[q] = true; stack[sp++] = q; }
        }
        while (sp > 0) {
            int p = stack[--sp];
            int py = p / gw, px = p - py * gw;
            for (int dy = -1; dy <= 1; dy++) {
                int ny = py + dy;
                if (ny < 0 || ny >= gh) continue;
                for (int dx = -1; dx <= 1; dx++) {
                    int nx = px + dx;
                    if (nx < 0 || nx >= gw) continue;
                    int q = ny * gw + nx;
                    if (!fg[q] && !seen[q]) { seen[q] = true; stack[sp++] = q; }
                }
            }
        }
        // 2) 剩下的未访问非前景像素就是洞，按连通块统计
        int minA = Math.max(5, Math.round(gw * gh * 0.005f));
        int count = 0;
        int bestH = 0, bestW = 0;
        double bestCy = 0;
        for (int start = 0; start < fg.length; start++) {
            if (fg[start] || seen[start]) continue;
            int spp = 0;
            stack[spp++] = start;
            seen[start] = true;
            int area = 0, minX = gw, maxX = -1, minY = gh, maxY = -1;
            long sy = 0;
            while (spp > 0) {
                int p = stack[--spp];
                int py = p / gw, px = p - py * gw;
                area++;
                sy += py;
                if (px < minX) minX = px;
                if (px > maxX) maxX = px;
                if (py < minY) minY = py;
                if (py > maxY) maxY = py;
                for (int dy = -1; dy <= 1; dy++) {
                    int ny = py + dy;
                    if (ny < 0 || ny >= gh) continue;
                    for (int dx = -1; dx <= 1; dx++) {
                        int nx = px + dx;
                        if (nx < 0 || nx >= gw) continue;
                        int q = ny * gw + nx;
                        if (!fg[q] && !seen[q]) { seen[q] = true; stack[spp++] = q; }
                    }
                }
            }
            if (area < minA) continue;
            count++;
            int hh = maxY - minY + 1, ww = maxX - minX + 1;
            if (hh * ww > bestH * bestW) {
                bestH = hh;
                bestW = ww;
                bestCy = sy / (double) area;
            }
        }
        return new int[]{count, bestH, bestW, (int) Math.round(bestCy)};
    }

    /** 把某个候选字渲染成「放大 + 留白」的黑白图，供 Tesseract 单字识别 */
    private static Bitmap buildCanvas(boolean[] ink, int W, int H, Box b, int pad, boolean fat, int targetH) {
        int x0 = Math.max(0, b.x - pad);
        int y0 = Math.max(0, b.y - pad);
        int x1 = Math.min(W, b.x + b.w + pad);
        int y1 = Math.min(H, b.y + b.h + pad);
        int w = x1 - x0, h = y1 - y0;
        if (w < 2 || h < 2) return null;

        int[] buf = new int[w * h];
        Arrays.fill(buf, Color.WHITE);
        for (int yy = 0; yy < h; yy++) {
            int src = (y0 + yy) * W + x0;
            int dst = yy * w;
            for (int xx = 0; xx < w; xx++) {
                if (ink[src + xx]) buf[dst + xx] = Color.BLACK;
            }
        }
        if (fat) {
            int[] src = buf.clone();
            for (int yy = 0; yy < h; yy++) {
                for (int xx = 0; xx < w; xx++) {
                    if (src[yy * w + xx] != Color.BLACK) continue;
                    for (int dy = -1; dy <= 1; dy++) {
                        int ny = yy + dy;
                        if (ny < 0 || ny >= h) continue;
                        for (int dx = -1; dx <= 1; dx++) {
                            int nx = xx + dx;
                            if (nx < 0 || nx >= w) continue;
                            buf[ny * w + nx] = Color.BLACK;
                        }
                    }
                }
            }
        }

        Bitmap small = null, scaled = null, canvasBmp = null;
        try {
            small = Bitmap.createBitmap(buf, w, h, Bitmap.Config.ARGB_8888);
            float scale = Math.max(1f, targetH / (float) h);
            int bw = Math.max(8, Math.round(w * scale));
            int bh = Math.max(8, Math.round(h * scale));
            if (scale > 1.02f) {
                scaled = Bitmap.createScaledBitmap(small, bw, bh, false);
            }
            Bitmap body = scaled != null ? scaled : small;
            canvasBmp = Bitmap.createBitmap(body.getWidth() + 32, body.getHeight() + 32, Bitmap.Config.ARGB_8888);
            Canvas c = new Canvas(canvasBmp);
            c.drawColor(Color.WHITE);
            c.drawBitmap(body, 16, 16, new Paint(Paint.FILTER_BITMAP_FLAG));
            return canvasBmp;
        } catch (Throwable t) {
            if (canvasBmp != null) try { canvasBmp.recycle(); } catch (Throwable ignored) {}
            return null;
        } finally {
            if (scaled != null) try { scaled.recycle(); } catch (Throwable ignored) {}
            if (small != null) try { small.recycle(); } catch (Throwable ignored) {}
        }
    }

    /** 单张图跑一次 Tesseract，返回 {数字, 置信度}；认不出数字返回 null */
    private static int[] ocrOne(TessBaseAPI api, Bitmap bmp, int psm) {
        try {
            api.setPageSegMode(psm);
            api.setImage(bmp);
            String text = api.getUTF8Text();
            int conf = api.meanConfidence();
            Integer d = firstDigit(text);
            if (d == null) return null;
            return new int[]{d, conf};
        } catch (Throwable t) {
            return null;
        } finally {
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
