package com.example.datamonitor;

import android.app.Activity;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.media.projection.MediaProjectionManager;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * 屏幕选区 / 采集插件（JS ↔ 原生桥）。
 *
 * JS 接口：
 *   requestPermission()          -> { granted:boolean }   请求 MediaProjection 屏幕采集授权
 *   selectRegion(options)        -> { region:"蓝;红[;期号][;倒计时]" }  一次框多个区
 *                                  options.initialRect 可传上次坐标作为默认框；结果写入 SharedPreferences
 *   startCapture(options)        -> 启动前台服务轮询采集（blueRegion, redRegion, intervalMs, algo,
 *                                  可选 issueRegion / countdownRegion）
 *   stopCapture()                -> 停止采集服务
 *   getStatus()                  -> { ready, running, region }
 *
 * 事件（addListener）：
 *   captureEvent { type, text, detail }  帧/跳过/失败/成功诊断
 *   captureData  { red, blue, time, issue }  识别成功的数据（JS 侧写入历史）
 *   captureCountdown { seconds, phase, retryStreak }  倒计时选区读秒与阶段同步
 */
@CapacitorPlugin(name = "ScreenCapture", requestCodes = {7001, 7002})
public class ScreenCapturePlugin extends Plugin {

    private static final int REQ_PROJECTION = 7001;
    private static final int REQ_SELECT = 7002;
    private static final String PREFS = "predict_regions";
    private static final String KEY_LAST_REGION = "last_region";

    private static volatile ScreenCapturePlugin current;

    /**
     * Activity/WebView 被系统回收期间（用户切到目标 App 看数据时常见）采集仍在跑，
     * 但此时没有 Web 层可接收 captureData。先把这些「已识别的小数据」暂存下来，
     * 等新 Activity 建好、JS 注册监听后一次性补发，避免记录出现空档。
     * 上限 100 条，防止长时间无桥导致内存涨；预览大图不进队列。
     */
    private static final int MAX_PENDING_DATA = 100;
    private static final java.util.ArrayList<JSObject> PENDING_DATA = new java.util.ArrayList<>();

    private ScreenCaptureManager mgr = ScreenCaptureManager.get();
    private PluginCall pendingPermission;
    private PluginCall pendingSelect;
    private volatile boolean capturing = false;

    @Override
    public void load() {
        super.load();
        current = this;
        flushPendingData(this);
    }

    @Override
    protected void handleOnDestroy() {
        // 静态 current 会经 Plugin -> Bridge -> AppCompatActivity 把已销毁的 Activity
        // 连同 WebView 一起拖住（LeakCanary 会报 Activity 泄漏）。这里主动断开；
        // 断开期间采集事件由 PENDING_DATA 暂存，下一个 Activity 起来后补发。
        if (current == this) current = null;
        pendingPermission = null;
        pendingSelect = null;
        super.handleOnDestroy();
    }

    /** 把无桥期间暂存的识别数据按顺序补发给新插件（JS 监听注册后 Capacitor 会再冲刷 retained 参数） */
    private static void flushPendingData(ScreenCapturePlugin p) {
        if (p == null || PENDING_DATA.isEmpty()) return;
        java.util.ArrayList<JSObject> copy;
        synchronized (PENDING_DATA) {
            copy = new java.util.ArrayList<>(PENDING_DATA);
            PENDING_DATA.clear();
        }
        for (JSObject d : copy) {
            try { p.notifyListeners("captureData", d, true); } catch (Throwable ignored) {}
        }
        // 诊断：这次页面重建一共补发了几期（页面起来后 JS 读 getDiag 记进日志）
        try {
            Context c = p.getContext();
            if (c != null) DesktopState.notePendingFlushed(c, copy.size());
        } catch (Throwable ignored) {}
    }

    /**
     * 应用是否在前台。采集线程每帧都会回传预览图（两张 base64 JPEG），
     * 后台时这些数据没人看，却会持续占用内存并压给已经不可见的 WebView，
     * 长时间后台运行容易触发 OOM 被杀。因此后台只回传「识别数据」这类小对象。
     */
    private static volatile boolean appVisible = true;

    static void setAppVisible(boolean visible) {
        appVisible = visible;
    }

    /** 应用是否在前台（采集失效通知据此决定是否打扰用户） */
    static boolean isAppVisible() {
        return appVisible;
    }

    /** 原生采集是否在进行（悬浮窗看门狗据此判断「该有数据却没来」） */
    static boolean isCapturing() {
        ScreenCapturePlugin p = current;
        if (p != null && p.capturing) return true;
        // Activity 重建后插件实例会换新，capturing 标记随之清零；
        // 但采集服务可能仍在跑（emitData 一直在发），以服务侧轮询状态为准更可靠。
        return CaptureService.isPolling();
    }

    /**
     * 统一的安全回传口：WebView 可能已被销毁（用户在后台久留后系统回收页面，
     * 或 Activity 重建中），此时 notifyListeners 会抛异常。这类异常发生在
     * 采集线程，没有人 catch 就会直接把整个进程带崩（表现为「闪退」）。
     */
    private static boolean safeNotify(String event, JSObject data) {
        ScreenCapturePlugin p = current;
        if (p == null || data == null) return false;
        try {
            if (p.getBridge() == null) return false;
            p.notifyListeners(event, data, true);
            return true;
        } catch (Throwable ignored) { return false; }
    }

    /**
     * 采集因投影失效 / 服务异常而停止：复位 capturing 状态，并在之前确实在采集时
     * 只通知一次 JS（type=stop），让界面复位为「未采集」并引导重新授权。
     */
    static void notifyCaptureStopped(String text, String detail) {
        ScreenCapturePlugin p = current;
        boolean was;
        if (p != null) {
            was = p.capturing;
            p.capturing = false;
        } else {
            was = true;   // 插件实例不在了也发一次，WebView 侧安全忽略
        }
        if (was) emitEvent("stop", text, detail);
    }

    /** 供前台服务回传诊断事件 */
    public static void emitEvent(String type, String text, String detail) {
        JSObject e = new JSObject();
        e.put("type", type);
        e.put("text", text);
        e.put("detail", detail == null ? "" : detail);
        safeNotify("captureEvent", e);
    }

    /** 供前台服务回传授权/建显示的结果（含失败原因） */
    public static void notifyPermissionResult(final boolean granted, final String reason) {
        ScreenCapturePlugin p = current;
        if (p == null) return;
        PluginCall call = p.pendingPermission;
        if (call == null) return;
        p.pendingPermission = null;
        JSObject r = new JSObject();
        r.put("granted", granted);
        r.put("reason", reason == null ? "" : reason);
        try { call.resolve(r); } catch (Throwable ignored) {}
    }

    /** 供前台服务回传识别数据；issue 为可见期号（"期 1203"），未读出时为 null */
    public static void emitData(int red, int blue, long timeMs, String issue) {
        JSObject d = new JSObject();
        d.put("red", red);
        d.put("blue", blue);
        d.put("time", timeMs);
        d.put("issue", issue == null ? "" : issue);
        if (!safeNotify("captureData", d)) {
            // 没有可用 WebView（Activity 被回收/重建中）：暂存，等新页面起来补发
            synchronized (PENDING_DATA) {
                if (PENDING_DATA.size() >= MAX_PENDING_DATA) PENDING_DATA.remove(0);
                PENDING_DATA.add(d);
            }
        }
        // v1.89：再走一遍 bridge.eval 直投。真机实测（ColorOS）后台时 notifyListeners 的
        // WebMessageListener.postMessage 会排队到回前台才送达，而 evaluateJavascript 立即执行；
        // 两条通道都发，JS 侧按 time 去重，保证后台也立刻处理识别数据（记录照常入库、悬浮窗照常推）。
        try { evalCaptureData(red, blue, timeMs, issue); } catch (Throwable ignored) {}
        // v1.88：不再只在「没有 WebView」时才兜底 —— 每次采集成功都先用原生数据把悬浮窗的
        // 期号 / 比分 / 命中记录刷新一遍。JS 在线时稍后会推一份权威数据覆盖（同期号去重，不会重复记），
        // JS 掉线、桥卡住或推送丢了的时候悬浮窗也照常一期期往前走，不再出现「两三级后停更」。
        try { nativeLiveUpdate(red, blue, issue); } catch (Throwable ignored) {}
    }

    /** 用 evaluateJavascript 直接调用页面里的 __dmOnCaptureData（后台也能立即执行） */
    private static void evalCaptureData(int red, int blue, long timeMs, String issue) {
        ScreenCapturePlugin p = current;
        if (p == null) return;
        try {
            com.getcapacitor.Bridge b = p.getBridge();
            if (b == null) return;
            String iss = issue == null ? "" : issue.replace("\\", "\\\\").replace("\"", "\\\"")
                    .replace("\n", " ").replace("\r", " ");
            b.eval("window.__dmOnCaptureData&&window.__dmOnCaptureData("
                    + red + "," + blue + "," + timeMs + ",\"" + iss + "\")", null);
        } catch (Throwable ignored) {}
    }

    private static String lastLiveIssue = "";
    private static long lastLiveAt = 0;

    /**
     * 原生实时刷新悬浮窗：
     * 用采集线程直接拿到的红蓝/期号更新 DesktopState（保留最后一次预测的倾向与概率），
     * 底部命中记录按「最后一次预测的倾向」判定，口径与 JS Stats.judge 一致。
     */
    private static void nativeLiveUpdate(int red, int blue, String issue) {
        Context app = ScreenCaptureManager.get().appContext();
        if (app == null) return;
        try { DesktopState.noteOverlayLive(app); } catch (Throwable ignored) {}
        String iss = issue == null ? "" : issue.trim();
        long now = System.currentTimeMillis();
        if (!iss.isEmpty()) {
            if (iss.equals(lastLiveIssue)) { PredictOverlay.refresh(app); return; }
        } else if (now - lastLiveAt < 3000) {
            PredictOverlay.refresh(app);
            return;
        }
        lastLiveIssue = iss;
        lastLiveAt = now;
        // JS 可能已经写过这一期：期号一致就只刷新、不重复记命中
        if (!iss.isEmpty() && iss.equals(DesktopState.getLastIssue(app))) {
            PredictOverlay.refresh(app);
            return;
        }
        // 与 js/stats.js judge 同口径：red==6 且 red>blue 记终极6（归红侧）
        String actual = red > blue ? "red" : (blue > red ? "blue" : "tie");
        String pick = DesktopState.getPick(app);
        String hit;
        if ("tie".equals(actual)) hit = "tie";
        else if (pick == null || pick.isEmpty()) hit = "";
        else hit = actual.equals(pick) ? "hit" : "miss";
        DesktopState.appendNativeCapture(app, iss, blue, red, hit, actual);
        PredictOverlay.refresh(app);
    }

    /** 兼容旧调用（两选区、无期号） */
    public static void emitData(int red, int blue, long timeMs) {
        emitData(red, blue, timeMs, null);
    }

    /** 供前台服务回传每帧识别区域实拍（界面实时预览） */
    public static void emitPreview(String dataUrl, String caption) {
        if (dataUrl == null || !appVisible) return;   // 后台不发大图
        JSObject o = new JSObject();
        o.put("image", dataUrl);
        o.put("caption", caption == null ? "" : caption);
        safeNotify("capturePreview", o);
    }

    /** 每帧实拍：蓝、红两张图一次回传，界面左右并排显示；可选期号区第三张 */
    public static void emitPreviewPair(String blueUrl, String redUrl,
                                       String blueCaption, String redCaption) {
        emitPreviewPair(blueUrl, redUrl, blueCaption, redCaption, null, null);
    }

    public static void emitPreviewPair(String blueUrl, String redUrl,
                                       String blueCaption, String redCaption,
                                       String issueUrl, String issueCaption) {
        emitPreviewPair(blueUrl, redUrl, blueCaption, redCaption, issueUrl, issueCaption, -1, -1);
    }

    public static void emitPreviewPair(String blueUrl, String redUrl,
                                       String blueCaption, String redCaption,
                                       String issueUrl, String issueCaption,
                                       int issueNumber, int savedIssue) {
        // 后台不发：几张 base64 JPEG 每帧几 MB，是后台被 OOM 杀掉的主因
        if (!appVisible) return;
        JSObject o = new JSObject();
        o.put("blue", blueUrl == null ? "" : blueUrl);
        o.put("red", redUrl == null ? "" : redUrl);
        o.put("blueCaption", blueCaption == null ? "" : blueCaption);
        o.put("redCaption", redCaption == null ? "" : redCaption);
        o.put("issue", issueUrl == null ? "" : issueUrl);
        o.put("issueCaption", issueCaption == null ? "" : issueCaption);
        o.put("issueNumber", issueNumber);
        o.put("savedIssue", savedIssue);
        safeNotify("capturePreviewPair", o);
    }

    /** 倒计时选区读秒与阶段同步（后台也发，让通知栏/恢复前台时状态仍准确） */
    public static void emitCountdown(int seconds, String phase, int retryStreak) {
        JSObject o = new JSObject();
        o.put("seconds", seconds);
        o.put("phase", phase == null ? "" : phase);
        o.put("retryStreak", retryStreak);
        safeNotify("captureCountdown", o);
    }

    @PluginMethod
    public void requestPermission(PluginCall call) {
        // 已经授权过则直接返回，避免重复弹系统授权框
        if (mgr.isReady()) {
            JSObject r = new JSObject();
            r.put("granted", true);
            call.resolve(r);
            return;
        }
        pendingPermission = call;
        Activity a = getBridge().getActivity();
        MediaProjectionManager mpm = (MediaProjectionManager)
                a.getSystemService(Context.MEDIA_PROJECTION_SERVICE);
        Intent intent = mpm.createScreenCaptureIntent();
        // 必须用 Capacitor 的 startActivityForResult，它会保存 call 并在
        // 进程被重建时恢复；直接 activity.startActivityForResult 会导致结果无法路由回插件。
        startActivityForResult(call, intent, REQ_PROJECTION);
    }

    @PluginMethod
    public void selectRegion(final PluginCall call) {
        if (!mgr.isReady()) {
            call.reject("尚未获得屏幕采集权限，请先调用 requestPermission()");
            return;
        }
        final int delayMs = (int) Math.max(0L, numberArg(call, "delayMs", 0L));
        // 上次选区：JS 传 initialRect 优先，没传就用原生持久化里的那份
        String initial = call.getString("initialRect", "");
        if (initial == null || initial.isEmpty()) initial = lastRegion();
        final String initialRect = initial == null ? "" : initial;
        pendingSelect = call;
        // 倒计时浮层：切到目标软件后屏幕顶部显示「6→1」，让用户知道还有多久抓帧。
        // 未授予「显示在其他应用上层」权限时返回 null，流程照常继续、不阻断。
        // 注意：本方法运行在 Capacitor 的插件后台线程，浮层内部会自己切到主线程操作窗口。
        final CountdownOverlay overlay = delayMs >= 1000
                ? CountdownOverlay.show(getBridge().getContext(),
                        Math.max(1, delayMs / 1000), "秒后抓屏 · 别切回本软件", null)
                : null;
        // 抓帧放到工作线程：delayMs 给用户时间把目标软件切到前台并显示数字，
        // 到时再抓帧，抓到的就是目标软件画面而不是本 App 自己。
        new Thread(new Runnable() {
            @Override
            public void run() {
                try {
                    if (delayMs > 0) {
                        try { Thread.sleep(delayMs); } catch (InterruptedException e) { return; }
                    }
                    // 抓帧前先收起浮层，别让它盖在选区界面上
                    if (overlay != null) overlay.dismiss();
                    // 严格抓帧：先排空 ImageReader 里积压的旧帧，再取「此刻」的画面，
                    // 并拒绝全黑帧。否则会拿到 VirtualDisplay 刚建好那两帧（授权弹窗/切换动画），
                    // 表现就是「已经切到目标软件了，截出来却是黑屏」。
                    final android.graphics.Bitmap frame = mgr.grabFrame(true);
                    if (frame == null) {
                        final String why = mgr.wasLastGrabBlack()
                                ? "抓到全黑画面：目标应用可能禁止截屏，或屏幕正在切换；请停在目标页面稍等 1 秒再点「选区」"
                                : ("抓取屏幕帧失败" + (mgr.getLastError() == null || mgr.getLastError().isEmpty()
                                    ? "" : "：" + mgr.getLastError()));
                        rejectOnUi(call, why);
                        return;
                    }
                    final String path = mgr.saveFrameToCache(frame);
                    if (path == null) {
                        rejectOnUi(call, "保存屏幕帧失败");
                        return;
                    }
                    Activity act = getBridge() != null ? getBridge().getActivity() : null;
                    if (act == null) {
                        rejectOnUi(call, "应用不在前台，请回到本软件后重试");
                        return;
                    }
                    act.runOnUiThread(new Runnable() {
                        @Override public void run() {
                            try {
                                Activity a = getBridge() != null ? getBridge().getActivity() : null;
                                if (a == null) { rejectOnUi(call, "应用不在前台，请回到本软件后重试"); return; }
                                Intent i = new Intent(a, RegionSelectActivity.class);
                                i.putExtra(RegionSelectActivity.EXTRA_FRAME_PATH, path);
                                i.putExtra(RegionSelectActivity.EXTRA_INITIAL_RECT, initialRect);
                                startActivityForResult(call, i, REQ_SELECT);
                            } catch (Throwable t) {
                                rejectOnUi(call, "打开选区界面失败：" + t.getMessage());
                            }
                        }
                    });
                } catch (Throwable t) {
                    // 工作线程里绝不能让异常逃出去：未捕获异常会直接杀掉整个进程（闪退）
                    rejectOnUi(call, "选区抓帧异常：" + (t.getMessage() == null ? t.getClass().getSimpleName() : t.getMessage()));
                } finally {
                    // 任何退出路径都不留浮层（dismiss 可重复调用）
                    if (overlay != null) overlay.dismiss();
                }
            }
        }, "region-grab").start();
    }

    /** 在主线程安全地 reject 插件调用；Activity 已销毁等情况下退化为直接 reject，不再抛异常 */
    private void rejectOnUi(final PluginCall call, final String msg) {
        if (call == null) return;
        try {
            Activity a = getBridge() != null ? getBridge().getActivity() : null;
            if (a != null) {
                a.runOnUiThread(new Runnable() {
                    @Override public void run() {
                        try { call.reject(msg); } catch (Throwable ignored) {}
                    }
                });
            } else {
                call.reject(msg);
            }
        } catch (Throwable ignored) {}
    }

    /** 悬浮倒计时的权限状态：{ granted } */
    @PluginMethod
    public void getOverlayStatus(PluginCall call) {
        JSObject r = new JSObject();
        r.put("granted", CountdownOverlay.canShow(getBridge().getContext()));
        call.resolve(r);
    }

    /** 跳系统「显示在其他应用上层」设置页，让用户手动开启 */
    @PluginMethod
    public void openOverlaySettings(PluginCall call) {
        try {
            Intent i = new Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION,
                    Uri.parse("package:" + getBridge().getContext().getPackageName()));
            i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getBridge().getContext().startActivity(i);
            call.resolve();
        } catch (Throwable t) {
            call.reject("无法打开悬浮窗设置：" + t.getMessage());
        }
    }

    /* ---------------- 桌面能力：实时悬浮窗 + 桌面小组件 ---------------- */

    /**
     * 采集诊断信息（设置页「采集健康」面板用）：
     * 投影状态、OCR 引擎状态、上次错误与选区记忆。只读、轻量，随时可调。
     */
    @PluginMethod
    public void getDiag(PluginCall call) {
        JSObject r = new JSObject();
        try {
            r.put("ready", mgr.isReady());
            r.put("running", capturing && mgr.isReady());
            r.put("lastError", mgr.getLastError() == null ? "" : mgr.getLastError());
            r.put("lastGrabBlack", mgr.wasLastGrabBlack());
            r.put("mlKitReady", MlKitDigitRecognizer.available());
            // v2.33：PP-OCRv6 small（MNN）主引擎是否已加载（只查询不初始化，启动时后台预热）
            r.put("ppOcrReady", PpOcrDigitRecognizer.isReady());
            r.put("ppOcrError", PpOcrDigitRecognizer.lastError() == null ? "" : PpOcrDigitRecognizer.lastError());
            r.put("region", lastRegion());
            // 诊断：后台期间页面被系统回收次数 / 重建后补发期数（悬浮窗停更时用来确认是不是页面被回收）
            try {
                Context c = getContext();
                r.put("pageReclaimed", DesktopState.getPageReclaimCount(c));
                r.put("pendingFlushed", DesktopState.getPendingFlushed(c));
                // 悬浮窗刷新链路：JS 推送到达次数 / 最后一次距今 / 原生实时刷新次数 / 视图刷新次数 / 异常
                r.put("overlayShowing", PredictOverlay.isShowing());
                r.put("overlayPushCount", DesktopState.getOverlayPushCount(c));
                r.put("overlayPushAgoMs", DesktopState.getOverlayPushAgoMs(c));
                r.put("overlayLiveCount", DesktopState.getOverlayLiveCount(c));
                r.put("overlayApplyCount", DesktopState.getOverlayApplyCount(c));
                r.put("overlayErr", DesktopState.getOverlayError(c));
            } catch (Throwable ignored) {
                r.put("pageReclaimed", 0);
                r.put("pendingFlushed", 0);
            }
        } catch (Throwable t) {
            r.put("ready", false);
            r.put("running", false);
            r.put("lastError", "诊断读取失败：" + (t.getMessage() == null ? t.getClass().getSimpleName() : t.getMessage()));
            r.put("mlKitReady", false);
            r.put("ppOcrReady", false);
            r.put("ppOcrError", "");
            r.put("region", "");
        }
        call.resolve(r);
    }

    /** 短暂手机震动（终极6 命中提示）；Android 12+ 用 VibratorManager，旧版用 Vibrator，无震动硬件时静默跳过 */
    @PluginMethod
    public void vibrate(PluginCall call) {
        int ms = (int) numberArg(call, "ms", 180L);
        if (ms < 1) ms = 180;
        if (ms > 1000) ms = 1000;
        try {
            Context ctx = getBridge().getContext();
            if (Build.VERSION.SDK_INT >= 31) {
                android.os.VibratorManager vm =
                        (android.os.VibratorManager) ctx.getSystemService(Context.VIBRATOR_MANAGER_SERVICE);
                if (vm != null) {
                    android.os.Vibrator v = vm.getDefaultVibrator();
                    if (v != null && v.hasVibrator()) {
                        v.vibrate(android.os.VibrationEffect.createOneShot(
                                ms, android.os.VibrationEffect.DEFAULT_AMPLITUDE));
                    }
                }
            } else {
                android.os.Vibrator v = (android.os.Vibrator) ctx.getSystemService(Context.VIBRATOR_SERVICE);
                if (v != null && v.hasVibrator()) {
                    if (Build.VERSION.SDK_INT >= 26) {
                        v.vibrate(android.os.VibrationEffect.createOneShot(
                                ms, android.os.VibrationEffect.DEFAULT_AMPLITUDE));
                    } else {
                        v.vibrate(ms);
                    }
                }
            }
        } catch (Throwable ignored) { /* 无权限或硬件不支持时不影响特效 */ }
        call.resolve();
    }

    /** 桌面显示状态：{ overlayGranted, overlayEnabled, overlayShowing, overlayOpacity } */
    @PluginMethod
    public void getDesktopStatus(PluginCall call) {
        Context ctx = getBridge().getContext();
        JSObject r = new JSObject();
        r.put("overlayGranted", CountdownOverlay.canShow(ctx));
        r.put("overlayEnabled", DesktopState.isOverlayEnabled(ctx));
        r.put("overlayShowing", PredictOverlay.isShowing());
        r.put("overlayOpacity", DesktopState.getOpacity(ctx));
        call.resolve(r);
    }

    /**
     * 悬浮窗开着时让进程保持前台优先级，避免被系统随手回收。
     * 只做一件事：确保保活服务在跑（内部会自己判断开关与权限）。
     */
    static void keepAliveFor(Context c) {
        OverlayKeepAliveService.sync(c);
    }

    /** 打开/关闭实时悬浮窗开关：{ ok, needPermission } */
    @PluginMethod
    public void setOverlayEnabled(PluginCall call) {
        Context ctx = getBridge().getContext();
        JSObject d = call.getData();
        boolean enabled = d != null && d.optBoolean("enabled", false);
        JSObject r = new JSObject();
        if (enabled && !CountdownOverlay.canShow(ctx)) {
            r.put("ok", false);
            r.put("needPermission", true);
            call.resolve(r);
            return;
        }
        PredictOverlay.setEnabled(ctx, enabled);
        // 开关状态变了就同步保活服务：开 → 起服务；关 → 立刻结束
        OverlayKeepAliveService.sync(ctx);
        r.put("ok", true);
        r.put("needPermission", false);
        call.resolve(r);
    }

    /** 设置悬浮窗整体视觉透明度（20–100，默认 100）：持久化并实时刷新，不影响热区与穿透 */
    @PluginMethod
    public void setOverlayOpacity(PluginCall call) {
        Context ctx = getBridge().getContext();
        JSObject d = call.getData();
        float pct = d != null ? (float) d.optDouble("opacity", DesktopState.DEFAULT_OPACITY) : DesktopState.DEFAULT_OPACITY;
        DesktopState.saveOpacity(ctx, pct);
        PredictOverlay.refresh(ctx);
        JSObject r = new JSObject();
        r.put("ok", true);
        r.put("opacity", DesktopState.getOpacity(ctx));
        call.resolve(r);
    }

    /**
     * 更新桌面显示内容（实时悬浮窗）：
     * { pick:'red'|'blue', pickLabel:'红大', pickProb:0-100, otherLabel:'蓝大', otherProb:0-100,
     *   sourceLabel, time, lastResult:'hit'|'miss'|'tie'|'', lastActual:'红大'|'蓝大',
     *   lastBlue, lastRed（最新一期比分，左蓝右红）, lastIssue, recentHits（前六期命中记录 JSON 串） }
     */
    @PluginMethod
    public void updateDesktopForecast(PluginCall call) {
        JSObject r = new JSObject();
        r.put("ok", true);
        // 桥已销毁（Activity 正在重建 / 页面已回收）时不能 NPE：插件方法跑在 Capacitor
        // 的 HandlerThread 上，未捕获异常会把整个线程（以及后续所有插件调用）带崩。
        Context ctx = null;
        try { ctx = getBridge() != null ? getBridge().getContext() : null; } catch (Throwable ignored) {}
        if (ctx == null) { r.put("ok", false); r.put("reason", "no-bridge"); call.resolve(r); return; }
        JSObject d = call.getData();
        String pick = d != null ? d.optString("pick", "") : "";
        if (pick == null) pick = "";
        if ("red".equals(pick) || "blue".equals(pick)) {
            DesktopState.noteOverlayPush(ctx);
            String pickLabel = d.optString("pickLabel", "");
            String otherLabel = d.optString("otherLabel", "");
            float pickProb = (float) d.optDouble("pickProb", 0);
            float otherProb = (float) d.optDouble("otherProb", 0);
            String source = d.optString("sourceLabel", "算力预测");
            if (source == null || source.isEmpty()) source = "算力预测";
            long time = d.optLong("time", System.currentTimeMillis());
            String lastResult = d.optString("lastResult", "");
            if (lastResult == null) lastResult = "";
            if (!"hit".equals(lastResult) && !"miss".equals(lastResult) && !"tie".equals(lastResult)) {
                lastResult = "";
            }
            String lastActual = d.optString("lastActual", "");
            if (lastActual == null) lastActual = "";
            // 最新一期比分：左蓝右红，-1 表示没有（悬浮窗里就不显示这一段）
            int lastBlue = d.optInt("lastBlue", -1);
            int lastRed = d.optInt("lastRed", -1);
            if (lastBlue < 0 || lastRed < 0) { lastBlue = -1; lastRed = -1; }
            String lastIssue = d.optString("lastIssue", "");
            if (lastIssue == null) lastIssue = "";
            String recentHits = d.optString("recentHits", "");
            if (recentHits == null) recentHits = "";
            // 最近结果序列（JS 手里有完整历史，整段覆盖原生兜底序列）
            String trend = d.optString("trend", "");
            if (trend == null) trend = "";
            // 算力预测的终极6 概率（0-100）：悬浮窗概率过半时四边发红光（v2.24，与 App 内同口径）
            float u6prob = 0f;
            try {
                double u6 = d.optDouble("u6prob", 0.0);
                if (!Double.isNaN(u6)) u6prob = (float) u6;
            } catch (Throwable ignored) {}
            DesktopState.saveForecast(ctx, pick, pickLabel, pickProb, otherLabel, otherProb, source, time,
                    lastResult, lastActual, lastBlue, lastRed, lastIssue, recentHits);
            if (!trend.isEmpty()) DesktopState.saveTrend(ctx, trend, lastIssue);
            DesktopState.saveU6Prob(ctx, u6prob);
            PredictOverlay.refresh(ctx);
        } else {
            r.put("ok", false);
            r.put("reason", "bad-pick");
        }
        call.resolve(r);
    }

    /**
     * 界面底色同步：JS 切皮肤时把当前页面背景色（#rrggbb）传下来。
     * 原生存进 prefs 并立即同步当前窗口/WebView 底色；下次冷启动、Activity 重建
     * 或从悬浮窗切回时先用同色底铺上，避免先闪一帧白屏。
     */
    @PluginMethod
    public void setUiBackground(PluginCall call) {
        String color = call.getString("color", "");
        try {
            Context ctx = getBridge() != null ? getBridge().getContext() : null;
            if (ctx != null && MainActivity.isValidBgColor(color)) {
                MainActivity.saveUiBg(ctx, color);
            }
        } catch (Throwable ignored) {}
        JSObject r = new JSObject();
        r.put("ok", true);
        call.resolve(r);
    }

    @PluginMethod
    public void startCapture(PluginCall call) {
        if (!mgr.isReady()) {
            call.reject("尚未获得屏幕采集权限");
            return;
        }
        String blue = call.getString("blueRegion");
        String red = call.getString("redRegion");
        if (blue == null || red == null) { call.reject("缺少选区参数（需要蓝、红两个选区）"); return; }
        if (parseRegion(blue) == null || parseRegion(red) == null) {
            call.reject("选区参数格式错误");
            return;
        }
        String issueRegion = call.getString("issueRegion", "");
        if (issueRegion != null && !issueRegion.trim().isEmpty() && parseRegion(issueRegion) == null) {
            call.reject("期号选区参数格式错误");
            return;
        }
        String countdownRegion = call.getString("countdownRegion", "");
        if (countdownRegion != null && !countdownRegion.trim().isEmpty() && parseRegion(countdownRegion) == null) {
            call.reject("倒计时选区参数格式错误");
            return;
        }
        String rs = blue + ";" + red;
        if (issueRegion != null && !issueRegion.trim().isEmpty()) rs = rs + ";" + issueRegion;
        // 只框倒计时不框期号时，第三段留空占位，保证倒计时始终在第四段
        if (countdownRegion != null && !countdownRegion.trim().isEmpty()) {
            if (issueRegion == null || issueRegion.trim().isEmpty()) rs = rs + ";;" + countdownRegion;
            else rs = rs + ";" + countdownRegion;
        }

        String algo = call.getString("algo", "dhash");
        String endpoint = call.getString("ocrEndpoint", "");
        long interval = numberArg(call, "intervalMs", 10000L);
        if (interval < 1000) interval = 1000;

        // 新一次采集：清空基准、上一期写入指纹与期号判定状态
        mgr.resetDedupe();

        Context ctx = getBridge().getContext();
        Intent svc = new Intent(ctx, CaptureService.class);
        svc.putExtra(CaptureService.EXTRA_REGION, rs);
        svc.putExtra(CaptureService.EXTRA_ALGO, algo);
        svc.putExtra(CaptureService.EXTRA_ENDPOINT, endpoint);
        svc.putExtra(CaptureService.EXTRA_INTERVAL, interval);
        try {
            if (Build.VERSION.SDK_INT >= 26) ctx.startForegroundService(svc);
            else ctx.startService(svc);
            capturing = true;
        } catch (Throwable t) {
            call.reject("启动采集服务失败：" + t.getMessage());
            return;
        }

        JSObject r = new JSObject();
        r.put("ok", true);
        call.resolve(r);
    }

    @PluginMethod
    public void stopCapture(PluginCall call) {
        Context ctx = getBridge().getContext();
        try { ctx.stopService(new Intent(ctx, CaptureService.class)); } catch (Throwable ignored) {}
        capturing = false;
        JSObject r = new JSObject();
        r.put("ok", true);
        call.resolve(r);
    }

    /**
     * 采集中更新轮询间隔（毫秒）。
     * 之前设置页改「轮询间隔」对正在进行的原生采集完全无效——只有停止再开始才生效。
     * 这里用 ACTION_UPDATE_INTERVAL 重入前台服务：服务已在跑时不重建通道、不重置选区，
     * 轮询线程下一轮 sleep 直接用新值，即时生效。
     */
    @PluginMethod
    public void setCaptureInterval(PluginCall call) {
        long ms = numberArg(call, "intervalMs", 10000L);
        if (ms < 1000) ms = 1000;
        Context ctx = getBridge().getContext();
        Intent svc = new Intent(ctx, CaptureService.class);
        svc.setAction(CaptureService.ACTION_UPDATE_INTERVAL);
        svc.putExtra(CaptureService.EXTRA_INTERVAL, ms);
        try {
            if (Build.VERSION.SDK_INT >= 26) ctx.startForegroundService(svc);
            else ctx.startService(svc);
        } catch (Throwable t) {
            call.reject("更新轮询周期失败：" + t.getMessage());
            return;
        }
        JSObject r = new JSObject();
        r.put("ok", true);
        r.put("intervalMs", ms);
        call.resolve(r);
    }

    @PluginMethod
    public void getStatus(PluginCall call) {
        JSObject r = new JSObject();
        boolean ready = mgr.isReady();
        // 投影已失效但 capturing 还挂着（例如 onStop 回调没送达）：这里顺手复位，
        // 避免 JS 心跳自检时被旧标记误导为「还在采集」。
        if (!ready && capturing) capturing = false;
        r.put("ready", ready);
        r.put("running", capturing && ready);
        r.put("region", lastRegion());
        call.resolve(r);
    }

    /** 原生侧选区记忆：即使 WebView 的 localStorage 被清掉，坐标也还在 */
    private String lastRegion() {
        try {
            return getBridge().getContext()
                    .getSharedPreferences(PREFS, Context.MODE_PRIVATE)
                    .getString(KEY_LAST_REGION, "");
        } catch (Throwable t) {
            return "";
        }
    }

    private void saveLastRegion(String rect) {
        if (rect == null) return;
        try {
            getBridge().getContext()
                    .getSharedPreferences(PREFS, Context.MODE_PRIVATE)
                    .edit().putString(KEY_LAST_REGION, rect).apply();
        } catch (Throwable ignored) {}
    }

    /**  compat: 解析单个 "x,y,w,h" */
    private double[] parseRegion(String s) {
        try {
            String[] p = s.split(",");
            if (p.length < 4) return null;
            return new double[]{
                    Double.parseDouble(p[0]), Double.parseDouble(p[1]),
                    Double.parseDouble(p[2]), Double.parseDouble(p[3])
            };
        } catch (Throwable t) { return null; }
    }

    /**
     * 从 PluginCall 读取数值参数（兼容 JS 传来的 JSON 数字）。
     * 注意：Capacitor 的 getLong()/getInt() 只在值已是 Long/Integer 时才返回，
     * JS 数字经 JSON 解析后可能是 Integer / Long / Double，直接用会静默落回默认值。
     * 之前「轮询间隔」设置 2/5 秒无效，就是直接 getLong 读取 JSON 数字静默落回默认值导致的。
     */
    private static long numberArg(PluginCall call, String name, long def) {
        try {
            Object v = call.getData() == null ? null : call.getData().opt(name);
            if (v instanceof Number) return ((Number) v).longValue();
            if (v != null) return Long.parseLong(String.valueOf(v).trim());
        } catch (Throwable ignored) {}
        return def;
    }

    @Override
    protected void handleOnActivityResult(int requestCode, int resultCode, Intent data) {
        super.handleOnActivityResult(requestCode, resultCode, data);
        if (requestCode == REQ_PROJECTION) {
            if (pendingPermission == null) return;
            if (resultCode != Activity.RESULT_OK || data == null) {
                JSObject r = new JSObject();
                r.put("granted", false);
                r.put("reason", "用户未确认屏幕采集授权");
                pendingPermission.resolve(r);
                pendingPermission = null;
                return;
            }
            // Android 14（targetSdk 34）硬性时序（不能再在 Activity 里 getMediaProjection）：
            //   1) 授权回调里只暂存一次性 token；
            //   2) 启动 mediaProjection 类型前台服务；
            //   3) 服务在 startForeground 完成之后才 getMediaProjection + createVirtualDisplay。
            // 结果与真实错误由 CaptureService 通过 notifyPermissionResult 回传。
            mgr.setProjectionToken(resultCode, data);
            try {
                Context ctx = getBridge().getContext();
                Intent keep = new Intent(ctx, CaptureService.class);
                if (Build.VERSION.SDK_INT >= 26) ctx.startForegroundService(keep);
                else ctx.startService(keep);
            } catch (Throwable t) {
                JSObject r = new JSObject();
                r.put("granted", false);
                r.put("reason", "启动采集服务失败：" + t.getMessage());
                pendingPermission.resolve(r);
                pendingPermission = null;
            }
        } else if (requestCode == REQ_SELECT) {
            if (pendingSelect == null) return;
            PluginCall call = pendingSelect;
            pendingSelect = null;
            if (resultCode == Activity.RESULT_OK && data != null) {
                String rect = data.getStringExtra(RegionSelectActivity.EXTRA_RESULT_RECT);
                if (rect != null && !rect.isEmpty()) saveLastRegion(rect);
                JSObject r = new JSObject();
                r.put("region", rect);
                call.resolve(r);
            } else {
                call.reject("已取消选区");
            }
        }
    }
}
