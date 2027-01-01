/* v2.17 回归：只改概率居中，保持 v2.15 的窗口高度与命中记录排布
 *
 * 用户纠正：v2.16 把概率挪回独立行导致窗口变高、命中记录下面出现空白；
 * 正确做法是沿用 v2.15 的紧凑顶行与内容行结构，仅把概率水平居中到趋势图上方。
 *
 * 实现：centerProbOverTrend() 按「趋势图中轴 - 概率宽/2」动态计算顶行概率左边距，
 * fitTrendWidth 自检收敛后触发，窗口高度与 6 条记录排布完全不变。
 */
const fs = require('fs');
const path = require('path');
const assert = require('assert');

const ROOT = path.resolve(__dirname, '..');
const overlay = fs.readFileSync(path.join(ROOT, 'android/app/src/main/java/com/example/datamonitor/PredictOverlay.java'), 'utf8');
const appJs = fs.readFileSync(path.join(ROOT, 'js/app.js'), 'utf8');
const gradle = fs.readFileSync(path.join(ROOT, 'android/app/build.gradle'), 'utf8');

const results = [];
function check(name, fn) {
  try { fn(); results.push({ name, ok: true }); console.log('  PASS  ' + name); }
  catch (e) { results.push({ name, ok: false, detail: e.message }); console.log('  FAIL  ' + name + ' — ' + e.message); }
}

console.log('\n========== v217-prob-centered-only.test.js ==========');

check('沿用 v2.15 紧凑高度：顶行 = 标题 | 概率 | ×，内容行 = 记录列 + 趋势图', () => {
  assert.ok(/private static final int ID_MAIN = 0x7f0d0003;/.test(overlay), '缺 ID_MAIN');
  assert.ok(/mainView\.setId\(ID_MAIN\);/.test(overlay), 'mainView 未设 ID_MAIN');
  assert.ok(/root\.addView\(mainView, mlp\);/.test(overlay), '概率未在顶行 root');
  assert.ok(!/tlp\.addRule\(RelativeLayout\.LEFT_OF, ID_MAIN\);/.test(overlay), '标题不应依赖概率左缘（动态边距会挤成 0 宽）');
  assert.ok(/contentRow\.addView\(col,/.test(overlay) && /contentRow\.addView\(trendView, trlp\);/.test(overlay),
    '内容行结构被改动');
  assert.ok(!/rightCol/.test(overlay), '不应新增右列容器（否则窗口变高）');
});

check('命中记录排布不变：6 条 + 满 6 行底部对齐（记录下方不留空白）', () => {
  const body = overlay.slice(overlay.indexOf('private void applyRecentHits'), overlay.indexOf('private void detach'));
  assert.ok(/i < 6;/.test(body) && /lastView\.setMaxLines\(6\);/.test(overlay), '6 条记录被改动');
  assert.ok(/lines >= 6 \? Gravity\.BOTTOM : Gravity\.TOP/.test(body), '满 6 行底部对齐被改动');
});

check('概率水平居中于趋势图中轴上方（动态 leftMargin，不改高度）', () => {
  const m = overlay.slice(overlay.indexOf('private void centerProbOverTrend'));
  assert.ok(/int trendLeft = root\.getPaddingLeft\(\) \+ col\.getWidth\(\) \+ dp\(1\);/.test(m), '未计算趋势图左缘');
  assert.ok(/int trendCenter = trendLeft \+ trendView\.getWidth\(\) \/ 2;/.test(m), '未计算趋势图中轴');
  assert.ok(/int mainLeft = trendCenter - mainView\.getWidth\(\) \/ 2;/.test(m), '未计算概率居中左缘');
  assert.ok(/int margin = Math\.max\(0, mainLeft - root\.getPaddingLeft\(\)\);/.test(m), '未换算相对根内边距的左边距');
  assert.ok(/mp\.leftMargin = margin;/.test(m), '未设置概率左边距');
  assert.ok(/centerProbOverTrend\(colF\);/.test(overlay), 'fitTrendWidth 自检后未触发概率居中');
});

check('CHANGELOG 有 2.17 条目（版本号断言交给 version-consistency）', () => {
  assert.ok(/ver: '2\.17'/.test(appJs), 'CHANGELOG 缺 2.17 条目');
});

const pass = results.filter(x => x.ok).length;
console.log(`\n===== v217 静态 ${pass}/${results.length} PASS =====`);
if (pass !== results.length) process.exit(1);
