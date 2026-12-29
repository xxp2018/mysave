package com.example.datamonitor;

import android.content.Context;
import android.content.SharedPreferences;

/**
 * 桌面能力（实时悬浮窗）共享的数据存储。
 *
 * 预测结果在 JS 侧算完后，由插件方法 updateDesktopForecast 写入这里：
 * 悬浮窗进程内直接刷新，因此 App 在后台采集时也能拿到同一份「最新倾向 + 概率」。
 */
final class DesktopState {

    static final String PREFS = "predict_desktop";

    static final String K_ENABLED = "overlay_enabled";
    static final String K_POS_X = "overlay_x";
    static final String K_POS_Y = "overlay_y";

    static final String K_PICK = "pick";               // red | blue
    static final String K_PICK_LABEL = "pick_label";   // 红大 | 蓝大
    static final String K_PICK_PROB = "pick_prob";     // 0-100
    static final String K_OTHER_LABEL = "other_label";
    static final String K_OTHER_PROB = "other_prob";
    static final String K_SOURCE = "source";           // 算力预测 | AI 预测
    static final String K_TIME = "time";

    static final String K_LAST_RESULT = "last_result";  // hit | miss | tie | ""
    static final String K_LAST_ACTUAL = "last_actual";  // 红大 | 蓝大 | ""
    /** 最新一期的实际比分（左蓝右红），-1 表示暂无。悬浮窗在概率旁显示 6:9 */
    static final String K_LAST_BLUE = "last_blue";
    static final String K_LAST_RED = "last_red";
    static final String K_LAST_ISSUE = "last_issue";
    /** 前五期命中记录（JSON 数组：[{issue,blue,red,hit}]，悬浮窗底部展示） */
    static final String K_RECENT = "recent_hits";

    private DesktopState() {}

    static SharedPreferences prefs(Context c) {
        return c.getApplicationContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    static boolean isOverlayEnabled(Context c) {
        try { return prefs(c).getBoolean(K_ENABLED, false); } catch (Throwable t) { return false; }
    }

    static void setOverlayEnabled(Context c, boolean enabled) {
        try { prefs(c).edit().putBoolean(K_ENABLED, enabled).apply(); } catch (Throwable ignored) {}
    }

    static void saveForecast(Context c, String pick, String pickLabel, float pickProb,
                             String otherLabel, float otherProb, String source, long time,
                             String lastResult, String lastActual) {
        saveForecast(c, pick, pickLabel, pickProb, otherLabel, otherProb, source, time,
                lastResult, lastActual, -1, -1, "", "");
    }

    static void saveForecast(Context c, String pick, String pickLabel, float pickProb,
                             String otherLabel, float otherProb, String source, long time,
                             String lastResult, String lastActual,
                             int lastBlue, int lastRed, String lastIssue, String recentHits) {
        try {
            prefs(c).edit()
                    .putString(K_PICK, pick == null ? "" : pick)
                    .putString(K_PICK_LABEL, pickLabel == null ? "" : pickLabel)
                    .putFloat(K_PICK_PROB, pickProb)
                    .putString(K_OTHER_LABEL, otherLabel == null ? "" : otherLabel)
                    .putFloat(K_OTHER_PROB, otherProb)
                    .putString(K_SOURCE, source == null ? "" : source)
                    .putLong(K_TIME, time)
                    .putString(K_LAST_RESULT, lastResult == null ? "" : lastResult)
                    .putString(K_LAST_ACTUAL, lastActual == null ? "" : lastActual)
                    .putInt(K_LAST_BLUE, lastBlue)
                    .putInt(K_LAST_RED, lastRed)
                    .putString(K_LAST_ISSUE, lastIssue == null ? "" : lastIssue)
                    .putString(K_RECENT, recentHits == null ? "" : recentHits)
                    .apply();
        } catch (Throwable ignored) {}
    }

    static boolean hasForecast(Context c) {
        try { return prefs(c).getString(K_PICK, "").length() > 0; } catch (Throwable t) { return false; }
    }

    /** 最近一次由 JS 推送预测的时间（毫秒时间戳，0 表示从未推送）——供悬浮窗看门狗判断数据是否过旧 */
    static long getForecastTime(Context c) {
        try { return prefs(c).getLong(K_TIME, 0L); } catch (Throwable t) { return 0L; }
    }

    static int getPosX(Context c) {
        try { return prefs(c).getInt(K_POS_X, -1); } catch (Throwable t) { return -1; }
    }

    static int getPosY(Context c) {
        try { return prefs(c).getInt(K_POS_Y, -1); } catch (Throwable t) { return -1; }
    }

    static void savePos(Context c, int x, int y) {
        try { prefs(c).edit().putInt(K_POS_X, x).putInt(K_POS_Y, y).apply(); } catch (Throwable ignored) {}
    }
}
