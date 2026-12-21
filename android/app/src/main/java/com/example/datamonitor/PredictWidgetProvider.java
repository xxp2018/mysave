package com.example.datamonitor;

import android.app.PendingIntent;
import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProvider;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.os.Build;
import android.widget.RemoteViews;

import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.Locale;

/**
 * 桌面小组件：显示「当前倾向方向 + 概率」。
 *
 * 数据来源与实时悬浮窗共用 DesktopState：JS 每次算出预测后写入并调用 push()
 * 刷新所有已添加的小组件，所以 App 在后台采集时组件也会随每期数据更新。
 * 点击组件打开预测系统。
 */
public class PredictWidgetProvider extends AppWidgetProvider {

    private static final int COLOR_RED = 0xFFFF5A5F;
    private static final int COLOR_BLUE = 0xFF4F8CFF;
    private static final int COLOR_DEFAULT = 0xFFFFFFFF;

    @Override
    public void onUpdate(Context context, AppWidgetManager appWidgetManager, int[] appWidgetIds) {
        if (appWidgetIds == null) return;
        for (int id : appWidgetIds) {
            try { appWidgetManager.updateAppWidget(id, buildViews(context)); } catch (Throwable ignored) {}
        }
    }

    @Override
    public void onEnabled(Context context) {
        push(context);
    }

    /** 把所有已添加的小组件刷新为最新预测 */
    static void push(Context context) {
        if (context == null) return;
        try {
            Context app = context.getApplicationContext() != null ? context.getApplicationContext() : context;
            AppWidgetManager mgr = AppWidgetManager.getInstance(app);
            if (mgr == null) return;
            ComponentName cn = new ComponentName(app, PredictWidgetProvider.class);
            int[] ids = mgr.getAppWidgetIds(cn);
            if (ids == null || ids.length == 0) return;
            RemoteViews views = buildViews(app);
            for (int id : ids) {
                try { mgr.updateAppWidget(id, views); } catch (Throwable ignored) {}
            }
        } catch (Throwable ignored) {}
    }

    /** 桌面是否已经放置了本组件 */
    static boolean isPinned(Context context) {
        try {
            Context app = context.getApplicationContext() != null ? context.getApplicationContext() : context;
            AppWidgetManager mgr = AppWidgetManager.getInstance(app);
            if (mgr == null) return false;
            int[] ids = mgr.getAppWidgetIds(new ComponentName(app, PredictWidgetProvider.class));
            return ids != null && ids.length > 0;
        } catch (Throwable t) {
            return false;
        }
    }

    private static RemoteViews buildViews(Context c) {
        RemoteViews v = new RemoteViews(c.getPackageName(), R.layout.widget_predict);

        // 点击打开预测系统
        try {
            Intent open = new Intent(c, MainActivity.class);
            open.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
            int flags = PendingIntent.FLAG_UPDATE_CURRENT;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) flags |= PendingIntent.FLAG_IMMUTABLE;
            PendingIntent pi = PendingIntent.getActivity(c, 0, open, flags);
            v.setOnClickPendingIntent(R.id.widget_root, pi);
        } catch (Throwable ignored) {}

        try {
            SharedPreferences sp = DesktopState.prefs(c);
            String pick = sp.getString(DesktopState.K_PICK, "");
            String source = sp.getString(DesktopState.K_SOURCE, "");
            if (source == null || source.isEmpty()) source = "算力预测";
            if (pick == null || pick.isEmpty()) {
                v.setTextViewText(R.id.widget_title, "预测系统");
                v.setTextViewText(R.id.widget_main, "等待数据");
                v.setTextColor(R.id.widget_main, COLOR_DEFAULT);
                v.setTextViewText(R.id.widget_sub, "打开 App 开始预测");
                v.setViewVisibility(R.id.widget_score, android.view.View.GONE);
                return v;
            }
            boolean red = "red".equals(pick);
            String pickLabel = sp.getString(DesktopState.K_PICK_LABEL, red ? "红大" : "蓝大");
            String otherLabel = sp.getString(DesktopState.K_OTHER_LABEL, red ? "蓝大" : "红大");
            float pickProb = sp.getFloat(DesktopState.K_PICK_PROB, 0f);
            float otherProb = sp.getFloat(DesktopState.K_OTHER_PROB, 0f);
            long time = sp.getLong(DesktopState.K_TIME, 0L);

            v.setTextViewText(R.id.widget_title, "预测系统 · " + source);
            v.setTextViewText(R.id.widget_main, pickLabel + " " + pct(pickProb));
            v.setTextColor(R.id.widget_main, red ? COLOR_RED : COLOR_BLUE);
            String sub = otherLabel + " " + pct(otherProb);
            if (time > 0) {
                try {
                    sub += " · " + new SimpleDateFormat("HH:mm", Locale.US).format(new Date(time));
                } catch (Throwable ignored) {}
            }
            v.setTextViewText(R.id.widget_sub, sub);
            // 最新一期比分：左蓝右红（如 6:9）。RemoteViews 用不了 Spannable，
            // 所以拆成两个 TextView 分别着色，无数据时一起隐藏。
            int lastBlue = sp.getInt(DesktopState.K_LAST_BLUE, -1);
            int lastRed = sp.getInt(DesktopState.K_LAST_RED, -1);
            if (lastBlue >= 0 && lastRed >= 0) {
                v.setViewVisibility(R.id.widget_score, android.view.View.VISIBLE);
                v.setTextViewText(R.id.widget_score_blue, String.valueOf(lastBlue));
                v.setTextViewText(R.id.widget_score_red, String.valueOf(lastRed));
            } else {
                v.setViewVisibility(R.id.widget_score, android.view.View.GONE);
            }
        } catch (Throwable ignored) {}
        return v;
    }

    private static String pct(float v) {
        return String.format(Locale.US, "%.1f%%", Math.max(0f, Math.min(100f, v)));
    }
}
