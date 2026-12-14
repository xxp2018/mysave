package com.example.datamonitor;

import android.content.Context;
import android.content.Intent;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Color;
import android.graphics.Rect;
import android.graphics.PixelFormat;
import android.hardware.display.DisplayManager;
import android.hardware.display.VirtualDisplay;
import android.media.Image;
import android.media.ImageReader;
import android.media.projection.MediaProjection;
import android.media.projection.MediaProjectionManager;
import android.os.Handler;
import android.os.HandlerThread;
import android.util.Base64;
import android.util.DisplayMetrics;
import android.view.WindowManager;

import com.googlecode.tesseract.android.TessBaseAPI;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.ByteBuffer;
import java.util.concurrent.TimeUnit;

/**
 * 屏幕采集核心（进程级单例）。
 *
 * 职责：
 *  1) 持有 MediaProjection 与 ImageReader/VirtualDisplay，抓取当前整屏真实帧；
 *  2) 按归一化选区裁剪；
 *  3) 变化检测（dHash 汉明距离 / 像素平均绝对差），无变化跳过、失败保留基准；
 *  4) OCR：POST 裁剪帧到本机 PP-OCRv8 服务（OpenCV + PaddleOCR，本地免费）；
 *  5) 识别成功时把结果交给上层（插件）回传 JS。
 *
 * 不绕过任何系统安全机制：依赖用户显式授权 MediaProjection，
 * 受系统保护（FLAG_SECURE）的窗口本身会呈黑色，本工具不做也没有绕过。
 */
public final class ScreenCaptureManager {

    private static final ScreenCaptureManager INSTANCE = new ScreenCaptureManager();
    public static ScreenCaptureManager get() { return INSTANCE; }
    private ScreenCaptureManager() {}

    private Context appCtx;
    private MediaProjection projection;
    private ImageReader reader;
    private VirtualDisplay virtualDisplay;
    private HandlerThread captureThread;
    private Handler captureHandler;

    private int screenW, screenH, densityDpi;
    private String lastError = "";

    public String getLastError() { return lastError; }

    private static String describe(Throwable t) {
        String m = t == null ? null : t.getMessage();
        return (t == null ? "UnknownError" : t.getClass().getSimpleName()) + (m != null ? ": " + m : "");
    }

    // 内存基准（不落盘）：两个选区各自一套。索引 0=蓝（左框），1=红（右框）
    private final String[] baselineHash = new String[2];
    private final byte[][] baselinePixels = new byte[2][];
    /** 上一次识别失败的画面指纹：同一张图不再重复识别，避免「一直失败」的循环 */
    private final String[] lastFailHash = new String[2];
    /** 最近一次识别过程说明，用于界面展示与排障 */
    private final String[] detectNote = new String[]{"", ""};
    /** 两个选区最后一次成功识别出的数字；只有两边都有值才写入一条记录 */
    private final int[] lastValue = new int[]{-1, -1};
    private static final int DHASH_W = 9, DHASH_H = 8;
    private static final int PIXEL_SIZE = 32;
    private static final float PIXEL_THRESHOLD = 10f;

    public interface Callback {
        void onEvent(String type, String text, String detail); // frame/skip/fail/ok
        void onData(int red, int blue, long timeMs);
        /** 每帧裁剪出的识别区域实拍（data:image/jpeg;base64,...），用于界面实时预览 */
        void onPreview(String dataUrl, String caption);
        /** 双选区每帧实拍：蓝框、红框各一张，界面左右并排显示 */
        void onPreviewPair(String blueUrl, String redUrl, String blueCaption, String redCaption);
    }

    /** Android 14 起授权 Intent（token）一次性有效，暂存后由前台服务在 startForeground 之后消费。 */
    private int pendingResultCode = 0;
    private Intent pendingData = null;

    /** 授权回调里调用：只暂存令牌数据，绝不在这里调用 getMediaProjection。 */
    public synchronized void setProjectionToken(int resultCode, Intent data) {
        pendingResultCode = resultCode;
        pendingData = data;
    }

    public synchronized boolean hasPendingToken() { return pendingData != null; }

    /**
     * 建立投影会话：必须由 CaptureService 在
     * startForeground(FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION) 完成之后调用。
     * Android 14（targetSdk 34）要求在调用 getMediaProjection() 之前，应用必须已经
     * 以 mediaProjection 类型进入前台，否则抛 SecurityException（正是真机所报错误）。
     */
    public synchronized boolean initFromService(Context ctx) {
        lastError = "";
        if (projection != null) return true;   // 已建立，避免重复消费一次性 token
        if (pendingData == null) { lastError = "授权数据为空（未收到系统授权结果）"; return false; }
        try {
            appCtx = ctx.getApplicationContext();
            MediaProjectionManager mpm = (MediaProjectionManager)
                    appCtx.getSystemService(Context.MEDIA_PROJECTION_SERVICE);
            projection = mpm.getMediaProjection(pendingResultCode, pendingData);
            if (projection == null) { lastError = "getMediaProjection 返回 null"; return false; }
            pendingData = null;   // token 一次性，用完即弃

            WindowManager wm = (WindowManager) appCtx.getSystemService(Context.WINDOW_SERVICE);
            DisplayMetrics dm = new DisplayMetrics();
            wm.getDefaultDisplay().getRealMetrics(dm);
            screenW = dm.widthPixels;
            screenH = dm.heightPixels;
            densityDpi = dm.densityDpi;

            captureThread = new HandlerThread("screen-capture");
            captureThread.start();
            captureHandler = new Handler(captureThread.getLooper());

            // 必须在 createVirtualDisplay 之前注册回调，否则抛 IllegalStateException；
            // 系统回收投影时清理状态，避免后续抓帧拿到黑屏/空帧。
            projection.registerCallback(new android.media.projection.MediaProjection.Callback() {
                @Override public void onStop() {
                    synchronized (ScreenCaptureManager.this) {
                        try { if (virtualDisplay != null) virtualDisplay.release(); } catch (Throwable ignored) {}
                        virtualDisplay = null; reader = null; projection = null; pendingData = null;
                    }
                    ScreenCapturePlugin.emitEvent("stop", "系统已停止屏幕采集", "请重新点击选区授权");
                }
            }, captureHandler);

            reader = ImageReader.newInstance(screenW, screenH, PixelFormat.RGBA_8888, 2);
            return true;
        } catch (Throwable t) {
            lastError = describe(t);
            if (projection != null) { try { projection.stop(); } catch (Throwable ignored) {} }
            projection = null;
            return false;
        }
    }

    /**
     * 第二步：创建 VirtualDisplay。Android 14（targetSdk 34）要求必须在 mediaProjection
     * 类型前台服务运行之后调用，否则抛 SecurityException。所以从服务的 onStartCommand 调用。
     */
    public synchronized boolean ensureDisplay() {
        lastError = "";
        if (projection == null) { lastError = "投影令牌为空（授权未建立）"; return false; }
        if (virtualDisplay != null) return true;
        try {
            if (reader == null) reader = ImageReader.newInstance(screenW, screenH, PixelFormat.RGBA_8888, 2);
            try {
                virtualDisplay = projection.createVirtualDisplay(
                        "DataMonitorCapture", screenW, screenH, densityDpi,
                        DisplayManager.VIRTUAL_DISPLAY_FLAG_AUTO_MIRROR,
                        reader.getSurface(), null, captureHandler);
            } catch (Throwable first) {
                lastError = "AUTO_MIRROR 失败：" + describe(first);
                // 某些 ROM 不接受 AUTO_MIRROR，降级为普通虚拟显示再试一次
                try {
                    virtualDisplay = projection.createVirtualDisplay(
                            "DataMonitorCapture", screenW, screenH, densityDpi, 0,
                            reader.getSurface(), null, captureHandler);
                } catch (Throwable second) {
                    lastError = lastError + " / 普通模式失败：" + describe(second);
                    return false;
                }
            }
            if (virtualDisplay == null) { lastError = lastError.isEmpty() ? "createVirtualDisplay 返回 null" : lastError; return false; }
            return true;
        } catch (Throwable t) {
            lastError = describe(t);
            return false;
        }
    }

    public boolean isReady() { return projection != null && reader != null && virtualDisplay != null; }

    // ============ 本地离线 OCR（Tesseract）============
    private volatile TessBaseAPI tess;
    private String tessDataPath;

    /** 把 assets 里的 eng.traineddata 复制到应用私有目录并返回 tessdata 父路径。
     *  首次调用会复制约 4MB，之后直接复用。 */
    private synchronized String ensureTessData(Context ctx) {
        if (tessDataPath != null) return tessDataPath;
        try {
            File dir = new File(ctx.getFilesDir(), "tessdata");
            if (!dir.exists()) dir.mkdirs();
            File trained = new File(dir, "eng.traineddata");
            if (!trained.exists() || trained.length() < 1000000) {
                InputStream in = ctx.getAssets().open("tessdata/eng.traineddata");
                FileOutputStream out = new FileOutputStream(trained);
                byte[] buf = new byte[8192];
                int n;
                while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
                out.flush(); out.close(); in.close();
            }
            tessDataPath = ctx.getFilesDir().getAbsolutePath();
            return tessDataPath;
        } catch (Throwable t) {
            lastError = "准备离线识别数据失败：" + describe(t);
            return null;
        }
    }

    /** 获取（必要时初始化）Tesseract 引擎。线程安全，进程内单例。 */
    private synchronized TessBaseAPI getTess(Context ctx) {
        if (tess != null) return tess;
        String path = ensureTessData(ctx);
        if (path == null) return null;
        TessBaseAPI api = new TessBaseAPI();
        try {
            if (!api.init(path, "eng")) {
                lastError = "离线识别引擎初始化失败";
                api.recycle();
                return null;
            }
            // 只认数字，页面分割模式=单行/稀疏文本，提升数字识别率
            api.setVariable("tessedit_char_whitelist", "0123456789");
            // 选区里通常是同一行的两个数字，单行模式识别率高于整块模式
            api.setPageSegMode(TessBaseAPI.PageSegMode.PSM_SINGLE_LINE);
            tess = api;
            return tess;
        } catch (Throwable t) {
            lastError = "离线识别引擎初始化异常：" + describe(t);
            try { api.recycle(); } catch (Throwable ignored) {}
            return null;
        }
    }

    public synchronized void releaseProjection() {
        try { if (virtualDisplay != null) virtualDisplay.release(); } catch (Throwable ignored) {}
        try { if (reader != null) reader.close(); } catch (Throwable ignored) {}
        try { if (projection != null) projection.stop(); } catch (Throwable ignored) {}
        virtualDisplay = null; reader = null; projection = null;
        try { if (captureThread != null) captureThread.quitSafely(); } catch (Throwable ignored) {}
        captureThread = null; captureHandler = null;
    }

    /** 抓当前屏幕一帧（同步等待，最多约 1.5 秒） */
    public Bitmap grabFrame() {
        if (reader == null) return null;
        for (int i = 0; i < 30; i++) {
            Image img = null;
            try { img = reader.acquireLatestImage(); } catch (Throwable ignored) {}
            if (img != null) {
                try {
                    return imageToBitmap(img);
                } finally {
                    try { img.close(); } catch (Throwable ignored) {}
                }
            }
            try { Thread.sleep(50); } catch (InterruptedException e) { return null; }
        }
        return null;
    }

    private Bitmap imageToBitmap(Image img) {
        Image.Plane[] planes = img.getPlanes();
        if (planes == null || planes.length == 0) return null;
        ByteBuffer buffer = planes[0].getBuffer();
        int pixelStride = planes[0].getPixelStride();
        int rowStride = planes[0].getRowStride();
        int rowPadding = rowStride - pixelStride * img.getWidth();
        int bw = img.getWidth() + rowPadding / pixelStride;
        Bitmap big = Bitmap.createBitmap(bw, img.getHeight(), Bitmap.Config.ARGB_8888);
        big.copyPixelsFromBuffer(buffer);
        Bitmap out = Bitmap.createBitmap(big, 0, 0, img.getWidth(), img.getHeight());
        big.recycle();
        return out;
    }

    /** 保存帧到缓存文件，供选区 Activity 显示 */
    public String saveFrameToCache(Bitmap frame) {
        if (frame == null || appCtx == null) return null;
        try {
            java.io.File f = new java.io.File(appCtx.getCacheDir(), "screen-frame.png");
            ByteArrayOutputStream bos = new ByteArrayOutputStream();
            frame.compress(Bitmap.CompressFormat.PNG, 100, bos);
            java.io.FileOutputStream fos = new java.io.FileOutputStream(f);
            fos.write(bos.toByteArray());
            fos.close();
            return f.getAbsolutePath();
        } catch (Throwable t) {
            return null;
        }
    }

    /** 抓帧预览：用户框了多大就显示多大，零外扩，严格等于选区 */
    public Bitmap cropExact(Bitmap frame, double[] region) {
        return cropWith(frame, region, 0f, 0f);
    }

    /**
     * 变化检测用：上下 35% 高、左右 5% 宽。
     * 范围越贴近用户框的区域，画面变化的判定越灵敏。
     */
    public Bitmap crop(Bitmap frame, double[] region) {
        return cropWith(frame, region, 0.05f, 0.35f);
    }

    /**
     * 识别专用裁剪：上下各外扩 85% 高（整块高度约选区的 2.7 倍）、左右 10%。
     * 选区常常只有屏幕高度的 3%（约 70px），只外扩 35% 时数字底部仍被切掉。
     * 注意：这只是给 OCR 的「上下文」，界面预览永远用 cropExact()，不会变大。
     */
    public Bitmap cropForRecognize(Bitmap frame, double[] region) {
        return cropWith(frame, region, 0.10f, 0.85f);
    }

    /** 用户框选区域在「识别宽裁剪」里的相对位置，供 ML Kit 只在框内找数字 */
    public Rect exactRectInWide(double[] region, int frameW, int frameH) {
        Rect wide = cropRect(frameW, frameH, region, 0.10f, 0.85f);
        Rect exact = cropRect(frameW, frameH, region, 0f, 0f);
        if (wide == null || exact == null) return null;
        Rect rel = new Rect(exact.left - wide.left, exact.top - wide.top,
                exact.right - wide.left, exact.bottom - wide.top);
        if (!rel.intersect(0, 0, wide.width(), wide.height())) return null;
        return rel;
    }

    private Bitmap cropWith(Bitmap frame, double[] region, float padXf, float padYf) {
        if (frame == null) return null;
        Rect r = cropRect(frame.getWidth(), frame.getHeight(), region, padXf, padYf);
        if (r == null) return null;
        try { return Bitmap.createBitmap(frame, r.left, r.top, r.width(), r.height()); }
        catch (Throwable t) { return null; }
    }

    private Rect cropRect(int fw, int fh, double[] region, float padXf, float padYf) {
        if (region == null || region.length < 4) return null;
        int x = (int) Math.round(region[0] * fw);
        int y = (int) Math.round(region[1] * fh);
        int w = Math.max(1, (int) Math.round(region[2] * fw));
        int h = Math.max(1, (int) Math.round(region[3] * fh));

        int padX = padXf <= 0 ? 0 : Math.max(3, Math.round(w * padXf));
        int padY = padYf <= 0 ? 0 : Math.max(3, Math.round(h * padYf));
        x -= padX;
        y -= padY;
        w += padX * 2;
        h += padY * 2;

        x = Math.max(0, x);
        y = Math.max(0, y);
        w = Math.min(w, fw - x);
        h = Math.min(h, fh - y);
        if (w < 2 || h < 2) return null;
        return new Rect(x, y, x + w, y + h);
    }

    public void resetBaseline() {
        for (int i = 0; i < 2; i++) {
            baselineHash[i] = null;
            baselinePixels[i] = null;
            lastFailHash[i] = null;
            detectNote[i] = "";
            lastValue[i] = -1;
        }
    }

    /** 与指定选区（0=蓝, 1=红）的基准比较；只读，绝不修改基准。首帧无基准视为变化。 */
    public String[] detectChange(Bitmap crop, String algo, int idx) {
        if (crop == null) return new String[]{"false", "无图像"};
        if ("pixel".equals(algo)) {
            byte[] fp = grayscale(crop, PIXEL_SIZE, PIXEL_SIZE);
            if (baselinePixels[idx] == null) return new String[]{"true", "首帧无基准", "first"};
            double diff = meanAbsDiff(baselinePixels[idx], fp);
            return new String[]{String.valueOf(diff > PIXEL_THRESHOLD), "平均像素差 " + String.format("%.1f", diff)};
        }
        String h = dHash(crop);
        if (baselineHash[idx] == null) return new String[]{"true", "首帧无基准", "first"};
        int dist = hamming(baselineHash[idx], h);
        return new String[]{String.valueOf(dist > 2), "汉明距离 " + dist};
    }

    /** 只在 OCR 成功后调用 */
    public void updateBaseline(Bitmap crop, String algo, int idx) {
        if (crop == null) return;
        if ("pixel".equals(algo)) baselinePixels[idx] = grayscale(crop, PIXEL_SIZE, PIXEL_SIZE);
        else baselineHash[idx] = dHash(crop);
    }

    private byte[] grayscale(Bitmap src, int w, int h) {
        Bitmap s = Bitmap.createScaledBitmap(src, w, h, true);
        int[] px = new int[w * h];
        s.getPixels(px, 0, w, 0, 0, w, h);
        byte[] out = new byte[w * h];
        for (int i = 0; i < px.length; i++) {
            int c = px[i];
            int r = (c >> 16) & 0xFF, g = (c >> 8) & 0xFF, b = c & 0xFF;
            out[i] = (byte) ((r * 299 + g * 587 + b * 114) / 1000);
        }
        s.recycle();
        return out;
    }

    private String dHash(Bitmap src) {
        byte[] g = grayscale(src, DHASH_W, DHASH_H);
        StringBuilder sb = new StringBuilder(DHASH_W * DHASH_H);
        for (int y = 0; y < DHASH_H; y++) {
            for (int x = 0; x < DHASH_W - 1; x++) {
                int a = g[y * DHASH_W + x] & 0xFF;
                int b = g[y * DHASH_W + x + 1] & 0xFF;
                sb.append(a > b ? '1' : '0');
            }
        }
        return sb.toString();
    }

    private int hamming(String a, String b) {
        int n = 0;
        int len = Math.min(a.length(), b.length());
        for (int i = 0; i < len; i++) if (a.charAt(i) != b.charAt(i)) n++;
        return n;
    }

    private double meanAbsDiff(byte[] a, byte[] b) {
        int len = Math.min(a.length, b.length);
        long sum = 0;
        for (int i = 0; i < len; i++) sum += Math.abs((a[i] & 0xFF) - (b[i] & 0xFF));
        return len == 0 ? 0 : sum / (double) len;
    }

    /** 裁剪帧转 dataURL */
    private String toDataURL(Bitmap crop) {
        ByteArrayOutputStream bos = new ByteArrayOutputStream();
        crop.compress(Bitmap.CompressFormat.PNG, 100, bos);
        return "data:image/png;base64," + Base64.encodeToString(bos.toByteArray(), Base64.NO_WRAP);
    }

    /**
     * 单区识别（多引擎 + 多变异 + 单字直读）：
     *   第 0 层（预处理）：裁出选区上下文 → 灰度化 → 局部自适应阈值二值化 → 白底黑字。
     *   第 1 层（多变异）：① 整块二值化 ② 灰度拉伸 ③ 整块放大 2.2 倍 ④ 整块原始彩色。
     *   第 2 层（单字直读）：选区里往往是「0点」「8点」，整块送 OCR 时「点」的四点底会被
     *            读成 4、卜头被读成 1，两个结果互相矛盾就整期判「需复核」。这里先把
     *            「最像数字的那个字」切出来、四周留白、放大成单字图再读（真机红 0 失败的真因）。
     *   第 3 层（换引擎）：仍然没有结论时，同样的图再交给 Tesseract（带数字白名单）投票。
     *   第 4 层（字形校验）：OCR 全灭或两个引擎平票时，用几何结构定案——0 有一个居中的
     *            闭合环，4 一个环都没有，这一条几乎不会错。
     * idx 0=蓝（左框），1=红（右框）；-1 表示失败。
     */
    public int recognizeDigit(Bitmap crop, Rect exact, int idx) {
        String name = idx == 0 ? "蓝" : "红";
        if (crop == null) { detectNote[idx] = name + "：裁剪失败"; return -1; }
        final Rect ex = exact == null ? new Rect(0, 0, crop.getWidth(), crop.getHeight()) : exact;

        boolean mlKit = MlKitDigitRecognizer.available();
        // Tesseract 只在 ML Kit 判不出来时才初始化：初始化要读 4MB 语言包，不能拖慢正常帧
        TessBaseAPI api = mlKit ? null : (appCtx == null ? null : getTess(appCtx));
        if (!mlKit && api == null) { detectNote[idx] = "OCR 引擎未就绪"; return -1; }

        int[] vals = new int[]{-1, -1, -1, -1, -1, -1, -1, -1};
        int attempts = 0;
        int picked = -1;
        GlyphShape.Glyph glyph = null;
        try {
            if (mlKit) {
                // 第一轮：整块二值化 / 灰度拉伸 / 二值化放大
                for (int i = 0; i < 3; i++) vals[attempts++] = runAttempt(crop, ex, i, true, api, null);
                picked = decide(vals, attempts, true);

                // 补采：原始彩色图
                if (picked == NEED_EXTRA) {
                    vals[attempts++] = runAttempt(crop, ex, 3, true, api, null);
                    picked = decide(vals, attempts, true);
                }
            } else {
                // 没有 ML Kit 时直接用 Tesseract 跑前两路
                for (int i = 0; i < 2; i++) vals[attempts++] = runAttempt(crop, ex, i, false, api, null);
                picked = decide(vals, attempts, true);
            }

            // 单字直读（关键）：把「数字那个字」切出来单独读，避开「点」的干扰
            if (picked == NEED_EXTRA || picked < 0) {
                glyph = GlyphShape.pick(crop, ex);
                if (glyph != null && glyph.mask != null) {
                    vals[attempts++] = runAttempt(crop, ex, 4, mlKit, api, glyph);
                    picked = decide(vals, attempts, true);
                }
            }

            // 换引擎兜底：同样的图交给 Tesseract 再读，与 ML Kit 的结果一起投票
            if ((picked == NEED_EXTRA || picked < 0) && appCtx != null) {
                if (api == null) api = getTess(appCtx);
                if (api != null) {
                    if (glyph != null && glyph.mask != null && attempts < vals.length) {
                        vals[attempts++] = runAttempt(crop, ex, 4, false, api, glyph);
                    }
                    if (attempts < vals.length) {
                        vals[attempts++] = runAttempt(crop, ex, 0, false, api, null);
                    }
                    picked = decide(vals, attempts, false);
                }
            }
        } catch (Throwable t) {
            detectNote[idx] = name + "：识别异常 " + describe(t);
        } finally {
            if (api != null) { try { api.clear(); } catch (Throwable ignored) {} }
        }

        // 第 4 层：字形校验兜底
        boolean byShape = false;
        if (picked < 0 && glyph != null) {
            int d = resolvedByShape(vals, attempts, glyph);
            if (d >= 0) { picked = d; byShape = true; }
        }

        // 交叉校验：OCR 只拿到一票、又和字形结构矛盾时以结构为准。
        // 典型场景——「0点」里的「点」被 Tesseract 读成 4，而选中的那个字明明是一个
        // 居中的闭合环（4 是没有环的），这时不能写 4。
        if (picked >= 0 && !byShape && glyph != null
                && glyph.digit >= 0 && glyph.confidence >= 80 && glyph.digit != picked) {
            if (countVotes(vals, attempts, picked) <= 1) {
                picked = glyph.digit;
                byShape = true;
            }
        }

        if (picked >= 0) {
            String how = byShape
                    ? "字形校验(" + (glyph.holes == 1 ? "单环居中" : glyph.holes + " 个环") + ")"
                    : pickLabel(vals, attempts, picked);
            detectNote[idx] = name + " " + picked + " · " + how + " " + fmtVals(vals, attempts);
            return picked;
        }
        detectNote[idx] = name + "：" + fmtVals(vals, attempts) + " · 需复核";
        return -1;
    }

    /**
     * OCR 没结论时，用字形结构给出定案：
     *   ① 已有某个数字被读到过，且与结构判读一致 → 采信（例如读到一次 0，结构也是单环居中 → 0）；
     *   ② 完全没读到，但结构判读非常明确（置信度 ≥ 78，如 0 / 8）→ 采信结构结果；
     *   ③ 结构也模棱两可 → 返回 -1，继续判「需复核」。
     */
    private static int resolvedByShape(int[] vals, int n, GlyphShape.Glyph g) {
        if (g == null || g.digit < 0) return -1;
        for (int i = 0; i < n && i < vals.length; i++) {
            if (vals[i] == g.digit) return g.digit;
        }
        return g.confidence >= 78 ? g.digit : -1;
    }

    private static int countVotes(int[] vals, int n, int digit) {
        int c = 0;
        for (int i = 0; i < n && i < vals.length; i++) if (vals[i] == digit) c++;
        return c;
    }

    /**
     * 第 i 路读一次（引擎由调用方指定）：
     *   0 整块二值化 / 1 整块灰度拉伸 / 2 整块二值化+放大 2.2 倍 / 3 整块原始彩色 /
     *   4 单字直读（把「数字那个字」切出来、留白、放大）
     */
    private int runAttempt(Bitmap crop, Rect ex, int i, boolean useMlKit, TessBaseAPI api, GlyphShape.Glyph glyph) {
        MlKitDigitRecognizer.Variant v = buildVariant(crop, ex, i, glyph);
        try {
            if (v == null || v.bmp == null) return -1;
            if (useMlKit) return MlKitDigitRecognizer.read(v);
            if (api == null) return -1;
            DigitRecognizer.SingleResult r = DigitRecognizer.recognizeDigit(api, v.bmp);
            return r == null ? -1 : r.digit;
        } catch (Throwable t) {
            return -1;
        } finally {
            recycleVariant(v, crop);
        }
    }

    /** 预处理变异：0 二值化 / 1 灰度拉伸 / 2 二值化放大 2.2 倍 / 3 原始彩色 / 4 单字直读 */
    private MlKitDigitRecognizer.Variant buildVariant(Bitmap crop, Rect ex, int i, GlyphShape.Glyph glyph) {
        switch (i) {
            case 0: return MlKitDigitRecognizer.binarized(crop, ex);
            case 1: return MlKitDigitRecognizer.contrast(crop, ex);
            case 2: return MlKitDigitRecognizer.binarized(crop, ex, 2.2f, 8);
            case 4: {
                if (glyph == null) return MlKitDigitRecognizer.binarized(crop, ex, 2.2f, 8);
                // 目标字高放到 ~110px：太小 ML Kit 认不出，太大又慢
                float scale = Math.max(1.5f, Math.min(4.5f, 110f / Math.max(6, glyph.h)));
                Bitmap one = GlyphShape.isolate(crop, glyph, scale, 34);
                if (one == null) return MlKitDigitRecognizer.binarized(crop, ex, 2.2f, 8);
                return new MlKitDigitRecognizer.Variant(one, new Rect(0, 0, one.getWidth(), one.getHeight()));
            }
            default: return MlKitDigitRecognizer.original(crop, ex);
        }
    }

    /** original() 借用的是传入的 bitmap，只有我们自己新建的变体才回收 */
    private static void recycleVariant(MlKitDigitRecognizer.Variant v, Bitmap borrowed) {
        if (v != null && v.bmp != null && v.bmp != borrowed) {
            try { v.bmp.recycle(); } catch (Throwable ignored) {}
        }
    }

    /** 决策需要补采一次 */
    private static final int NEED_EXTRA = -2;

    /**
     * 投票决策：
     *   ① 某个数字拿到 ≥2 票 → 采纳（三取二，或补采/换引擎后凑够两票）；
     *   ② 只有一次读成功（其余都是 ?）→ 直接采纳那一次；
     *   ③ 全都失败、或几次结果互不相同（互相矛盾）→ 还有路可走就返回 NEED_EXTRA。
     */
    private static int decide(int[] vals, int n, boolean more) {
        int[] cnt = new int[10];
        int distinct = 0, only = -1;
        for (int i = 0; i < n && i < vals.length; i++) {
            int v = vals[i];
            if (v < 0 || v > 9) continue;
            if (cnt[v]++ == 0) { distinct++; only = v; }
        }
        int best = -1, bestN = 0;
        for (int d = 0; d <= 9; d++) {
            if (cnt[d] > bestN) { bestN = cnt[d]; best = d; }
        }
        if (bestN >= 2) {
            // 两个数字票数相同（如 ML Kit 读 8 两票、Tesseract 读 0 两票）说明引擎互相矛盾，
            // 这种情况宁可判「需复核」也不写一条错数据
            int tied = 0;
            for (int d = 0; d <= 9; d++) if (cnt[d] == bestN) tied++;
            if (tied > 1) return more ? NEED_EXTRA : -1;
            return best;
        }
        if (distinct == 1) return only;
        return more ? NEED_EXTRA : -1;
    }

    /** 采纳依据的说明文案 */
    private static String pickLabel(int[] vals, int n, int picked) {
        int c = 0;
        for (int i = 0; i < n && i < vals.length; i++) if (vals[i] == picked) c++;
        if (c >= 2) return n > 4 ? "换引擎复核一致" : (n > 3 ? "补采后两票" : "三取二");
        return "单次采纳";
    }

    private static final String[] CN_NUM = {"零", "一", "二", "三", "四", "五", "六", "七", "八", "九", "十"};

    private static String fmtVals(int[] vals, int n) {
        String head = (n >= 0 && n < CN_NUM.length ? CN_NUM[n] : String.valueOf(n)) + "次结果 ";
        StringBuilder sb = new StringBuilder(head);
        for (int i = 0; i < n && i < vals.length; i++) {
            if (i > 0) sb.append('/');
            sb.append(vals[i] < 0 ? "?" : String.valueOf(vals[i]));
        }
        return sb.toString();
    }


    /**
     * 单个采集周期（在服务线程调用）。
     * 双选区：0=蓝（左框）、1=红（右框）。
     * 关键：先对两边各自做变化检测，只要「任一边有变化」，就从同一个当前帧
     * 重新识别两边——不再因为某边显示「无变化」而跳过它。否则会出现
     * 「一边识别出数字、另一边没识别」，凑不齐一对，整条数据无法写入。
     * 只有「两边都没变化」才跳过整个周期。
     */
    public void tick(double[][] regions, String algo, String endpoint, Callback cb) {
        if (!isReady() || regions == null || regions.length < 2) return;
        Bitmap frame = grabFrame();
        if (frame == null) return;
        if (cb != null) cb.onEvent("frame", "抓帧成功", frame.getWidth() + "×" + frame.getHeight());

        detectNote[0] = "";
        detectNote[1] = "";
        String[] urls = new String[]{null, null};
        String[] captions = new String[]{"等待抓帧", "等待抓帧"};
        int[] cycleValue = new int[]{-1, -1};   // 只认本帧结果，绝不沿用上一帧的旧值
        boolean[] changed = new boolean[2];
        Bitmap[] narrows = new Bitmap[2];

        // 第一步：两边都做「抓帧预览 + 变化检测」，先不识别
        for (int i = 0; i < 2; i++) {
            String name = i == 0 ? "蓝" : "红";

            // 抓帧预览：严格等于用户框选的大小，不加任何外扩
            Bitmap exact = cropExact(frame, regions[i]);
            urls[i] = previewDataUrl(exact);
            if (exact != null) try { exact.recycle(); } catch (Throwable ignored) {}

            narrows[i] = crop(frame, regions[i]);
            if (narrows[i] == null) { captions[i] = name + "：裁剪失败"; continue; }
            String[] det = detectChange(narrows[i], algo, i);
            changed[i] = Boolean.parseBoolean(det[0]);
        }

        boolean anyChanged = changed[0] || changed[1];
        if (!anyChanged) {
            // 两边都没变化：整个周期跳过，不识别、不更新任何基准
            if (narrows[0] != null) captions[0] = "蓝：无变化";
            if (narrows[1] != null) captions[1] = "红：无变化";
            if (cb != null) cb.onEvent("skip", "两个选区均无变化 · 跳过", "等下一个周期");
        } else {
            // 任一边有变化 → 两边都从「同一帧」重新识别（联动）：
            // 这样红蓝来自同一时刻，且不会因为某边显示「无变化」就缺一个值。
            // 即使某边画面未变，重读一次也是安全的——同一个数字识别结果一致。
            for (int i = 0; i < 2; i++) {
                String name = i == 0 ? "蓝" : "红";
                if (narrows[i] == null) continue;

                Bitmap wide = cropForRecognize(frame, regions[i]);
                Rect exactInWide = exactRectInWide(regions[i], frame.getWidth(), frame.getHeight());
                int digit = recognizeDigit(wide, exactInWide, i);
                if (digit >= 0) {
                    cycleValue[i] = digit;
                    lastValue[i] = digit;
                    lastFailHash[i] = null;
                    updateBaseline(narrows[i], algo, i);
                } else {
                    lastFailHash[i] = dHash(narrows[i]);
                }
                // 联动识别（自身没变化但被另一边带着重读）在状态里标注清楚
                captions[i] = detectNote[i] + (changed[i] ? "" : " · 联动识别");
                if (wide != null) try { wide.recycle(); } catch (Throwable ignored) {}
            }

            if (cycleValue[0] < 0 || cycleValue[1] < 0) {
                // 三次 + 补采都拿不到数字：本帧不写入，等画面再变化时重试
                if (cb != null) cb.onEvent("fail", "需复核 · 本帧未写入",
                        detectNote[0] + " | " + detectNote[1]);
            } else {
                // left=蓝、right=红；回调沿用 red,blue 的顺序
                if (cb != null) {
                    cb.onEvent("ok", "识别成功 · 已保存",
                            "蓝 " + cycleValue[0] + " / 红 " + cycleValue[1] + " · 多路校验");
                    cb.onData(cycleValue[1], cycleValue[0], System.currentTimeMillis());
                }
            }
        }

        for (int i = 0; i < 2; i++) {
            if (narrows[i] != null) try { narrows[i].recycle(); } catch (Throwable ignored) {}
        }
        try { frame.recycle(); } catch (Throwable ignored) {}
        if (cb != null) cb.onPreviewPair(urls[0], urls[1], captions[0], captions[1]);
    }

    /** 把「与选区等大」的原图压成 JPEG dataURL 供界面实时预览，不做任何缩放/外扩 */
    private String previewDataUrl(Bitmap src) {
        if (src == null) return null;
        try {
            ByteArrayOutputStream bos = new ByteArrayOutputStream();
            src.compress(Bitmap.CompressFormat.JPEG, 82, bos);
            return "data:image/jpeg;base64," + Base64.encodeToString(bos.toByteArray(), Base64.NO_WRAP);
        } catch (Throwable t) {
            return null;
        }
    }
}
