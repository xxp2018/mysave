package com.example.datamonitor;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.IBinder;
import android.os.PowerManager;

/**
 * 前台采集服务。
 *
 * Android 14（targetSdk 34）要求 MediaProjection 采集必须由声明了
 * mediaProjection 类型的前台服务承载，否则应用切到后台（用户去操作被采集的
 * 另一个 App）时系统会终止采集。本服务负责按间隔抓帧、变化检测与 OCR，
 * 结果通过 ScreenCapturePlugin 的静态桥回传给 Web 层。
 */
public class CaptureService extends Service {

    public static final String EXTRA_REGION = "region";
    public static final String EXTRA_ALGO = "algo";
    public static final String EXTRA_ENDPOINT = "endpoint";
    public static final String EXTRA_INTERVAL = "interval";
    /** 采集中更新轮询间隔的 action（startForegroundService 重入 + START_STICKY 兼容） */
    public static final String ACTION_UPDATE_INTERVAL = "com.example.datamonitor.UPDATE_INTERVAL";

    /** 当前轮询间隔（毫秒），volatile：轮询线程与主线程都会读写 */
    private volatile long intervalMs = 10000L;

    private static final int NOTIF_ID = 9101;
    private static final int ALERT_NOTIF_ID = 9102;
    private static final String CHANNEL_ID = "screen_capture";
    private static final String ALERT_CHANNEL_ID = "capture_alert";
    private static final String WAKE_TAG = "predict:screen-on";

    private volatile boolean running = false;
    /** 进程级「轮询是否在跑」：插件实例可能因 Activity 重建而换掉，这里与 Service 同生命周期 */
    private static volatile boolean polling = false;
    private Thread pollThread;
    private PowerManager.WakeLock screenLock;

    /** 采集轮询是否在进行（悬浮窗看门狗据此判断「该有数据却没来」） */
    static boolean isPolling() {
        return polling;
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        createChannel();
        Notification n = buildNotification();
        // v2.34：采集服务启动时也预热主引擎（进程被杀后由服务重启、且没有打开界面的场景）
        try { PpOcrDigitRecognizer.warmupAsync(getApplicationContext()); } catch (Throwable ignored) {}
        try {
            if (Build.VERSION.SDK_INT >= 29) {
                startForeground(NOTIF_ID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION);
            } else {
                startForeground(NOTIF_ID, n);
            }
        } catch (Throwable t) {
            // 某些定制 ROM 拒绝 mediaProjection 类型，退回普通前台服务
            try { startForeground(NOTIF_ID, n); } catch (Throwable ignored) {}
        }

        // Android 14（targetSdk 34）硬性时序：
        //   1) 上面 startForeground(FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION) 必须已完成；
        //   2) 之后才能 getMediaProjection()（initFromService 内部）；
        //   3) 再 createVirtualDisplay()（ensureDisplay 内部）。
        // 顺序颠倒会在 getMediaProjection 处抛 SecurityException（真机所报错误）。
        ScreenCaptureManager mgr = ScreenCaptureManager.get();
        boolean initOk = mgr.initFromService(this);
        boolean displayOk = initOk && mgr.ensureDisplay();
        // 把授权/建通道的最终结果与真实错误原因回传给 JS。
        ScreenCapturePlugin.notifyPermissionResult(displayOk, mgr.getLastError());

        // 采集参数落盘：服务被系统回收后 onStartCommand 拿到的 intent 是 null，
        // 若不记住上次的选区与间隔，重启后就只能停在「保活模式」，采集中断且用户无感。
        String regionStr = intent != null ? intent.getStringExtra(EXTRA_REGION) : null;
        String algoIn = intent != null ? intent.getStringExtra(EXTRA_ALGO) : null;
        String endpointIn = intent != null ? intent.getStringExtra(EXTRA_ENDPOINT) : null;
        long intervalIn = intent != null ? intent.getLongExtra(EXTRA_INTERVAL, 10000L) : 10000L;

        // 采集中只改轮询间隔：不重置选区、不重建投影通道，轮询线程下一轮 sleep 用新值。
        // 旧版没有这条通道，采集中改设置完全无效（只有停止再开始才生效）。
        if (intent != null && ACTION_UPDATE_INTERVAL.equals(intent.getAction())) {
            intervalMs = Math.max(1000L, intervalIn);
            try {
                getSharedPreferences("predict_capture_args", Context.MODE_PRIVATE).edit()
                        .putLong("interval", intervalMs).apply();
            } catch (Throwable ignored) {}
            ScreenCapturePlugin.emitEvent("info", "轮询周期已更新",
                    "下一帧起每 " + (intervalMs / 1000) + " 秒抓帧一次");
            return START_STICKY;
        }

        if (intent == null) {
            // 被系统重建：把上次的采集参数取回来
            try {
                android.content.SharedPreferences sp =
                        getSharedPreferences("predict_capture_args", Context.MODE_PRIVATE);
                regionStr = sp.getString("region", regionStr);
                algoIn = sp.getString("algo", algoIn);
                endpointIn = sp.getString("endpoint", endpointIn);
                intervalIn = sp.getLong("interval", intervalIn);
            } catch (Throwable ignored) {}
        } else if (regionStr != null && !regionStr.isEmpty()) {
            try {
                getSharedPreferences("predict_capture_args", Context.MODE_PRIVATE).edit()
                        .putString("region", regionStr)
                        .putString("algo", algoIn)
                        .putString("endpoint", endpointIn)
                        .putLong("interval", intervalIn)
                        .apply();
            } catch (Throwable ignored) {}
        }
        // 选区："蓝;红[;期号][;倒计时]"，可选段留空表示为 null（如 "蓝;红;;倒计时"）
        final String[] segs = regionStr != null ? regionStr.split(";", -1) : new String[0];
        if (segs.length < 2) {
            // 无 region：授权后启动的「保活模式」，仅持有前台通知维持 MediaProjection，
            // 不启动轮询。点「开始」时会带 region 再启动本服务进入采集模式。
            // 保活不是采集：这里明确释放屏幕唤醒锁，避免上一轮采集的锁遗留下来。
            releaseScreenOn();
            // 同时停掉可能还在跑的轮询线程（例如重新授权时又发了一次保活启动）
            running = false; polling = false;
            if (pollThread != null) {
                try { pollThread.interrupt(); } catch (Throwable ignored) {}
                pollThread = null;
            }
            return START_STICKY;
        }
        if (!displayOk) {
            releaseScreenOn();
            ScreenCapturePlugin.notifyCaptureStopped("建立屏幕采集通道失败", ScreenCaptureManager.get().getLastError());
            postCaptureAlert("建立屏幕采集通道失败",
                    (ScreenCaptureManager.get().getLastError() == null || ScreenCaptureManager.get().getLastError().isEmpty()
                            ? "请回到应用重新点「开始」" : ScreenCaptureManager.get().getLastError()));
            return START_NOT_STICKY;
        }
        // 采集模式：若已有轮询线程先停掉，避免重复启动导致多线程抓帧
        running = false; polling = false;
        if (pollThread != null) {
            try { pollThread.interrupt(); } catch (Throwable ignored) {}
            pollThread = null;
        }
        // 蓝、红必填；第三段期号、第四段倒计时可选（旧协议两段时 regions 长度为 2）
        int areaCount = Math.min(segs.length, 4);
        final double[][] regions = new double[areaCount][];
        for (int s2 = 0; s2 < areaCount; s2++) {
            String seg = segs[s2] == null ? "" : segs[s2].trim();
            if (s2 >= 2 && seg.isEmpty()) { regions[s2] = null; continue; }
            String[] parts = seg.split(",");
            if (parts.length < 4) {
                ScreenCapturePlugin.emitEvent("fail", "选区参数不完整",
                        s2 < 2 ? "需要蓝、红两个选区各 4 个数字" : "可选选区参数格式错误");
                releaseScreenOn();
                return START_NOT_STICKY;
            }
            regions[s2] = new double[4];
            for (int i = 0; i < 4; i++) {
                try { regions[s2][i] = Double.parseDouble(parts[i]); }
                catch (Throwable t) { regions[s2][i] = 0; }
            }
        }
        final String algo = algoIn;
        final String endpoint = endpointIn;
        intervalMs = Math.max(1000L, intervalIn);

        // 采集期间保持屏幕常亮：用户此时大多切到被采集的目标软件去看数据，
        // 本应用的窗口标记管不到那边，只能由服务持一把「屏幕不熄」的唤醒锁。
        acquireScreenOn();

        running = true; polling = true;
        pollThread = new Thread(new Runnable() {
            @Override
            public void run() {
                while (running) {
                    // 投影会话已被系统停止（锁屏 / 其他录屏抢占 / 系统回收）：不再空转轮询，
                    // 复位插件状态并通知 JS，然后结束本服务（释放前台通知与屏幕唤醒锁）。
                    if (!ScreenCaptureManager.get().isReady()) {
                        running = false; polling = false;
                        ScreenCapturePlugin.notifyCaptureStopped("屏幕采集已停止",
                                "请回到应用重新点击「开始」或「选区」重新授权");
                        // 后台失效时用户看不到界面 toast：再发一条系统通知，
                        // 点击直达应用重新授权（前台服务有通知权限，无 sign-in 要求）
                        postCaptureAlert("屏幕采集已停止",
                                "锁屏或被其他应用停止，点此回去重新点「开始」");
                        stopSelf();
                        break;
                    }
                    long delay = intervalMs;
                    try {
                        delay = ScreenCaptureManager.get().tick(regions, algo, endpoint,
                                new ScreenCaptureManager.Callback() {
                                    @Override
                                    public void onEvent(String type, String text, String detail) {
                                        ScreenCapturePlugin.emitEvent(type, text, detail);
                                    }
                                    @Override
                                    public void onData(int red, int blue, long timeMs, String issue) {
                                        ScreenCapturePlugin.emitData(red, blue, timeMs, issue);
                                    }
                                    @Override
                                    public void onPreview(String dataUrl, String caption) {
                                        ScreenCapturePlugin.emitPreview(dataUrl, caption);
                                    }
                                    @Override
                                    public void onPreviewPair(String blueUrl, String redUrl,
                                                              String blueCaption, String redCaption,
                                                              String issueUrl, String issueCaption,
                                                              int issueNumber, int savedIssue) {
                                        ScreenCapturePlugin.emitPreviewPair(blueUrl, redUrl, blueCaption, redCaption,
                                                issueUrl, issueCaption, issueNumber, savedIssue);
                                    }
                                    @Override
                                    public void onCountdown(int seconds, String phase, int retryStreak) {
                                        ScreenCapturePlugin.emitCountdown(seconds, phase, retryStreak);
                                    }
                                });
                    } catch (Throwable ignored) {}
                    // tick 返回 0 = 沿用默认周期；运行中改设置时 intervalMs 是 volatile，
                    // 每轮都读最新值，改完设置下一帧立即生效
                    if (delay <= 0) delay = intervalMs;
                    try { Thread.sleep(delay); } catch (InterruptedException e) { break; }
                }
            }
        }, "capture-service-poll");
        pollThread.start();
        // 采集途中被系统回收后自动重建并恢复采集（选区从原生持久化里取回）。
        // 注意：MediaProjection 的授权 token 是进程内的，进程被杀后需要用户重新授权，
        // 所以这里能恢复的是「服务与通知」，恢复后若拿不到画面会走 initFromService 失败分支，
        // 由 notifyPermissionResult 如实告诉 JS「需要重新授权」，不会假装在采集。
        return START_STICKY;
    }

    /**
     * 采集期间保持屏幕常亮（不熄屏，也不主动点亮黑屏）。
     *
     * 为什么服务里还要一把唤醒锁：FLAG_KEEP_SCREEN_ON 只作用于本应用窗口，
     * 而实际使用中用户按下「开始」后会切回被采集的目标软件盯着看数据，
     * 那时本应用窗口不在前台，系统照常按休眠时间熄屏 → 采集中断、回来还得重新授权。
     * 这里持一把屏幕级唤醒锁，让整块屏幕在采集期间一直亮着。
     *
     * 生命周期：开始采集时获取，采集服务销毁（停止采集 / 退出应用）时在
     * {@link #onDestroy()} 释放，所以「软件关闭后恢复正常」由系统原样接管。
     * 用 SCREEN_BRIGHT_WAKE_LOCK 而非 PARTIAL：后者只保 CPU 不保屏，等于没效果。
     */
    @SuppressWarnings("deprecation")
    private void acquireScreenOn() {
        try {
            if (screenLock != null && screenLock.isHeld()) return;
            PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
            if (pm == null) return;
            if (screenLock == null) {
                screenLock = pm.newWakeLock(PowerManager.SCREEN_BRIGHT_WAKE_LOCK, WAKE_TAG);
                screenLock.setReferenceCounted(false);
            }
            screenLock.acquire();
        } catch (Throwable ignored) {
        }
    }

    private void releaseScreenOn() {
        try {
            if (screenLock != null && screenLock.isHeld()) screenLock.release();
        } catch (Throwable ignored) {
        }
        screenLock = null;
    }

    private void createChannel() {
        if (Build.VERSION.SDK_INT < 26) return;
        NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm == null) return;
        NotificationChannel ch = new NotificationChannel(CHANNEL_ID, "屏幕采集", NotificationManager.IMPORTANCE_LOW);
        ch.setDescription("后台屏幕采集运行中");
        nm.createNotificationChannel(ch);
        // 采集异常提醒渠道：默认重要性（响一声、横幅）——失效必须被用户看见，
        // 否则后台停采几小时才发现，中间数据全断。
        NotificationChannel alert = new NotificationChannel(ALERT_CHANNEL_ID, "采集异常提醒",
                NotificationManager.IMPORTANCE_DEFAULT);
        alert.setDescription("屏幕采集被系统停止或链路失效时提醒重新授权");
        nm.createNotificationChannel(alert);
    }

    /**
     * 采集失效 / 建通道失败时发一条系统通知（与前台常驻通知不同 ID、不同渠道）。
     * 点击直达 MainActivity；应用已在前台时不发（用户看得见界面 toast）。
     * Android 13+ 需要 POST_NOTIFICATIONS 运行时权限——manifest 已声明，未授予时
     * notify 静默失败，不影响主流程。
     */
    private void postCaptureAlert(String title, String text) {
        try {
            // 前台可见时界面会复位并 toast，再发通知反而是打扰
            if (ScreenCapturePlugin.isAppVisible()) return;
            NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm == null) return;
            if (Build.VERSION.SDK_INT >= 24 && !nm.areNotificationsEnabled()) return;

            Intent open = new Intent(this, MainActivity.class);
            open.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
            int pflags = PendingIntent.FLAG_UPDATE_CURRENT;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) pflags |= PendingIntent.FLAG_IMMUTABLE;
            PendingIntent pi = PendingIntent.getActivity(this, 9103, open, pflags);

            Notification.Builder b;
            if (Build.VERSION.SDK_INT >= 26) {
                b = new Notification.Builder(this, ALERT_CHANNEL_ID);
            } else {
                b = new Notification.Builder(this);
            }
            b.setSmallIcon(android.R.drawable.ic_dialog_alert)
                    .setContentTitle(title)
                    .setContentText(text)
                    .setStyle(new Notification.BigTextStyle().bigText(text))
                    .setContentIntent(pi)
                    .setAutoCancel(true);
            nm.notify(ALERT_NOTIF_ID, b.build());
        } catch (Throwable ignored) {
            // 通知失败绝不影响采集主流程
        }
    }

    private Notification buildNotification() {
        Notification.Builder b;
        if (Build.VERSION.SDK_INT >= 26) {
            b = new Notification.Builder(this, CHANNEL_ID);
        } else {
            b = new Notification.Builder(this);
        }
        b.setSmallIcon(android.R.drawable.ic_menu_view)
                .setContentTitle("预测系统")
                .setContentText("正在采集屏幕选区数据")
                .setOngoing(true);
        return b.build();
    }

    @Override
    public void onDestroy() {
        running = false; polling = false;
        if (pollThread != null) {
            try { pollThread.interrupt(); } catch (Throwable ignored) {}
            pollThread = null;
        }
        // 停止采集 / 退出应用时立刻放手，屏幕恢复系统正常的自动熄屏
        releaseScreenOn();
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) { return null; }
}
