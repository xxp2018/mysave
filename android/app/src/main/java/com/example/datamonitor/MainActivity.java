package com.example.datamonitor;

import android.content.Intent;
import android.os.Bundle;

import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    @Override
    public void onCreate(Bundle savedInstanceState) {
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
