package com.example.datamonitor;

import android.content.Context;
import android.content.Intent;
import android.graphics.Color;
import android.graphics.drawable.ColorDrawable;
import android.os.Bundle;
import android.webkit.WebView;

import androidx.activity.OnBackPressedCallback;
import androidx.core.splashscreen.SplashScreen;

import com.getcapacitor.Bridge;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    private static volatile MainActivity current;

    /** 界面底色（随皮肤变化）：native 用来画启动窗口/WebView 底，避免白屏闪烁 */
    private static final String UI_PREFS = "predict_ui";
    private static final String K_UI_BG = "window_bg";
    private static final String DEFAULT_BG = "#f2f4f8";
    private static final String STATE_UI_BG = "dm_ui_bg";

    /** 供原生浮层主动通知 Web 层（如悬浮窗被用户点 × 关闭） */
    public static MainActivity current() { return current; }

    static boolean isValidBgColor(String hex) {
        return hex != null && hex.matches("^#[0-9a-fA-F]{6}$");
    }

    private static String savedBgHex(Context c) {
        try {
            Context app = c.getApplicationContext();
            String s = app.getSharedPreferences(UI_PREFS, Context.MODE_PRIVATE).getString(K_UI_BG, DEFAULT_BG);
            return isValidBgColor(s) ? s : DEFAULT_BG;
        } catch (Throwable t) {
            return DEFAULT_BG;
        }
    }

    private static int savedBgColor(Context c) {
        try {
            return Color.parseColor(savedBgHex(c));
        } catch (Throwable t) {
            return 0xFFF2F4F8;
        }
    }

    /**
     * JS 皮肤切换时把当前页面背景色写进来：
     *  1) 落盘，下次冷启动 / Activity 重建时窗口与 WebView 先铺同色底，不再闪白；
     *  2) 当前 Activity 活着就立刻同步窗口底与 WebView 底色（无需重建 Activity）。
     */
    static void saveUiBg(Context c, final String hex) {
        if (!isValidBgColor(hex)) return;
        try {
            Context app = c.getApplicationContext();
            app.getSharedPreferences(UI_PREFS, Context.MODE_PRIVATE)
                    .edit().putString(K_UI_BG, hex).apply();
        } catch (Throwable ignored) {}
        final MainActivity act = current;
        if (act == null) return;
        try {
            final int color = Color.parseColor(hex);
            act.runOnUiThread(new Runnable() {
                @Override public void run() {
                    try {
                        if (act.getWindow() != null) {
                            act.getWindow().setBackgroundDrawable(new ColorDrawable(color));
                        }
                        if (act.getBridge() != null && act.getBridge().getWebView() != null) {
                            act.getBridge().getWebView().setBackgroundColor(color);
                        }
                    } catch (Throwable ignored) {}
                }
            });
        } catch (Throwable ignored) {}
    }

    @Override
    public void onCreate(Bundle savedInstanceState) {
        // 必须先于 super.onCreate 安装系统 SplashScreen（Android 12+ 用系统启动画面，
        // 低版本用兼容实现）：冷启动 / Activity 重建时先用页面同色底顶住，不再闪白。
        try { SplashScreen.installSplashScreen(this); } catch (Throwable ignored) {}
        // 窗口底色要在 super.onCreate 之前就设好：Activity 重建时第一帧窗口由这里决定，
        // 放在 super 之后会先露出一帧主题默认底色（旧版本「切回 App 闪白」的来源之一）。
        try {
            String bgEarly = (savedInstanceState != null && isValidBgColor(savedInstanceState.getString(STATE_UI_BG)))
                    ? savedInstanceState.getString(STATE_UI_BG) : savedBgHex(this);
            if (isValidBgColor(bgEarly) && getWindow() != null) {
                getWindow().setBackgroundDrawable(new ColorDrawable(Color.parseColor(bgEarly)));
            }
        } catch (Throwable ignored) {}
        current = this;
        registerPlugin(ScreenCapturePlugin.class);
        registerPlugin(DataFilePlugin.class);
        registerPlugin(AppUpdaterPlugin.class);
        super.onCreate(savedInstanceState);
        // v2.34：应用启动即在后台预热 PP-OCRv6 small 主引擎（拷贝模型 + 加载 MNN），
        // 不阻塞启动，诊断页也能尽快显示「就绪」；失败时自动回退 ML Kit/Tesseract。
        try { PpOcrDigitRecognizer.warmupAsync(getApplicationContext()); } catch (Throwable ignored) {}

        // 窗口 + WebView 底色对齐当前皮肤（优先本次重建保存的颜色，其次落盘的皮肤色）。
        // 放在 super.onCreate 之后：此时 BridgeActivity 已完成 setTheme/setContentView 与 WebView 创建。
        try {
            String bgHex = (savedInstanceState != null && isValidBgColor(savedInstanceState.getString(STATE_UI_BG)))
                    ? savedInstanceState.getString(STATE_UI_BG) : savedBgHex(this);
            if (isValidBgColor(bgHex)) {
                int bg = Color.parseColor(bgHex);
                if (getWindow() != null) getWindow().setBackgroundDrawable(new ColorDrawable(bg));
                if (getBridge() != null && getBridge().getWebView() != null) {
                    getBridge().getWebView().setBackgroundColor(bg);
                }
            }
        } catch (Throwable ignored) {}

        // 悬浮窗开着时把「前台保活 + 悬浮窗承载」服务拉起：在前台调用 startForegroundService
        // 不受 Android 12+ 后台启动前台服务限制；切到后台后由服务持有进程优先级。
        try {
            if (DesktopState.isOverlayEnabled(getApplicationContext())) {
                OverlayKeepAliveService.sync(getApplicationContext());
            }
        } catch (Throwable ignored) {}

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
    public void onSaveInstanceState(Bundle outState) {
        super.onSaveInstanceState(outState);
        // 业务数据（记录、设置、预测缓存）都在 Web 层 localStorage，重建后 init 自动读回；
        // 原生侧只需把「当前界面底色」带过去，重建第一帧就能贴合同一皮肤。
        try { outState.putString(STATE_UI_BG, savedBgHex(this)); } catch (Throwable ignored) {}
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
        // 诊断（v1.87）：采集中 Activity 被系统回收（后台内存回收 / 开发者选项「不保留活动」）。
        // 这种情况下 WebView 已销毁、JS 不再推送，悬浮窗改由原生兜底续读；回到 App 后补发队列数据。
        try {
            if (ScreenCapturePlugin.isCapturing()) {
                DesktopState.notePageReclaimed(getApplicationContext());
            }
        } catch (Throwable ignored) {}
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
