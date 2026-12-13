package com.example.datamonitor;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.IBinder;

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

    private static final int NOTIF_ID = 9101;
    private static final String CHANNEL_ID = "screen_capture";

    private volatile boolean running = false;
    private Thread pollThread;

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        createChannel();
        Notification n = buildNotification();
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

        String regionStr = intent != null ? intent.getStringExtra(EXTRA_REGION) : null;
        // 双选区："x,y,w,h;x,y,w,h"（分号前蓝、分号后红）
        final String[] segs = regionStr != null ? regionStr.split(";") : new String[0];
        if (segs.length < 2) {
            // 无 region：授权后启动的「保活模式」，仅持有前台通知维持 MediaProjection，
            // 不启动轮询。点「开始」时会带 region 再启动本服务进入采集模式。
            return START_STICKY;
        }
        if (!displayOk) {
            ScreenCapturePlugin.emitEvent("fail", "建立屏幕采集通道失败", ScreenCaptureManager.get().getLastError());
            return START_NOT_STICKY;
        }
        // 采集模式：若已有轮询线程先停掉，避免重复启动导致多线程抓帧
        running = false;
        if (pollThread != null) {
            try { pollThread.interrupt(); } catch (Throwable ignored) {}
            pollThread = null;
        }
        final double[][] regions = new double[2][4];
        for (int s2 = 0; s2 < 2; s2++) {
            String[] parts = segs[s2].split(",");
            if (parts.length < 4) {
                ScreenCapturePlugin.emitEvent("fail", "选区参数不完整", "需要蓝、红两个选区各 4 个数字");
                return START_NOT_STICKY;
            }
            for (int i = 0; i < 4; i++) {
                try { regions[s2][i] = Double.parseDouble(parts[i]); }
                catch (Throwable t) { regions[s2][i] = 0; }
            }
        }
        final String algo = intent.getStringExtra(EXTRA_ALGO);
        final String endpoint = intent.getStringExtra(EXTRA_ENDPOINT);
        final long interval = Math.max(1000L, intent.getLongExtra(EXTRA_INTERVAL, 10000L));

        running = true;
        pollThread = new Thread(new Runnable() {
            @Override
            public void run() {
                while (running) {
                    try {
                        ScreenCaptureManager.get().tick(regions, algo, endpoint,
                                new ScreenCaptureManager.Callback() {
                                    @Override
                                    public void onEvent(String type, String text, String detail) {
                                        ScreenCapturePlugin.emitEvent(type, text, detail);
                                    }
                                    @Override
                                    public void onData(int red, int blue, long timeMs) {
                                        ScreenCapturePlugin.emitData(red, blue, timeMs);
                                    }
                                    @Override
                                    public void onPreview(String dataUrl, String caption) {
                                        ScreenCapturePlugin.emitPreview(dataUrl, caption);
                                    }
                                    @Override
                                    public void onPreviewPair(String blueUrl, String redUrl,
                                                              String blueCaption, String redCaption) {
                                        ScreenCapturePlugin.emitPreviewPair(blueUrl, redUrl, blueCaption, redCaption);
                                    }
                                });
                    } catch (Throwable ignored) {}
                    try { Thread.sleep(interval); } catch (InterruptedException e) { break; }
                }
            }
        }, "capture-service-poll");
        pollThread.start();
        return START_NOT_STICKY;
    }

    private void createChannel() {
        if (Build.VERSION.SDK_INT < 26) return;
        NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm == null) return;
        NotificationChannel ch = new NotificationChannel(CHANNEL_ID, "屏幕采集", NotificationManager.IMPORTANCE_LOW);
        ch.setDescription("后台屏幕采集运行中");
        nm.createNotificationChannel(ch);
    }

    private Notification buildNotification() {
        Notification.Builder b;
        if (Build.VERSION.SDK_INT >= 26) {
            b = new Notification.Builder(this, CHANNEL_ID);
        } else {
            b = new Notification.Builder(this);
        }
        b.setSmallIcon(android.R.drawable.ic_menu_view)
                .setContentTitle("数据监测台")
                .setContentText("正在采集屏幕选区数据")
                .setOngoing(true);
        return b.build();
    }

    @Override
    public void onDestroy() {
        running = false;
        if (pollThread != null) {
            try { pollThread.interrupt(); } catch (Throwable ignored) {}
            pollThread = null;
        }
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) { return null; }
}
