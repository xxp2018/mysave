/* v2.14 回归：命中记录 6 条 + 窗口高度自适应 + 概率左对齐趋势图
 *
 * 用户反馈三点：
 *   1. 悬浮窗命中记录改成前 6 条（原 5 条）；
 *   2. 窗口高度自适应，不要上边一大堆空白（垂直居中 → 顶部对齐）；
 *   3. 概率左对齐趋势图（原水平居中）。
 *
 * 校验 PredictOverlay.java（静态检查，不依赖 Android 运行时）：
 */
const fs = require('fs');
const path = require('path');
const assert = require('assert');

const ROOT = path.resolve(__dirname, '..');
const overlayPath = path.join(ROOT, 'android/app/src/main/java/com/example/datamonitor/PredictOverlay.java');
const overlay = fs.readFileSync(overlayPath, 'utf8');
const appJs = fs.readFileSync(path.join(ROOT, 'js/app.js'), 'utf8');
const gradle = fs.readFileSync(path.join(ROOT, 'android/app/build.gradle'), 'utf8');

const results = [];
function check(name, fn) {
  try { fn(); results.push({ name, ok: true }); console.log('  PASS  ' + name); }
  catch (e) { results.push({ name, ok: false, detail: e.message }); console.log('  FAIL  ' + name + ' — ' + e.message); }
}

console.log('\n========== v214-six-records-fit.test.js ==========');

check('命中记录取前 6 条（循环、maxLines、满 6 行底部对齐）', () => {
  const body = overlay.slice(overlay.indexOf('private void applyRecentHits'), overlay.indexOf('private void detach'));
  assert.ok(/i < 6;/.test(body), '循环未取前 6 条');
  assert.ok(/lastView\.setMaxLines\(6\);/.test(overlay), 'lastView maxLines 未到 6');
  assert.ok(/lines >= 6 \? Gravity\.BOTTOM : Gravity\.TOP/.test(body), '满 6 行底部对齐阈值不对');
  assert.ok(!/i < 5;/.test(body), '仍残留 i < 5 旧逻辑');
});

check('窗口高度自适应：内容行默认顶部对齐（消除垂直居中空白）', () => {
  assert.ok(/contentRow\.setGravity\(Gravity\.TOP\);/.test(overlay), 'contentRow 缺顶部对齐分支');
  const body = overlay.slice(overlay.indexOf('private void applyRecentHits'), overlay.indexOf('private void detach'));
  const centers = (body.match(/Gravity\.CENTER_VERTICAL/g) || []).length;
  assert.ok(centers === 0, 'applyRecentHits 内残留垂直居中 ' + centers + ' 处');
  // 创建时初始对齐也是 TOP
  const create = overlay.slice(overlay.indexOf('contentRow = new LinearLayout'), overlay.indexOf('contentRow.addView(col,'));
  assert.ok(/contentRow\.setGravity\(Gravity\.TOP\);/.test(create), 'contentRow 创建时未设顶部对齐');
});

check('概率居中在趋势图上方（v2.17 顶行动态 leftMargin 居中）', () => {
  assert.ok(/private void centerProbOverTrend\(View col\)/.test(overlay), '缺概率居中方法');
  assert.ok(/mainView\.setGravity\(Gravity\.CENTER_HORIZONTAL\);/.test(overlay), '概率文本未自身水平居中');
});

check('网格仍 16 列 × 6 行、趋势图自适应逻辑未被破坏', () => {
  assert.ok(/MAX_COLS = 16;/.test(overlay) && /MAX_ROWS = 6;/.test(overlay), '网格规格被改动');
  assert.ok(/private void fitTrendWidth\(boolean allowExpand\)/.test(overlay), 'fitTrendWidth 被改动');
});

check('CHANGELOG 有 2.14 条目（版本号断言交给 version-consistency）', () => {
  assert.ok(/ver: '2\.14'/.test(appJs), 'CHANGELOG 缺 2.14 条目');
});

const pass = results.filter(x => x.ok).length;
console.log(`\n===== v214 静态 ${pass}/${results.length} PASS =====`);
if (pass !== results.length) process.exit(1);
