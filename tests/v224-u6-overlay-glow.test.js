/* v2.24 悬浮窗终极6 四边红光 回归（只加发光机制，其他不变）：
 *  - JS：pushDesktopForecast 推 u6prob（取「算力预测」的 ultimate.prob），并纳入推送去重签名；
 *  - 原生：DesktopState 存取 u6_prob（0-100，越界/NaN 兜底归 0）；
 *         ScreenCapturePlugin 保存 u6prob；
 *         PredictOverlay 用 ViewOverlay 叠加 GlowView（不参与布局）画四边向内渐隐红光，
 *         阈值 >50 与 App 内 ultimate.hot 同口径，0.7s 0.30→0.92 脉动与 App u6EdgePulse 同节奏，
 *         尊重系统「减少动态效果」（静态 0.72），detach 各分支清理动画与视图。
 */
const fs = require('fs');
const path = require('path');
const assert = require('assert');

const ROOT = path.resolve(__dirname, '..');
const results = [];
function check(name, fn) {
  try { fn(); results.push({ name, ok: true }); console.log('  PASS  ' + name); }
  catch (e) { results.push({ name, ok: false }); console.log('  FAIL  ' + name + ' — ' + e.message); }
}

const appjs = fs.readFileSync(path.join(ROOT, 'js/app.js'), 'utf8');
const ds = fs.readFileSync(path.join(ROOT, 'android/app/src/main/java/com/example/datamonitor/DesktopState.java'), 'utf8');
const plugin = fs.readFileSync(path.join(ROOT, 'android/app/src/main/java/com/example/datamonitor/ScreenCapturePlugin.java'), 'utf8');
const overlay = fs.readFileSync(path.join(ROOT, 'android/app/src/main/java/com/example/datamonitor/PredictOverlay.java'), 'utf8');

check('JS：payload 带 u6prob 且取自算力预测的 ultimate.prob', () => {
  assert.ok(/u6prob: \+\(u6prob \* 100\)\.toFixed\(1\)/.test(appjs), 'payload 缺 u6prob');
  assert.ok(/var cf = \(source === 'calc' && f && f\.ultimate\) \? f : Predict\.currentForecast\(Store\.state\);/.test(appjs), 'u6 概率未取自算力预测');
  assert.ok(/payload\.u6prob\]\.join\('\|'\)/.test(appjs), 'u6prob 未纳入推送去重签名（过半阈值跨越不会触发推送）');
});

check('DesktopState：u6_prob 存取 + 越界/NaN 兜底', () => {
  assert.ok(ds.includes('K_U6 = "u6_prob"'), '缺少 K_U6');
  assert.ok(ds.includes('saveU6Prob') && ds.includes('getU6Prob'), '缺少存取方法');
  assert.ok(/if \(!\(prob >= 0f && prob <= 100f\)\) prob = 0f;/.test(ds), '越界/NaN 未兜底归 0');
});

check('ScreenCapturePlugin：读取 u6prob 并保存', () => {
  assert.ok(plugin.includes('d.optDouble("u6prob", 0.0)'), '未读取 u6prob');
  assert.ok(plugin.includes('DesktopState.saveU6Prob(ctx, u6prob)'), '未保存 u6prob');
  assert.ok(plugin.includes('Double.isNaN(u6)'), 'NaN 未兜底');
});

check('PredictOverlay：ViewOverlay 叠加、不参与布局', () => {
  assert.ok(overlay.includes('root.getOverlay().add(glowView)'), 'GlowView 未挂 ViewOverlay');
  assert.ok(overlay.includes('void fit(View host)') && overlay.includes('glowView.fit(v)'), '缺少随窗口布局同步边界');
  assert.ok(!/new LinearLayout\.LayoutParams\([\s\S]{0,80}glowView/.test(overlay), 'GlowView 不应参与布局');
});

check('PredictOverlay：四边渐隐红光 + 同色 + 按圆角裁剪', () => {
  assert.ok(overlay.includes('0xFFE5484D'), '红光颜色与 App rgba(229,72,77) 不一致');
  assert.ok((overlay.match(/LinearGradient\(/g) || []).length >= 4, '四边光带数量不足');
  assert.ok(overlay.includes('clipPath.addRoundRect') && overlay.includes('canvas.clipPath'), '未按窗口圆角裁剪');
});

check('PredictOverlay：>50 阈值 + 0.7s 脉动 + 减少动态效果静态 0.72', () => {
  assert.ok(overlay.includes('setU6Glow(DesktopState.getU6Prob(ctx) > 50f)'), '阈值与 App ultimate.hot（prob>0.5）不一致');
  assert.ok(/ValueAnimator\.ofFloat\(0\.30f, 0\.92f\)/.test(overlay), '脉动幅度与 App u6EdgePulse（0.30~0.92）不一致');
  assert.ok(/glowAnim\.setDuration\(700\)/.test(overlay), '脉动节奏与 App（0.7s）不一致');
  assert.ok(/setRepeatMode\(ValueAnimator\.REVERSE\)/.test(overlay), '应为 alternate 往返脉动');
  assert.ok(/ANIMATOR_DURATION_SCALE/.test(overlay) && /setAlpha\(0\.72f\)/.test(overlay), '减少动态效果未回退静态 0.72');
});

check('PredictOverlay：apply 两个分支 + detach 各分支清理', () => {
  assert.strictEqual((overlay.match(/setU6Glow\(DesktopState\.getU6Prob\(ctx\) > 50f\)/g) || []).length, 2, '两个 apply 分支都要驱动红光');
  assert.strictEqual((overlay.match(/stopU6Glow\(\);/g) || []).length, 4, 'detach 两条分支 + addView 失败 + 外层 catch 都要停动画');
  assert.ok(overlay.includes('glowView = null;'), '清理未置空 glowView');
});

console.log('\n' + results.filter(r => r.ok).length + '/' + results.length + ' passed');
if (results.some(r => !r.ok)) process.exit(1);
