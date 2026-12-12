package com.example.datamonitor;

import android.content.Context;
import android.content.Intent;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Color;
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

    // 内存基准（不落盘）：dHash 字符串 或 像素灰度数组
    private String baselineHash;
    private byte[] baselinePixels;
    /** 上一次识别失败的画面指纹：同一张图不再重复识别，避免「一直失败」的循环 */
    private volatile String lastFailHash;
    /** 最近一次识别过程说明，用于界面展示与排障 */
    private volatile String detectNote = "";
    private static final int DHASH_W = 9, DHASH_H = 8;
    private static final int PIXEL_SIZE = 32;
    private static final float PIXEL_THRESHOLD = 10f;

    public interface Callback {
        void onEvent(String type, String text, String detail); // frame/skip/fail/ok
        void onData(int red, int blue, long timeMs);
        /** 每帧裁剪出的识别区域实拍（data:image/jpeg;base64,...），用于界面实时预览 */
        void onPreview(String dataUrl, String caption);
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

    /**
     * 按归一化选区裁剪（变化检测用），只在选区外扩一点点：上下 35% 高、左右 5% 宽。
     * 范围越贴近用户框的区域，画面变化的判定越灵敏。
     */
    public Bitmap crop(Bitmap frame, double[] region) {
        return cropWith(frame, region, 0.05f, 0.35f);
    }

    /**
     * 识别专用裁剪：上下各外扩 85% 高（整块高度约选区的 2.7 倍）、左右 10%。
     *
     * 用户的选区往往只有屏幕高度的 3%（约 70px），而数字本身有 60~70px 高——
     * 只外扩 35% 时数字的底部仍被切掉，「0」缺了下半截就会被认成「7」。
     * 这一版把裁剪范围上下都翻倍，保证整个字形都在图里；变化检测仍用上面的窄裁剪。
     */
    public Bitmap cropForRecognize(Bitmap frame, double[] region) {
        return cropWith(frame, region, 0.10f, 0.85f);
    }

    private Bitmap cropWith(Bitmap frame, double[] region, float padXf, float padYf) {
        if (frame == null || region == null || region.length < 4) return null;
        int fw = frame.getWidth(), fh = frame.getHeight();
        int x = (int) Math.round(region[0] * fw);
        int y = (int) Math.round(region[1] * fh);
        int w = Math.max(1, (int) Math.round(region[2] * fw));
        int h = Math.max(1, (int) Math.round(region[3] * fh));

        int padX = Math.max(3, Math.round(w * padXf));
        int padY = Math.max(3, Math.round(h * padYf));
        x -= padX;
        y -= padY;
        w += padX * 2;
        h += padY * 2;

        x = Math.max(0, x);
        y = Math.max(0, y);
        w = Math.min(w, fw - x);
        h = Math.min(h, fh - y);
        if (w < 2 || h < 2) return null;
        try { return Bitmap.createBitmap(frame, x, y, w, h); } catch (Throwable t) { return null; }
    }

    public void resetBaseline() {
        baselineHash = null;
        baselinePixels = null;
        lastFailHash = null;
    }

    /** 与基准比较；只读，绝不修改基准。首帧无基准视为变化。 */
    public String[] detectChange(Bitmap crop, String algo) {
        if (crop == null) return new String[]{"false", "无图像"};
        if ("pixel".equals(algo)) {
            byte[] fp = grayscale(crop, PIXEL_SIZE, PIXEL_SIZE);
            if (baselinePixels == null) return new String[]{"true", "首帧无基准", "first"};
            double diff = meanAbsDiff(baselinePixels, fp);
            return new String[]{String.valueOf(diff > PIXEL_THRESHOLD), "平均像素差 " + String.format("%.1f", diff)};
        }
        String h = dHash(crop);
        if (baselineHash == null) return new String[]{"true", "首帧无基准", "first"};
        int dist = hamming(baselineHash, h);
        return new String[]{String.valueOf(dist > 2), "汉明距离 " + dist};
    }

    /** 只在 OCR 成功后调用 */
    public void updateBaseline(Bitmap crop, String algo) {
        if (crop == null) return;
        if ("pixel".equals(algo)) baselinePixels = grayscale(crop, PIXEL_SIZE, PIXEL_SIZE);
        else baselineHash = dHash(crop);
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
     * 真机离线识别：交给 DigitRecognizer 做「二值化 → 切字 → 单字识别 → 整行兜底」。
     * 约定：左侧数字=蓝，右侧数字=红。
     * 返回 {red, blue}；未稳定识别出两个数字时返回 null，由调用方保留基准图等待重试。
     */
    public int[] recognize(Bitmap crop, String endpoint) {
        if (crop == null || appCtx == null) return null;
        TessBaseAPI api = getTess(appCtx);
        if (api == null) return null;
        try {
            DigitRecognizer.Result r = DigitRecognizer.recognize(api, crop);
            if (r == null) {
                detectNote = "未识别到两个数字（选区可能未覆盖完整数字或对比度不足）";
                return null;
            }
            detectNote = "蓝 " + r.blue + " / 红 " + r.red + " · 置信 " + r.confidence + " · " + r.via;
            return new int[]{r.red, r.blue};
        } catch (Throwable t) {
            detectNote = "离线识别异常：" + describe(t);
            return null;
        } finally {
            try { api.clear(); } catch (Throwable ignored) {}
        }
    }


    /** 单个采集周期（在服务线程调用） */
    public void tick(double[] region, String algo, String endpoint, Callback cb) {
        if (!isReady()) return;
        Bitmap frame = grabFrame();
        if (frame == null) return;
        if (cb != null) cb.onEvent("frame", "抓帧成功", frame.getWidth() + "×" + frame.getHeight());
        // 窄裁剪：只用来判断画面有没有变化，范围贴近用户框的选区，最灵敏
        Bitmap crop = crop(frame, region);
        if (crop == null) {
            try { frame.recycle(); } catch (Throwable ignored) {}
            return;
        }

        String[] det = detectChange(crop, algo);
        if (!Boolean.parseBoolean(det[0])) {
            if (cb != null) {
                cb.onEvent("skip", "画面无变化 · 跳过", det.length > 1 ? det[1] : "");
                cb.onPreview(previewDataUrl(crop), "画面无变化");
            }
            try { crop.recycle(); } catch (Throwable ignored) {}
            try { frame.recycle(); } catch (Throwable ignored) {}
            return;
        }

        // 同一张画面识别失败过就不再反复识别：等画面真正变化后再重试。
        // 否则会每 10 秒对同一张图重复失败，日志刷屏且永远恢复不了。
        String fp = dHash(crop);
        if (fp.equals(lastFailHash)) {
            if (cb != null) {
                cb.onEvent("skip", "同一画面识别失败过 · 等待画面变化", detectNote);
                cb.onPreview(previewDataUrl(crop), "识别失败 · 等待画面变化");
            }
            try { crop.recycle(); } catch (Throwable ignored) {}
            try { frame.recycle(); } catch (Throwable ignored) {}
            return;
        }

        // 宽裁剪：识别用。上下各外扩一整个选区高度，保证数字不会被选区边缘切掉
        Bitmap wide = cropForRecognize(frame, region);
        try { frame.recycle(); } catch (Throwable ignored) {}
        Bitmap target = wide != null ? wide : crop;

        int[] nums = recognize(target, endpoint);
        if (nums == null) {
            // 识别失败：保留原基准，不阻塞；记下这张图，避免对同一画面反复失败
            lastFailHash = fp;
            if (cb != null) {
                cb.onEvent("fail", "识别失败 · 保留基准图", detectNote);
                cb.onPreview(previewDataUrl(target), "识别失败");
            }
            if (target != crop) try { target.recycle(); } catch (Throwable ignored) {}
            try { crop.recycle(); } catch (Throwable ignored) {}
            return;
        }

        lastFailHash = null;
        updateBaseline(crop, algo);
        if (cb != null) {
            cb.onEvent("ok", "识别成功 · 已保存", detectNote);
            cb.onPreview(previewDataUrl(target), "蓝 " + nums[1] + " · 红 " + nums[0]);
            cb.onData(nums[0], nums[1], System.currentTimeMillis());
        }
        if (target != crop) try { target.recycle(); } catch (Throwable ignored) {}
        try { crop.recycle(); } catch (Throwable ignored) {}
    }

    /** 把当前识别区域压成小尺寸 JPEG 的 dataURL，供界面每帧实时预览（约 10–30KB） */
    private String previewDataUrl(Bitmap src) {
        if (src == null) return null;
        Bitmap scaled = null;
        try {
            int maxW = 640;
            if (src.getWidth() > maxW) {
                int h = Math.max(1, Math.round(src.getHeight() * maxW / (float) src.getWidth()));
                scaled = Bitmap.createScaledBitmap(src, maxW, h, true);
            }
            Bitmap target = scaled != null ? scaled : src;
            ByteArrayOutputStream bos = new ByteArrayOutputStream();
            target.compress(Bitmap.CompressFormat.JPEG, 75, bos);
            return "data:image/jpeg;base64," + Base64.encodeToString(bos.toByteArray(), Base64.NO_WRAP);
        } catch (Throwable t) {
            return null;
        } finally {
            if (scaled != null) try { scaled.recycle(); } catch (Throwable ignored) {}
        }
    }
}
