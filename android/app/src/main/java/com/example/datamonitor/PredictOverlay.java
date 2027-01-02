package com.example.datamonitor;

import android.animation.ValueAnimator;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.LinearGradient;
import android.graphics.Paint;
import android.graphics.Path;
import android.graphics.PixelFormat;
import android.graphics.RectF;
import android.graphics.Shader;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.provider.Settings;
import android.text.TextUtils;
import android.util.DisplayMetrics;
import android.util.Log;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.MotionEvent;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowManager;
import android.view.animation.AccelerateDecelerateInterpolator;
import android.widget.LinearLayout;
import android.widget.RelativeLayout;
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

    private static final String TAG = "PredictOverlay";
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
    private ViewGroup root;
    /** 右侧缩小版实时趋势图（16 列 × 6 行，宽度固定见 TREND_W_DP） */
    private TrendView trendView;
    /** 终极6 概率过半时的四边红光（ViewOverlay 叠加，不参与布局，窗口大小与内容排布不受影响） */
    private GlowView glowView;
    private ValueAnimator glowAnim;
    private boolean glowHot = false;
    /** 趋势图宽度（dp）：v2.09 160→200，v2.10 200→240，v2.11 240→270（窗口加长一格；窄屏由 fitTrendWidth 收窄保证 16 列完整） */
    private static final int TREND_W_DP = 270;
    /** 下方内容行（左侧记录列 + 右侧趋势图）：满 6 行底部对齐，高度自适应内容（v2.17 保持 v2.15 高度） */
    private LinearLayout contentRow;
    /** 悬浮窗内部视图 id（RelativeLayout 规则需要锚点） */
    private static final int ID_TITLE = 0x7f0d0001;
    private static final int ID_CLOSE = 0x7f0d0002;
    private static final int ID_MAIN = 0x7f0d0003;
    private TextView titleView;
    private TextView mainView;
    private TextView lastView;
    /** v2.19：文本/描边缓存——定时刷新时内容未变就跳过 setText/setStroke，避免 WRAP_CONTENT 窗口每秒整块重排闪动 */
    private String cachedTitle = "";
    private String cachedMain = "";
    private String cachedHits = "";
    private int cachedStrokeColor = 0;
    private int maxHitsWidth = 0;
    private GradientDrawable bg;
    private WindowManager.LayoutParams lp;
    private boolean attached;
    private boolean positioned;   // 首次挂载后按宽度/记忆坐标校正过位置

    private PredictOverlay(Context c) {
        // 一律使用 Application Context 创建 WindowManager 视图：悬浮窗的宿主是
        // 前台服务/进程，而不是 Activity —— Activity 被系统回收重建时窗口仍然存活，
        // 也避免窗口/静态实例反过来持有 Activity 造成泄漏。
        Context app = c.getApplicationContext();
        this.ctx = app != null ? app : c;
    }

    /** 定时把最新 prefs 重新写进悬浮窗：兜底防止某次刷新丢失导致内容停在旧值 */
    private final Runnable reapply = new Runnable() {
        @Override public void run() {
            if (!attached) return;
            try { applyFromPrefs(); } catch (Throwable ignored) {}
            try { pokeJsIfStale(); } catch (Throwable ignored) {}
            handler.postDelayed(this, 1000);
        }
    };

    /** 上次戳 Web 层重推的时间（避免每轮巡检都 eval） */
    private long lastPokeAt = 0;

    /**
     * 悬浮窗看门狗（v1.86）：每秒巡检一次 prefs 里的「预测推送时间」。
     * 采集中但超过 15 秒没有新推送 → 说明 Web 侧这一轮没把数据推下来
     * （某个视图渲染抛错、后台定时器被节流、桥调用丢了等），
     * 主动 eval 一个事件让 Web 立刻重推一次最新倾向，形成闭环自愈。
     * 最多 10 秒戳一次，避免刷屏。
     */
    private void pokeJsIfStale() {
        if (!ScreenCapturePlugin.isCapturing()) return;
        long now = System.currentTimeMillis();
        long last = DesktopState.getForecastTime(ctx);
        if (last > 0 && now - last < 15000) return;      // 推送正常，不用管
        if (now - lastPokeAt < 10000) return;
        lastPokeAt = now;
        MainActivity act = MainActivity.current();
        if (act == null) return;                          // Activity 已回收：没有 Web 层可戳
        try {
            com.getcapacitor.Bridge bridge = act.getBridge();
            if (bridge != null) {
                bridge.eval("window.dispatchEvent(new Event('dm-overlay-resync'))", null);
            }
        } catch (Throwable ignored) {}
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
                    DesktopState.clearOverlayError(app, DesktopState.K_ERR_REFRESH);
                } catch (Throwable t) {
                    try { DesktopState.noteOverlayError(app, DesktopState.K_ERR_REFRESH, String.valueOf(t)); } catch (Throwable ignored) {}
                }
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

            // 用 RelativeLayout 而不是嵌套 LinearLayout：悬浮窗是 WRAP_CONTENT 窗口，
            // 「关闭叉贴窗口右上角」需要对齐父容器右边界，RelativeLayout 的 ALIGN_PARENT_RIGHT
            // 在宽高都由内容决定的窗口里才拿得到准确位置（LinearLayout 的 weight/ MATCH_PARENT
            // 在 AT_MOST 下会退化成按子视图自身宽度，叉会跑到文字列右边而不是窗口角上）。
            root = new RelativeLayout(ctx);
            bg = new GradientDrawable();
            bg.setColor(COLOR_BG);
            bg.setCornerRadius(d * 16f);
            bg.setStroke(Math.max(1, Math.round(d)), COLOR_GOLD);
            root.setBackground(bg);
            root.setPadding(dp(10), dp(6), dp(6), dp(8));
            root.setElevation(d * 6f);

            // v2.24：终极6 概率过半时窗口四边发红光（与 App 内 u6EdgeGlow 同色、同 0.7s 脉动）。
            // 挂在 ViewOverlay 上、完全不参与布局：窗口尺寸、内容排布、拖动定位都不受影响。
            glowView = new GlowView(ctx, dp(20), d * 16f);
            glowView.setAlpha(0f);
            root.getOverlay().add(glowView);
            root.addOnLayoutChangeListener(new View.OnLayoutChangeListener() {
                @Override public void onLayoutChange(View v, int l, int t, int r, int b,
                                                     int ol, int ot, int or2, int ob) {
                    if (glowView != null) glowView.fit(v);
                }
            });

            // 关闭叉：贴窗口最右上角
            TextView close = new TextView(ctx);
            close.setId(ID_CLOSE);
            close.setText("×");
            close.setTextColor(0xCCFFFFFF);
            close.setTextSize(TypedValue.COMPLEX_UNIT_SP, 17);
            close.setPadding(dp(12), dp(1), dp(4), dp(3));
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
            RelativeLayout.LayoutParams clp = new RelativeLayout.LayoutParams(
                    RelativeLayout.LayoutParams.WRAP_CONTENT,
                    RelativeLayout.LayoutParams.WRAP_CONTENT);
            clp.addRule(RelativeLayout.ALIGN_PARENT_TOP);
            clp.addRule(RelativeLayout.ALIGN_PARENT_RIGHT);
            root.addView(close, clp);

            // 顶行：左侧标题、右侧概率（水平居中对齐趋势图中轴）、最右关闭叉
            // v2.17：保留 v2.15 的紧凑高度与内容行结构，仅按趋势图位置动态居中概率
            titleView = new TextView(ctx);
            titleView.setId(ID_TITLE);
            titleView.setTextColor(0xB3FFFFFF);
            titleView.setTextSize(TypedValue.COMPLEX_UNIT_SP, 10);
            titleView.setText("算力预测");
            titleView.setSingleLine(true);
            titleView.setEllipsize(TextUtils.TruncateAt.END);
            titleView.setGravity(Gravity.CENTER_VERTICAL);
            RelativeLayout.LayoutParams tlp = new RelativeLayout.LayoutParams(
                    RelativeLayout.LayoutParams.WRAP_CONTENT,
                    RelativeLayout.LayoutParams.WRAP_CONTENT);
            tlp.addRule(RelativeLayout.ALIGN_PARENT_LEFT);
            // v2.17：不设 LEFT_OF ID_MAIN——概率左边距是动态计算的，相对规则会把标题宽度算成 0
            tlp.addRule(RelativeLayout.ALIGN_TOP, ID_CLOSE);
            tlp.addRule(RelativeLayout.ALIGN_BOTTOM, ID_CLOSE);
            root.addView(titleView, tlp);

            mainView = new TextView(ctx);
            mainView.setId(ID_MAIN);
            mainView.setTextColor(0xFFFFFFFF);
            mainView.setTextSize(TypedValue.COMPLEX_UNIT_SP, 17);
            mainView.setTypeface(Typeface.DEFAULT_BOLD);
            mainView.setSingleLine(true);
            mainView.setEllipsize(TextUtils.TruncateAt.END);
            mainView.setGravity(Gravity.CENTER_HORIZONTAL);
            mainView.setPadding(0, dp(1), dp(2), 0);
            RelativeLayout.LayoutParams mlp = new RelativeLayout.LayoutParams(
                    RelativeLayout.LayoutParams.WRAP_CONTENT,
                    RelativeLayout.LayoutParams.WRAP_CONTENT);
            mlp.addRule(RelativeLayout.ALIGN_PARENT_LEFT);
            mlp.addRule(RelativeLayout.ALIGN_TOP, ID_CLOSE);
            mlp.addRule(RelativeLayout.ALIGN_BOTTOM, ID_CLOSE);
            root.addView(mainView, mlp);

            // 前六期命中记录：每行「期号 · 比分 · 是否命中」，命中红色 / 未中绿色；无记录时隐藏
            lastView = new TextView(ctx);
            lastView.setTextColor(0xCCFFFFFF);
            lastView.setTextSize(TypedValue.COMPLEX_UNIT_SP, 11);
            lastView.setTypeface(Typeface.DEFAULT_BOLD);
            lastView.setSingleLine(false);
            lastView.setMaxLines(6);
            lastView.setPadding(0, dp(2), dp(1), 0);
            lastView.setVisibility(View.GONE);

            // 左侧内容列：前六期命中记录
            LinearLayout col = new LinearLayout(ctx);
            col.setOrientation(LinearLayout.VERTICAL);
            col.addView(lastView);

            // 右侧缩小版实时趋势图（16 列 × 6 行）：默认宽 270dp，高度由 6 行网格自身决定；
            // 与左侧命中记录之间的水平间距收紧到 1dp，视觉上紧贴记录列
            trendView = new TrendView(ctx);
            final LinearLayout.LayoutParams trlp = new LinearLayout.LayoutParams(dp(TREND_W_DP),
                    LinearLayout.LayoutParams.WRAP_CONTENT);
            trlp.leftMargin = dp(1);

            contentRow = new LinearLayout(ctx);
            contentRow.setOrientation(LinearLayout.HORIZONTAL);
            // v2.14 起顶部对齐 + 窗口高度自适应内容，不再垂直居中（消除上下空白）
            contentRow.setGravity(Gravity.TOP);
            contentRow.addView(col, new LinearLayout.LayoutParams(
                    LinearLayout.LayoutParams.WRAP_CONTENT,
                    LinearLayout.LayoutParams.WRAP_CONTENT));
            contentRow.addView(trendView, trlp);
            LinearLayout row = contentRow;
            // 顶行（标题 + 概率 + 叉）在上，下面一行才是「命中记录 + 趋势图」
            RelativeLayout.LayoutParams rlp = new RelativeLayout.LayoutParams(
                    RelativeLayout.LayoutParams.WRAP_CONTENT,
                    RelativeLayout.LayoutParams.WRAP_CONTENT);
            rlp.addRule(RelativeLayout.ALIGN_PARENT_LEFT);
            rlp.addRule(RelativeLayout.BELOW, ID_TITLE);
            root.addView(row, rlp);
            // 高度说明：趋势图网格固定 16 列 × 6 行，自身高度随宽度定死（270dp 宽约 106dp）；
            // 高度说明：趋势图网格固定 16 列 × 6 行，自身高度随宽度定死（270dp 宽约 106dp）；
            // 命中记录满 6 行时内容列高与网格高基本一致，此时行改成底部对齐（见 applyRecentHits），
            // 趋势图最后一行与命中记录最后一条对齐；记录不足 6 行时维持顶部对齐。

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
            // v2.19：重建视图时清空内容/描边/列宽缓存，避免新视图沿用旧缓存导致不刷新
            cachedTitle = "";
            cachedMain = "";
            cachedHits = "";
            cachedStrokeColor = 0;
            maxHitsWidth = 0;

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
                                    // v2.18：拖动结束走封顶模式（allowExpand=false），不再按屏宽预算放宽
                                    // 再被自检收窄——那一轮「放宽→收窄」就是松手时肉眼看到的抖动。
                                    scheduleFitTrendWidth();
                                } else {
                                    openApp();
                                }
                                return true;
                            case MotionEvent.ACTION_CANCEL:
                                if (moved) {
                                    DesktopState.savePos(ctx, lp.x, lp.y);
                                    scheduleFitTrendWidth();
                                }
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
                trendView = null;
                stopU6Glow();
                glowView = null;
                contentRow = null;
                titleView = null;
                mainView = null;
                lastView = null;
                bg = null;
                wm = null;
                lp = null;
                return;
            }
            attached = true;
            handler.removeCallbacks(reapply);
            handler.postDelayed(reapply, 1000);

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
                        // v2.18：位置落定后按封顶模式拟合（allowExpand=false），
                        // 避免启动时也「放宽→收窄」闪一下；拖动结束时同样不再放宽
                        Log.d(TAG, "pos: sx=" + sx + " sy=" + sy + " maxX=" + maxX
                                + " -> x=" + lp.x + " y=" + lp.y + " rootW=" + root.getWidth());
                        fitTrendWidth(false);
                    } catch (Throwable ignored) {}
                }
            });
        } catch (Throwable t) {
            attached = false;
            root = null;
            stopU6Glow();
            glowView = null;
            wm = null;
            lp = null;
        }
    }

    private void applyFromPrefs() {
        if (root == null) return;
        try {
            applyFromPrefsInner();
            DesktopState.noteOverlayApply(ctx);
            DesktopState.clearOverlayError(ctx, DesktopState.K_ERR_APPLY);
        } catch (Throwable t) {
            // 以前这里静默吞异常：一旦某次取到 null 视图 / 坏数据，悬浮窗就再也不刷新且毫无痕迹。
            // v1.88 起把异常记进 prefs，采集健康面板能直接看到。
            try { DesktopState.noteOverlayError(ctx, DesktopState.K_ERR_APPLY, String.valueOf(t)); } catch (Throwable ignored) {}
        }
    }

    private void applyFromPrefsInner() {
        SharedPreferences sp = DesktopState.prefs(ctx);
        String pick = sp.getString(DesktopState.K_PICK, "");
        String source = sp.getString(DesktopState.K_SOURCE, "算力预测");
        if (source == null || source.isEmpty()) source = "算力预测";
        String issue = sp.getString(DesktopState.K_LAST_ISSUE, "");
        if (issue == null) issue = "";
        if (pick == null || pick.isEmpty()) {
            setTextIfChanged(titleView, source + " · 等待数据", true);
            setTextIfChanged(mainView, "尚未预测", false);
            mainView.setTextColor(0xFFFFFFFF);
            if (lastView != null) lastView.setVisibility(View.GONE);
            cachedHits = "";
            if (contentRow != null) contentRow.setGravity(Gravity.TOP);
            if (trendView != null) trendView.setSeq(DesktopState.getTrend(ctx));
            setU6Glow(DesktopState.getU6Prob(ctx) > 50f);
            setStrokeIfChanged(COLOR_GOLD);
            scheduleFitTrendWidth();
            return;
        }
        boolean red = "red".equals(pick);
        String pickLabel = sp.getString(DesktopState.K_PICK_LABEL, red ? "红大" : "蓝大");
        float pickProb = sp.getFloat(DesktopState.K_PICK_PROB, 0f);
        int color = red ? COLOR_RED : COLOR_BLUE;
        setTextIfChanged(titleView, source + (issue.isEmpty() ? "" : " · " + issue), true);
        // 第二行只显示概率大的一侧（倾向侧）
        setTextIfChanged(mainView, pickLabel + " " + pct(pickProb), false);
        mainView.setTextColor(color);
        applyRecentHits(sp.getString(DesktopState.K_RECENT, ""));
        if (trendView != null) trendView.setSeq(DesktopState.getTrend(ctx));
        setU6Glow(DesktopState.getU6Prob(ctx) > 50f);
        setStrokeIfChanged(color);
        scheduleFitTrendWidth();
    }

    /** 文本未变化时不调用 setText，杜绝每秒无谓 requestLayout（v2.19） */
    private void setTextIfChanged(TextView v, String text, boolean isTitle) {
        if (v == null) return;
        String cache = isTitle ? cachedTitle : cachedMain;
        String safe = text == null ? "" : text;
        if (safe.equals(cache)) return;
        v.setText(safe);
        if (isTitle) cachedTitle = safe; else cachedMain = safe;
    }

    /** 描边颜色未变化时不调用 setStroke（GradientDrawable.setStroke 每次都会 invalidate 背景） */
    private void setStrokeIfChanged(int color) {
        if (bg == null || cachedStrokeColor == color) return;
        bg.setStroke(Math.max(1, dp(1)), color);
        cachedStrokeColor = color;
    }

    /**
     * 下一帧布局完成后按实际文字列宽校正趋势图宽度。
     * allowExpand=false 用于每秒定时刷新：不允许把趋势图放宽到超过窗口当前实际宽度，
     * 避免「按屏宽预算放宽 → 系统钳制窗口 → 自检收窄」每秒循环造成趋势图闪动（v2.13）。
     */
    private void scheduleFitTrendWidth() { scheduleFitTrendWidth(false); }

    private void scheduleFitTrendWidth(final boolean allowExpand) {
        if (contentRow == null) return;
        contentRow.post(new Runnable() {
            @Override public void run() { fitTrendWidth(allowExpand); }
        });
    }

    /**
     * 趋势图宽度自适应：默认 TREND_W_DP（270dp，窗口加长），若放不下就收窄（保底 140dp），
     * 保证右侧 16 列始终完整可见、窗口不出屏。
     * v2.12 关键修复：悬浮窗是可拖动的 WRAP_CONTENT 窗口，WindowManager 只允许窗口
     * 从 lp.x 延伸到屏幕右缘，实际可用宽度是「屏宽 - lp.x」而不是整条屏宽。
     * v2.13 稳定器：空闲刷新（allowExpand=false）时额外用「窗口当前实际宽度」封顶——
     * 窗口宽度是系统钳制后的真实上限，越过它放宽只会被裁/被自检收回去，形成抖动。
     * 拖动结束（allowExpand=true）才允许重新尝试放宽（拖回左侧恢复 270dp）。
     */
    private void fitTrendWidth(boolean allowExpand) {
        if (root == null || trendView == null || contentRow == null || lp == null) return;
        View col = contentRow.getChildAt(0);
        if (col == null || col.getWidth() <= 0) return;
        DisplayMetrics dm = ctx.getResources().getDisplayMetrics();
        int avail = dm.widthPixels - Math.max(0, lp.x)
                - root.getPaddingLeft() - root.getPaddingRight()
                - col.getWidth() - dp(1);
        int windowAvail = -1;
        if (!allowExpand && root.getWidth() > 0) {
            windowAvail = root.getWidth() - root.getPaddingLeft() - root.getPaddingRight()
                    - col.getWidth() - dp(1);
            avail = Math.min(avail, windowAvail);
        }
        int w = Math.min(dp(TREND_W_DP), Math.max(dp(140), avail));
        ViewGroup.LayoutParams tlp = trendView.getLayoutParams();
        Log.d(TAG, "fit: expand=" + allowExpand + " x=" + lp.x + " colW=" + col.getWidth()
                + " screenAvail=" + (dm.widthPixels - Math.max(0, lp.x)
                        - root.getPaddingLeft() - root.getPaddingRight() - col.getWidth() - dp(1))
                + " windowAvail=" + windowAvail + " curW=" + (tlp != null ? tlp.width : -1)
                + " newW=" + w + " rootW=" + root.getWidth());
        if (tlp != null && Math.abs(tlp.width - w) > 1) {
            tlp.width = w;
            trendView.setLayoutParams(tlp);
        }
        // 自检兜底：布局完成后若「内容需要宽度 > 窗口实际宽度」（任何原因导致的超宽），
        // 按差值收窄趋势图，再夹紧窗口 x，确保 16 列永远完整。
        final View r = root;
        final View colF = col;
        r.post(new Runnable() {
            @Override public void run() {
                try {
                    if (!attached || root != r || lp == null || trendView == null) return;
                    ViewGroup.LayoutParams tlp2 = trendView.getLayoutParams();
                    int want = r.getPaddingLeft() + r.getPaddingRight()
                            + colF.getWidth() + dp(1)
                            + (tlp2 != null ? tlp2.width : 0);
                    int over = want - r.getWidth();
                    Log.d(TAG, "check: want=" + want + " rootW=" + r.getWidth()
                            + " over=" + over + " trendW=" + (tlp2 != null ? tlp2.width : -1));
                    if (over > 0 && tlp2 != null && tlp2.width > dp(140)) {
                        tlp2.width = Math.max(dp(140), tlp2.width - over);
                        trendView.setLayoutParams(tlp2);
                        r.post(this); // 收窄后重查一轮，直到放下或到保底宽度
                        return;
                    }
                    DisplayMetrics dm2 = ctx.getResources().getDisplayMetrics();
                    int maxX = Math.max(0, dm2.widthPixels - r.getWidth());
                    if (lp.x > maxX) {
                        lp.x = maxX;
                        wm.updateViewLayout(r, lp);
                    }
                    // v2.17：宽度稳定后把顶行概率水平居中到趋势图中轴上方（不改变窗口高度）
                    centerProbOverTrend(colF);
                } catch (Throwable ignored) {}
            }
        });
    }

    /**
     * v2.17：把顶行概率水平居中到趋势图中轴上方，只调整概率的左边距，
     * 不新增视图行、不改变窗口高度或命中记录排布。
     */
    private void centerProbOverTrend(View col) {
        if (mainView == null || trendView == null || root == null || col == null) return;
        if (trendView.getWidth() <= 0 || mainView.getWidth() <= 0) return;
        int trendLeft = root.getPaddingLeft() + col.getWidth() + dp(1);
        int trendCenter = trendLeft + trendView.getWidth() / 2;
        int mainLeft = trendCenter - mainView.getWidth() / 2;
        int margin = Math.max(0, mainLeft - root.getPaddingLeft());
        ViewGroup.LayoutParams p = mainView.getLayoutParams();
        if (p instanceof RelativeLayout.LayoutParams) {
            RelativeLayout.LayoutParams mp = (RelativeLayout.LayoutParams) p;
            if (Math.abs(mp.leftMargin - margin) > 1) {
                mp.leftMargin = margin;
                mainView.setLayoutParams(mp);
            }
        }
    }

    /**
     * 底部前六期命中记录：每行「期号 · 比分(蓝:红) · 命中/未中/和」；无记录时隐藏。
     * 对齐策略（v2.17，沿用 v2.15）：顶部对齐（窗口高度自适应内容，不留垂直居中的空白）；
     * 满 6 行时底部对齐，让趋势图最后一行与最后一条命中记录齐平，记录下方不留空白。
     */
    private void applyRecentHits(String raw) {
        if (lastView == null) return;
        if (raw == null || raw.isEmpty()) {
            lastView.setVisibility(View.GONE);
            cachedHits = "";
            if (contentRow != null) contentRow.setGravity(Gravity.TOP);
            return;
        }
        try {
            org.json.JSONArray arr = new org.json.JSONArray(raw);
            StringBuilder sb = new StringBuilder();
            java.util.List<int[]> colorRanges = new java.util.ArrayList<>();
            int lines = 0;
            for (int i = 0; i < arr.length() && i < 6; i++) {
                org.json.JSONObject o = arr.optJSONObject(i);
                if (o == null) continue;
                String issue = o.optString("issue", "");
                int blue = o.optInt("blue", -1);
                int red = o.optInt("red", -1);
                String hit = o.optString("hit", "");
                String status = "hit".equals(hit) ? "命中" : ("tie".equals(hit) ? "和" : "未中");
                String line = (issue == null || issue.isEmpty() ? "--" : issue)
                        + " · " + blue + ":" + red + " · " + status;
                if (sb.length() > 0) sb.append('\n');
                int start = sb.length();
                sb.append(line);
                colorRanges.add(new int[]{start, sb.length(), "hit".equals(hit) ? COLOR_HIT : COLOR_MISS});
                lines++;
            }
            String text = sb.toString();
            if (text.isEmpty()) {
                lastView.setVisibility(View.GONE);
                cachedHits = "";
                if (contentRow != null) contentRow.setGravity(Gravity.TOP);
                return;
            }
            // v2.19：内容一字未变就完全不碰 lastView / contentRow，杜绝每秒整块重排闪动；
            // 只有新纪录真正到来时才重建 Spannable 并设置，且锁住记录列最小宽度，
            // 避免「和 / 命中 / 未中」字数差异让列宽跳动、连带趋势图宽度左右晃。
            if (text.equals(cachedHits) && lastView.getVisibility() == View.VISIBLE) return;
            android.text.SpannableString ss = new android.text.SpannableString(text);
            for (int i = 0; i < colorRanges.size(); i++) {
                int[] r = colorRanges.get(i);
                ss.setSpan(new android.text.style.ForegroundColorSpan(r[2]), r[0], r[1],
                        android.text.Spanned.SPAN_EXCLUSIVE_EXCLUSIVE);
            }
            lastView.setText(ss);
            lastView.setVisibility(View.VISIBLE);
            cachedHits = text;
            if (contentRow != null) {
                contentRow.setGravity(lines >= 6 ? Gravity.BOTTOM : Gravity.TOP);
            }
            final TextView hits = lastView;
            hits.post(new Runnable() {
                @Override public void run() {
                    if (lastView != hits || hits.getWidth() <= 0) return;
                    if (hits.getWidth() > maxHitsWidth) {
                        maxHitsWidth = hits.getWidth();
                        hits.setMinWidth(maxHitsWidth);
                    }
                }
            });
        } catch (Throwable t) {
            lastView.setVisibility(View.GONE);
            cachedHits = "";
            if (contentRow != null) contentRow.setGravity(Gravity.TOP);
        }
    }

    private void detach() {
        // 无论走哪条分支都先摘掉定时重绘回调，避免提前返回时回调留在主线程 Handler 上反复空跑
        handler.removeCallbacks(reapply);
        if (!attached || root == null || wm == null) {
            attached = false;
            root = null;
            trendView = null;
            stopU6Glow();
            glowView = null;
            contentRow = null;
            titleView = null;
            mainView = null;
            lastView = null;
            bg = null;
            wm = null;
            lp = null;
            return;
        }
        attached = false;
        try { wm.removeViewImmediate(root); } catch (Throwable ignored) {
            try { wm.removeView(root); } catch (Throwable ignored2) {}
        }
        root = null;
        trendView = null;
        stopU6Glow();
        glowView = null;
        contentRow = null;
        titleView = null;
        mainView = null;
        lastView = null;
        bg = null;
        wm = null;
        lp = null;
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

    /**
     * 悬浮窗右下方的「缩小版实时趋势图」（固定 16 列 × 6 行）。
     *
     * 与首页 js/chart.js 同口径、但为小尺寸做了简化：
     *  - "R" 红大 → 红色空心圈；"B" 蓝大 → 蓝色空心圈；
     *  - "6" 终极6 → 红圈中央一个小 6；"T" 和局 → 不占格，在上一期圈上横穿绿线。
     * 视觉：铺满白色半透明小格（空格也画，形成横条网格），结果圈落在格心，最新一期在最右下角。
     * 尺寸：固定 16 列 × 6 行（格边长由宽度反推，高度随宽度定死），整体在视图内垂直居中；
     *       宽度由 PredictOverlay.TREND_W_DP 给定（270dp，格边长约 15.4dp），高度约 106dp（与 5 行命中记录等高）。
     */
    /** 终极6 红光开关：hot = 概率 > 50（与 App 内 ultimate.hot / u6EdgeGlow.on 同口径） */
    private void setU6Glow(boolean hot) {
        if (glowView == null || hot == glowHot) return;
        glowHot = hot;
        try {
            if (hot) {
                glowView.setVisibility(View.VISIBLE);
                // 尊重系统「减少动态效果」：动画时长被关掉时改静态红光（同 App 0.72 档）
                boolean reduced = false;
                try {
                    reduced = Settings.Global.getFloat(ctx.getContentResolver(),
                            Settings.Global.ANIMATOR_DURATION_SCALE, 1f) == 0f;
                } catch (Throwable ignored) {}
                if (reduced) {
                    if (glowAnim != null) { glowAnim.cancel(); glowAnim = null; }
                    glowView.setAlpha(0.72f);
                } else {
                    if (glowAnim == null) {
                        glowAnim = ValueAnimator.ofFloat(0.30f, 0.92f);
                        glowAnim.setDuration(700);              // 与 App u6EdgePulse 同节奏
                        glowAnim.setRepeatCount(ValueAnimator.INFINITE);
                        glowAnim.setRepeatMode(ValueAnimator.REVERSE);
                        glowAnim.setInterpolator(new AccelerateDecelerateInterpolator());
                        glowAnim.addUpdateListener(new ValueAnimator.AnimatorUpdateListener() {
                            @Override public void onAnimationUpdate(ValueAnimator a) {
                                if (glowView != null) glowView.setAlpha((Float) a.getAnimatedValue());
                            }
                        });
                        glowAnim.start();
                    } else if (!glowAnim.isRunning()) {
                        glowAnim.start();
                    }
                }
            } else {
                if (glowAnim != null) { glowAnim.cancel(); glowAnim = null; }
                glowView.setAlpha(0f);
            }
        } catch (Throwable ignored) {}
    }

    private void stopU6Glow() {
        try { if (glowAnim != null) { glowAnim.cancel(); } } catch (Throwable ignored) {}
        glowAnim = null;
        glowHot = false;
    }

    /**
     * 四边红光视图：画在窗口最上层，四条向内渐隐的红色光带（同 App u6EdgeGlow 的
     * rgba(229,72,77) 渐变），按窗口圆角裁剪避免红光溢出圆角外。显隐用 View.setAlpha
     * 控制（0=关），不重绘内容。
     */
    static final class GlowView extends View {
        private final Paint paint = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final float strip;
        private final float radius;
        private final Path clipPath = new Path();
        private final RectF clipRect = new RectF();

        GlowView(Context c, float stripDp, float radiusPx) {
            super(c);
            paint.setStyle(Paint.Style.FILL);
            strip = stripDp;
            radius = radiusPx;
            setAlpha(0f);
        }

        void fit(View host) {
            layout(0, 0, host.getWidth(), host.getHeight());
        }

        @Override protected void onDraw(Canvas canvas) {
            super.onDraw(canvas);
            int w = getWidth(), h = getHeight();
            if (w <= 0 || h <= 0) return;
            int color = 0xFFE5484D;   // 与 App 红光同色 rgba(229,72,77)
            clipRect.set(0, 0, w, h);
            clipPath.reset();
            clipPath.addRoundRect(clipRect, radius, radius, Path.Direction.CW);
            canvas.save();
            canvas.clipPath(clipPath);
            // 左：向内渐隐
            paint.setShader(new LinearGradient(0, 0, strip, 0, color, Color.TRANSPARENT, Shader.TileMode.CLAMP));
            canvas.drawRect(0, 0, strip, h, paint);
            // 右
            paint.setShader(new LinearGradient(w, 0, w - strip, 0, color, Color.TRANSPARENT, Shader.TileMode.CLAMP));
            canvas.drawRect(w - strip, 0, w, h, paint);
            // 上
            paint.setShader(new LinearGradient(0, 0, 0, strip, color, Color.TRANSPARENT, Shader.TileMode.CLAMP));
            canvas.drawRect(0, 0, w, strip, paint);
            // 下
            paint.setShader(new LinearGradient(0, h, 0, h - strip, color, Color.TRANSPARENT, Shader.TileMode.CLAMP));
            canvas.drawRect(0, h - strip, w, h, paint);
            canvas.restore();
        }
    }

    static final class TrendView extends View {
        private static final int RED = 0xFFFF5A5F;
        private static final int BLUE = 0xFF4F8CFF;
        private static final int GREEN = 0xFF2EE66B;
        /** 白色半透明格子：填充 + 描边 */
        private static final int CELL_FILL = 0x24FFFFFF;
        private static final int CELL_EDGE = 0x40FFFFFF;
        /** 固定 16 列 × 6 行网格 */
        private static final int MAX_COLS = 16;
        private static final int MAX_ROWS = 6;

        private final Paint paint = new Paint(Paint.ANTI_ALIAS_FLAG);
        private String seq = "";

        TrendView(Context c) {
            super(c);
            setWillNotDraw(false);
        }

        /** 传入 JSON 字符串数组（元素 "R"/"B"/"6"/"T"），内容变化才重绘 */
        void setSeq(String json) {
            String n = json == null ? "" : json;
            if (n.equals(seq)) return;
            seq = n;
            invalidate();
        }

        @Override protected void onMeasure(int wSpec, int hSpec) {
            int w = getDefaultSize(getSuggestedMinimumWidth(), wSpec);
            float pad = dp2(3f), gap = dp2(1.2f);
            float cell = (w - pad * 2 - gap * (MAX_COLS - 1)) / MAX_COLS;
            // 16 列 × 6 行网格自身需要的高度（宽度定死后高度也就定了）
            int gridH = cell > 0
                    ? Math.round(pad * 2 + (cell + gap) * MAX_ROWS - gap)
                    : Math.round(dp2(46f));
            setMeasuredDimension(w, gridH);
        }

        @Override protected void onDraw(Canvas cv) {
            try { drawSeq(cv); } catch (Throwable ignored) {}
        }

        private void drawSeq(Canvas cv) {
            final int w = getWidth(), h = getHeight();
            if (w <= 0 || h <= 0) return;

            float pad = dp2(3f);
            float gap = dp2(1.2f);
            // 固定 16 列 × 6 行：格边长由宽度反推，行数恒为 6
            float cell = (w - pad * 2 - gap * (MAX_COLS - 1)) / MAX_COLS;
            if (cell <= 0) return;
            float step = cell + gap;
            int rows = MAX_ROWS;
            // 网格整体在视图内垂直居中：行高由内容列撑高时，上下留白均分
            float gridH = pad * 2 + step * rows - gap;
            float offY = Math.max(0, (h - gridH) / 2f);

            // ① 白色半透明格子底（空格也铺满，形成横条网格）
            paint.setStyle(Paint.Style.FILL);
            paint.setColor(CELL_FILL);
            paint.setStyle(Paint.Style.STROKE);
            paint.setStrokeWidth(Math.max(1f, dp2(0.6f)));
            for (int c = 0; c < MAX_COLS; c++) {
                for (int r = 0; r < rows; r++) {
                    float left = pad + c * step;
                    float top = offY + pad + r * step;
                    float rad = Math.max(1f, cell * 0.22f);
                    paint.setStyle(Paint.Style.FILL);
                    paint.setColor(CELL_FILL);
                    cv.drawRoundRect(left, top, left + cell, top + cell, rad, rad, paint);
                    paint.setStyle(Paint.Style.STROKE);
                    paint.setColor(CELL_EDGE);
                    cv.drawRoundRect(left, top, left + cell, top + cell, rad, rad, paint);
                }
            }

            // ② 解析结果序列
            java.util.List<String> codes = new java.util.ArrayList<>();
            if (seq != null && !seq.isEmpty()) {
                try {
                    org.json.JSONArray arr = new org.json.JSONArray(seq);
                    for (int i = 0; i < arr.length(); i++) {
                        String cs = arr.optString(i, "");
                        if ("R".equals(cs) || "B".equals(cs) || "6".equals(cs) || "T".equals(cs)) codes.add(cs);
                    }
                } catch (Throwable ignored) {}
            }
            if (codes.isEmpty()) return;

            // ③ 排布：与首页 chart.js 一样，同类向下叠、满行后横移，换色从「上一段起始列+1」的顶部重新开始
            java.util.List<int[]> cells = new java.util.ArrayList<>(); // {col,row,color,ties,isUlt}
            java.util.Map<String, Boolean> taken = new java.util.HashMap<>();
            int col = 0, row = 0, runStart = 0;
            String lastKind = null;
            boolean started = false;
            for (int i = 0; i < codes.size(); i++) {
                String sc = codes.get(i);
                if ("T".equals(sc)) { // 和局：叠在最近一个圈上，不占格
                    if (!cells.isEmpty()) cells.get(cells.size() - 1)[3]++;
                    continue;
                }
                String kind = "B".equals(sc) ? "B" : "R";
                if (!started) { started = true; }
                else if (kind.equals(lastKind)) {
                    if (row < rows - 1) { row++; while (taken.containsKey(col + "," + row)) col++; }
                    else { col++; while (taken.containsKey(col + "," + row)) col++; }
                } else {
                    col = runStart + 1; row = 0;
                    while (taken.containsKey(col + "," + row)) col++;
                    runStart = col;
                }
                taken.put(col + "," + row, Boolean.TRUE);
                cells.add(new int[]{col, row, "B".equals(kind) ? BLUE : RED, 0, "6".equals(sc) ? 1 : 0});
                lastKind = kind;
            }
            if (cells.isEmpty()) return;

            int maxCol = 0;
            for (int i = 0; i < cells.size(); i++) maxCol = Math.max(maxCol, cells.get(i)[0]);
            int showFrom = Math.max(0, maxCol + 1 - MAX_COLS); // 只画最近 16 列

            for (int i = 0; i < cells.size(); i++) {
                int[] c = cells.get(i);
                if (c[0] < showFrom) continue;
                int cj = c[0] - showFrom;
                float cx = pad + cj * step + cell / 2f;
                float cy = offY + pad + c[1] * step + cell / 2f;
                float r = cell * 0.34f;

                paint.setStyle(Paint.Style.FILL);
                paint.setColor(c[2] == BLUE ? 0x2A4F8CFF : 0x38FF5A5F);
                cv.drawCircle(cx, cy, r, paint);
                paint.setStyle(Paint.Style.STROKE);
                paint.setColor(c[2]);
                paint.setStrokeWidth(Math.max(1f, cell * 0.11f));
                cv.drawCircle(cx, cy, r, paint);

                int ties = c[3];
                if (ties > 0) {
                    paint.setStyle(Paint.Style.STROKE);
                    paint.setColor(GREEN);
                    paint.setStrokeCap(Paint.Cap.ROUND);
                    float span = r * 1.5f;
                    float tstep = ties > 1 ? Math.min(r * 0.6f, span / (ties - 1)) : 0;
                    paint.setStrokeWidth(ties == 1 ? Math.max(1f, cell * 0.10f)
                            : Math.min(r * 0.34f, Math.max(1.5f, tstep * 0.6f)));
                    for (int t = 0; t < ties; t++) {
                        float dy = (t - (ties - 1) / 2f) * tstep;
                        cv.drawLine(cx - r * 1.05f, cy + dy, cx + r * 1.05f, cy + dy, paint);
                    }
                }
                if (c[4] == 1) {
                    paint.setStyle(Paint.Style.FILL);
                    paint.setColor(c[2]);
                    paint.setTypeface(Typeface.DEFAULT_BOLD);
                    paint.setTextAlign(Paint.Align.CENTER);
                    paint.setTextSize(Math.max(4f, cell * 0.62f));
                    Paint.FontMetrics fm = paint.getFontMetrics();
                    cv.drawText("6", cx, cy - (fm.ascent + fm.descent) / 2f, paint);
                }
            }
        }

        private float dp2(float v) {
            return v * getResources().getDisplayMetrics().density;
        }
    }
}
