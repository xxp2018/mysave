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
            if (Build.VERSION.SDK_INT >= 34) {
                startForeground(NOTIF_ID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION);
            } else {
                startForeground(NOTIF_ID, n);
            }
        } catch (Throwable t) {
            // 某些定制 ROM 拒绝 mediaProjection 类型，退回普通前台服务
            try { startForeground(NOTIF_ID, n); } catch (Throwable ignored) {}
        }

        // 前台服务已处于前台，此时创建 VirtualDisplay 满足 Android 14+ 要求，
        // 并把授权结果（含真实错误原因）回传给 JS。
        boolean displayOk = ScreenCaptureManager.get().ensureDisplay();
        ScreenCapturePlugin.notifyPermissionResult(displayOk, ScreenCaptureManager.get().getLastError());

        String regionStr = intent != null ? intent.getStringExtra(EXTRA_REGION) : null;
        final String[] parts = regionStr != null ? regionStr.split(",") : new String[0];
        if (parts.length < 4) {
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
        final double[] region = new double[4];
        for (int i = 0; i < 4; i++) {
            try { region[i] = Double.parseDouble(parts[i]); } catch (Throwable t) { region[i] = 0; }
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
                        ScreenCaptureManager.get().tick(region, algo, endpoint,
                                new ScreenCaptureManager.Callback() {
                                    @Override
                                    public void onEvent(String type, String text, String detail) {
                                        ScreenCapturePlugin.emitEvent(type, text, detail);
                                    }
                                    @Override
                                    public void onData(int red, int blue, long timeMs) {
                                        ScreenCapturePlugin.emitData(red, blue, timeMs);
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
