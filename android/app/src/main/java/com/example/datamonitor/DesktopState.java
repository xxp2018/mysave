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
    /** 前六期命中记录（JSON 数组：[{issue,blue,red,hit}]，悬浮窗底部展示；v2.20 起与 JS/悬浮窗统一为 6 条） */
    static final String K_RECENT = "recent_hits";
    /** 命中记录保留条数：必须与 JS 侧 recentHits.length < 6、PredictOverlay 的 6 行展示一致，
     *  否则原生命中兜底先写 5 条会让悬浮窗高度先变矮再被 JS 的 6 条顶回（v2.20 修复） */
    static final int RECENT_MAX = 6;
    /** 最近若干期结果序列（JSON 字符串数组，元素："R" 红大 / "B" 蓝大 / "6" 终极6 / "T" 和局），
     *  供悬浮窗左侧的缩小版实时趋势图使用；最多 TREND_MAX 条，最新的在末尾。 */
    static final String K_TREND = "trend_seq";
    /** 趋势序列最后一条对应的期号（原生侧追加时用于去重，避免同一期重复塞进序列） */
    static final String K_TREND_ISSUE = "trend_issue";
    static final int TREND_MAX = 60;
    /** 原生采集侧最后一次更新期号/比分的时间（防止迟到的 JS 推送把新一期顶回去） */
    static final String K_ISSUE_AT = "issue_at";
    /** 算力预测的终极6 概率（0-100）。悬浮窗据此在概率过半（>50，与 App 内 ultimate.hot
     *  同口径）时窗口四边发红光；0 表示未推送 / 概率未过半。 */
    static final String K_U6 = "u6_prob";
    /** v2.27：悬浮窗整体视觉透明度（20–100 百分比，默认 100）。仅影响窗口 alpha，不影响热区与触摸穿透。 */
    static final String K_OPACITY = "overlay_opacity";
    static final float DEFAULT_OPACITY = 100f;
    static final float MIN_OPACITY = 20f;
    static final float MAX_OPACITY = 100f;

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
            SharedPreferences sp = prefs(c);
            // v1.89：原生采集侧可能已经把期号推到更新的一期（见 appendNativeCapture），
            // 此时一份「迟到的」JS 推送不能把期号与命中记录顶回旧值，否则悬浮窗会出现
            // 「新一期闪一下又消失」的抖动。只在原生刚刚更新过（5 分钟内）且期号确实更旧时保护。
            try {
                String curIssue = sp.getString(K_LAST_ISSUE, "");
                long issueAt = sp.getLong(K_ISSUE_AT, 0L);
                boolean nativeFresh = issueAt > 0 && System.currentTimeMillis() - issueAt < 5 * 60 * 1000L;
                if (nativeFresh && issueNum(lastIssue) > 0 && issueNum(curIssue) > issueNum(lastIssue)) {
                    lastIssue = curIssue;
                    recentHits = sp.getString(K_RECENT, recentHits);
                }
            } catch (Throwable ignored) {}
            sp.edit()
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

    /** 保存 JS 侧推来的「最近结果序列」（整段覆盖：JS 手里有完整历史，比原生追加更准） */
    static void saveTrend(Context c, String trendJson, String lastIssue) {
        try {
            if (trendJson == null || trendJson.isEmpty()) return;
            prefs(c).edit()
                    .putString(K_TREND, trendJson)
                    .putString(K_TREND_ISSUE, lastIssue == null ? "" : lastIssue)
                    .apply();
        } catch (Throwable ignored) {}
    }

    /** 保存算力预测的终极6 概率（0-100，带一位小数）；悬浮窗过半时四边发红光 */
    static void saveU6Prob(Context c, float prob) {
        try {
            if (!(prob >= 0f && prob <= 100f)) prob = 0f;   // NaN / 越界兜底（悬浮窗只认过半）
            prefs(c).edit().putFloat(K_U6, prob).apply();
        } catch (Throwable ignored) {}
    }

    static float getU6Prob(Context c) {
        try { return prefs(c).getFloat(K_U6, 0f); } catch (Throwable t) { return 0f; }
    }

    /** 保存悬浮窗整体透明度（百分比），越界 / NaN 兜底为默认值 65 */
    static void saveOpacity(Context c, float pct) {
        try {
            if (!(pct >= MIN_OPACITY && pct <= MAX_OPACITY)) pct = DEFAULT_OPACITY;
            prefs(c).edit().putFloat(K_OPACITY, pct).apply();
        } catch (Throwable ignored) {}
    }

    /** 读取悬浮窗整体透明度（百分比），返回 20–100 */
    static float getOpacity(Context c) {
        try {
            float v = prefs(c).getFloat(K_OPACITY, DEFAULT_OPACITY);
            return (v >= MIN_OPACITY && v <= MAX_OPACITY) ? v : DEFAULT_OPACITY;
        } catch (Throwable t) { return DEFAULT_OPACITY; }
    }

    /** 取最近结果序列（JSON 字符串数组），无数据返回空串 */
    static String getTrend(Context c) {
        try { return prefs(c).getString(K_TREND, ""); } catch (Throwable t) { return ""; }
    }

    /**
     * 原生采集侧追加一期结果（JS 掉线时兜底）：按期号去重，超出 TREND_MAX 从头裁掉。
     * code: "R" 红大 / "B" 蓝大 / "6" 终极6 / "T" 和局
     */
    static void appendTrend(Context c, String issue, String code) {
        try {
            if (code == null || code.isEmpty()) return;
            SharedPreferences sp = prefs(c);
            String lastIssue = sp.getString(K_TREND_ISSUE, "");
            if (issue != null && !issue.isEmpty() && issue.equals(lastIssue)) return; // 同一期不重复追加
            String raw = sp.getString(K_TREND, "");
            org.json.JSONArray arr;
            try {
                arr = (raw == null || raw.isEmpty()) ? new org.json.JSONArray() : new org.json.JSONArray(raw);
            } catch (Throwable t) {
                arr = new org.json.JSONArray();
            }
            org.json.JSONArray next = new org.json.JSONArray();
            int start = Math.max(0, arr.length() - (TREND_MAX - 1));
            for (int i = start; i < arr.length(); i++) {
                try { next.put(arr.getString(i)); } catch (Throwable ignored) {}
            }
            next.put(code);
            sp.edit()
                    .putString(K_TREND, next.toString())
                    .putString(K_TREND_ISSUE, issue == null ? "" : issue)
                    .apply();
        } catch (Throwable ignored) {}
    }

    /** 从「期 82187」这类文本里取数字期号，取不到返回 0 */
    static int issueNum(String issue) {
        if (issue == null) return 0;
        java.util.regex.Matcher m = java.util.regex.Pattern.compile("(\\d+)").matcher(issue);
        if (m.find()) {
            try { return Integer.parseInt(m.group(1)); } catch (Throwable ignored) { return 0; }
        }
        return 0;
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

    /* ---------------- v1.87：WebView 不在时的原生兜底 + 回收诊断 ---------------- */

    static String getPick(Context c) {
        try { return prefs(c).getString(K_PICK, ""); } catch (Throwable t) { return ""; }
    }

    static String getLastIssue(Context c) {
        try { return prefs(c).getString(K_LAST_ISSUE, ""); } catch (Throwable t) { return ""; }
    }

    /**
     * 原生兜底：Activity 在后台被系统回收后 WebView 已销毁，JS 不再推数据。
     * 这里用采集线程直接给到的期号 / 红蓝把悬浮窗续上：
     *  - 标题里的「最新一期期号」、最新比分跟着走；
     *  - 底部前六期命中记录按「最后一次预测的倾向」判定命中（与 JS 结算口径一致）；
     *  - 预测倾向/概率保留最后一次推下来的值（原生算不了六算法，回 App 后立刻刷新）。
     * 返回 true 表示写入成功。
     */
    static boolean appendNativeCapture(Context c, String issue, int blue, int red, String hit, String actual) {
        try {
            SharedPreferences sp = prefs(c);
            SharedPreferences.Editor ed = sp.edit();
            ed.putLong(K_ISSUE_AT, System.currentTimeMillis());
            if (issue != null && !issue.isEmpty()) ed.putString(K_LAST_ISSUE, issue);
            ed.putInt(K_LAST_BLUE, blue).putInt(K_LAST_RED, red);
            if (hit != null && !hit.isEmpty()) ed.putString(K_LAST_RESULT, hit);
            if (actual != null && !actual.isEmpty()) ed.putString(K_LAST_ACTUAL, actual);
            if (hit != null && !hit.isEmpty()) {
                String raw = sp.getString(K_RECENT, "");
                org.json.JSONArray arr;
                try {
                    arr = (raw == null || raw.isEmpty()) ? new org.json.JSONArray() : new org.json.JSONArray(raw);
                } catch (Throwable t) {
                    arr = new org.json.JSONArray();
                }
                org.json.JSONArray next = new org.json.JSONArray();
                try {
                    org.json.JSONObject o = new org.json.JSONObject();
                    o.put("issue", issue == null ? "" : issue);
                    o.put("blue", blue);
                    o.put("red", red);
                    o.put("hit", hit);
                    next.put(o);
                    for (int i = 0; i < arr.length() && next.length() < RECENT_MAX; i++) {
                        org.json.JSONObject old = arr.optJSONObject(i);
                        if (old == null) continue;
                        // 同期号不重复（JS 掉线前可能已写过这一期）
                        if (issue != null && !issue.isEmpty() && issue.equals(old.optString("issue", ""))) continue;
                        next.put(old);
                    }
                } catch (Throwable ignored) {}
                ed.putString(K_RECENT, next.toString());
            }
            ed.apply();
            // 趋势序列兜底：原生已经拿到这一期的红蓝，同步记一笔（JS 推送会更正为完整序列）
            try {
                String code = (blue == red) ? "T" : ((red == 6 && red > blue) ? "6" : (red > blue ? "R" : "B"));
                appendTrend(c, issue, code);
            } catch (Throwable ignored) {}
            return true;
        } catch (Throwable ignored) { return false; }
    }

    /** 诊断：采集中 Activity 被系统回收一次（后台内存回收 / 开发者选项「不保留活动」） */
    static void notePageReclaimed(Context c) {
        try {
            SharedPreferences sp = prefs(c);
            sp.edit()
                .putInt("page_reclaim_count", sp.getInt("page_reclaim_count", 0) + 1)
                .putLong("page_reclaim_at", System.currentTimeMillis())
                .apply();
        } catch (Throwable ignored) {}
    }

    static int getPageReclaimCount(Context c) {
        try { return prefs(c).getInt("page_reclaim_count", 0); } catch (Throwable t) { return 0; }
    }

    /** 诊断：页面重建后从静态队列补发了几期数据（累计） */
    static void notePendingFlushed(Context c, int n) {
        if (n <= 0) return;
        try {
            SharedPreferences sp = prefs(c);
            sp.edit().putInt("pending_flushed_count", sp.getInt("pending_flushed_count", 0) + n).apply();
        } catch (Throwable ignored) {}
    }

    static int getPendingFlushed(Context c) {
        try { return prefs(c).getInt("pending_flushed_count", 0); } catch (Throwable t) { return 0; }
    }

    /* ---------------- v1.88：悬浮窗刷新链路诊断（定位「停更」到底卡在哪一环） ---------------- */

    static final String K_DBG_PUSH_COUNT = "dbg_push_count";     // JS 推 updateDesktopForecast 到达次数
    static final String K_DBG_PUSH_AT = "dbg_push_at";           // 最后一次到达时间
    static final String K_DBG_APPLY_COUNT = "dbg_apply_count";   // applyFromPrefs 成功次数
    static final String K_DBG_LIVE_COUNT = "dbg_live_count";     // 原生采集侧实时刷新次数
    static final String K_ERR_APPLY = "dbg_apply_err";           // applyFromPrefs 异常（成功时清空）
    static final String K_ERR_REFRESH = "dbg_refresh_err";       // refresh 异常（成功时清空）

    static void noteOverlayPush(Context c) {
        try {
            SharedPreferences sp = prefs(c);
            sp.edit()
                .putInt(K_DBG_PUSH_COUNT, sp.getInt(K_DBG_PUSH_COUNT, 0) + 1)
                .putLong(K_DBG_PUSH_AT, System.currentTimeMillis())
                .apply();
        } catch (Throwable ignored) {}
    }

    static void noteOverlayApply(Context c) {
        try {
            SharedPreferences sp = prefs(c);
            sp.edit().putInt(K_DBG_APPLY_COUNT, sp.getInt(K_DBG_APPLY_COUNT, 0) + 1).apply();
        } catch (Throwable ignored) {}
    }

    static void noteOverlayLive(Context c) {
        try {
            SharedPreferences sp = prefs(c);
            sp.edit().putInt(K_DBG_LIVE_COUNT, sp.getInt(K_DBG_LIVE_COUNT, 0) + 1).apply();
        } catch (Throwable ignored) {}
    }

    static void noteOverlayError(Context c, String key, String msg) {
        try {
            String m = msg == null ? "" : msg;
            if (m.length() > 180) m = m.substring(0, 180);
            prefs(c).edit().putString(key, m).apply();
        } catch (Throwable ignored) {}
    }

    static void clearOverlayError(Context c, String key) {
        try {
            SharedPreferences sp = prefs(c);
            if (!sp.getString(key, "").isEmpty()) sp.edit().putString(key, "").apply();
        } catch (Throwable ignored) {}
    }

    static int getOverlayPushCount(Context c) {
        try { return prefs(c).getInt(K_DBG_PUSH_COUNT, 0); } catch (Throwable t) { return 0; }
    }

    /** 距最后一次 JS 推送过去了多久（毫秒）；从未推送返回 -1 */
    static long getOverlayPushAgoMs(Context c) {
        try {
            long at = prefs(c).getLong(K_DBG_PUSH_AT, 0L);
            return at > 0 ? Math.max(0L, System.currentTimeMillis() - at) : -1L;
        } catch (Throwable t) { return -1L; }
    }

    static int getOverlayApplyCount(Context c) {
        try { return prefs(c).getInt(K_DBG_APPLY_COUNT, 0); } catch (Throwable t) { return 0; }
    }

    static int getOverlayLiveCount(Context c) {
        try { return prefs(c).getInt(K_DBG_LIVE_COUNT, 0); } catch (Throwable t) { return 0; }
    }

    static String getOverlayError(Context c) {
        try {
            String a = prefs(c).getString(K_ERR_APPLY, "");
            if (a != null && !a.isEmpty()) return "apply: " + a;
            String r = prefs(c).getString(K_ERR_REFRESH, "");
            if (r != null && !r.isEmpty()) return "refresh: " + r;
            return "";
        } catch (Throwable t) { return ""; }
    }
}
