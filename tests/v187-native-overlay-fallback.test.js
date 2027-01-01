/* v1.87 回归：页面被系统回收后悬浮窗由原生兜底续读 + 启动窗口不再闪白
 *
 * 现象：悬浮窗跑几期停更，切回 App 又恢复正常、数据一条不少。
 * 根因：采集中 Activity 在后台被系统回收 → WebView 销毁 → JS 不再推 updateDesktopForecast，
 *      悬浮窗（Application Context + 前台服务托管）还在但只能停在旧数据；
 *      回到 App 时页面重建，flushPendingData 把暂存队列补发，所以数据都在。
 *
 * 断言：
 *  1) emitData 在 safeNotify 失败时入队 + 调 nativeOverlayFallback；
 *  2) nativeOverlayFallback 用 ScreenCaptureManager.appContext()，更新 DesktopState 并刷新悬浮窗；
 *  3) DesktopState.appendNativeCapture 只更新期号/比分/命中记录，不动 pick/概率；
 *  4) 回收诊断：MainActivity.onDestroy 记数、flushPendingData 记补发、getDiag 暴露；
 *  5) 启动窗口透明 + onCreate 在 super 之前写窗口底色；
 *  6) JS 端把回收次数记进日志（只记一次）。
 */
const fs = require('fs');
const path = require('path');
const assert = require('assert');

const ROOT = path.resolve(__dirname, '..');
const read = f => fs.readFileSync(path.join(ROOT, f), 'utf8');

const plugin = read('android/app/src/main/java/com/example/datamonitor/ScreenCapturePlugin.java');
const desktop = read('android/app/src/main/java/com/example/datamonitor/DesktopState.java');
const mgr = read('android/app/src/main/java/com/example/datamonitor/ScreenCaptureManager.java');
const mainAct = read('android/app/src/main/java/com/example/datamonitor/MainActivity.java');
const styles = read('android/app/src/main/res/values/styles.xml');
const appjs = read('js/app.js');

const results = [];
function check(name, fn) {
  try { fn(); results.push({ name, ok: true }); console.log('  PASS  ' + name); }
  catch (e) { results.push({ name, ok: false, detail: e.message }); console.log('  FAIL  ' + name + ' — ' + e.message); }
}

/* ---------- 1. emitData 兜底链路 ---------- */
check('emitData：safeNotify 失败时入队；无论成功与否都走原生实时刷新', () => {
  const m = plugin.match(/public static void emitData\(int red, int blue, long timeMs, String issue\) \{[\s\S]*?\n    \}/);
  assert.ok(m, '未找到 emitData');
  const body = m[0];
  assert.ok(/if \(!safeNotify\("captureData", d\)\) \{/.test(body), 'emitData 未判断 safeNotify 返回值');
  assert.ok(/PENDING_DATA\.add\(d\)/.test(body), '未入队');
  assert.ok(/nativeLiveUpdate\(red, blue, issue\)/.test(body), '未调用 nativeLiveUpdate');
});

check('nativeLiveUpdate：取 appContext、同期去重、判定命中、刷新悬浮窗', () => {
  const m = plugin.match(/private static void nativeLiveUpdate\(int red, int blue, String issue\) \{[\s\S]*?\n    \}/);
  assert.ok(m, '未找到 nativeLiveUpdate');
  const body = m[0];
  assert.ok(/ScreenCaptureManager\.get\(\)\.appContext\(\)/.test(body), '未取 appContext');
  assert.ok(/iss\.equals\(lastLiveIssue\)/.test(body), '缺同期去重');
  assert.ok(/DesktopState\.getPick\(app\)/.test(body), '未取最后一次预测倾向');
  assert.ok(/actual\.equals\(pick\) \? "hit" : "miss"/.test(body), '命中判定口径不对');
  assert.ok(/"tie"\.equals\(actual\)\) hit = "tie"/.test(body), '和局未按 tie 处理');
  assert.ok(/DesktopState\.appendNativeCapture\(app, iss, blue, red, hit, actual\)/.test(body), '未写入 DesktopState');
  assert.ok(/PredictOverlay\.refresh\(app\)/.test(body), '未刷新悬浮窗');
  // 与 js/stats.js judge 同口径：red > blue → 红侧
  assert.ok(/String actual = red > blue \? "red" : \(blue > red \? "blue" : "tie"\)/.test(body), '红蓝判定不一致');
});

check('ScreenCaptureManager 暴露 appContext()', () => {
  assert.ok(/Context appContext\(\) \{ return appCtx; \}/.test(mgr), '缺 appContext()');
});

/* ---------- 2. DesktopState 原生兜底写入 ---------- */
check('appendNativeCapture 只更新期号/比分/命中，不碰 pick 与概率', () => {
  const m = desktop.match(/static boolean appendNativeCapture\([\s\S]*?\n    \}/);
  assert.ok(m, '未找到 appendNativeCapture');
  const body = m[0];
  assert.ok(/putString\(K_LAST_ISSUE, issue\)/.test(body), '未更新期号');
  assert.ok(/putInt\(K_LAST_BLUE, blue\)\.putInt\(K_LAST_RED, red\)/.test(body), '未更新比分');
  assert.ok(/putString\(K_RECENT, next\.toString\(\)\)/.test(body), '未更新前六期命中记录');
  assert.ok(!/K_PICK_PROB/.test(body) && !/K_PICK,/.test(body), '不应改动预测倾向/概率');
  assert.ok(/next\.length\(\) < RECENT_MAX/.test(body), '命中记录未按 RECENT_MAX 限制条数（v2.20：与 JS/悬浮窗统一 6 条）');
  assert.ok(/issue\.equals\(old\.optString\("issue", ""\)\)/.test(body), '同期号未去重');
});

check('DesktopState 新增 getPick / getLastIssue / 回收诊断计数', () => {
  assert.ok(/static String getPick\(Context c\)/.test(desktop));
  assert.ok(/static String getLastIssue\(Context c\)/.test(desktop));
  assert.ok(/static void notePageReclaimed\(Context c\)/.test(desktop) && /page_reclaim_count/.test(desktop));
  assert.ok(/static int getPageReclaimCount\(Context c\)/.test(desktop));
  assert.ok(/static void notePendingFlushed\(Context c, int n\)/.test(desktop) && /pending_flushed_count/.test(desktop));
  assert.ok(/static int getPendingFlushed\(Context c\)/.test(desktop));
});

/* ---------- 3. 回收诊断 ---------- */
check('MainActivity.onDestroy 在采集中被回收时记一次数', () => {
  const m = mainAct.match(/public void onDestroy\(\) \{[\s\S]*?\n    \}/);
  assert.ok(m, '未找到 onDestroy');
  assert.ok(/if \(ScreenCapturePlugin\.isCapturing\(\)\)/.test(m[0]) && /DesktopState\.notePageReclaimed\(/.test(m[0]), '未记录页面回收');
});

check('flushPendingData 记录补发期数', () => {
  const m = plugin.match(/private static void flushPendingData\(ScreenCapturePlugin p\) \{[\s\S]*?\n    \}/);
  assert.ok(m, '未找到 flushPendingData');
  assert.ok(/DesktopState\.notePendingFlushed\(c, copy\.size\(\)\)/.test(m[0]), '未记补发期数');
});

check('getDiag 暴露 pageReclaimed / pendingFlushed', () => {
  assert.ok(/r\.put\("pageReclaimed", DesktopState\.getPageReclaimCount\(c\)\)/.test(plugin));
  assert.ok(/r\.put\("pendingFlushed", DesktopState\.getPendingFlushed\(c\)\)/.test(plugin));
});

check('JS：回收次数写进日志（只记一次）并显示在采集健康面板', () => {
  assert.ok(/localStorage\.getItem\('dm\.reclaimLogged'\)/.test(appjs), '缺去重标记');
  assert.ok(/后台期间页面被系统回收 ' \+ rc \+ ' 次/.test(appjs), '缺日志文案');
  assert.ok(/diagLine\('后台页面回收'/.test(appjs), '采集健康面板缺一行');
});

/* ---------- 4. 启动窗口不闪白 ---------- */
check('启动主题的 splash 背景 / 图标均为透明（皮肤色运行期决定）', () => {
  const m = styles.match(/<style name="AppTheme\.NoActionBarLaunch"[\s\S]*?<\/style>/);
  assert.ok(m, '未找到启动主题');
  const body = m[0];
  assert.ok(/windowSplashScreenBackground">@android:color\/transparent/.test(body), 'splash 背景不是透明');
  assert.ok(/windowSplashScreenAnimatedIcon">@android:color\/transparent/.test(body), 'splash 图标不是透明');
  assert.ok(/postSplashScreenTheme">@style\/AppTheme\.NoActionBar/.test(body), '缺 postSplashScreenTheme');
});

check('MainActivity.onCreate 在 super.onCreate 之前写入窗口底色', () => {
  const idx = mainAct.indexOf('public void onCreate(Bundle savedInstanceState)');
  assert.ok(idx > 0, '未找到 onCreate');
  const body = mainAct.slice(idx, mainAct.indexOf('super.onCreate(savedInstanceState);', idx) + 34);
  assert.ok(/SplashScreen\.installSplashScreen\(this\)/.test(body), 'installSplashScreen 不在 super 之前');
  assert.ok(/setBackgroundDrawable\(new ColorDrawable\(Color\.parseColor\(bgEarly\)\)\)/.test(body), '窗口底色未在 super 之前设置');
  assert.ok(body.indexOf('installSplashScreen') < body.lastIndexOf('super.onCreate(savedInstanceState)'), 'installSplashScreen 必须在 super 之前');
});

const pass = results.filter(x => x.ok).length;
console.log(`\n===== ${pass}/${results.length} PASS =====`);
process.exitCode = pass === results.length ? 0 : 1;
