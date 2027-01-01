/* v2.20 回归：每期新纪录到来时悬浮窗高度不跳（原生命中记录上限统一 6 条）
 *
 * 用户反馈：每次更新下一期新纪录，悬浮窗高度就会突然变短再恢复，趋势图也跟着动一下。
 * 根因：原生采集兜底 DesktopState.appendNativeCapture() 仍沿用 v2.14 之前的「前五期」上限
 *      （next.length() < 5），而 v2.14 把命中记录改成 6 条时只改了 JS 与悬浮窗展示。
 *       新一期到来 → 原生命中兜底先写成 5 条 → 悬浮窗刷新（5 行，窗口变矮）
 *       → JS 推送权威的 6 条 → 悬浮窗再刷新（6 行，高度恢复），肉眼即「变短再恢复」。
 * 修复：DesktopState 新增 RECENT_MAX = 6，原生兜底按 RECENT_MAX 保留 6 条，
 *       与 JS recentHits.length < 6、PredictOverlay 6 行展示三者一致。
 */
const fs = require('fs');
const path = require('path');
const assert = require('assert');

const ROOT = path.resolve(__dirname, '..');
const desktop = fs.readFileSync(path.join(ROOT, 'android/app/src/main/java/com/example/datamonitor/DesktopState.java'), 'utf8');
const overlay = fs.readFileSync(path.join(ROOT, 'android/app/src/main/java/com/example/datamonitor/PredictOverlay.java'), 'utf8');
const appJs = fs.readFileSync(path.join(ROOT, 'js/app.js'), 'utf8');

const results = [];
function check(name, fn) {
  try { fn(); results.push({ name, ok: true }); console.log('  PASS  ' + name); }
  catch (e) { results.push({ name, ok: false, detail: e.message }); console.log('  FAIL  ' + name + ' — ' + e.message); }
}

console.log('\n========== v220-native-recent-six.test.js ==========');

check('DesktopState 定义 RECENT_MAX = 6', () => {
  assert.ok(/static final int RECENT_MAX = 6;/.test(desktop), '缺 RECENT_MAX = 6');
});

check('appendNativeCapture 按 RECENT_MAX 保留条数，不再写死 5', () => {
  const m = desktop.match(/static boolean appendNativeCapture\([\s\S]*?\n    \}/);
  assert.ok(m, '未找到 appendNativeCapture');
  const body = m[0];
  assert.ok(/next\.length\(\) < RECENT_MAX/.test(body), '未按 RECENT_MAX 截断');
  assert.ok(!/next\.length\(\) < 5\b/.test(body), '仍残留旧的 5 条上限（新一期会先写成 5 条导致高度变短）');
  // 首条就是新一期，后续最多补到 RECENT_MAX-1 条 → 总计 6 条
  assert.ok(/next\.put\(o\);[\s\S]*?for \(int i = 0; i < arr\.length\(\) && next\.length\(\) < RECENT_MAX; i\+\+\)/.test(body),
    '新纪录插入位置或截断逻辑被改动');
});

check('三处条数一致：原生命中 6 / JS recentHits 6 / 悬浮窗展示 6', () => {
  assert.ok(/recentHits\.length < 6/.test(appJs), 'JS recentHits 上限不是 6');
  assert.ok(/for \(int i = 0; i < arr\.length\(\) && i < 6; i\+\+\)/.test(overlay), '悬浮窗展示循环不是 6 条');
  assert.ok(/lastView\.setMaxLines\(6\);/.test(overlay), 'lastView maxLines 不是 6');
  assert.ok(/static final int RECENT_MAX = 6;/.test(desktop), '原生命中上限不是 6');
  assert.ok(!/next\.length\(\) < 5\b/.test(desktop), '原生命中仍有 5 条上限');
});

check('同内容 diff 与列宽锁宽（v2.19）未被破坏', () => {
  assert.ok(/if \(text\.equals\(cachedHits\) && lastView\.getVisibility\(\) == View\.VISIBLE\) return;/.test(overlay),
    '命中记录文本 diff 丢失');
  assert.ok(/hits\.setMinWidth\(maxHitsWidth\);/.test(overlay), '记录列锁宽丢失');
});

check('CHANGELOG 有 2.20 条目（版本号断言交给 version-consistency）', () => {
  assert.ok(/ver: '2\.20'/.test(appJs), 'CHANGELOG 缺 2.20 条目');
});

const pass = results.filter(x => x.ok).length;
console.log(`\n===== v220 静态 ${pass}/${results.length} PASS =====`);
if (pass !== results.length) process.exit(1);
