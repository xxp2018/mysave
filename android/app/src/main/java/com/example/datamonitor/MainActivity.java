package com.example.datamonitor;

import android.content.Intent;
import android.os.Bundle;

import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    private static volatile MainActivity current;

    /** 供原生浮层主动通知 Web 层（如悬浮窗被用户点 × 关闭） */
    public static MainActivity current() { return current; }

    @Override
    public void onCreate(Bundle savedInstanceState) {
        current = this;
        registerPlugin(ScreenCapturePlugin.class);
        registerPlugin(DataFilePlugin.class);
        registerPlugin(AppUpdaterPlugin.class);
        super.onCreate(savedInstanceState);
        // 冷启动时若来自「分享 / 用其他应用打开」，先记录待导入文件，页面加载后由 JS 拉取
        DataFilePlugin.setPendingShare(getIntent());
        // 不再给窗口加 FLAG_KEEP_SCREEN_ON：
        // 现在只有「采集中」才保持常亮，由 CaptureService 在进入采集模式时持有
        // 屏幕级唤醒锁实现（见 CaptureService#acquireScreenOn），停止采集即释放。
        // 打开应用但没开始采集时，按系统休眠时间正常熄屏。
    }

    @Override
    public void onResume() {
        super.onResume();
        current = this;
        // 回到本应用：实时悬浮窗自动收起（首页已有同样内容）；切出去时再出现
        PredictOverlay.setAppForeground(getApplicationContext(), true);
    }

    @Override
    public void onPause() {
        super.onPause();
        // 切到目标软件/桌面：若悬浮窗开关打开且有权限，立即显示最新倾向与概率
        PredictOverlay.setAppForeground(getApplicationContext(), false);
    }

    @Override
    public void onDestroy() {
        if (current == this) current = null;
        super.onDestroy();
    }

    @Override
    public void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        if (intent == null) return;
        setIntent(intent);
        // 已运行时再次收到分享：记录文件并通知页面立即取走
        DataFilePlugin.setPendingShare(intent);
        try {
            if (getBridge() != null) {
                getBridge().eval("window.dispatchEvent(new Event('dm-shared-file'))", null);
            }
        } catch (Throwable ignored) {}
    }
}
