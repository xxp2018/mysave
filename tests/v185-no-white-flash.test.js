/* v1.85：悬浮窗切回白屏修复 + 前台服务保活 + 泄漏静态审计
 * 只做静态断言（离线环境无法编译 / 无法跑 LeakCanary），把关键约束钉住：
 *   1) 启动主题 / 窗口底色不再用整张白底 splash，接入系统 SplashScreen，底色与浅色皮肤一致
 *   2) 换肤时把底色同步给原生并落盘，onSaveInstanceState / onCreate 能恢复
 *   3) 保活服务通知 ID 不与采集告警撞号，服务重启时用 Application Context 重挂悬浮窗
 *   4) 插件销毁时清静态引用（否则 Plugin→Bridge→Activity/WebView 泄漏）
 *   5) 无桥期间的 captureData 先入队、桥恢复后补发；JS 回调异常不中断后续帧
 */
const fs = require('fs');
const path = require('path');
const assert = require('assert');

const ROOT = path.resolve(__dirname, '..');
const read = f => fs.readFileSync(path.join(ROOT, f), 'utf8');

const styles = read('android/app/src/main/res/values/styles.xml');
const colors = read('android/app/src/main/res/values/colors.xml');
const mainAct = read('android/app/src/main/java/com/example/datamonitor/MainActivity.java');
const plugin = read('android/app/src/main/java/com/example/datamonitor/ScreenCapturePlugin.java');
const keepAlive = read('android/app/src/main/java/com/example/datamonitor/OverlayKeepAliveService.java');
const capture = read('android/app/src/main/java/com/example/datamonitor/CaptureService.java');
const overlay = read('android/app/src/main/java/com/example/datamonitor/PredictOverlay.java');
const nativeJs = read('js/native.js');
const storeJs = read('js/store.js');

const results = [];
function check(name, fn) {
  try { fn(); results.push({ name, ok: true }); console.log('  PASS  ' + name); }
  catch (e) { results.push({ name, ok: false, detail: e.message }); console.log('  FAIL  ' + name + ' — ' + e.message); }
}

/* ---------- 1. 主题 / SplashScreen / 窗口底色 ---------- */
check('colors.xml 定义 app_window_bg = #f2f4f8（与浅色皮肤 --bg 一致）', () => {
  assert.ok(/<color name="app_window_bg">#f2f4f8<\/color>/.test(colors), '未找到 app_window_bg');
});

check('AppTheme.NoActionBar 设置 windowBackground / colorBackground 为 app_window_bg', () => {
  const m = styles.match(/<style name="AppTheme\.NoActionBar"[\s\S]*?<\/style>/);
  assert.ok(m, '未找到 AppTheme.NoActionBar');
  assert.ok(m[0].includes('android:windowBackground">@color/app_window_bg'), '缺 android:windowBackground');
  assert.ok(m[0].includes('android:colorBackground">@color/app_window_bg'), '缺 android:colorBackground');
});

check('AppTheme.NoActionBarLaunch 接入 Theme.SplashScreen，不再用整张白底 @drawable/splash', () => {
  const m = styles.match(/<style name="AppTheme\.NoActionBarLaunch"[\s\S]*?<\/style>/);
  assert.ok(m, '未找到 AppTheme.NoActionBarLaunch');
  const body = m[0];
  assert.ok(body.includes('Theme.SplashScreen'), '父主题不是 Theme.SplashScreen');
  // v1.87 起启动窗口改为透明（皮肤底色运行期才确定，见 MainActivity.onCreate 在 super 之前写窗口底色）
  assert.ok(body.includes('windowSplashScreenBackground">@android:color/transparent'), '启动窗口背景应为透明');
  assert.ok(body.includes('postSplashScreenTheme">@style/AppTheme.NoActionBar'), '缺 postSplashScreenTheme');
  // v1.89 起启动窗口的 windowBackground 也改透明（系统在任务切换时用它做启动窗口底色，写死浅色会在深色皮肤下闪白）
  assert.ok(body.includes('android:windowBackground">@android:color/transparent'), '启动窗口 windowBackground 应为透明');
  assert.ok(!/@drawable\/splash/.test(body), '仍在引用白底 splash 图');
});

check('MainActivity 调用 SplashScreen.installSplashScreen 且异常不外抛', () => {
  assert.ok(/import androidx\.core\.splashscreen\.SplashScreen;/.test(mainAct), '未 import SplashScreen');
  assert.ok(/SplashScreen\.installSplashScreen\(this\)/.test(mainAct), '未调用 installSplashScreen');
  assert.ok(/try\s*\{\s*SplashScreen\.installSplashScreen\(this\);\s*\}\s*catch/.test(mainAct), 'installSplashScreen 未包 try/catch');
});

/* ---------- 2. 底色同步 / 保存 / 恢复 ---------- */
check('MainActivity 保存与恢复底色（prefs + savedInstanceState）', () => {
  assert.ok(/UI_PREFS\s*=\s*"predict_ui"/.test(mainAct), '缺 UI_PREFS');
  assert.ok(/K_UI_BG\s*=\s*"window_bg"/.test(mainAct), '缺 K_UI_BG');
  assert.ok(/STATE_UI_BG\s*=\s*"dm_ui_bg"/.test(mainAct), '缺 STATE_UI_BG');
  assert.ok(/static void saveUiBg\(/.test(mainAct), '缺 saveUiBg');
  assert.ok(/onSaveInstanceState\(Bundle/.test(mainAct), '未覆写 onSaveInstanceState');
  assert.ok(/getString\(STATE_UI_BG\)/.test(mainAct), 'onCreate 未优先读 savedInstanceState');
  assert.ok(/savedBgHex\(this\)/.test(mainAct), 'onCreate 未回退读 prefs');
});

check('底色校验只接受 #rrggbb，避免非法值写进 Window', () => {
  assert.ok(/isValidBgColor\(String hex\)/.test(mainAct), '缺 isValidBgColor');
  assert.ok(mainAct.includes('"^#[0-9a-fA-F]{6}$"'), '正则不是严格的 #rrggbb');
});

check('换肤时同步底色：store.applyTheme → NativeCapture.setUiBackground', () => {
  const m = storeJs.match(/function applyTheme\([\s\S]*?\n  \}/);
  assert.ok(m, '未找到 applyTheme');
  assert.ok(/NativeCapture\.setUiBackground\(bgColor\)/.test(m[0]), 'applyTheme 未同步底色');
  ['#060a16', '#0b1024', '#f3ece2', '#fffdf0', '#0f1219', '#f2f4f8'].forEach(c => {
    assert.ok(m[0].includes(c) || storeJs.includes(c), '缺少皮肤底色 ' + c);
  });
});

check('native.js 暴露 setUiBackground 并调用插件方法', () => {
  assert.ok(/setUiBackground:\s*function \(o\) \{ return call\('setUiBackground', o \|\| \{\}\); \}/.test(nativeJs), 'getPlugin 未声明 setUiBackground');
  assert.ok(/function setUiBackground\(color\)/.test(nativeJs), '未定义 setUiBackground');
  assert.ok(/setUiBackground:\s*setUiBackground/.test(nativeJs), '未导出 setUiBackground');
});

check('ScreenCapturePlugin.setUiBackground 委托 MainActivity.saveUiBg', () => {
  assert.ok(/public void setUiBackground\(PluginCall call\)/.test(plugin), '缺 @PluginMethod setUiBackground');
  assert.ok(/MainActivity\.isValidBgColor\(color\)/.test(plugin), '未校验颜色');
  assert.ok(/MainActivity\.saveUiBg\(ctx, color\)/.test(plugin), '未调用 saveUiBg');
});

/* ---------- 3. 前台服务保活 ---------- */
check('保活通知 ID 9104，不与 CaptureService 的 9101/9102 撞号', () => {
  const kaId = parseInt((keepAlive.match(/NOTIF_ID\s*=\s*(\d+)/) || [])[1], 10);
  assert.strictEqual(kaId, 9104, 'OverlayKeepAliveService.NOTIF_ID=' + kaId);
  const ids = (capture.match(/NOTIF_ID\s*=\s*(\d+)/g) || []).map(s => parseInt(s.replace(/\D/g, ''), 10));
  const alertIds = (capture.match(/ALERT_NOTIF_ID\s*=\s*(\d+)/g) || []).map(s => parseInt(s.replace(/\D/g, ''), 10));
  assert.ok(!ids.includes(kaId) && !alertIds.includes(kaId), 'CaptureService 仍占用 9104');
});

check('保活服务 onStartCommand 用 Application Context 重挂悬浮窗', () => {
  assert.ok(/startForeground\(/.test(keepAlive), '未 startForeground');
  assert.ok(/PredictOverlay\.refresh\(getApplicationContext\(\)\)/.test(keepAlive), 'onStartCommand 未重挂悬浮窗');
});

check('悬浮窗 Window 用 Application Context 创建（不持有 Activity）', () => {
  assert.ok(/getApplicationContext\(\)/.test(overlay), '同文件缺少 getApplicationContext');
  assert.ok(!/new PredictOverlay\(\s*(this|activity|Activity)/.test(overlay), '不得用 Activity 构造');
  assert.ok(/Application/.test(overlay), '字段类型不是 Application/Context');
});

/* ---------- 4. 无桥期间补发数据 + 泄漏 ---------- */
check('无桥期间采集数据入队、插件 load 时补发（上限 100）', () => {
  assert.ok(/MAX_PENDING_DATA\s*=\s*100/.test(plugin), '缺 MAX_PENDING_DATA');
  assert.ok(/flushPendingData\(this\)/.test(plugin), 'load() 未补发待发数据');
  assert.ok(/PENDING_DATA\.add\(/.test(plugin), 'emitData 未入队');
  assert.ok(/PENDING_DATA\.remove\(0\)/.test(plugin), '入队未按上限丢最旧');
});

check('emitData 在 safeNotify 失败时回退入队', () => {
  const m = plugin.match(/void emitData\([\s\S]*?\n    \}/);
  assert.ok(m, '未找到 emitData');
  assert.ok(/if \(!safeNotify\("captureData", d\)\) \{/.test(m[0]), 'emitData 未判断 safeNotify 返回值');
  assert.ok(/boolean safeNotify\(/.test(plugin), 'safeNotify 未返回 boolean');
});

check('插件销毁时清静态引用 current 与待决 PluginCall（断 Activity 泄漏链）', () => {
  assert.ok(/protected void handleOnDestroy\(\)/.test(plugin), '未覆写 handleOnDestroy');
  const m = plugin.match(/protected void handleOnDestroy\(\)[\s\S]*?\n    \}/);
  assert.ok(m, '未找到 handleOnDestroy 方法体');
  assert.ok(/if \(current == this\) current = null;/.test(m[0]), '未清 current');
  assert.ok(/pendingPermission = null;/.test(m[0]) && /pendingSelect = null;/.test(m[0]), '未清待决 call');
  assert.ok(/load\(\)[\s\S]*?current = this;/.test(plugin), 'load 未重新赋值 current');
});

check('PredictOverlay.detach 先移除 reapply 定时回调并清引用', () => {
  const m = overlay.match(/private void detach\(\)[\s\S]*?\n    \}/);
  assert.ok(m, '未找到 detach');
  const body = m[0];
  assert.ok(body.indexOf('removeCallbacks(reapply)') >= 0, 'detach 未移除 reapply 回调');
  assert.ok(body.indexOf('removeCallbacks(reapply)') < body.indexOf('if (!attached'), 'removeCallbacks 必须在提前返回之前');
  assert.ok(/wm = null;/.test(body), 'detach 未清 wm');
  assert.ok(/lp = null;/.test(body), 'detach 未清 lp');
});

check('captureData 的 JS 回调包 try/catch，单帧渲染异常不中断后续帧', () => {
  // v1.89 起两条通道（notifyListeners + bridge.eval）共用 handleCaptureData，try/catch 在它里面
  const m = nativeJs.match(/function handleCaptureData\(d\) \{[\s\S]*?\n  \}/);
  assert.ok(m, '未找到 handleCaptureData');
  assert.ok(/try \{ onData\(/.test(m[0]) && /catch \(e\)/.test(m[0]), '未包 try/catch');
  assert.ok(/addListener\('captureData', function \(d\) \{[\s\S]{0,80}handleCaptureData\(d\)/.test(nativeJs), '监听未走 handleCaptureData');
});

const pass = results.filter(x => x.ok).length;
console.log(`\n===== ${pass}/${results.length} PASS =====`);
process.exitCode = pass === results.length ? 0 : 1;
