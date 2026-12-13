package com.example.datamonitor;

import android.graphics.Bitmap;
import android.graphics.Rect;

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
 */
final class MlKitDigitRecognizer {

    private static volatile TextRecognizer recognizer;

    private MlKitDigitRecognizer() {}

    /** 构造 ML Kit 识别器失败时（例如某些精简系统缺少依赖），走 Tesseract 兜底 */
    static boolean available() {
        try {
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
     * 读一个数字。只接受「框选区域内」的字，避免把旁边卡牌/面板上的数字读进来。
     * 返回 -1 表示没读出来或读出多个不同数字（有歧义）。
     */
    static int read(Variant v) {
        if (v == null || v.bmp == null || v.exact == null) return -1;
        try {
            InputImage image = InputImage.fromBitmap(v.bmp, 0);
            Text text = Tasks.await(get().process(image), 6, TimeUnit.SECONDS);
            if (text == null) return -1;

            Rect allowed = expand(v.exact, 0.20f);
            int centerX = v.exact.centerX(), centerY = v.exact.centerY();
            int minH = Math.max(6, Math.round(v.exact.height() * 0.35f));

            List<Integer> found = new ArrayList<>();
            for (Text.TextBlock block : text.getTextBlocks()) {
                for (Text.Line line : block.getLines()) {
                    for (Text.Element el : line.getElements()) {
                        String s = el.getText();
                        if (s == null) continue;
                        // 只认「一个元素里恰好一个数字」的情况；两位数/夹字的一律视为歧义
                        int digit = -1, count = 0;
                        for (int i = 0; i < s.length(); i++) {
                            char c = s.charAt(i);
                            if (c >= '0' && c <= '9') { digit = c - '0'; count++; }
                        }
                        if (count == 0 && s.length() == 1) {
                            // 拉丁模型偶尔把数字读成形近字母；只映射最不容易歧义的几个，
                            // 再靠外层「三次完全一致」把误映射拦住。
                            int d = lookAlike(s.charAt(0));
                            if (d >= 0) { digit = d; count = 1; }
                        }
                        if (count != 1) continue;
                        Rect r = el.getBoundingBox();
                        if (r == null) continue;
                        if (r.height() < minH) continue;
                        // 字的中心必须落在用户框附近，且宽高比例像数字（不是一条竖线/色块）
                        if (!allowed.contains(Math.round((r.left + r.right) / 2f),
                                Math.round((r.top + r.bottom) / 2f))) continue;
                        float aspect = r.width() / (float) Math.max(1, r.height());
                        if (aspect < 0.12f || aspect > 1.6f) continue;
                        // 多个候选都读成同一个数字没问题；读成不同数字说明这帧不可信
                        if (!found.contains(digit)) found.add(digit);
                    }
                }
            }
            if (found.size() == 1) return found.get(0);
            if (found.size() > 1) return -1;

            // 兜底：整段文本里只有一个数字（有些字体会把数字和中文合成一个 block）
            String all = text.getText();
            int d = -1, n = 0;
            if (all != null) {
                for (int i = 0; i < all.length(); i++) {
                    char c = all.charAt(i);
                    int val = -1;
                    if (c >= '0' && c <= '9') val = c - '0';
                    else if (all.length() == 1) val = lookAlike(c);
                    if (val >= 0) { d = val; n++; }
                }
            }
            return n == 1 ? d : -1;
        } catch (Throwable t) {
            return -1;
        }
    }

    /** 只有这几个字母在屏幕数字场景里基本不会是别的意思；靠三次一致再兜一层 */
    private static int lookAlike(char c) {
        switch (c) {
            case 'O': case 'o': return 0;
            case 'I': case 'l': case 'i': return 1;
            case 'Z': case 'z': return 2;
            case 'S': case 's': return 5;
            case 'B': return 8;
            default: return -1;
        }
    }

    private static Rect expand(Rect r, float f) {
        int dx = Math.max(4, Math.round(r.width() * f));
        int dy = Math.max(4, Math.round(r.height() * f));
        return new Rect(r.left - dx, r.top - dy, r.right + dx, r.bottom + dy);
    }
}
