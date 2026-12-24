package com.example.datamonitor;

import android.content.Intent;
import android.os.Bundle;
import android.webkit.WebView;

import androidx.activity.OnBackPressedCallback;

import com.getcapacitor.Bridge;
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
        // 接管返回键 / 全面屏侧滑：弹窗打开时只关弹窗，不退 App
        installBackHandler();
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
        // 恢复预览图回传（后台时为了省内存不发大图）
        ScreenCapturePlugin.setAppVisible(true);
    }

    @Override
    public void onPause() {
        super.onPause();
        // 切到目标软件/桌面：若悬浮窗开关打开且有权限，立即显示最新倾向与概率
        PredictOverlay.setAppForeground(getApplicationContext(), false);
        // 后台停发预览大图：每帧两张 base64 JPEG 会持续吃内存，久留容易被系统回收
        ScreenCapturePlugin.setAppVisible(false);
        // 悬浮窗开着时向系统「表明态度」：这个进程不能随手回收。
        // 不是隐藏后台运行——只追加一个可回收的优先级提示，系统内存紧张时
        // 仍可回收，但不会像普通后台页那样被最先清掉。
        if (DesktopState.isOverlayEnabled(getApplicationContext())) {
            ScreenCapturePlugin.keepAliveFor(getApplicationContext());
        }
    }

  /** 防止连按两次返回时并发走两遍判定 */
  private boolean handlingBack = false;

  /**
   * 安装返回键处理器。
   *
   * BridgeActivity 原本没接管返回键，所以任何弹窗打开时按返回都会直接退出 App
   *（点开「检查更新」看到新版本说明，一按返回整个应用就没了）。
   *
   * 用 OnBackPressedCallback 而不是覆写 onBackPressed：这是官方推荐入口，
   * 既覆盖普通返回键与全面屏侧滑（当前未 opt-in 预测性返回，系统仍走
   * onBackPressed → dispatcher），将来 manifest 打开 enableOnBackInvokedCallback
   * 也能继续生效；覆写 onBackPressed 在那种情况下会失效。
   *
   * Web 层（app.js 的 BackNav）是「当前有几层可退」的唯一权威：它维护栈、压占位
   * history 记录、并在 popstate 里关层。所以这里不自己猜，直接问它 ——
   * window.__dmBackHandle() 返回 true 表示已消费（关掉一层，或正在下载不许关），
   * 返回 false 表示确实到底了，才真正退出。
   *
   * 为什么不用 canGoBack()：Web 关闭某层时会 history.back() 弹掉占位记录，
   * 而 history.back() 是异步的，在它生效前的窗口里 canGoBack() 仍为 true；
   * 此时按返回会退到一条已经没有层的记录上，表现为「按一次没反应」。
   * 也不能在 UI 线程里同步等 evaluateJavascript 回调（回调本身就排在 UI 线程）。
   */
  private void installBackHandler() {
    getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
      @Override
      public void handleOnBackPressed() {
        delegateBackToWeb(this);
      }
    });
  }

  private void delegateBackToWeb(final OnBackPressedCallback cb) {
    if (handlingBack) return;
    Bridge bridge;
    try {
      bridge = getBridge();
    } catch (Throwable e) {
      bridge = null;
    }
    final WebView wv = bridge == null ? null : bridge.getWebView();
    if (wv == null) {
      exitByBack(cb);
      return;
    }
    handlingBack = true;
    try {
      wv.evaluateJavascript(
          "(function(){try{return window.__dmBackHandle&&window.__dmBackHandle()?'1':'0'}catch(e){return '0'}})()",
          new android.webkit.ValueCallback<String>() {
            @Override
            public void onReceiveValue(String v) {
              handlingBack = false;
              // 返回 "0" 才是真的到底；Web 侧入口缺失时（旧缓存页面）按「已消费」
              // 保守处理，避免升级后首次进入按返回被直接杀掉。
              if (v == null || v.indexOf('0') < 0) return;
              exitByBack(cb);
            }
          });
    } catch (Throwable e) {
      handlingBack = false;
      exitByBack(cb);
    }
  }

  /** 让出这次返回：临时关掉自己的拦截，交回系统默认行为（退出 App） */
  private void exitByBack(OnBackPressedCallback cb) {
    try {
      cb.setEnabled(false);
      getOnBackPressedDispatcher().onBackPressed();
    } catch (Throwable ignored) {
    } finally {
      try { cb.setEnabled(true); } catch (Throwable ignored) {}
    }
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
