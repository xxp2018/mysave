package com.example.datamonitor;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.os.Build;
import android.os.IBinder;

/**
 * 悬浮窗保活服务。
 *
 * 为什么需要它：实时悬浮窗本身只是一个 WindowManager 浮层，不构成任何前台组件。
 * 只开悬浮窗、不采集的时候，进程就是个普通后台进程，用户切到别的 App 玩一会儿，
 * 系统内存一紧就把它回收掉 —— 表现就是「悬浮窗突然没了 / 切回来发现重开」。
 *
 * 这里挂一个 IMPORTANCE_MIN 的常驻通知（通知栏里是收起的，不打扰），
 * 让进程获得前台服务优先级，不会被当成普通后台页最先清掉。
 * 它不是隐藏后台运行：通知一直可见、点一下能回到本应用、
 * 用户关掉悬浮窗或点通知里的「停止」就立即结束。
 *
 * 启动时机严格限定在「用户在前台点开启悬浮窗」这一瞬间（见 ScreenCapturePlugin.setOverlayEnabled），
 * 不在后台偷偷拉起，符合 Android 12+ 对后台启动前台服务的限制。
 */
public class OverlayKeepAliveService extends Service {

    // 注意：CaptureService 的采集异常提醒也用 9102，两个服务同进程会互相顶掉通知，这里单独用 9104
    private static final int NOTIF_ID = 9104;
    private static final String CHANNEL_ID = "overlay_keepalive";

    /** 是否需要这个服务：悬浮窗开着且采集服务没在跑时才有意义 */
    static void sync(Context c) {
        if (c == null) return;
        Context app = c.getApplicationContext() != null ? c.getApplicationContext() : c;
        boolean need = DesktopState.isOverlayEnabled(app) && CountdownOverlay.canShow(app);
        Intent svc = new Intent(app, OverlayKeepAliveService.class);
        try {
            if (need) {
                if (Build.VERSION.SDK_INT >= 26) app.startForegroundService(svc);
                else app.startService(svc);
            } else {
                app.stopService(svc);
            }
        } catch (Throwable ignored) {
            // Android 12+ 若判定为后台启动会被拒，忽略即可：
            // 只是保活效果没了，悬浮窗功能本身不受影响。
        }
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        try {
            createChannel();
            startForeground(NOTIF_ID, buildNotification());
        } catch (Throwable ignored) {}
        // 悬浮窗窗口用 Application Context 创建（不持有任何 Activity），
        // 由本前台服务托管：服务在，窗口/进程优先级就在；Activity 被系统回收重建
        // 也不会影响悬浮窗，服务重启后这里再按最新状态挂一次窗口。
        try { PredictOverlay.refresh(getApplicationContext()); } catch (Throwable ignored) {}
        // 被系统回收后自动重来：这个服务没有任何一次性资源（不像 MediaProjection
        // 需要用户重新授权），重启是安全且高效的。
        return START_STICKY;
    }

    private void createChannel() {
        if (Build.VERSION.SDK_INT < 26) return;
        NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm == null) return;
        NotificationChannel ch = new NotificationChannel(CHANNEL_ID, "悬浮窗",
                NotificationManager.IMPORTANCE_MIN);   // 最低：不响铃、不弹、通知栏里收起
        ch.setDescription("实时悬浮窗正在运行");
        ch.setShowBadge(false);
        nm.createNotificationChannel(ch);
    }

    private Notification buildNotification() {
        Notification.Builder b;
        if (Build.VERSION.SDK_INT >= 26) {
            b = new Notification.Builder(this, CHANNEL_ID);
        } else {
            b = new Notification.Builder(this);
        }
        Intent open = new Intent(this, MainActivity.class);
        open.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        int pflags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) pflags |= PendingIntent.FLAG_IMMUTABLE;
        PendingIntent pi = PendingIntent.getActivity(this, 0, open, pflags);

        b.setSmallIcon(android.R.drawable.ic_menu_view)
                .setContentTitle("预测系统")
                .setContentText("实时悬浮窗运行中 · 点此回到应用")
                .setContentIntent(pi)
                .setOngoing(true)
                .setPriority(Notification.PRIORITY_MIN);
        return b.build();
    }

    @Override
    public void onDestroy() {
        try {
            if (Build.VERSION.SDK_INT >= 24) stopForeground(STOP_FOREGROUND_REMOVE);
            else stopForeground(true);
        } catch (Throwable ignored) {}
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) { return null; }
}
