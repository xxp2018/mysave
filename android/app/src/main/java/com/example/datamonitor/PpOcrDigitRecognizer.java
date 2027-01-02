package com.example.datamonitor;

import android.content.Context;
import android.content.res.AssetManager;
import android.graphics.Bitmap;
import android.os.Build;

import com.ppocr.mnn.PaddleOcrRecognizer;

import java.io.BufferedReader;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.util.ArrayList;
import java.util.List;

/**
 * 本地离线 OCR：PP-OCRv6 small（识别模型 rec）+ MNN 推理引擎（纯 CPU，离线）。
 *
 * 用途：替代/补充原先的 ML Kit / Tesseract 单字识别。本应用只需要对「已裁好的
 * 数字小图」做识别（检测/切字由 GlyphShape 与本类调用方完成），所以只带 rec 模型
 * （PP-OCRv6_small_rec.mnn，约 10.6MB），不跑 det 流水线、不带 OpenCV：
 *   1) 位图缩放到高 48、宽按比例（与官方 rec 预处理一致，不做定宽补黑）；
 *   2) RGB 三通道归一化 (v/255 - 0.5) / 0.5，按 [1,3,48,W] NCHW 喂给 MNN；
 *   3) 输出 [1,T,C] 做贪心 CTC 解码（blank=0，字典下标 = 类别-1，末尾多一个空格类）；
 *   4) 与 ML Kit 读数同样的口径：文本里「恰好一个数字、无其它拉丁字母」才采信。
 *
 * 原生库 libMNN.so / libppocr_jni.so 来自开源项目 ppocr-v6-mnn-android（Apache-2.0），
 * 仅提供 arm64-v8a 版本；32 位设备或加载失败时 available() 返回 false，调用方回退原引擎。
 * 模型与字典放在 assets/ppocr/ 下，首次使用时拷贝到 filesDir/ppocr/ 再交给 MNN 按路径加载。
 */
final class PpOcrDigitRecognizer {

    private static final String MODEL_ASSET = "ppocr/PP-OCRv6_small_rec.mnn";
    private static final String DICT_ASSET = "ppocr/ppocr_keys_v6_small.txt";
    private static final long MODEL_EXPECT_BYTES = 10646760L;   // 官方 v1.0.0 包大小，用于校验拷贝完整性
    private static final int TARGET_H = 48;
    private static final int MAX_TARGET_W = 384;
    private static final float CTC_MIN_SCORE = 0.3f;

    static final class Read {
        final int digit;     // -1 = 读不出或有歧义
        final float score;   // CTC 保留字的平均置信度
        final String text;   // 原始识别文本（可能含非数字字符）
        Read(int digit, float score, String text) {
            this.digit = digit;
            this.score = score;
            this.text = text == null ? "" : text;
        }
    }

    private static boolean tried = false;
    private static boolean ready = false;
    private static long handle = 0L;
    private static List<String> dict = new ArrayList<>();
    private static String lastError = "";

    private PpOcrDigitRecognizer() {}

    static synchronized String lastError() { return lastError; }

    /** 不触发初始化的就绪状态查询（诊断面板用，避免在 UI 线程首次拷贝/加载模型） */
    static synchronized boolean isReady() { return ready; }

    private static volatile boolean warmupStarted = false;

    /**
     * 应用启动时后台预热（拷贝模型 + 加载 MNN）：首次识别不再承担几百毫秒的加载开销，
     * 也避免「还没开始采集时诊断面板显示主引擎未加载」的误解。
     */
    static void warmupAsync(final Context ctx) {
        if (ctx == null || warmupStarted) return;
        warmupStarted = true;
        try {
            Thread t = new Thread(new Runnable() {
                @Override public void run() {
                    try { available(ctx.getApplicationContext()); } catch (Throwable ignored) {}
                }
            }, "ppocr-warmup");
            t.setDaemon(true);
            t.start();
        } catch (Throwable ignored) {}
    }

    /** 引擎是否可用（首次调用会完成模型拷贝与加载，约几百毫秒，之后走缓存） */
    static synchronized boolean available(Context ctx) {
        if (tried) return ready;
        tried = true;
        ready = init(ctx);
        return ready;
    }

    private static boolean init(Context ctx) {
        if (ctx == null) { lastError = "no-context"; return false; }
        if (!isArm64()) { lastError = "abi:" + Build.SUPPORTED_ABIS[0]; return false; }
        try {
            File dir = new File(ctx.getFilesDir(), "ppocr");
            if (!dir.exists() && !dir.mkdirs()) { lastError = "mkdir"; return false; }
            File model = new File(dir, "PP-OCRv6_small_rec.mnn");
            File dictFile = new File(dir, "ppocr_keys_v6_small.txt");
            if (!model.isFile() || model.length() != MODEL_EXPECT_BYTES) {
                copyAsset(ctx, MODEL_ASSET, model);
            }
            if (!dictFile.isFile() || dictFile.length() == 0) {
                copyAsset(ctx, DICT_ASSET, dictFile);
            }
            List<String> lines = readLines(dictFile);
            if (lines.isEmpty()) { lastError = "dict-empty"; return false; }

            PaddleOcrRecognizer.loadLibraries();
            long h = PaddleOcrRecognizer.nativeInit();
            if (h == 0L) { lastError = "native-init"; return false; }
            PaddleOcrRecognizer.nativeLoadRec(h, model.getAbsolutePath());
            handle = h;
            dict = lines;
            lastError = "";
            return true;
        } catch (Throwable t) {
            lastError = t.getClass().getSimpleName() + ":" + t.getMessage();
            return false;
        }
    }

    private static boolean isArm64() {
        String[] abis = Build.SUPPORTED_64_BIT_ABIS;
        if (abis == null) return false;
        for (String a : abis) if ("arm64-v8a".equals(a)) return true;
        return false;
    }

    private static void copyAsset(Context ctx, String asset, File dst) throws Exception {
        AssetManager am = ctx.getAssets();
        File tmp = new File(dst.getParentFile(), dst.getName() + ".tmp");
        InputStream in = am.open(asset);
        FileOutputStream out = new FileOutputStream(tmp);
        try {
            byte[] buf = new byte[64 * 1024];
            int n;
            while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
            out.flush();
        } finally {
            try { out.close(); } catch (Throwable ignored) {}
            try { in.close(); } catch (Throwable ignored) {}
        }
        if (dst.exists() && !dst.delete()) { /* 覆盖旧文件，删不掉时下面 rename 会失败并抛出 */ }
        if (!tmp.renameTo(dst)) {
            // 个别文件系统 rename 不能覆盖：再试一次直接写目标
            InputStream in2 = am.open(asset);
            FileOutputStream out2 = new FileOutputStream(dst);
            try {
                byte[] buf = new byte[64 * 1024];
                int n;
                while ((n = in2.read(buf)) > 0) out2.write(buf, 0, n);
                out2.flush();
            } finally {
                try { out2.close(); } catch (Throwable ignored) {}
                try { in2.close(); } catch (Throwable ignored) {}
            }
            //noinspection ResultOfMethodCallIgnored
            tmp.delete();
        }
    }

    private static List<String> readLines(File f) throws Exception {
        List<String> out = new ArrayList<>();
        BufferedReader br = new BufferedReader(new InputStreamReader(new FileInputStream(f), "UTF-8"));
        try {
            String line;
            while ((line = br.readLine()) != null) out.add(line);
        } finally {
            try { br.close(); } catch (Throwable ignored) {}
        }
        return out;
    }

    /**
     * 识别一张数字小图。返回的 Read.digit >= 0 表示唯一无歧义的数字；
     * 读不出/有多个候选时 digit = -1（调用方按「这一路没结论」处理，不会写错数据）。
     */
    static synchronized Read read(Bitmap bmp) {
        return infer(bmp, false);
    }

    /**
     * 识别整行文本（多位数，如期号「82001」、倒计时「12」）。
     * 与 read() 共用同一套预处理/CTC 解码，区别是裁切时允许文字行的宽高比（多位数很宽），
     * parseDigit 仍按「恰好一个数字」口径给出 digit（多位数时为 -1），完整文本在 Read.text 里。
     */
    static synchronized Read readText(Bitmap bmp) {
        return infer(bmp, true);
    }

    private static Read infer(Bitmap bmp, boolean lineMode) {
        if (!ready || bmp == null || bmp.isRecycled() || handle == 0L) return new Read(-1, 0f, "");
        int w = bmp.getWidth(), h = bmp.getHeight();
        if (w < 2 || h < 4) return new Read(-1, 0f, "");
        Bitmap scaled = null;
        Bitmap cropped = null;
        try {
            // v2.35：先紧贴墨迹外接框裁切再缩放到高 48。官方 rec 要求「已裁好的单行文字」，
            // 整块视图 A 的原图常常只有一半高度是数字（其余是面板背景），直接整图缩到 48
            // 会让字形实际只剩 ~20px，PP-OCR small 会把 7 看成 8/1；紧贴字形后字形占满 48px。
            // v2.36：期号/倒计时这类整行文本走 tightLineBox（允许一行多位数更宽的宽高比）。
            Bitmap src = bmp;
            try {
                int[] srcPx = new int[w * h];
                bmp.getPixels(srcPx, 0, w, 0, 0, w, h);
                if (lineMode) {
                    int[] lineBox = tightLineBox(srcPx, w, h);
                    if (lineBox != null) {
                        cropped = Bitmap.createBitmap(bmp, lineBox[0], lineBox[1], lineBox[2], lineBox[3]);
                        src = cropped;
                    }
                } else {
                    int[] box = tightCropBox(srcPx, w, h);
                    if (box != null) {
                        cropped = Bitmap.createBitmap(bmp, box[0], box[1], box[2], box[3]);
                        src = cropped;
                    }
                }
            } catch (Throwable ignored) {}
            int sw = src.getWidth(), sh = src.getHeight();
            int targetW = Math.round(sw * (TARGET_H / (float) sh));
            if (targetW < 2) targetW = 2;
            if (targetW > MAX_TARGET_W) targetW = MAX_TARGET_W;
            scaled = Bitmap.createScaledBitmap(src, targetW, TARGET_H, true);
            int[] px = new int[targetW * TARGET_H];
            scaled.getPixels(px, 0, targetW, 0, 0, targetW, TARGET_H);

            // [1,3,48,W] NCHW：先 R 面、再 G 面、再 B 面；归一化 (v/255 - 0.5)/0.5
            int plane = targetW * TARGET_H;
            float[] data = new float[3 * plane];
            for (int i = 0; i < plane; i++) {
                int c = px[i];
                int a = (c >>> 24) & 0xFF;
                int r = (c >> 16) & 0xFF, g = (c >> 8) & 0xFF, b = c & 0xFF;
                if (a != 255) {
                    // 半透明像素先合成到白底（字形图多数不透明，这里只是防御）
                    r = (r * a + 255 * (255 - a)) / 255;
                    g = (g * a + 255 * (255 - a)) / 255;
                    b = (b * a + 255 * (255 - a)) / 255;
                }
                data[i] = r / 127.5f - 1f;
                data[plane + i] = g / 127.5f - 1f;
                data[2 * plane + i] = b / 127.5f - 1f;
            }

            float[] raw = PaddleOcrRecognizer.nativeRunRec(handle, data, targetW);
            if (raw == null || raw.length < 2) return new Read(-1, 0f, "");
            int seqLen = (int) raw[raw.length - 1];
            int flatLen = raw.length - 1;
            if (seqLen <= 0 || flatLen <= 0 || flatLen % seqLen != 0) return new Read(-1, 0f, "");
            int classes = flatLen / seqLen;

            StringBuilder sb = new StringBuilder();
            float scoreSum = 0f;
            int kept = 0;
            int prev = -1;
            for (int t = 0; t < seqLen; t++) {
                int off = t * classes;
                int best = 0;
                float bestVal = raw[off];
                for (int c = 1; c < classes; c++) {
                    float v = raw[off + c];
                    if (v > bestVal) { bestVal = v; best = c; }
                }
                if (best != 0 && best != prev && bestVal >= CTC_MIN_SCORE) {
                    sb.append(charForCtc(best));
                    scoreSum += bestVal;
                    kept++;
                }
                prev = best;
            }
            float avg = kept > 0 ? scoreSum / kept : 0f;
            String text = sb.toString();
            return new Read(parseDigit(text), avg, text);
        } catch (Throwable t) {
            lastError = t.getClass().getSimpleName() + ":" + t.getMessage();
            return new Read(-1, 0f, "");
        } finally {
            if (scaled != null && scaled != bmp) {
                try { scaled.recycle(); } catch (Throwable ignored) {}
            }
            if (cropped != null && cropped != bmp) {
                try { cropped.recycle(); } catch (Throwable ignored) {}
            }
        }
    }

    /**
     * 估计「墨迹外接框」：Otsu 二值化后按少数派判墨迹极性（白底黑字取暗、暗底亮字取亮），
     * 返回 {x, y, w, h}（带 10% 留白）；不像单个字形时返回 null（调用方退回整图）。
     * 保守约束：墨迹要够高（≥图高 22%）、不过宽（宽 ≤ 高×1.8）、不能几乎占满整图。
     */
    private static int[] tightCropBox(int[] px, int w, int h) {
        int n = w * h;
        if (n < 16) return null;
        int[] lum = new int[n];
        int[] hist = new int[256];
        long sum = 0;
        for (int i = 0; i < n; i++) {
            int c = px[i];
            int a = (c >>> 24) & 0xFF;
            int r = (c >> 16) & 0xFF, g = (c >> 8) & 0xFF, b = c & 0xFF;
            if (a != 255) {
                r = (r * a + 255 * (255 - a)) / 255;
                g = (g * a + 255 * (255 - a)) / 255;
                b = (b * a + 255 * (255 - a)) / 255;
            }
            int v = (r * 299 + g * 587 + b * 114) / 1000;
            lum[i] = v;
            hist[v]++;
            sum += v;
        }
        // Otsu 阈值
        long sumB = 0;
        int wB = 0;
        double best = -1;
        int th = 128;
        for (int t = 0; t < 256; t++) {
            wB += hist[t];
            if (wB == 0) continue;
            int wF = n - wB;
            if (wF == 0) break;
            sumB += (long) t * hist[t];
            double mB = sumB / (double) wB;
            double mF = (sum - sumB) / (double) wF;
            double var = (double) wB * wF * (mB - mF) * (mB - mF);
            if (var > best) { best = var; th = t; }
        }
        int dark = 0;
        for (int i = 0; i < n; i++) if (lum[i] <= th) dark++;
        double df = dark / (double) n;
        boolean inkDark;
        if (df >= 0.02 && df <= 0.60) inkDark = true;
        else if (1 - df >= 0.02 && 1 - df <= 0.60) inkDark = false;
        else return null;   // 几乎全黑/全白/对比度太低，不裁
        int l = w, t = h, r = -1, b = -1;
        for (int y = 0; y < h; y++) {
            int row = y * w;
            for (int x = 0; x < w; x++) {
                boolean ink = inkDark ? (lum[row + x] <= th) : (lum[row + x] > th);
                if (ink) {
                    if (x < l) l = x;
                    if (x > r) r = x;
                    if (y < t) t = y;
                    if (y > b) b = y;
                }
            }
        }
        if (r < 0) return null;
        int bw = r - l + 1, bh = b - t + 1;
        if (bw < 4 || bh < 4) return null;
        if (bh < h * 0.22) return null;
        if (bw > bh * 1.8 || bw < bh * 0.12) return null;
        if ((long) bw * bh >= (long) n * 0.96) return null;
        int pad = Math.max(2, Math.round(bh * 0.10f));
        int x0 = Math.max(0, l - pad), y0 = Math.max(0, t - pad);
        int x1 = Math.min(w - 1, r + pad), y1 = Math.min(h - 1, b + pad);
        return new int[]{x0, y0, x1 - x0 + 1, y1 - y0 + 1};
    }

    /**
     * 整行文本的墨迹外接框（期号 / 倒计时）：与 tightCropBox 同样的 Otsu 极性判断，
     * 但允许一行多位数更宽的宽高比（≤ 16）、最小高度放宽到图高 16%。
     * 不像一行文字时返回 null（调用方退回整图缩放）。
     */
    private static int[] tightLineBox(int[] px, int w, int h) {
        int n = w * h;
        if (n < 16) return null;
        int[] lum = new int[n];
        int[] hist = new int[256];
        long sum = 0;
        for (int i = 0; i < n; i++) {
            int c = px[i];
            int a = (c >>> 24) & 0xFF;
            int r = (c >> 16) & 0xFF, g = (c >> 8) & 0xFF, b = c & 0xFF;
            if (a != 255) {
                r = (r * a + 255 * (255 - a)) / 255;
                g = (g * a + 255 * (255 - a)) / 255;
                b = (b * a + 255 * (255 - a)) / 255;
            }
            int v = (r * 299 + g * 587 + b * 114) / 1000;
            lum[i] = v;
            hist[v]++;
            sum += v;
        }
        long sumB = 0;
        int wB = 0;
        double best = -1;
        int th = 128;
        for (int t = 0; t < 256; t++) {
            wB += hist[t];
            if (wB == 0) continue;
            int wF = n - wB;
            if (wF == 0) break;
            sumB += (long) t * hist[t];
            double mB = sumB / (double) wB;
            double mF = (sum - sumB) / (double) wF;
            double var = (double) wB * wF * (mB - mF) * (mB - mF);
            if (var > best) { best = var; th = t; }
        }
        int dark = 0;
        for (int i = 0; i < n; i++) if (lum[i] <= th) dark++;
        double df = dark / (double) n;
        boolean inkDark;
        if (df >= 0.02 && df <= 0.60) inkDark = true;
        else if (1 - df >= 0.02 && 1 - df <= 0.60) inkDark = false;
        else return null;
        int l = w, t = h, r = -1, b = -1;
        for (int y = 0; y < h; y++) {
            int row = y * w;
            for (int x = 0; x < w; x++) {
                boolean ink = inkDark ? (lum[row + x] <= th) : (lum[row + x] > th);
                if (ink) {
                    if (x < l) l = x;
                    if (x > r) r = x;
                    if (y < t) t = y;
                    if (y > b) b = y;
                }
            }
        }
        if (r < 0) return null;
        int bw = r - l + 1, bh = b - t + 1;
        if (bw < 4 || bh < 4) return null;
        if (bh < h * 0.16) return null;
        if (bw > bh * 16 || bw < bh * 0.08) return null;
        if ((long) bw * bh >= (long) n * 0.96) return null;
        int padY = Math.max(2, Math.round(bh * 0.10f));
        int padX = Math.max(2, Math.round(bh * 0.18f));
        int x0 = Math.max(0, l - padX), y0 = Math.max(0, t - padY);
        int x1 = Math.min(w - 1, r + padX), y1 = Math.min(h - 1, b + padY);
        return new int[]{x0, y0, x1 - x0 + 1, y1 - y0 + 1};
    }

    /** 类别下标 → 字符：0 是 blank，1..dict.size 对应字典各行，之后是空格类 */
    private static String charForCtc(int idx) {
        int d = idx - 1;
        if (d >= 0 && d < dict.size()) {
            String s = dict.get(d);
            return s == null ? "" : s;
        }
        return " ";
    }

    /** 与 ML Kit 读数一致的口径：整段文本里恰好一个数字、且没有别的拉丁字母/数字 */
    private static int parseDigit(String text) {
        if (text == null) return -1;
        int digit = -1, n = 0, others = 0;
        for (int i = 0; i < text.length(); i++) {
            char c = text.charAt(i);
            int v = digitOf(c);
            if (v >= 0) { digit = v; n++; }
            else if (c < 128 && Character.isLetterOrDigit(c)) others++;
        }
        return (n == 1 && others == 0) ? digit : -1;
    }

    private static int digitOf(char c) {
        if (c >= '0' && c <= '9') return c - '0';
        if (c >= '０' && c <= '９') return c - '０';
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
            default:
                return -1;
        }
    }
}
