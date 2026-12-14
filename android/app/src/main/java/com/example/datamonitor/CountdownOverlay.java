package com.example.datamonitor;

import android.content.Context;
import android.graphics.PixelFormat;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.provider.Settings;
import android.view.Gravity;
import android.view.WindowManager;
import android.widget.LinearLayout;
import android.widget.TextView;

/**
 * 选区倒计时浮层。
 *
 * 为什么需要它：点「选区」后要留 6 秒让用户切到目标软件并显示数字，到点才抓帧。
 * 但这 6 秒里本 App 在后台，用户看不到任何进度，容易担心「到底抓了没有」，
 * 也容易在中途切回本软件导致抓错画面。
 *
 * 实现：用 SYSTEM_ALERT_WINDOW（显示在其他应用上层）在屏幕顶部画一个圆角胶囊，
 * 从 6 倒数到 1，到点自动消失。窗口带 FLAG_NOT_FOCUSABLE | FLAG_NOT_TOUCHABLE，
 * 既不抢焦点也不拦截触摸——用户仍可正常操作目标软件，数字也不会被挡住。
 *
 * 线程约束（重要）：Capacitor 的插件方法跑在后台 "CapacitorPlugins" 线程上，
 * 不是主线程。WindowManager.addView / TextView.setText / removeView 必须在
 * 创建该窗口的同一个（主）线程执行，否则主线程刷新数字时会抛
 * CalledFromWrongThreadException 直接闪退。所以本类所有窗口操作统一 post 到主线程，
 * 且每个步骤都包了 try/catch，保证浮层无论如何都不会把应用带崩。
 *
 * 该权限必须由用户在系统设置里手动授予（无法用运行时弹窗申请），
 * 未授予时 show() 返回 null，调用方降级为「不显示浮层」。
 */
public final class CountdownOverlay {

    private final Context ctx;
    private final Handler handler = new Handler(Looper.getMainLooper());

    private final int totalSeconds;
    private final String tip;

    private WindowManager wm;
    private LinearLayout root;
    private TextView numView;
    private WindowManager.LayoutParams lp;

    private int left;
    private boolean attached;
    private volatile boolean dismissed;
    private Runnable onFinish;

    /** 是否已获得「显示在其他应用上层」权限（Android 6.0 以下安装即视为有） */
    public static boolean canShow(Context c) {
        if (c == null) return false;
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M) return true;
        try {
            return Settings.canDrawOverlays(c);
        } catch (Throwable t) {
            return false;
        }
    }

    /**
     * 显示倒计时浮层。seconds 为总秒数（内部显示 seconds → 1）。
     * 返回 null 表示没有浮层权限或创建失败，调用方按「无浮层」继续流程即可。
     */
    public static CountdownOverlay show(Context ctx, int seconds, String tip, Runnable onFinish) {
        if (ctx == null || seconds <= 0 || !canShow(ctx)) return null;
        try {
            CountdownOverlay o = new CountdownOverlay(ctx, seconds, tip);
            o.onFinish = onFinish;
            o.runOnMain(new Runnable() {
                @Override public void run() { o.attachAndStart(); }
            });
            return o;
        } catch (Throwable t) {
            return null;
        }
    }

    private CountdownOverlay(Context c, int seconds, String tip) {
        Context app = c.getApplicationContext();
        this.ctx = app != null ? app : c;
        this.left = seconds;
        this.totalSeconds = seconds;
        this.tip = tip;
    }

    private void runOnMain(Runnable r) {
        try {
            if (Looper.myLooper() == Looper.getMainLooper()) {
                r.run();
            } else {
                handler.post(r);
            }
        } catch (Throwable ignored) {}
    }

    /** 在主线程创建视图、挂窗口并开始倒数（只执行一次） */
    private void attachAndStart() {
        if (dismissed || attached) return;
        try {
            wm = (WindowManager) ctx.getSystemService(Context.WINDOW_SERVICE);
            if (wm == null) return;

            final float d = ctx.getResources().getDisplayMetrics().density;

            root = new LinearLayout(ctx);
            root.setOrientation(LinearLayout.HORIZONTAL);
            root.setGravity(Gravity.CENTER_VERTICAL);
            GradientDrawable bg = new GradientDrawable();
            bg.setColor(0xF0161214);                                   // 近黑底，任何页面都看得清
            bg.setCornerRadius(d * 26f);
            bg.setStroke(Math.max(1, Math.round(d * 1f)), 0xFFD4A017);  // 金边，和应用主色一致
            root.setBackground(bg);
            root.setPadding(Math.round(d * 14), Math.round(d * 7), Math.round(d * 18), Math.round(d * 7));

            numView = new TextView(ctx);
            numView.setTextColor(0xFFFFFFFF);
            numView.setTextSize(26);
            numView.setTypeface(Typeface.DEFAULT_BOLD);
            numView.setText(String.valueOf(totalSeconds));
            numView.setMinWidth(Math.round(d * 28));
            numView.setGravity(Gravity.CENTER);
            root.addView(numView);

            TextView tipView = new TextView(ctx);
            tipView.setTextColor(0xE6FFFFFF);
            tipView.setTextSize(12);
            tipView.setText(tip == null || tip.isEmpty() ? "秒后自动抓屏" : tip);
            root.addView(tipView);

            int type = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
                    ? WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY
                    : WindowManager.LayoutParams.TYPE_PHONE;

            lp = new WindowManager.LayoutParams(
                    WindowManager.LayoutParams.WRAP_CONTENT,
                    WindowManager.LayoutParams.WRAP_CONTENT,
                    type,
                    WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE
                            | WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE,
                    PixelFormat.TRANSLUCENT);
            lp.gravity = Gravity.TOP | Gravity.CENTER_HORIZONTAL;
            // 避开状态栏/刘海，落在安全区内
            lp.y = statusBarHeight(ctx) + Math.round(d * 10f);

            wm.addView(root, lp);
            attached = true;
            scheduleTick();
        } catch (Throwable t) {
            attached = false;
        }
    }

    private static int statusBarHeight(Context c) {
        try {
            int id = c.getResources().getIdentifier("status_bar_height", "dimen", "android");
            if (id > 0) return c.getResources().getDimensionPixelSize(id);
        } catch (Throwable ignored) {}
        return Math.round(24 * c.getResources().getDisplayMetrics().density);
    }

    private void scheduleTick() {
        handler.postDelayed(new Runnable() {
            @Override public void run() {
                if (dismissed) return;
                if (left > 1) {
                    left--;
                    try {
                        if (numView != null) numView.setText(String.valueOf(left));
                    } catch (Throwable ignored) {}
                    try { handler.postDelayed(this, 1000); } catch (Throwable ignored) {}
                } else {
                    doDismiss();
                    if (onFinish != null) {
                        try { onFinish.run(); } catch (Throwable ignored) {}
                    }
                }
            }
        }, 1000);
    }

    /** 立即移除浮层。可在任意线程调用，内部切主线程执行。 */
    public void dismiss() {
        dismissed = true;
        if (Looper.myLooper() == Looper.getMainLooper()) {
            doDismiss();
        } else {
            try {
                handler.post(new Runnable() {
                    @Override public void run() { doDismiss(); }
                });
            } catch (Throwable ignored) {}
        }
    }

    /** 只能在主线程执行 */
    private void doDismiss() {
        try { handler.removeCallbacksAndMessages(null); } catch (Throwable ignored) {}
        if (!attached || root == null || wm == null) { attached = false; return; }
        attached = false;
        try { wm.removeViewImmediate(root); } catch (Throwable ignored) {
            try { wm.removeView(root); } catch (Throwable ignored2) {}
        }
        root = null;
        numView = null;
    }
}
