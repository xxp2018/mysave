package com.example.datamonitor;

import android.graphics.Bitmap;
import android.graphics.Rect;

import com.google.android.gms.tasks.Task;
import com.google.android.gms.tasks.Tasks;
import com.google.mlkit.vision.common.InputImage;
import com.google.mlkit.vision.text.Text;
import com.google.mlkit.vision.text.TextRecognition;
import com.google.mlkit.vision.text.TextRecognizer;
import com.google.mlkit.vision.text.latin.TextRecognizerOptions;

import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.TimeUnit;

/**
 * 第一层识别：Google ML Kit 本地文字识别（bundled 模型，完全离线）。
 *
 * 与 Tesseract 相比，ML Kit 对「屏幕截图里的阿拉伯数字」识别率高得多，
 * 而且模型随 App 打包，不联网、不依赖 Google Play 服务。
 *
 * 本类只负责「读一次」：把一张候选图读成一个 0~9 的数字，读不出或有歧义返回 -1。
 * 「连续三次一致才稳定」的校验放在 ScreenCaptureManager.recognizeDigit() 里做。
 *
 * 长时间运行防护（防「跑两小时就不识别」）：
 *   1) ML Kit 的 Task 不支持 cancel：一旦某次 process() 卡住，Tasks.await 超时后任务仍在跑，
 *      并持有 InputImage 与位图引用。这里记录卡住的任务，卡住期间不再往 ML Kit 压新任务
 *      （否则每帧又新建十来个，位图全被引用着），等它自己返回或超时后重建识别器；
 *   2) 每 MAX_USES 次成功识别或连续 FAIL_RESET 次失败后 close() 并重建识别器，
 *      清空 native 推理上下文与模型缓存；
 *   3) 连续失败达到 FAIL_UNAVAILABLE 时 available() 暂时返回 false，让上层走 Tesseract 兜底。
 */
final class MlKitDigitRecognizer {

    private static volatile TextRecognizer recognizer;

    /** 连续失败次数（仅成功时清零）：达到 FAIL_UNAVAILABLE 时暂时让位给 Tesseract */
    private static volatile int failStreak = 0;
    private static final int FAIL_RESET = 3;
    private static final int FAIL_UNAVAILABLE = 6;
    /** 距离上次重建后的失败次数：每累计 FAIL_RESET 次就 close 并重建一次识别器 */
    private static volatile int failSinceReset = 0;
    /** 进入「暂不可用」的时刻（elapsedRealtime），用于冷却后重建再试 */
    private static volatile long unavailableSince = 0;
    private static final long RETRY_AFTER_MS = 60000L;
    /** 累计成功识别次数：达到 MAX_USES 后主动 close 并重建，清掉 native 推理缓存 */
    private static volatile int uses = 0;
    private static final int MAX_USES = 300;

    /** 卡住的识别任务：非 null 表示上一次 process() 超时后还没返回 */
    private static volatile Task<Text> stuckTask = null;
    private static volatile long stuckSince = 0;
    /** 卡住超过这个时长（毫秒）就重建识别器，丢掉卡死的 native 上下文 */
    private static final long STUCK_RESET_MS = 30000L;

    private MlKitDigitRecognizer() {}

    /** 构造 ML Kit 识别器失败时（例如某些精简系统缺少依赖），走 Tesseract 兜底 */
    static boolean available() {
        try {
            if (failStreak >= FAIL_UNAVAILABLE) {
                // 连续失败过多：先让 Tesseract 兜底；冷却一段时间后彻底重建识别器再试 ML Kit
                long waited = android.os.SystemClock.elapsedRealtime() - unavailableSince;
                if (waited < RETRY_AFTER_MS) return false;
                resetRecognizer(true);
            }
            return get() != null;
        } catch (Throwable t) {
            return false;
        }
    }

    private static TextRecognizer get() {
        if (recognizer == null) {
            synchronized (MlKitDigitRecognizer.class) {
                if (recognizer == null) {
                    recognizer = TextRecognition.getClient(TextRecognizerOptions.DEFAULT_OPTIONS);
                }
            }
        }
        return recognizer;
    }

    /**
     * 关闭并重建识别器（清空 native 推理缓存）。调用方保证下次 get() 会重新创建。
     * @param full true 时同时清空连续失败累计（冷却结束后重新试用 ML Kit）
     */
    private static synchronized void resetRecognizer(boolean full) {
        TextRecognizer old = recognizer;
        recognizer = null;
        uses = 0;
        failSinceReset = 0;
        stuckTask = null;
        if (full) {
            failStreak = 0;
            unavailableSince = 0;
        }
        if (old != null) {
            try { old.close(); } catch (Throwable ignored) {}
        }
    }

    /** 一次识别成功：计数并决定是否周期重建识别器 */
    private static void onSuccess() {
        uses++;
        failStreak = 0;
        failSinceReset = 0;
        unavailableSince = 0;
        if (uses >= MAX_USES) resetRecognizer(false);
    }

    /** 一次识别失败：每累计 FAIL_RESET 次重建识别器；连续失败过多则让位 Tesseract */
    private static void onFailure() {
        int f = ++failStreak;
        failSinceReset++;
        if (f >= FAIL_UNAVAILABLE && unavailableSince == 0) {
            unavailableSince = android.os.SystemClock.elapsedRealtime();
        }
        if (failSinceReset >= FAIL_RESET) resetRecognizer(false);
    }

    /**
     * 同步跑一次 ML Kit 识别（超时 6 秒），并处理「任务卡住」。
     * Task 没有 cancel()，所以超时后只能：记录这个任务 → 卡住期间不再压新任务 →
     * 等它返回或超时足够久后重建识别器。
     */
    private static Text processSync(TextRecognizer rec, InputImage image) throws Exception {
        Task<Text> pending = stuckTask;
        if (pending != null) {
            if (!pending.isComplete()) {
                long waited = android.os.SystemClock.elapsedRealtime() - stuckSince;
                if (waited < STUCK_RESET_MS) {
                    // 上一次识别还没返回：本帧不再压新任务，避免任务与位图越堆越多
                    throw new IllegalStateException("ML Kit 上一次识别仍未返回（已等 " + waited + "ms）");
                }
                // 卡住太久：重建识别器丢掉卡死的上下文，允许继续尝试
                resetRecognizer(false);
            } else {
                stuckTask = null;
            }
        }
        Task<Text> task = rec.process(image);
        try {
            return Tasks.await(task, 6, TimeUnit.SECONDS);
        } catch (Exception e) {
            if (!task.isComplete()) {
                stuckTask = task;
                stuckSince = android.os.SystemClock.elapsedRealtime();
            }
            throw e;
        }
    }

    /** 一次识别的变体：像素不同的同一张图，exact 是「用户框选区域」在这张图里的位置 */
    static final class Variant {
        final Bitmap bmp;
        final Rect exact;
        Variant(Bitmap bmp, Rect exact) { this.bmp = bmp; this.exact = exact; }
    }

    static Variant original(Bitmap wide, Rect exact) {
        return new Variant(wide, exact);
    }

    /** 灰度拉伸：去掉蓝底/红底/白牌的颜色干扰，只留亮度对比 */
    static Variant contrast(Bitmap wide, Rect exact) {
        try {
            int w = wide.getWidth(), h = wide.getHeight();
            int[] px = new int[w * h];
            wide.getPixels(px, 0, w, 0, 0, w, h);
            int[] lum = new int[px.length];
            int lo = 255, hi = 0;
            for (int i = 0; i < px.length; i++) {
                int c = px[i];
                int v = (((c >> 16) & 0xFF) * 299 + ((c >> 8) & 0xFF) * 587 + (c & 0xFF) * 114) / 1000;
                lum[i] = v;
                if (v < lo) lo = v;
                if (v > hi) hi = v;
            }
            int span = hi - lo;
            if (span < 12) return new Variant(wide, exact); // 对比度本来就很小，拉伸没意义
            int[] out = new int[px.length];
            for (int i = 0; i < px.length; i++) {
                int v = Math.max(0, Math.min(255, (lum[i] - lo) * 255 / span));
                out[i] = (0xFF000000) | (v << 16) | (v << 8) | v;
            }
            Bitmap b = Bitmap.createBitmap(out, w, h, Bitmap.Config.ARGB_8888);
            return new Variant(b, exact);
        } catch (Throwable t) {
            return new Variant(wide, exact);
        }
    }

    /** 放大 1.6 倍：小字（选区只有几十像素高）放大后 ML Kit 的字形更清楚 */
    static Variant upscaled(Bitmap wide, Rect exact, float scale) {
        try {
            int nw = Math.max(8, Math.round(wide.getWidth() * scale));
            int nh = Math.max(8, Math.round(wide.getHeight() * scale));
            Bitmap b = Bitmap.createScaledBitmap(wide, nw, nh, true);
            Rect r = new Rect(Math.round(exact.left * scale), Math.round(exact.top * scale),
                    Math.round(exact.right * scale), Math.round(exact.bottom * scale));
            r.intersect(0, 0, nw, nh);
            return new Variant(b, r);
        } catch (Throwable t) {
            return new Variant(wide, exact);
        }
    }

    static void release(Variant v) {
        if (v == null) return;
        // original() 借用的是调用方的 bitmap，这里不回收；只有自己新建的才回收
        // 由调用方按 bmp == wide 判断，见 ScreenCaptureManager.recycleVariant
    }

    /**
     * 灰度 + 局部自适应阈值二值化（主识别变体）。
     *
     * 屏幕上的数字常压在蓝底、红底、高光渐变或者半透明遮罩上，同一帧里背景亮度
     * 可能从 40 跳到 210。全局阈值（Otsu / 固定 128）在这种图上必然崩：不是把整块
     * 面板当字，就是把数字吃掉。这里用积分图算每个像素的邻域均值当局部阈值，
     * 亮度只跟自己周围比，颜色波动带来的整体偏亮/偏暗就被抵消了。
     *
     * 极性（亮字压暗底 / 暗字压亮底）由选区外环的背景亮度判断：背景暗→取比周围
     * 亮的像素当笔画，背景亮→取比周围暗的。判定后仍用前景占比兜底，比例离谱就翻极性。
     * 阈值自适应：前景占比 >55%（整片背景被误判）就抬高阈值；<5% 就降一点，避免字被吃掉。
     * 输出统一「白底黑字」，并去掉孤立噪点。
     *
     * scale > 1 时先放大再做阈值，小字（选区高度只有几十像素）笔画更连续。
     */
    static Variant binarized(Bitmap wide, Rect exact, float scale, int kPct) {
        if (wide == null) return new Variant(wide, exact);
        Bitmap base = wide;
        Rect ex = exact;
        try {
            if (scale > 1.001f) {
                int nw = Math.max(8, Math.round(wide.getWidth() * scale));
                int nh = Math.max(8, Math.round(wide.getHeight() * scale));
                base = Bitmap.createScaledBitmap(wide, nw, nh, true);
                if (exact != null) {
                    Rect r = new Rect(Math.round(exact.left * scale), Math.round(exact.top * scale),
                            Math.round(exact.right * scale), Math.round(exact.bottom * scale));
                    r.intersect(0, 0, nw, nh);
                    ex = r;
                }
            }
            int w = base.getWidth(), h = base.getHeight();
            int total = w * h;
            if (w < 4 || h < 4) return new Variant(base, ex == null ? exact : ex);

            int[] px = new int[total];
            base.getPixels(px, 0, w, 0, 0, w, h);

            // 1) 灰度化（人眼亮度权重）
            int[] lum = new int[total];
            for (int y = 0; y < h; y++) {
                for (int x = 0; x < w; x++) {
                    int c = px[y * w + x];
                    lum[y * w + x] = (((c >> 16) & 0xFF) * 299 + ((c >> 8) & 0xFF) * 587 + (c & 0xFF) * 114) / 1000;
                }
            }

            // 2) 邻域半径：跟字高挂钩（约为字高的 1/3），窗口太小会被笔画自身带偏
            int refH = ex != null && ex.height() > 0 ? ex.height() : h;
            int radius = Math.round(Math.max(4f, Math.min(refH * 0.34f, 48f)));

            // 3) 积分图（按 radius 做边界复制填充）。不填充的话窗口在图像边缘会被截断，
            //    边缘几行像素的邻域均值天然偏高/偏低，二值化后就是一条黑色噪点带。
            int pad = radius;
            int pw = w + 2 * pad, ph = h + 2 * pad;
            long[] integral = new long[(pw + 1) * (ph + 1)];
            for (int py = 0; py < ph; py++) {
                int sy = py - pad;
                if (sy < 0) sy = 0; else if (sy >= h) sy = h - 1;
                long rowSum = 0;
                int rowBase = (py + 1) * (pw + 1);
                int prevBase = py * (pw + 1);
                for (int pxx = 0; pxx < pw; pxx++) {
                    int sx = pxx - pad;
                    if (sx < 0) sx = 0; else if (sx >= w) sx = w - 1;
                    rowSum += lum[sy * w + sx];
                    integral[rowBase + pxx + 1] = integral[prevBase + pxx + 1] + rowSum;
                }
            }

            // 4) 有符号偏差（%）：正 = 比周围亮，负 = 比周围暗
            int[] sdev = new int[total];
            int stride = pw + 1;
            for (int y = 0; y < h; y++) {
                int cy = y + pad;
                int rTop = cy - radius, rBot = cy + radius + 1;
                for (int x = 0; x < w; x++) {
                    int cx = x + pad;
                    int cL = cx - radius, cR = cx + radius + 1;
                    long sum = integral[rBot * stride + cR]
                            - integral[rTop * stride + cR]
                            - integral[rBot * stride + cL]
                            + integral[rTop * stride + cL];
                    int area = (2 * radius + 1) * (2 * radius + 1);
                    double mean = sum / (double) area;
                    int i = y * w + x;
                    sdev[i] = (int) Math.round((lum[i] - mean) * 100.0 / Math.max(8.0, mean));
                }
            }

            // 4) 极性：看选区外环（背景）是深还是浅
            int bgLum = ringLum(lum, w, h, ex);
            boolean brightText;
            if (bgLum >= 0 && bgLum <= 96) brightText = true;        // 深色底 → 亮色笔画
            else if (bgLum >= 170) brightText = false;               // 浅色底 → 深色笔画
            else brightText = true;                                  // 中间地带先按亮字试

            // 5) 阈值自适应
            int k = Math.max(3, kPct);
            int fgN = countFg(sdev, k, brightText);
            while (k < 26 && fgN * 100L > total * 55L) {              // 背景整片被当字 → 抬高阈值
                k += 4;
                fgN = countFg(sdev, k, brightText);
            }
            if (fgN * 100L < total * 5L) {                            // 字被吃掉 → 放低阈值
                int k2 = Math.max(2, k - 3);
                int fg2 = countFg(sdev, k2, brightText);
                if (fg2 * 100L <= total * 55L) { k = k2; fgN = fg2; }
            }
            double ratio = fgN / (double) total;
            if (ratio < 0.01 || ratio > 0.55) {                        // 比例离谱 → 换极性再判一次
                int alt = countFg(sdev, k, !brightText);
                double altRatio = alt / (double) total;
                if (altRatio >= 0.01 && altRatio <= 0.55) { brightText = !brightText; fgN = alt; }
            }

            // 6) 输出白底黑字，并去掉孤立单点噪点
            boolean[] fg = new boolean[total];
            for (int i = 0; i < total; i++) {
                int d = sdev[i];
                fg[i] = brightText ? d >= k : -d >= k;
            }
            for (int y = 1; y < h - 1; y++) {
                for (int x = 1; x < w - 1; x++) {
                    int i = y * w + x;
                    if (!fg[i]) continue;
                    if (!fg[i - 1] && !fg[i + 1] && !fg[i - w] && !fg[i + w]) fg[i] = false;
                }
            }
            int[] out = new int[total];
            for (int i = 0; i < total; i++) out[i] = fg[i] ? 0xFF000000 : 0xFFFFFFFF;

            Bitmap b = Bitmap.createBitmap(out, w, h, Bitmap.Config.ARGB_8888);
            if (base != wide) { try { base.recycle(); } catch (Throwable ignored) {} }
            return new Variant(b, ex == null ? exact : ex);
        } catch (Throwable t) {
            if (base != wide) { try { base.recycle(); } catch (Throwable ignored) {} }
            return new Variant(wide, exact);
        }
    }

    /** 选区外环（外扩 2px 的边框带）平均亮度：判断背景是深色底还是浅色底 */
    private static int ringLum(int[] lum, int w, int h, Rect ex) {
        if (ex == null) return -1;
        int l = Math.max(0, ex.left - 2), t = Math.max(0, ex.top - 2);
        int r = Math.min(w, ex.right + 2), b = Math.min(h, ex.bottom + 2);
        if (r - l < 4 || b - t < 4) return -1;
        long sum = 0;
        int cnt = 0;
        for (int x = l; x < r; x++) {
            for (int dy = 0; dy < 2; dy++) {
                int yTop = t + dy, yBot = b - 1 - dy;
                if (yTop < h) { sum += lum[yTop * w + x]; cnt++; }
                if (yBot >= 0 && yBot < h) { sum += lum[yBot * w + x]; cnt++; }
            }
        }
        for (int y = t; y < b; y++) {
            for (int dx = 0; dx < 2; dx++) {
                int xL = l + dx, xR = r - 1 - dx;
                if (xL < w) { sum += lum[y * w + xL]; cnt++; }
                if (xR >= 0 && xR < w) { sum += lum[y * w + xR]; cnt++; }
            }
        }
        return cnt == 0 ? -1 : (int) (sum / cnt);
    }

    private static int countFg(int[] sdev, int k, boolean bright) {
        int n = 0;
        for (int d : sdev) if (bright ? d >= k : -d >= k) n++;
        return n;
    }

    /** 1:1 二值化，k=8%（阈值 = 邻域均值 ±8%） */
    static Variant binarized(Bitmap wide, Rect exact) {
        return binarized(wide, exact, 1f, 8);
    }

    /**
     * 读一个数字。只接受「框选区域内」的字，避免把旁边卡牌/面板上的数字读进来。
     * 返回 -1 表示没读出来或读出多个不同数字（有歧义）。
     */
    static int read(Variant v) {
        if (v == null || v.bmp == null || v.exact == null) return -1;
        try {
            InputImage image = InputImage.fromBitmap(v.bmp, 0);
            Text text = processSync(get(), image);
            if (text == null) { onFailure(); return -1; }
            onSuccess();

            Rect allowed = expand(v.exact, 0.20f);

            // 第一遍：把「框附近、宽高像数字」的元素全收下来，先不卡高度——
            // 用户框经常比数字本身大（选的是「0点」整个徽标，甚至带一圈桌面），
            // 旧代码用「框高的 35%」当最小字高，框一大就把数字自己滤掉了。
            List<int[]> cand = new ArrayList<>();   // {digit, left, top, right, bottom}
            for (Text.TextBlock block : text.getTextBlocks()) {
                for (Text.Line line : block.getLines()) {
                    for (Text.Element el : line.getElements()) {
                        String s = el.getText();
                        if (s == null) continue;
                        // 只认「恰好一个数字」的元素：允许它旁边粘着中文（如「0点」「O点」），
                        // 但不允许再夹别的拉丁字母/数字，避免把 "S8" 这类当成一个数。
                        int digit = -1, count = 0, others = 0;
                        for (int i = 0; i < s.length(); i++) {
                            char c = s.charAt(i);
                            int d = digitOf(c);
                            if (d >= 0) { digit = d; count++; }
                            else if (c < 128 && Character.isLetterOrDigit(c)) others++;
                        }
                        if (count != 1 || others > 0) continue;
                        Rect r = el.getBoundingBox();
                        if (r == null) continue;
                        if (r.height() < 4 || r.width() < 2) continue;
                        // 字的中心必须落在用户框附近，且宽高比例像数字（不是一条竖线/色块）
                        if (!allowed.contains(Math.round((r.left + r.right) / 2f),
                                Math.round((r.top + r.bottom) / 2f))) continue;
                        float aspect = r.width() / (float) Math.max(1, r.height());
                        if (aspect < 0.12f || aspect > 1.6f) continue;
                        cand.add(new int[]{digit, r.left, r.top, r.right, r.bottom});
                    }
                }
            }
            if (cand.isEmpty()) return readFallback(text);

            // 第二遍：以本帧最大的那个字为基准，只保留够高的（相对阈值，跟框大小解耦）
            int maxH = 0;
            for (int[] c : cand) maxH = Math.max(maxH, c[4] - c[2]);
            int minH = Math.max(6, Math.round(maxH * 0.55f));
            List<Integer> found = new ArrayList<>();
            for (int[] c : cand) {
                if (c[4] - c[2] < minH) continue;
                if (!found.contains(c[0])) found.add(c[0]);
            }
            if (found.size() == 1) return found.get(0);
            if (found.size() > 1) return -1;

            return readFallback(text);
        } catch (Throwable t) {
            onFailure();
            return -1;
        }
    }

    /**
     * 读取框选区域内的整段文字（用于期号选区：多位数字 + 可能带「第/期」）。
     * 只收中心落在框附近的元素，按行拼接；没有可读文字返回 null。
     */
    static String readText(Variant v) {
        if (v == null || v.bmp == null || v.exact == null) return null;
        try {
            InputImage image = InputImage.fromBitmap(v.bmp, 0);
            Text text = processSync(get(), image);
            if (text == null) { onFailure(); return null; }
            onSuccess();
            Rect allowed = expand(v.exact, 0.25f);
            StringBuilder out = new StringBuilder();
            for (Text.TextBlock block : text.getTextBlocks()) {
                for (Text.Line line : block.getLines()) {
                    StringBuilder lb = new StringBuilder();
                    for (Text.Element el : line.getElements()) {
                        String s = el.getText();
                        if (s == null || s.isEmpty()) continue;
                        Rect r = el.getBoundingBox();
                        if (r == null) continue;
                        int cx = Math.round((r.left + r.right) / 2f);
                        int cy = Math.round((r.top + r.bottom) / 2f);
                        if (!allowed.contains(cx, cy)) continue;
                        lb.append(s);
                    }
                    if (lb.length() > 0) {
                        if (out.length() > 0) out.append(' ');
                        out.append(lb);
                    }
                }
            }
            String res = out.toString().trim();
            return res.isEmpty() ? null : res;
        } catch (Throwable t) {
            onFailure();
            return null;
        }
    }

    /**
     * 兜底：整段文本里只有一个数字（有些字体会把数字和中文合成一个 block，
     * 例如「0点」整体成一个元素，「0」还被读成字母 O 或 Ø）
     */
    private static int readFallback(Text text) {
        if (text == null) return -1;
        String all = text.getText();
        int d = -1, n = 0, others = 0;
        if (all != null) {
            for (int i = 0; i < all.length(); i++) {
                char c = all.charAt(i);
                int val = digitOf(c);
                if (val >= 0) { d = val; n++; }
                else if (c < 128 && Character.isLetterOrDigit(c)) others++;
            }
        }
        return (n == 1 && others == 0) ? d : -1;
    }

    /** 字符 → 数字：半角/全角数字，以及屏幕上常见的形近字母（0 最容易被读成 O / Ø / Θ） */
    private static int digitOf(char c) {
        if (c >= '0' && c <= '9') return c - '0';
        if (c >= '０' && c <= '９') return c - '０';   // 全角数字
        return lookAlike(c);
    }

    /** 只有这几个字符在屏幕数字场景里基本不会是别的意思；靠多次一致再兜一层 */
    private static int lookAlike(char c) {
        switch (c) {
            case 'O': case 'o': case 'Q':
            case 'Ø': case 'ø': case 'Θ': case 'θ': case 'Ф': case 'ф':
                return 0;
            case 'I': case 'l': case 'i': case '|':
                return 1;
            case 'Z': case 'z':
                return 2;
            case 'S': case 's':
                return 5;
            case 'B':
                return 8;
            case 'g': case 'q':
                return 9;
            default: return -1;
        }
    }

    private static Rect expand(Rect r, float f) {
        int dx = Math.max(4, Math.round(r.width() * f));
        int dy = Math.max(4, Math.round(r.height() * f));
        return new Rect(r.left - dx, r.top - dy, r.right + dx, r.bottom + dy);
    }
}
