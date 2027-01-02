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
 *  3) 抓帧裁剪后每帧都进入识别，识别失败保留基准；
 *  4) OCR：完全离线的数字识别——主引擎为 PP-OCRv6 small（MNN，v2.31 起），
 *     回退 Google ML Kit / Tesseract；三路视图投票 + GlyphShape 字形结构否决；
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

    /** 采集期间持有的 Application Context（悬浮窗原生兜底写 prefs 用）；未初始化时为 null */
    Context appContext() { return appCtx; }
    // volatile：采集轮询线程（pollThread）与 onStop 回调线程（captureHandler）跨线程读写
    private volatile MediaProjection projection;
    private volatile ImageReader reader;
    private volatile VirtualDisplay virtualDisplay;
    private HandlerThread captureThread;
    private Handler captureHandler;

    /** 连续抓不到帧的周期数：达到阈值主动上报一次，避免「静默失效」（界面显示采集中但永远没数据） */
    private int noFrameStreak = 0;
    /** 连续识别失败的周期数：达到阈值主动上报一次，提醒检查选区/屏幕 */
    private int failStreak = 0;
    private static final int NO_FRAME_ALERT = 6;
    private static final int FAIL_ALERT = 8;

    /** OCR 引擎编号：Tesseract 兜底 / Google ML Kit / PP-OCRv6 small（MNN，v2.31 起为主引擎） */
    private static final int ENGINE_TESS = 0;
    private static final int ENGINE_MLKIT = 1;
    private static final int ENGINE_PP = 2;

    private int screenW, screenH, densityDpi;
    private String lastError = "";
    /** 上一次严格抓帧是否只拿到全黑画面（供上层给出准确提示） */
    private volatile boolean lastGrabWasBlack = false;

    public String getLastError() { return lastError; }
    public boolean wasLastGrabBlack() { return lastGrabWasBlack; }

    private static String describe(Throwable t) {
        String m = t == null ? null : t.getMessage();
        return (t == null ? "UnknownError" : t.getClass().getSimpleName()) + (m != null ? ": " + m : "");
    }

    // 内存基准（不落盘）：每个选区各自一套。索引 0=蓝（左框），1=红（右框），2=期号（可选第三框）
    private final String[] baselineHash = new String[3];
    private final byte[][] baselinePixels = new byte[3][];
    /** 最近一次识别过程说明，用于界面展示与排障 */
    private final String[] detectNote = new String[]{"", "", ""};
    /** 期号判定器：跨采集会话保留（resetBaseline 不清空，重新框选时才重置） */
    private final IssueGate issueGate = new IssueGate();
    /** 倒计时选区阶段状态机：读秒 → 结束后识别期号/红蓝 → 识别出来后重新读秒 */
    private final CountdownGate countdownGate = new CountdownGate();
    /** v2.37 首帧直读：点「开始」后的第一帧先直接识别期号/蓝/红一次（不再先等倒计时）；
     *  这一帧写不出完整数据（蓝/红没读全）才退回「倒计时等待新一期」的常规流程。
     *  每次 startCapture（resetDedupe）重置为 true；仅当启用倒计时选区时参与。 */
    private volatile boolean countdownFirstShot = false;
    /** 两个选区最后一次成功识别出的数字；只有两边都有值才写入一条记录 */
    private final int[] lastValue = new int[]{-1, -1};
    private static final int DHASH_W = 9, DHASH_H = 8;
    private static final int PIXEL_SIZE = 32;
    private static final float PIXEL_THRESHOLD = 10f;

    public interface Callback {
        void onEvent(String type, String text, String detail); // frame/skip/fail/ok
        /** issue 为可见期号（如 "期 1203"），未启用期号选区或未读出时为 null */
        void onData(int red, int blue, long timeMs, String issue);
        /** 每帧裁剪出的识别区域实拍（data:image/jpeg;base64,...），用于界面实时预览 */
        void onPreview(String dataUrl, String caption);
        /** 每帧实拍：蓝框、红框各一张，可选期号框第三张；界面并排显示。
         *  issueNumber 为本帧识别出的期号（-1=未读出/未启用），savedIssue 为已写入期号（-1=尚无）。 */
        void onPreviewPair(String blueUrl, String redUrl, String blueCaption, String redCaption,
                           String issueUrl, String issueCaption, int issueNumber, int savedIssue);
        /** 倒计时选区读秒与阶段同步：phase 为 countdown / recognize，seconds 为读到的秒数（-1=未读出或识别阶段） */
        void onCountdown(int seconds, String phase, int retryStreak);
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
        // 上次会话的残留：CaptureService 每次启动（含重新授权/保活模式）都会走到这里，
        // 旧会话若没被 onStop 清理（如系统直接杀会话、reader 只置 null），会多留一套
        // ImageReader（2 张全屏 RGBA 缓冲约 20MB）和一条 HandlerThread，长期运行累积。
        if (pendingData == null) { lastError = "授权数据为空（未收到系统授权结果）"; return false; }
        // 先把本次授权 token 取到局部变量：releaseProjection() 会把 pendingData 清空，
        // 若直接传字段，getMediaProjection 会收到 null 而失败（「getMediaProjection 返回 null」）。
        final int tokenCode = pendingResultCode;
        final Intent tokenData = pendingData;
        // 上一次会话的残留（被系统停止后 reader / HandlerThread 可能还在）：先彻底回收，
        // 避免每重新授权一次就多留一套 ImageReader（2 张全屏 RGBA 缓冲）+ 一条 HandlerThread。
        releaseProjection();
        try {
            appCtx = ctx.getApplicationContext();
            MediaProjectionManager mpm = (MediaProjectionManager)
                    appCtx.getSystemService(Context.MEDIA_PROJECTION_SERVICE);
            projection = mpm.getMediaProjection(tokenCode, tokenData);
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
            // 用局部引用做「代次」校验：旧会话（例如 initFromService 开头 releaseProjection()
            // 停掉的那一个）的 onStop 回调是异步的，可能在新会话建好之后才执行；若不校验，
            // 它会把新会话的 projection/reader/virtualDisplay 一起清空，采集刚启动就失效。
            final android.media.projection.MediaProjection thisProjection = projection;
            projection.registerCallback(new android.media.projection.MediaProjection.Callback() {
                @Override public void onStop() {
                    boolean stale;
                    synchronized (ScreenCaptureManager.this) {
                        stale = (projection != thisProjection);
                        if (!stale) {
                            try { if (virtualDisplay != null) virtualDisplay.release(); } catch (Throwable ignored) {}
                            // reader 必须 close() 而不是只置 null：它持有 2 张全屏 RGBA 缓冲（约 20MB），
                            // 只置 null 要等 GC finalize 才释放，长时间反复授权/停止会累积。
                            try { if (reader != null) reader.close(); } catch (Throwable ignored) {}
                            virtualDisplay = null; reader = null; projection = null; pendingData = null;
                            noFrameStreak = 0; failStreak = 0;
                        }
                    }
                    if (stale) return;
                    // 通知 JS：采集已被系统停止（锁屏 / 其他录屏抢占 / 系统回收），
                    // 必须让界面复位为「未采集」并引导重新授权，否则会一直显示「采集中」但永远没数据。
                    ScreenCapturePlugin.notifyCaptureStopped("系统已停止屏幕采集",
                            "请回到应用重新点击「开始」或「选区」重新授权");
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
        pendingData = null;
        noFrameStreak = 0; failStreak = 0;
    }

    /** 抓当前屏幕一帧（同步等待，最多约 1.5 秒）。采集循环用，直接取队列里的最新一帧。 */
    public Bitmap grabFrame() { return grabFrame(false); }

    /**
     * 抓帧。
     *
     * fresh=true 用于「选区」：必须拿到**此刻**的屏幕，而不是队列里积压的旧帧。
     *
     * 为什么需要这个参数：ImageReader 容量只有 2（maxImages=2）。VirtualDisplay 从授权
     * 那一刻就被 CaptureService 建好并持续投帧，而选区抓帧要等 delayMs（默认 6 秒）才发生，
     * 这期间没人消费。队列满了之后 producer 被阻塞，队列里始终留着**最早入队的那两帧**
     * ——也就是授权弹窗关闭、App 切换动画期间的画面，某些时刻恰好是全黑的。
     * 直接 acquireLatestImage 拿到的「最新一帧」其实是这几秒前的那两帧，于是出现
     * 「明明已经切到目标软件了，截出来的却是黑屏」的随机现象。
     *
     * 解法：先把积压帧排空（producer 立刻会提交新帧）→ 等一下 → 再取 → 若仍全黑则重试，
     * 仍取不到有效帧时返回 null，由上层提示原因，而不是丢一张黑图给用户去框。
     */
    /** 抓帧串行锁：采集轮询线程与「选区」工作线程不能同时消费同一个 ImageReader */
    private final Object grabLock = new Object();

    public Bitmap grabFrame(boolean fresh) {
        synchronized (grabLock) {
            try {
                return grabFrameLocked(fresh);
            } catch (Throwable t) {
                lastError = "抓帧异常：" + describe(t);
                lastGrabWasBlack = false;
                return null;
            }
        }
    }

    private Bitmap grabFrameLocked(boolean fresh) {
        if (reader == null) return null;
        lastGrabWasBlack = false;
        if (!fresh) {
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

        // === 严格模式：排空旧帧，取真正的当前画面 ===
        boolean sawBlack = false;
        for (int round = 0; round < 3; round++) {
            drainFrames();
            // 队列腾空后 producer 会立刻提交新帧，给它一点时间进来
            try { Thread.sleep(round == 0 ? 180 : 240); } catch (InterruptedException e) { return null; }
            Bitmap cur = acquireOne(600);
            if (cur == null) continue;
            if (!isNearlyBlack(cur)) {
                return cur;
            }
            sawBlack = true;
            try { cur.recycle(); } catch (Throwable ignored) {}
        }
        if (sawBlack) {
            lastGrabWasBlack = true;
            lastError = "抓到全黑画面：目标应用可能禁止截屏（FLAG_SECURE，直播/彩票类常见），"
                    + "或屏幕正处于切换动画中";
        }
        return null;
    }

    /** 清空 ImageReader 队列：把积压的旧帧全部取出并释放，让 producer 能继续投新帧 */
    private void drainFrames() {
        if (reader == null) return;
        for (int i = 0; i < 4; i++) {
            Image old = null;
            try { old = reader.acquireLatestImage(); } catch (Throwable ignored) {}
            if (old == null) return;
            try { old.close(); } catch (Throwable ignored) {}
        }
    }

    /** 在 tries 毫秒内尝试取一帧 */
    private Bitmap acquireOne(int tries) {
        int loops = Math.max(1, tries / 50);
        for (int i = 0; i < loops; i++) {
            Image img = null;
            try { img = reader.acquireLatestImage(); } catch (Throwable ignored) {}
            if (img != null) {
                try {
                    Bitmap b = imageToBitmap(img);
                    if (b != null) return b;
                } finally {
                    try { img.close(); } catch (Throwable ignored) {}
                }
            }
            try { Thread.sleep(50); } catch (InterruptedException e) { return null; }
        }
        return null;
    }

    /**
     * 纯黑判断：按步长采样，平均亮度与峰值都极低才算黑。
     * 两个条件都卡，避免把夜间深色主题、黑底界面误判成黑屏。
     */
    private boolean isNearlyBlack(Bitmap b) {
        if (b == null) return true;
        int w = b.getWidth(), h = b.getHeight();
        if (w <= 0 || h <= 0) return true;
        int stepX = Math.max(1, w / 48), stepY = Math.max(1, h / 48);
        long sum = 0; int peak = 0; int n = 0;
        for (int y = 0; y < h; y += stepY) {
            for (int x = 0; x < w; x += stepX) {
                int c = b.getPixel(x, y);
                int r = (c >> 16) & 0xff, g = (c >> 8) & 0xff, bl = c & 0xff;
                int lum = (r * 77 + g * 150 + bl * 29) >> 8;
                sum += lum; n++;
                if (lum > peak) peak = lum;
            }
        }
        if (n == 0) return true;
        return (sum / n) < 6 && peak < 24;
    }

    private Bitmap imageToBitmap(Image img) {
        try {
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
        } catch (Throwable t) {
            lastError = "转换屏幕帧失败：" + describe(t);
            return null;
        }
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

    /** 从识别宽裁剪里按用户框选位置裁出精确小图（给 PP-OCR 整行识别用，避免带一圈背景缩小字号） */
    private Bitmap exactCrop(Bitmap wide, Rect ex) {
        if (wide == null || ex == null) return null;
        int x = Math.max(0, ex.left);
        int y = Math.max(0, ex.top);
        int w = Math.min(ex.width(), wide.getWidth() - x);
        int h = Math.min(ex.height(), wide.getHeight() - y);
        if (w < 4 || h < 4) return null;
        try { return Bitmap.createBitmap(wide, x, y, w, h); }
        catch (Throwable t) { return null; }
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
        for (int i = 0; i < 3; i++) {
            baselineHash[i] = null;
            baselinePixels[i] = null;
            detectNote[i] = "";
            if (i < 2) lastValue[i] = -1;
        }
    }

    /** 每次开始采集 / 重新框选后清空期号判定，并重置「首帧直读」（见 tick 内 firstShot） */
    public void resetDedupe() {
        issueGate.reset();
        countdownGate.reset();
        resetBaseline();
        countdownFirstShot = true;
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
        // 原来是 dist > 2（64 位里差 3 位就算变化），截图压缩/抗锯齿的微小抖动
        // 很容易达到 3 位 → 误判「有变化」→ 重复识别并保存。放宽到 5 位。
        return new String[]{String.valueOf(dist >= 5), "汉明距离 " + dist};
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
     * 期号区识别：读出可见期号数字（如「第 1203 期」→ 1203），读不出返回 -1。
     * 走 ML Kit 文本识别（多组预处理），ML Kit 不可用时用 Tesseract 单行数字兜底。
     * 只从期号选区上下文里取最长连续数字段，等长歧义视为失败（宁可不读，不写错期号）。
     */
    public int recognizeIssue(Bitmap wide, Rect exact, int idx) {
        if (wide == null) { detectNote[idx] = "期号：裁剪失败"; return -1; }
        final Rect ex = exact == null ? new Rect(0, 0, wide.getWidth(), wide.getHeight()) : exact;
        int[] nums = new int[]{-1, -1, -1, -1};
        int n = 0;
        String via = "";
        try {
            // v2.36：期号先走 PP-OCRv6 主引擎（与红/蓝同一引擎，快且完全离线）；
            // 读不出/不可用时再回退 ML Kit 多变异投票，最后 Tesseract。
            if (appCtx != null && PpOcrDigitRecognizer.available(appCtx)) {
                Bitmap exactBmp = null;
                try {
                    exactBmp = exactCrop(wide, ex);
                    if (exactBmp != null) {
                        PpOcrDigitRecognizer.Read r = PpOcrDigitRecognizer.readText(exactBmp);
                        if (r != null && r.text != null && !r.text.trim().isEmpty()) {
                            int v = IssueGate.parseIssueNumber(r.text);
                            if (v > 0) { nums[n++] = v; via = "PP " + r.text.trim(); }
                        }
                    }
                } catch (Throwable ignored) {
                } finally {
                    if (exactBmp != null && exactBmp != wide) {
                        try { exactBmp.recycle(); } catch (Throwable ignored) {}
                    }
                }
            }
            if (n == 0 && MlKitDigitRecognizer.available()) {
                // 0 原始 / 1 灰度拉伸 / 2 二值化放大 / 3 原始放大
                MlKitDigitRecognizer.Variant[] vs = new MlKitDigitRecognizer.Variant[]{
                        MlKitDigitRecognizer.original(wide, ex),
                        MlKitDigitRecognizer.contrast(wide, ex),
                        MlKitDigitRecognizer.binarized(wide, ex, 1.8f, 8),
                        MlKitDigitRecognizer.upscaled(wide, ex, 1.6f)
                };
                for (int i = 0; i < vs.length && n < nums.length; i++) {
                    try {
                        String txt = MlKitDigitRecognizer.readText(vs[i]);
                        if (txt == null) continue;
                        int v = IssueGate.parseIssueNumber(txt);
                        if (v > 0) { nums[n++] = v; via = txt.trim(); }
                    } catch (Throwable ignored) {
                    } finally {
                        if (vs[i] != null && vs[i].bmp != null && vs[i].bmp != wide) {
                            try { vs[i].bmp.recycle(); } catch (Throwable ignored) {}
                        }
                    }
                }
            }
            if (n == 0 && appCtx != null) {
                TessBaseAPI api = getTess(appCtx);
                if (api != null) {
                    try {
                        api.setPageSegMode(TessBaseAPI.PageSegMode.PSM_SINGLE_LINE);
                        api.setVariable("tessedit_char_whitelist", "0123456789");
                        api.setImage(wide);
                        String txt = api.getUTF8Text();
                        int v = IssueGate.parseIssueNumber(txt);
                        if (v > 0) { nums[n++] = v; via = txt == null ? "" : txt.trim(); }
                    } catch (Throwable ignored) {
                    } finally {
                        try { api.clear(); } catch (Throwable ignored) {}
                    }
                }
            }
        } catch (Throwable t) {
            detectNote[idx] = "期号：识别异常 " + describe(t);
            return -1;
        }
        if (n == 0) {
            detectNote[idx] = "期号：未读出 · 需复核";
            return -1;
        }
        // 多数票：至少 2 次一致，或只有一次结果（单次也要能与后续帧一致才写入）
        int best = -1, bestN = 0;
        for (int i = 0; i < n; i++) {
            int c = 0;
            for (int j = 0; j < n; j++) if (nums[j] == nums[i]) c++;
            if (c > bestN) { bestN = c; best = nums[i]; }
        }
        int distinct = 0, only = -1;
        for (int i = 0; i < n; i++) {
            boolean seen = false;
            for (int j = 0; j < i; j++) if (nums[j] == nums[i]) seen = true;
            if (!seen) { distinct++; only = nums[i]; }
        }
        if (distinct > 1 && bestN < 2) {
            detectNote[idx] = "期号：多路结果矛盾 · 需复核";
            return -1;
        }
        int picked = distinct == 1 ? only : best;
        detectNote[idx] = "期号 " + picked + " · " + (distinct == 1 ? "多路一致" : "多数票")
                + (via.isEmpty() ? "" : " [" + via + "]");
        return picked;
    }

    /**
     * 单区识别（三个独立视图交叉验证）：
     *
     *   视图 A（整块）：选区上下文 → 灰度化 → 局部自适应阈值二值化，
     *       再换几种预处理各读一次（二值化 / 灰度拉伸 / 二值化放大 / 原始彩色）。
     *       整块图里有「点」字和卡片背景，容易把字撑破或读串，所以它只是一路证据。
     *   视图 B（单字）：把「数字那个字」用连通域切出来、留白、放大后单独读一次。
     *       图里只剩一个字，没有「点」（四点底会被读成 4）、没有背景块。**每帧都跑**。
     *   视图 C（字形）：完全不看 OCR —— 闭合环数量与位置 + 与 0~9 模板的相似度。
     *       8 有两个环、0 是居中大环；2 / 3 / 5 / 7 这类「都没环」的靠模板区分，
     *       这正是 8 被读成 3、2 被读成 3 时唯一能纠错的证据。
     *
     * 决策顺序（越靠前越可信）：
     *   ① B 与 C 一致 → 采信；② B 与 A 一致 → 采信；
     *   ③ A、B 打架 → 单字图更干净，采信 B（若 C 明确支持 A 且置信度 ≥80，采信 A）；
     *   ④ 只有一个视图有结果 → 采信它，但 C 明确反对（≥78）时改采信 C；
     *   ⑤ 视图全灭但 C 明确（≥78）→ 采信 C；⑥ 都不成立 → 需复核，本帧不写数据。
     * idx 0=蓝（左框），1=红（右框）；-1 表示失败。
     */
    public int recognizeDigit(Bitmap crop, Rect exact, int idx) {
        String name = idx == 0 ? "蓝" : "红";
        if (crop == null) { detectNote[idx] = name + "：裁剪失败"; return -1; }
        final Rect ex = exact == null ? new Rect(0, 0, crop.getWidth(), crop.getHeight()) : exact;

        // 离线 OCR 引擎选择（v2.31）：优先 PP-OCRv6 small（MNN），不可用（32 位设备/库加载失败）时
        // 回退 ML Kit，再不行回退 Tesseract。三个引擎共用后面同一套多视图投票 + 字形否决链。
        boolean pp = PpOcrDigitRecognizer.available(appCtx);
        boolean mlKit = MlKitDigitRecognizer.available();
        int primary = pp ? ENGINE_PP : (mlKit ? ENGINE_MLKIT : ENGINE_TESS);
        // Tesseract 只在没有前两个引擎时才初始化：初始化要读 4MB 语言包，不能拖慢正常帧
        TessBaseAPI api = primary != ENGINE_TESS ? null : (appCtx == null ? null : getTess(appCtx));
        if (primary == ENGINE_TESS && api == null) { detectNote[idx] = "OCR 引擎未就绪"; return -1; }

        int[] vals = new int[]{-1, -1, -1, -1, -1, -1, -1, -1};
        int attempts = 0;
        int whole = -1;      // 视图 A：整块多变异
        int single = -1;     // 视图 B：单字直读
        GlyphShape.Glyph glyph = null;
        try {
            // 视图 A
            if (primary != ENGINE_TESS) {
                for (int i = 0; i < 3; i++) vals[attempts++] = runAttempt(crop, ex, i, primary, api, null);
                whole = decide(vals, attempts);
                if (whole < 0 && attempts < vals.length) {
                    vals[attempts++] = runAttempt(crop, ex, 3, primary, api, null);   // 原始彩色补采
                    whole = decide(vals, attempts);
                }
            } else {
                for (int i = 0; i < 2; i++) vals[attempts++] = runAttempt(crop, ex, i, ENGINE_TESS, api, null);
                whole = decide(vals, attempts);
            }

            // 视图 B：单字直读（每帧都做，不再等 A 失败）
            glyph = GlyphShape.pick(crop, ex);
            if (plausibleGlyph(glyph, ex)) {
                single = runAttempt(crop, ex, 4, primary, api, glyph);
                if (single >= 0 && attempts < vals.length) vals[attempts++] = single;
            } else {
                glyph = null;
            }

            // 换引擎兜底：A、B 都没结论时换另一 OCR 引擎（PP-OCR ↔ ML Kit），都不行再上 Tesseract
            // （Tesseract 初始化贵，别每帧都上）
            if (whole < 0 && single < 0 && appCtx != null) {
                int[] alts;
                if (primary == ENGINE_PP) {
                    alts = new int[]{mlKit ? ENGINE_MLKIT : ENGINE_TESS, ENGINE_TESS};
                } else if (primary == ENGINE_MLKIT) {
                    alts = new int[]{pp ? ENGINE_PP : ENGINE_TESS, ENGINE_TESS};
                } else {
                    alts = new int[]{pp ? ENGINE_PP : (mlKit ? ENGINE_MLKIT : -1)};
                }
                for (int eng : alts) {
                    if (eng < 0 || eng == primary) continue;
                    if (eng == ENGINE_TESS) {
                        if (api == null) api = getTess(appCtx);
                        if (api == null) continue;
                    } else if (eng == ENGINE_MLKIT && !mlKit) {
                        continue;
                    } else if (eng == ENGINE_PP && !pp) {
                        continue;
                    }
                    if (glyph != null && attempts < vals.length) {
                        int t = runAttempt(crop, ex, 4, eng, api, glyph);
                        if (t >= 0) { single = t; vals[attempts++] = t; }
                    }
                    if (attempts < vals.length) {
                        int t = runAttempt(crop, ex, 0, eng, api, null);
                        if (t >= 0) { vals[attempts++] = t; if (whole < 0) whole = t; }
                    }
                    if (whole >= 0 || single >= 0) break;
                }
            }
        } catch (Throwable t) {
            detectNote[idx] = name + "：识别异常 " + describe(t);
        } finally {
            if (api != null) { try { api.clear(); } catch (Throwable ignored) {} }
        }

        int shapeD = glyph == null ? -1 : glyph.digit;
        int shapeC = glyph == null ? 0 : glyph.confidence;

        int picked = -1;
        String how = "";
        if (single >= 0 && shapeD >= 0 && single == shapeD) {
            picked = single;
            how = "单字直读+字形一致";
        } else if (single >= 0 && whole >= 0 && single == whole) {
            picked = single;
            how = "整块与单字一致";
        } else if (single >= 0 && whole >= 0) {
            // 两个视图打架：单字图没有「点」和背景，更可信；
            // 除非字形结构明确支持整块的结果（例如 8 两个环，整块读 8、单字读 3）
            if (shapeD >= 0 && shapeD == whole && shapeC >= 80) {
                picked = whole;
                how = "字形校验(否掉单字直读)";
            } else {
                picked = single;
                how = "单字直读优先";
            }
        } else if (single >= 0) {
            if (shapeD >= 0 && shapeD != single && shapeC >= 80) {
                picked = shapeD;
                how = shapeHow(glyph);
            } else {
                picked = single;
                how = "单字直读";
            }
        } else if (whole >= 0) {
            if (shapeD >= 0 && shapeD != whole && shapeC >= 78) {
                picked = shapeD;
                how = shapeHow(glyph);
            } else {
                picked = whole;
                how = countVotes(vals, attempts, whole) >= 2 ? "整块多路一致" : "整块单路";
            }
        } else if (shapeD >= 0 && shapeC >= 78) {
            picked = shapeD;
            how = shapeHow(glyph);
        }

        // 结构性事实否决 OCR（四处都很保守，只在证据很硬时才动手）：
        //   ⓪ 居中大环 = 0 的硬证据：真机 9 环偏上（cy≈0.33、ratio≈0.175），不会命中，
        //      所以命中时可以放心把被 OCR/模板误读成 9/6 的 0 纠回来；
        //   ① 6 / 9 多证据裁决（本次修复「蓝 9 被识别成 6」）：6 与 9 是同一字形的上下翻转，
        //      OCR 和模板 IoU 都会读错，只能靠几何结构。旧版只拿「孔洞质心高度」一个阈值硬翻，
        //      环顶圆弧被抗锯齿/裁边削掉一两像素，质心就会往下跑，真 9 于是被判成 6。
        //      现在必须「孔洞外接框中心 + 环外笔画量 + 顶底横带跨度」里至少两份一致才动手，
        //      证据互相矛盾时保持 OCR 原判，绝不硬翻。
        //   ② 模板推翻：最佳数字领先 ≥0.10 且 ≥0.70 时推翻 OCR；但 6↔9 互翻已由 ① 决定，
        //      模板不得再插手（旧注释「9点 9=0.80、6=0.52 把 6 纠回 9」正是这条误伤路径）；
        //      居中大环命中时也禁止把 0 拉向 9/6（蓝 0 误读成 9 的另一条路径）。
        //   ③ 两个闭合环：1/2/4/5/7 不可能有两个环 → 判 8。
        boolean centeredBigRing = glyph != null && glyph.holes == 1
                && glyph.holeRatio >= 0.18
                && Math.abs(glyph.holeCx - 0.5) <= 0.28
                && glyph.holeCy >= 0.36 && glyph.holeCy <= 0.64;

        if (centeredBigRing && (picked == 9 || picked == 6)
                && (glyph.per == null || glyph.per[0] >= glyph.per[picked] - 0.12f)) {
            how = "居中大环推翻OCR(" + picked + "→0)";
            picked = 0;
        }
        // ⓪b 居中大环 = 0 对 1/2/3/5/7 的硬否决（修复「红 0 被识别成红 1」）：
        //   这几个数字本身没有任何闭合环，而字形分析给出「1 个居中大环 + 笔画占比 ≥0.28 +
        //   孔洞占比 ≥0.20 + 质心在正中」的结构判读（digit=0、置信 ≥80）时，结构证据远比
        //   OCR/模板可靠。真机红 0 实测：fill≈0.33、holeRatio≈0.48、cx≈0.49、cy≈0.52。
        //   不能只靠后面的模板推翻：OCR 与模板同时读成 1（per[1] 贴近 per[0]）时模板差值不够，
        //   「整块与单字一致」分支又直接采信 OCR，0 就会被写成 1。
        if (picked >= 0 && GlyphShape.zeroRingVeto(glyph, picked)) {
            how = "字形居中大环推翻OCR(" + picked + "→0)";
            picked = 0;
        }
        // ① 6/9 环位裁决：先于模板，且模板此后不得再翻转这两个数字。
        // 需要至少两份独立几何证据（环心位置 / 环外笔画量 / 顶底横带跨度）一致才动手 ——
        // 旧版只凭质心高度一个阈值就硬翻，环顶被抗锯齿削掉一点就把真 9 翻成 6。
        int ring69 = GlyphShape.ringVerdict69(glyph);
        GlyphShape.Glyph g69 = glyph;
        // v2.38 双向加固：亮度通道没给出 6/9 结论时，用最大色道交叉验证。
        // 黄色/红色数字在深色背景上亮度对比弱，亮度通道可能只剩边框残片，
        // 彩色通道能独立切出真字形；两通道互相矛盾时 pick69 返回 null，弃权不硬翻。
        if (ring69 < 0 && (picked == 6 || picked == 9)) {
            GlyphShape.Glyph alt = GlyphShape.pick69(crop, ex);
            if (alt != null) {
                g69 = alt;
                ring69 = GlyphShape.ringVerdict69(alt);
            }
        }
        if (ring69 >= 0 && (picked == 6 || picked == 9) && picked != ring69
                && GlyphShape.verdictStrength69(g69, ring69) >= 2) {
            how = "字形 6/9 裁决(" + picked + "→" + ring69 + "，环位/笔画/模板一致)";
            picked = ring69;
        }
        // ①b 小环否决 6/9（v2.21，修复「蓝 4 被识别成 6」，证据：期 82866）：
        //     6/9 的环面积占比 ≥0.10，字形只检出「远小于该门槛的环」且环位与 6/9 特征
        //     相反（6 环在下、检出的小环偏上）时，OCR 读出的 6/9 必错。closed-top 4 的
        //     三角孔正是这种形态。但结构否决不单独定案 —— 还需模板明确倾向某个非 6/9
        //     数字（相似度 ≥0.66 且领先 picked ≥0.06）才动手，证据不足时保持原判。
        if (picked >= 0 && glyph != null && GlyphShape.tinyRingOn69(glyph, picked)
                && glyph.matchDigit >= 0 && glyph.matchDigit != 6 && glyph.matchDigit != 9
                && glyph.per != null && glyph.matchScore >= 0.66f
                && glyph.per[glyph.matchDigit] - glyph.per[picked] >= 0.06f) {
            how = "字形小环否决6/9(" + picked + "→" + glyph.matchDigit + "，小环+环位+模板一致)";
            picked = glyph.matchDigit;
        }
        boolean pickedIs69 = picked == 6 || picked == 9;
        // 6↔9 互翻：几何环位已给结论（ring69 ≥ 0）时以几何为准（上面 ① 已处理），模板不得再翻；
        // 几何给不出结论（ring69 < 0：环没检出 / 环位与笔画量打平）时放行模板，但门槛更硬：
        // 模板最佳就是另一方、相似度 ≥0.70、领先次佳 ≥0.08，且 9/6 两张模板的相似度差 ≥0.10
        //（下面统一校验）。旧代码对 6/9 一律禁止模板插手，于是「环没检出 + OCR 读成 6」的
        // 真 9 没有任何纠错路径 —— 这就是 9 偶发被识别成 6 的剩余来源。
        boolean tmplMayFlip69 = ring69 < 0 && glyph != null
                && glyph.matchScore >= 0.70f && glyph.matchMargin >= 0.08f;
        if (picked >= 0 && glyph != null && glyph.matchDigit >= 0 && glyph.matchDigit != picked
                && (!(pickedIs69 && (glyph.matchDigit == 6 || glyph.matchDigit == 9)) || tmplMayFlip69)
                && glyph.per != null && glyph.matchScore >= 0.70f
                && glyph.per[glyph.matchDigit] - glyph.per[picked] >= 0.10f
                && !(centeredBigRing && picked == 0
                        && (glyph.matchDigit == 9 || glyph.matchDigit == 6))
                // 已被居中大环否决成 0 的字，模板不得再把它拉回 1/2/3/5/7（模板把 0 读成 1
                // 正是「红 0 被识别成红 1」的另一条路径）
                && !(picked == 0 && GlyphShape.zeroRingVeto(glyph, glyph.matchDigit))) {
            how = "字形模板推翻OCR(" + picked + "→" + glyph.matchDigit + ")";
            picked = glyph.matchDigit;
        }
        if (picked >= 0 && glyph != null && glyph.holes >= 2 && glyph.confidence >= 80
                && "12457".indexOf((char) ('0' + picked)) >= 0) {
            how = "字形双环推翻OCR(" + picked + "→8)";
            picked = 8;
        }

        if (picked >= 0) {
            detectNote[idx] = name + " " + picked + " · " + how + " " + fmtVals(vals, attempts);
            return picked;
        }
        detectNote[idx] = name + "：" + fmtVals(vals, attempts) + " · 需复核";
        return -1;
    }

    /**
     * 切出来的字是否可信到能代表「那个数字」。
     * 太矮（多半是面板边框）、过宽/过细（是竖线或背景块）、过空或过实（不是字形）都判否。
     */
    private static boolean plausibleGlyph(GlyphShape.Glyph g, Rect ex) {
        if (g == null || g.mask == null || g.w < 3 || g.h < 6) return false;
        int boxH = ex == null ? g.h : Math.max(1, ex.height());
        if (g.h < Math.max(8, Math.round(boxH * 0.40f))) return false;
        double aspect = g.w / (double) Math.max(1, g.h);
        if (aspect < 0.10 || aspect > 1.30) return false;
        return !(g.fill < 0.06) && !(g.fill > 0.88);
    }

    /** 字形判读的依据文案 */
    private static String shapeHow(GlyphShape.Glyph g) {
        if (g == null) return "字形校验";
        if (g.holes >= 2) return "字形校验(双环=8)";
        if (g.holes == 1 && g.digit == 0) return "字形校验(居中单环=0)";
        if (g.holes == 1 && g.digit >= 0) {
            return "字形校验(单环+" + (g.holeCy < 0.5 ? "环偏上" : "环偏下") + "=" + g.digit + ")";
        }
        if (g.matchDigit >= 0) return "字形校验(模板像" + g.matchDigit + ")";
        return "字形校验";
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
    private int runAttempt(Bitmap crop, Rect ex, int i, int engine, TessBaseAPI api, GlyphShape.Glyph glyph) {
        MlKitDigitRecognizer.Variant v = buildVariant(crop, ex, i, glyph);
        try {
            if (v == null || v.bmp == null) return -1;
            if (engine == ENGINE_PP) {
                PpOcrDigitRecognizer.Read r = PpOcrDigitRecognizer.read(v.bmp);
                return r == null ? -1 : r.digit;
            }
            if (engine == ENGINE_MLKIT) return MlKitDigitRecognizer.read(v);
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

    /**
     * 同一视图内的投票：
     *   ① 某个数字 ≥2 票且没有并列 → 采纳；
     *   ② 只成功一次 → 采纳那一次；
     *   ③ 结果互相矛盾 / 全失败 → -1（交给别的视图或字形判读）。
     * 注意：这里是「同一视图」的票，三张经过不同预处理的同一块图并不独立，
     * 所以它不能单独定案，只是证据之一（见 recognizeDigit 的决策顺序）。
     */
    private static int decide(int[] vals, int n) {
        int[] cnt = new int[10];
        int distinct = 0, only = -1;
        for (int i = 0; i < n && i < vals.length; i++) {
            int v = vals[i];
            if (v < 0 || v > 9) continue;
            if (cnt[v]++ == 0) { distinct++; only = v; }
        }
        int best = -1, bestN = 0;
        for (int d = 0; d <= 9; d++) if (cnt[d] > bestN) { bestN = cnt[d]; best = d; }
        if (bestN >= 2) {
            int tied = 0;
            for (int d = 0; d <= 9; d++) if (cnt[d] == bestN) tied++;
            return tied > 1 ? -1 : best;
        }
        if (distinct == 1) return only;
        return -1;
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


    /** 是否启用了第 4 段倒计时选区 */
    private static boolean hasCountdownRegion(double[][] regions) {
        return regions != null && regions.length >= 4 && regions[3] != null && regions[3].length >= 4;
    }

    /**
     * 倒计时选区读秒：多预处理变体 + 多数票，读出秒数（0..600）；读不出返回 -1。
     * 与期号识别共用 ML Kit / Tesseract 离线引擎，不联网。
     */
    private int recognizeCountdown(Bitmap frame, double[] region) {
        Bitmap wide = cropForRecognize(frame, region);
        Rect exact = exactRectInWide(region, frame.getWidth(), frame.getHeight());
        try {
            if (wide == null) return -1;
            int[] nums = new int[]{-1, -1, -1, -1};
            int n = 0;
            // v2.36：倒计时也先走 PP-OCRv6 主引擎，读不出再回退 ML Kit 多变异投票 / Tesseract
            if (appCtx != null && PpOcrDigitRecognizer.available(appCtx)) {
                Bitmap exactBmp = null;
                try {
                    exactBmp = exactCrop(wide, exact);
                    if (exactBmp != null) {
                        PpOcrDigitRecognizer.Read r = PpOcrDigitRecognizer.readText(exactBmp);
                        if (r != null && r.text != null && !r.text.trim().isEmpty()) {
                            int v = CountdownGate.parseSeconds(r.text);
                            if (v >= 0) nums[n++] = v;
                        }
                    }
                } catch (Throwable ignored) {
                } finally {
                    if (exactBmp != null && exactBmp != wide) {
                        try { exactBmp.recycle(); } catch (Throwable ignored) {}
                    }
                }
            }
            if (n == 0 && MlKitDigitRecognizer.available()) {
                MlKitDigitRecognizer.Variant[] vs = new MlKitDigitRecognizer.Variant[]{
                        MlKitDigitRecognizer.original(wide, exact),
                        MlKitDigitRecognizer.contrast(wide, exact),
                        MlKitDigitRecognizer.binarized(wide, exact, 1.8f, 8),
                        MlKitDigitRecognizer.upscaled(wide, exact, 1.6f)
                };
                for (int i = 0; i < vs.length && n < nums.length; i++) {
                    try {
                        String txt = MlKitDigitRecognizer.readText(vs[i]);
                        int v = CountdownGate.parseSeconds(txt);
                        if (v >= 0) nums[n++] = v;
                    } catch (Throwable ignored) {
                    } finally {
                        if (vs[i] != null && vs[i].bmp != null && vs[i].bmp != wide) {
                            try { vs[i].bmp.recycle(); } catch (Throwable ignored) {}
                        }
                    }
                }
            }
            if (n == 0 && appCtx != null) {
                TessBaseAPI api = getTess(appCtx);
                if (api != null) {
                    try {
                        api.setPageSegMode(TessBaseAPI.PageSegMode.PSM_SINGLE_LINE);
                        api.setVariable("tessedit_char_whitelist", "0123456789:");
                        api.setImage(wide);
                        int v = CountdownGate.parseSeconds(api.getUTF8Text());
                        if (v >= 0) nums[n++] = v;
                    } catch (Throwable ignored) {
                    } finally {
                        try { api.clear(); } catch (Throwable ignored) {}
                    }
                }
            }
            if (n == 0) return -1;
            int best = -1, bestN = 0, distinct = 0, only = -1;
            for (int i = 0; i < n; i++) {
                int c = 0;
                for (int j = 0; j < n; j++) if (nums[j] == nums[i]) c++;
                if (c > bestN) { bestN = c; best = nums[i]; }
                boolean seen = false;
                for (int j = 0; j < i; j++) if (nums[j] == nums[i]) seen = true;
                if (!seen) { distinct++; only = nums[i]; }
            }
            return distinct == 1 ? only : (bestN >= 2 ? best : -1);
        } catch (Throwable t) {
            return -1;
        } finally {
            if (wide != null) try { wide.recycle(); } catch (Throwable ignored) {}
        }
    }

    /** 识别阶段收尾：按是否识别出来决定「2 秒重试」或「回到倒计时阶段」，并同步给界面 */
    private long finishRecognizePhase(boolean recognized, boolean hasCountdown, Callback cb) {
        if (!hasCountdown) return 0;
        long delay = countdownGate.onRecognizeResult(recognized);
        if (cb != null) {
            cb.onCountdown(-1, countdownGate.phase().name().toLowerCase(java.util.Locale.ROOT),
                    countdownGate.retryStreak());
        }
        if (recognized && countdownGate.isCountdownPhase()) {
            resetBaseline();
            if (cb != null) cb.onEvent("countdown", "识别完成 · 重新读取倒计时", "回到倒计时选区");
        } else if (countdownGate.shouldAlertRetry()) {
            if (cb != null) cb.onEvent("fail", "倒计时结束后连续 60 秒未识别出来",
                    "仍每 2 秒抓帧重试，请检查期号 / 蓝 / 红选区是否对准");
        }
        return delay;
    }

    /**
     * 单个采集周期（在服务线程调用），返回距离下一次抓帧的建议间隔（毫秒）；0 表示沿用默认周期。
     *
     * 选区约定：regions[0]=蓝（左框）、regions[1]=红（右框）、regions[2]=期号（可选，可为 null）、
     *          regions[3]=倒计时（可选，可为 null）。
     *
     * 启用倒计时选区时：
     *   0) v2.37 首帧直读：点「开始」后的第一帧先直接识别期号/蓝/红一次，
     *      写不出完整数据（蓝/红没读全）才进入 1) 的倒计时读秒等待新一期；
     *   1) COUNTDOWN 阶段每 1 秒抓帧读倒计时数字并同步给采集引擎；
     *   2) 倒计时结束（读到 0、连续两帧读不出、或读数回绕变大——该软件倒计时不出现 0，
     *      走完尾段直接跳回下一轮开头）→ 进入 RECOGNIZE 阶段，抓帧识别期号和红蓝数字；
     *   3) 没识别出来 → 每 2 秒抓帧一次继续重试；识别出来 → 回到 COUNTDOWN 阶段重新读倒计时。
     * 未启用倒计时选区时完全沿用原有的期号优先判定链路。
     */
    public long tick(double[][] regions, String algo, String endpoint, Callback cb) {
        // 投影失效（被系统停止 / 尚未授权）：静默返回会让界面一直显示「采集中」却永远没数据，
        // 这里每轮都上报一次，让 JS 能复位状态并提示重新授权。
        if (!isReady()) {
            ScreenCapturePlugin.notifyCaptureStopped("屏幕采集已停止", "请回到应用重新点击「开始」或「选区」重新授权");
            return 0;
        }
        if (regions == null || regions.length < 2) return 0;
        boolean hasCountdown = hasCountdownRegion(regions);
        Bitmap frame = grabFrame();
        if (frame == null) {
            // 抓不到帧：单次失败可能是切屏动画/瞬间黑屏，连续失败才上报，避免刷屏
            noFrameStreak++;
            if (noFrameStreak == NO_FRAME_ALERT) {
                String why = (lastError == null || lastError.isEmpty()) ? "屏幕帧为空" : lastError;
                if (cb != null) cb.onEvent("fail", "连续抓不到画面 · 本帧未写入", why);
            }
            return hasCountdown ? countdownGate.nextDelayMs() : 0;
        }
        noFrameStreak = 0;
        if (cb != null) cb.onEvent("frame", "抓帧成功", frame.getWidth() + "×" + frame.getHeight());

        boolean hasIssue = regions.length >= 3 && regions[2] != null && regions[2].length >= 4;

        // v2.37 首帧直读：点「开始」后的第一帧不再先读倒计时，直接走识别链路抓期号/蓝/红；
        // 这一帧写不出完整数据（蓝/红没读全、需复核）时才进入下面的倒计时等待新一期流程。
        boolean firstShot = false;
        if (hasCountdown && countdownFirstShot) {
            countdownFirstShot = false;
            firstShot = true;
            if (cb != null) {
                cb.onCountdown(-1, "recognize", 0);
                cb.onEvent("info", "首帧直读 · 先识别期号/蓝/红",
                        "点开始后立即抓帧识别一次；这一帧读不全才进入倒计时等待新一期");
            }
        }

        // 倒计时选区阶段：每 1 秒抓帧读倒计时数字并同步给采集引擎，不识别期号/红蓝也不写数据。
        // 倒计时结束（读到 0 / 连续两帧读不出 / 读数回绕变大）后，直接在当前帧继续走下面的识别链路。
        if (hasCountdown && countdownGate.isCountdownPhase() && !firstShot) {
            int sec = recognizeCountdown(frame, regions[3]);
            boolean ended = countdownGate.onCountdownRead(sec);
            if (cb != null) {
                String why = "wrap".equals(countdownGate.endReason()) ? "倒计时回绕（进入下一轮）"
                        : ("zero".equals(countdownGate.endReason()) ? "读到 0"
                        : ("stale".equals(countdownGate.endReason()) ? "读数长时间不变（疑似误读）" : "倒计时数字消失"));
                cb.onEvent("countdown", ended ? "倒计时结束 · 开始抓帧识别" : ("倒计时 " + sec + " 秒"),
                        ended ? "倒计时已结束（" + why + "），开始识别期号与红蓝数字"
                                : (sec >= 0 ? "倒计时选区读到 " + sec + " 秒" : "倒计时选区暂未读出数字"));
                cb.onCountdown(ended ? -1 : sec, "countdown", 0);
            }
            if (!ended) {
                // 倒计时读秒阶段：回传当前帧蓝/红选区实拍（下一期的实时画面），期号格由 JS
                // 保留上一期已写入数字——不发空预览清空实拍（旧版每秒清一次，占位与旧图
                // 叠加、期号格缩成小字，布局被挤变形）。读秒状态只通过 onCountdown / onEvent 更新。
                if (cb != null) {
                    String pu0 = null, pu1 = null;
                    for (int i = 0; i < 2; i++) {
                        Bitmap exact = cropExact(frame, regions[i]);
                        if (i == 0) pu0 = previewDataUrl(exact);
                        else pu1 = previewDataUrl(exact);
                        if (exact != null) { try { exact.recycle(); } catch (Throwable ignored) {} }
                    }
                    cb.onPreviewPair(pu0, pu1, "蓝：倒计时中", "红：倒计时中",
                            null, hasIssue ? "期号：等待新一期" : "", -1, issueGate.lastSavedNumber());
                }
                try { frame.recycle(); } catch (Throwable ignored) {}
                return CountdownGate.COUNTDOWN_DELAY_MS;
            }
            // 倒计时刚结束：清空变化基准，让识别阶段首帧按新画面识别
            resetBaseline();
            if (cb != null) cb.onCountdown(-1, "recognize", 0);
        }
        detectNote[0] = "";
        detectNote[1] = "";
        if (hasIssue) detectNote[2] = "";
        String[] urls = new String[]{null, null, null};
        String[] captions = new String[]{"等待抓帧", "等待抓帧", "未启用期号选区"};
        int[] cycleValue = new int[]{-1, -1};   // 只认本帧结果，绝不沿用上一帧的旧值
        Bitmap[] narrows = new Bitmap[3];
        String[] frameHash = new String[]{null, null, null};   // 本帧各选区指纹

        int areaCount = hasIssue ? 3 : 2;
        // 第一步：各选区「抓帧预览」
        for (int i = 0; i < areaCount; i++) {
            String name = i == 0 ? "蓝" : (i == 1 ? "红" : "期号");

            // 抓帧预览：严格等于用户框选的大小，不加任何外扩
            Bitmap exact = cropExact(frame, regions[i]);
            urls[i] = previewDataUrl(exact);
            if (exact != null) try { exact.recycle(); } catch (Throwable ignored) {}

            narrows[i] = crop(frame, regions[i]);
            if (narrows[i] == null) { captions[i] = name + "：裁剪失败"; continue; }
            frameHash[i] = dHash(narrows[i]);
        }

        // 第二步：期号区可读 → 先识别期号
        int issueNumber = -1;
        if (hasIssue && narrows[2] != null) {
            Bitmap wideI = cropForRecognize(frame, regions[2]);
            Rect exactI = exactRectInWide(regions[2], frame.getWidth(), frame.getHeight());
            issueNumber = recognizeIssue(wideI, exactI, 2);
            if (wideI != null) try { wideI.recycle(); } catch (Throwable ignored) {}
            // 失败时也回传具体原因（未读出/矛盾/裁剪失败/识别异常），界面不再一律显示「等待抓帧」
            captions[2] = issueNumber > 0
                    ? detectNote[2]
                    : ((detectNote[2] != null && !detectNote[2].isEmpty()) ? detectNote[2] : "期号：未读出");
        } else if (hasIssue) {
            captions[2] = "期号：裁剪失败";
        }

        // 第三步：识别红蓝（每帧都识别，不按画面变化或期号相同跳过）
        for (int i = 0; i < 2; i++) {
            if (narrows[i] == null) continue;

            Bitmap wide = cropForRecognize(frame, regions[i]);
            Rect exactInWide = exactRectInWide(regions[i], frame.getWidth(), frame.getHeight());
            int digit = recognizeDigit(wide, exactInWide, i);
            if (digit >= 0) {
                cycleValue[i] = digit;
                lastValue[i] = digit;
            }
            updateBaseline(narrows[i], algo, i);
            captions[i] = detectNote[i];
            if (wide != null) try { wide.recycle(); } catch (Throwable ignored) {}
        }

        if (cycleValue[0] < 0 || cycleValue[1] < 0) {
            if (cb != null) cb.onEvent("fail", "需复核 · 本帧未写入",
                    detectNote[0] + " | " + detectNote[1]);
            // 连续多帧识别不出数字：主动上报一次，避免用户只看到「采集中」却不知识别已失效
            failStreak++;
            if (failStreak == FAIL_ALERT) {
                if (cb != null) cb.onEvent("fail", "连续多帧识别失败 · 请检查选区或屏幕",
                        "已连续 " + failStreak + " 帧识别不出数字：" + detectNote[0] + " | " + detectNote[1]);
            }
            cleanup(narrows, frame);
            if (cb != null) cb.onPreviewPair(urls[0], urls[1], captions[0], captions[1], urls[2], captions[2],
                    issueNumber, issueGate.lastSavedNumber());
            return finishRecognizePhase(false, hasCountdown, cb);
        }
        failStreak = 0;

        // 第四步：期号判定（每帧识别成功即写入）
        IssueGate.Decision d = issueGate.push(issueNumber, frameHash[2],
                cycleValue[0], cycleValue[1]);

        if ("save".equals(d.action)) {
            // 用判定器给出的期号：连续两帧一致补写时 d.issueNumber 是推断出的新期号，
            // 比本帧 OCR 读出的旧号更准确，必须回传给 JS，否则抓帧期号与判定期号会错位。
            String issueLabel = IssueGate.label(d.issueNumber);
            if (cb != null) {
                cb.onEvent("ok", "识别成功 · 已保存",
                        "蓝 " + cycleValue[0] + " / 红 " + cycleValue[1]
                                + (issueLabel != null ? " · " + issueLabel : " · 期号未读出")
                                + " · " + d.reason);
                // left=蓝、right=红；回调沿用 red,blue 的顺序
                cb.onData(cycleValue[1], cycleValue[0], System.currentTimeMillis(), issueLabel);
            }
        } else {
            if (cb != null) cb.onEvent("fail", "需复核 · 本帧未写入", d.reason);
        }

        cleanup(narrows, frame);
        if (cb != null) cb.onPreviewPair(urls[0], urls[1], captions[0], captions[1], urls[2], captions[2],
                    issueNumber, issueGate.lastSavedNumber());
        return finishRecognizePhase("save".equals(d.action), hasCountdown, cb);
    }

    private void cleanup(Bitmap[] narrows, Bitmap frame) {
        for (int i = 0; i < narrows.length; i++) {
            if (narrows[i] != null) try { narrows[i].recycle(); } catch (Throwable ignored) {}
        }
        try { frame.recycle(); } catch (Throwable ignored) {}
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
