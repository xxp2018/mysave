package com.example.datamonitor;

import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.graphics.PixelFormat;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.util.DisplayMetrics;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.MotionEvent;
import android.view.View;
import android.view.WindowManager;
import android.widget.LinearLayout;
import android.widget.TextView;

import java.util.Locale;

/**
 * 预测实时悬浮窗（显示在其他应用上层）。
 *
 * 用途：采集运行时用户切到目标软件，不用切回本应用也能看到「当前倾向方向 + 概率」。
 * 数据由 JS 侧每次算出预测后经 ScreenCapturePlugin.updateDesktopForecast 写入
 * DesktopState，再调用 refresh() 即时刷新界面。
 *
 * 交互：
 *  - 拖动：移动位置（松手后记住坐标，下次沿用）；
 *  - 轻点：回到预测系统；
 *  - 右上角 ×：关闭悬浮窗（同时把开关置为关闭）。
 *
 * 显隐规则：
 *  - 仅当 开关打开 && 有悬浮窗权限 && 本应用不在前台 时显示；
 *  - 回到本应用自动收起（避免和首页内容重复遮挡），切出去再出现。
 *
 * 线程约束：Capacitor 插件方法跑在后台线程，所有窗口操作统一 post 到主线程，
 * 且每步都包 try/catch，保证浮层无论如何不会把应用带崩（与 CountdownOverlay 一致）。
 */
public final class PredictOverlay {

    private static final int COLOR_BG = 0xF2161A22;
    private static final int COLOR_RED = 0xFFFF5A5F;
    private static final int COLOR_BLUE = 0xFF4F8CFF;
    private static final int COLOR_GOLD = 0xFFD4A017;
    /** 上期命中用红色、未中用绿色（与命中记录/国内红涨绿跌习惯一致） */
    private static final int COLOR_HIT = 0xFFFF3B30;
    private static final int COLOR_MISS = 0xFF2EE66B;

    private static final Handler MAIN = new Handler(Looper.getMainLooper());
    private static PredictOverlay instance;
    /** 本应用是否处于前台：默认 true，由 MainActivity onResume/onPause 维护 */
    private static volatile boolean appForeground = true;

    private final Context ctx;
    private final Handler handler = MAIN;

    private WindowManager wm;
    private LinearLayout root;
    private TextView titleView;
    private TextView mainView;
    private TextView subView;
    private TextView lastView;
    private GradientDrawable bg;
    private WindowManager.LayoutParams lp;
    private boolean attached;
    private boolean positioned;   // 首次挂载后按宽度/记忆坐标校正过位置

    private PredictOverlay(Context c) {
        Context app = c.getApplicationContext();
        this.ctx = app != null ? app : c;
    }

    /* ---------------- 静态入口（任意线程可调） ---------------- */

    /** 是否已获得「显示在其他应用上层」权限 */
    static boolean canShow(Context c) {
        return CountdownOverlay.canShow(c);
    }

    static boolean isShowing() {
        PredictOverlay o = instance;
        return o != null && o.attached;
    }

    /** 打开/关闭悬浮窗开关（不校验权限：无权限时由调用方决定是否引导） */
    static void setEnabled(Context c, boolean enabled) {
        DesktopState.setOverlayEnabled(c, enabled);
        refresh(c);
    }

    /** MainActivity 前后台切换时调用 */
    static void setAppForeground(Context c, boolean foreground) {
        appForeground = foreground;
        refresh(c);
    }

    /** 按当前开关/权限/前后台状态与最新预测数据刷新悬浮窗 */
    static void refresh(final Context c) {
        if (c == null) return;
        final Context app = c.getApplicationContext() != null ? c.getApplicationContext() : c;
        MAIN.post(new Runnable() {
            @Override public void run() {
                try {
                    boolean shouldShow = DesktopState.isOverlayEnabled(app) && canShow(app) && !appForeground;
                    if (shouldShow) {
                        if (instance == null) instance = new PredictOverlay(app);
                        instance.attachIfNeeded();
                        instance.applyFromPrefs();
                    } else if (instance != null) {
                        instance.detach();
                    }
                } catch (Throwable ignored) {}
            }
        });
    }

    /* ---------------- 视图生命周期（主线程） ---------------- */

    private int dp(float v) {
        return Math.round(v * ctx.getResources().getDisplayMetrics().density);
    }

    private void attachIfNeeded() {
        if (attached || root != null) return;
        try {
            wm = (WindowManager) ctx.getSystemService(Context.WINDOW_SERVICE);
            if (wm == null) return;

            final float d = ctx.getResources().getDisplayMetrics().density;

            root = new LinearLayout(ctx);
            root.setOrientation(LinearLayout.VERTICAL);
            bg = new GradientDrawable();
            bg.setColor(COLOR_BG);
            bg.setCornerRadius(d * 16f);
            bg.setStroke(Math.max(1, Math.round(d)), COLOR_GOLD);
            root.setBackground(bg);
            root.setPadding(dp(12), dp(7), dp(8), dp(8));
            root.setElevation(d * 6f);

            // 顶行：标题 + 关闭按钮
            LinearLayout head = new LinearLayout(ctx);
            head.setOrientation(LinearLayout.HORIZONTAL);
            head.setGravity(Gravity.CENTER_VERTICAL);

            titleView = new TextView(ctx);
            titleView.setTextColor(0xB3FFFFFF);
            titleView.setTextSize(TypedValue.COMPLEX_UNIT_SP, 10);
            titleView.setText("预测系统");
            titleView.setSingleLine(true);
            LinearLayout.LayoutParams tlp = new LinearLayout.LayoutParams(0,
                    LinearLayout.LayoutParams.WRAP_CONTENT, 1f);
            head.addView(titleView, tlp);

            TextView close = new TextView(ctx);
            close.setText("×");
            close.setTextColor(0x99FFFFFF);
            close.setTextSize(TypedValue.COMPLEX_UNIT_SP, 15);
            close.setPadding(dp(8), 0, dp(4), dp(2));
            close.setClickable(true);
            close.setOnClickListener(new View.OnClickListener() {
                @Override public void onClick(View v) {
                    try {
                        DesktopState.setOverlayEnabled(ctx, false);
                        detach();
                        // 关掉悬浮窗就意味着不再需要保活，同步结束前台服务
                        OverlayKeepAliveService.sync(ctx);
                        runJs("window.dispatchEvent(new Event('dm-desktop-overlay-closed'))");
                    } catch (Throwable ignored) {}
                }
            });
            head.addView(close);
            root.addView(head);

            mainView = new TextView(ctx);
            mainView.setTextColor(0xFFFFFFFF);
            mainView.setTextSize(TypedValue.COMPLEX_UNIT_SP, 19);
            mainView.setTypeface(Typeface.DEFAULT_BOLD);
            mainView.setSingleLine(true);
            mainView.setPadding(0, dp(1), dp(4), 0);
            root.addView(mainView);

            subView = new TextView(ctx);
            subView.setTextColor(0xCCFFFFFF);
            subView.setTextSize(TypedValue.COMPLEX_UNIT_SP, 11);
            subView.setSingleLine(true);
            subView.setPadding(0, 0, dp(4), 0);
            root.addView(subView);

            // 上一期命中结果：命中红色 / 未中绿色 / 和局金色；无记录时隐藏
            lastView = new TextView(ctx);
            lastView.setTextColor(0xCCFFFFFF);
            lastView.setTextSize(TypedValue.COMPLEX_UNIT_SP, 11);
            lastView.setTypeface(Typeface.DEFAULT_BOLD);
            lastView.setSingleLine(true);
            lastView.setPadding(0, dp(2), dp(4), 0);
            lastView.setVisibility(View.GONE);
            root.addView(lastView);

            int type = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
                    ? WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY
                    : WindowManager.LayoutParams.TYPE_PHONE;

            lp = new WindowManager.LayoutParams(
                    WindowManager.LayoutParams.WRAP_CONTENT,
                    WindowManager.LayoutParams.WRAP_CONTENT,
                    type,
                    WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE,
                    PixelFormat.TRANSLUCENT);
            lp.gravity = Gravity.TOP | Gravity.START;
            positioned = false;

            root.setOnTouchListener(new View.OnTouchListener() {
                private float downRawX, downRawY;
                private int startX, startY;
                private boolean moved;

                @Override public boolean onTouch(View v, MotionEvent e) {
                    try {
                        switch (e.getActionMasked()) {
                            case MotionEvent.ACTION_DOWN:
                                downRawX = e.getRawX();
                                downRawY = e.getRawY();
                                startX = lp.x;
                                startY = lp.y;
                                moved = false;
                                return true;
                            case MotionEvent.ACTION_MOVE: {
                                float dx = e.getRawX() - downRawX;
                                float dy = e.getRawY() - downRawY;
                                float slop = dp(6);
                                if (!moved && (Math.abs(dx) > slop || Math.abs(dy) > slop)) moved = true;
                                if (moved && root != null) {
                                    DisplayMetrics dm = ctx.getResources().getDisplayMetrics();
                                    int maxX = Math.max(0, dm.widthPixels - root.getWidth());
                                    int minY = statusBarHeight(ctx);
                                    int maxY = Math.max(minY, dm.heightPixels - root.getHeight());
                                    int nx = Math.max(0, Math.min(maxX, startX + Math.round(dx)));
                                    int ny = Math.max(minY, Math.min(maxY, startY + Math.round(dy)));
                                    lp.x = nx;
                                    lp.y = ny;
                                    try { wm.updateViewLayout(root, lp); } catch (Throwable ignored) {}
                                }
                                return true;
                            }
                            case MotionEvent.ACTION_UP:
                                if (moved) {
                                    DesktopState.savePos(ctx, lp.x, lp.y);
                                } else {
                                    openApp();
                                }
                                return true;
                            case MotionEvent.ACTION_CANCEL:
                                if (moved) DesktopState.savePos(ctx, lp.x, lp.y);
                                return true;
                        }
                    } catch (Throwable ignored) {}
                    return false;
                }
            });

            applyFromPrefs();
            try {
                wm.addView(root, lp);
            } catch (Throwable t) {
                // 权限刚被回收 / 窗口 token 已失效（如用户从系统设置关掉了悬浮窗权限）
                // 时 addView 会抛 BadTokenException。这里必须吞掉并清理干净，
                // 否则下一次 refresh 还会拿这半个 root 去 addView，直接崩掉应用。
                attached = false;
                root = null;
                titleView = null;
                mainView = null;
                subView = null;
                lastView = null;
                bg = null;
                return;
            }
            attached = true;

            // 首次布局后校正位置：有记忆坐标就用记忆（并夹在屏内），否则靠右上角默认位
            root.post(new Runnable() {
                @Override public void run() {
                    try {
                        if (!attached || root == null || positioned) return;
                        positioned = true;
                        DisplayMetrics dm = ctx.getResources().getDisplayMetrics();
                        int minY = statusBarHeight(ctx);
                        int maxX = Math.max(0, dm.widthPixels - root.getWidth());
                        int maxY = Math.max(minY, dm.heightPixels - root.getHeight());
                        int sx = DesktopState.getPosX(ctx);
                        int sy = DesktopState.getPosY(ctx);
                        if (sx < 0 || sy < 0) {
                            lp.x = maxX;
                            lp.y = Math.min(maxY, minY + dp(84));
                        } else {
                            lp.x = Math.max(0, Math.min(maxX, sx));
                            lp.y = Math.max(minY, Math.min(maxY, sy));
                        }
                        wm.updateViewLayout(root, lp);
                    } catch (Throwable ignored) {}
                }
            });
        } catch (Throwable t) {
            attached = false;
            root = null;
        }
    }

    private void applyFromPrefs() {
        if (root == null) return;
        try {
            SharedPreferences sp = DesktopState.prefs(ctx);
            String pick = sp.getString(DesktopState.K_PICK, "");
            String source = sp.getString(DesktopState.K_SOURCE, "算力预测");
            if (source == null || source.isEmpty()) source = "算力预测";
            if (pick == null || pick.isEmpty()) {
                titleView.setText("预测系统 · 等待数据");
                mainView.setText("尚未预测");
                mainView.setTextColor(0xFFFFFFFF);
                subView.setText("打开 App 开始采集");
                if (lastView != null) lastView.setVisibility(View.GONE);
                if (bg != null) bg.setStroke(Math.max(1, dp(1)), COLOR_GOLD);
                return;
            }
            boolean red = "red".equals(pick);
            String pickLabel = sp.getString(DesktopState.K_PICK_LABEL, red ? "红大" : "蓝大");
            String otherLabel = sp.getString(DesktopState.K_OTHER_LABEL, red ? "蓝大" : "红大");
            float pickProb = sp.getFloat(DesktopState.K_PICK_PROB, 0f);
            float otherProb = sp.getFloat(DesktopState.K_OTHER_PROB, 0f);
            int color = red ? COLOR_RED : COLOR_BLUE;
            titleView.setText("预测系统 · " + source);
            mainView.setText(pickLabel + " " + pct(pickProb));
            mainView.setTextColor(color);
            // 白色小字这一行 = 另一侧概率 + 最新一期比分（左蓝右红），并排在同一行
            applySubLine(otherLabel + " " + pct(otherProb),
                    sp.getInt(DesktopState.K_LAST_BLUE, -1),
                    sp.getInt(DesktopState.K_LAST_RED, -1));
            applyLastResult(sp.getString(DesktopState.K_LAST_RESULT, ""),
                    sp.getString(DesktopState.K_LAST_ACTUAL, ""));
            if (bg != null) bg.setStroke(Math.max(1, dp(1)), color);
        } catch (Throwable ignored) {}
    }

    /**
     * 白色小字那一行：左侧另一侧概率，右侧最新一期比分「6:9」。
     * 比分里左边数字是蓝、右边数字是红，各自上色（用 Spannable 分段，不必拆成两个控件）。
     * 没有比分时只显示概率，不留空档。
     */
    private void applySubLine(String probText, int blue, int red) {
        if (subView == null) return;
        String head = probText == null ? "" : probText;
        if (blue < 0 || red < 0) {
            subView.setText(head);
            return;
        }
        String b = String.valueOf(blue), r = String.valueOf(red);
        String tail = "  " + b + ":" + r;          // 两个空格做视觉分隔，不额外加分隔符
        String text = head + tail;
        android.text.SpannableString ss = new android.text.SpannableString(text);
        int bs = head.length() + 2, be = bs + b.length();
        int rs = be + 1, re = rs + r.length();
        // 左蓝右红，与用户约定一致；概率文字保持原来的半透明白
        ss.setSpan(new android.text.style.ForegroundColorSpan(COLOR_BLUE), bs, be,
                android.text.Spanned.SPAN_EXCLUSIVE_EXCLUSIVE);
        ss.setSpan(new android.text.style.ForegroundColorSpan(COLOR_RED), rs, re,
                android.text.Spanned.SPAN_EXCLUSIVE_EXCLUSIVE);
        ss.setSpan(new android.text.style.StyleSpan(Typeface.BOLD), bs, re,
                android.text.Spanned.SPAN_EXCLUSIVE_EXCLUSIVE);
        subView.setText(ss);
    }

    /** 上一期命中行：命中红色、未中绿色、和局同样用绿色；无结果显示时隐藏 */
    private void applyLastResult(String result, String actual) {
        if (lastView == null) return;
        String suffix = (actual != null && !actual.isEmpty() && !"tie".equals(result))
                ? " · 实际" + actual : "";
        if ("hit".equals(result)) {
            lastView.setText("上期命中" + suffix);
            lastView.setTextColor(COLOR_HIT);
            lastView.setVisibility(View.VISIBLE);
        } else if ("miss".equals(result)) {
            lastView.setText("上期未中" + suffix);
            lastView.setTextColor(COLOR_MISS);
            lastView.setVisibility(View.VISIBLE);
        } else if ("tie".equals(result)) {
            lastView.setText("上期和局");
            lastView.setTextColor(COLOR_MISS);
            lastView.setVisibility(View.VISIBLE);
        } else {
            lastView.setVisibility(View.GONE);
        }
    }

    private void detach() {
        if (!attached || root == null || wm == null) { attached = false; root = null; return; }
        attached = false;
        try { wm.removeViewImmediate(root); } catch (Throwable ignored) {
            try { wm.removeView(root); } catch (Throwable ignored2) {}
        }
        root = null;
        titleView = null;
        mainView = null;
        subView = null;
        lastView = null;
        bg = null;
    }

    private void openApp() {
        try {
            Intent i = new Intent(ctx, MainActivity.class);
            i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
            ctx.startActivity(i);
        } catch (Throwable ignored) {}
    }

    /** 通知 Web 层状态变化（例如用户在悬浮窗点了 × 关闭） */
    private void runJs(final String code) {
        try {
            MainActivity act = MainActivity.current();
            if (act == null) return;
            // getBridge() 在 Activity 销毁过程中可能已置空，直接 eval 会 NPE 崩在浮层的点击线程上
            final com.getcapacitor.Bridge bridge = act.getBridge();
            if (bridge == null) return;
            act.runOnUiThread(new Runnable() {
                @Override public void run() {
                    try { bridge.eval(code, null); } catch (Throwable ignored) {}
                }
            });
        } catch (Throwable ignored) {}
    }

    private static String pct(float v) {
        return String.format(Locale.US, "%.1f%%", Math.max(0f, Math.min(100f, v)));
    }

    private static int statusBarHeight(Context c) {
        try {
            int id = c.getResources().getIdentifier("status_bar_height", "dimen", "android");
            if (id > 0) return c.getResources().getDimensionPixelSize(id);
        } catch (Throwable ignored) {}
        return Math.round(24 * c.getResources().getDisplayMetrics().density);
    }
}
