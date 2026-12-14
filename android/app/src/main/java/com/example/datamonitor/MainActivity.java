package com.example.datamonitor;

import android.os.Bundle;
import android.view.WindowManager;

import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(ScreenCapturePlugin.class);
        registerPlugin(DataFilePlugin.class);
        super.onCreate(savedInstanceState);
        keepScreenOn();
    }

    @Override
    public void onResume() {
        super.onResume();
        // 部分定制 ROM 在 onPause 后会清掉窗口标记，回到前台补一次
        keepScreenOn();
    }

    /**
     * 应用在前台期间不自动熄屏。
     *
     * 这是窗口级标记（FLAG_KEEP_SCREEN_ON），不是系统全局设置：只对本应用窗口生效，
     * 不会改动系统的「休眠时间」。Activity 销毁（退出应用 / 从最近任务划掉）时窗口
     * 随之销毁，标记自动失效，屏幕恢复正常自动熄屏 —— 正好是「软件打开就常亮、
     * 软件关闭就恢复」。
     *
     * 切到别的应用（例如回到被采集的目标软件）时窗口标记不再管那块界面，那段时间由
     * CaptureService 的唤醒锁负责，见 CaptureService#acquireScreenOn。
     */
    private void keepScreenOn() {
        try {
            getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        } catch (Throwable ignored) {
        }
    }
}
