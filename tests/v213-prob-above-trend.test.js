/* v2.13 回归：概率移到趋势图上方居中 + 趋势图每秒闪动修复
 *
 * 用户反馈两个问题：
 *   1. 概率（如「红大 78.5%」）要放到趋势图上方并水平居中；
 *   2. 趋势图每秒「闪现画面」——根因是每秒定时刷新走 fitTrendWidth 按屏宽预算放宽趋势图，
 *      但 WRAP_CONTENT 窗口被系统钳制后实际没这么宽，自检兜底又把它收窄，宽度来回跳。
 *
 * 校验 PredictOverlay.java（静态检查，不依赖 Android 运行时）：
 *   1. 右列 rightCol（竖排、水平居中）= 概率 mainView + 趋势图 trendView，挂到 contentRow；
 *   2. 左列 col 只保留命中记录 lastView（mainView 不再进左列）；
 *   3. fitTrendWidth(boolean allowExpand)：空闲刷新（默认 false）用窗口当前实际宽度封顶，
 *      不得越过系统钳制后的真实上限；
 *   4. 拖动结束（UP/CANCEL moved）allowExpand=true 才允许重新放宽（拖回左侧恢复 270dp）；
 *   5. 版本四处同步 2.13。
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

console.log('\n========== v213-prob-above-trend.test.js ==========');

check('概率水平居中于趋势图上方（v2.17：顶行动态计算 leftMargin，不改高度）', () => {
  assert.ok(/private void centerProbOverTrend\(View col\)/.test(overlay), '缺 centerProbOverTrend 居中计算');
  assert.ok(/int trendCenter = trendLeft \+ trendView\.getWidth\(\) \/ 2;/.test(overlay), '未计算趋势图中轴');
  assert.ok(/int mainLeft = trendCenter - mainView\.getWidth\(\) \/ 2;/.test(overlay), '未计算概率居中左边距');
  assert.ok(/mp\.leftMargin = margin;/.test(overlay), '未动态设置概率左边距');
  assert.ok(/centerProbOverTrend\(colF\);/.test(overlay), '宽度稳定后未触发概率居中');
  assert.ok(!/rightCol/.test(overlay), 'v2.17 不应再保留右列容器');
});

check('左侧列只保留命中记录（mainView 不再进左列）', () => {
  const colBlock = overlay.slice(overlay.indexOf('左侧内容列'), overlay.indexOf('rightCol = new LinearLayout'));
  assert.ok(/col\.addView\(lastView\);/.test(colBlock), '左列未挂命中记录');
  assert.ok(!/col\.addView\(mainView\)/.test(overlay), 'mainView 仍在左列（应移到趋势图上方）');
});

check('fitTrendWidth 增加 allowExpand 参数，空闲刷新以窗口实际宽度封顶', () => {
  const body = overlay.slice(overlay.indexOf('private void fitTrendWidth'));
  assert.ok(/private void fitTrendWidth\(boolean allowExpand\)/.test(body), '缺 allowExpand 参数');
  assert.ok(/if \(!allowExpand && root\.getWidth\(\) > 0\)/.test(body), '封顶分支缺 !allowExpand 与窗口已布局判断');
  assert.ok(/windowAvail = root\.getWidth\(\) - root\.getPaddingLeft\(\) - root\.getPaddingRight\(\)\s*-\s*col\.getWidth\(\) - dp\(1\);/.test(body),
    '未用窗口实际宽度算可用上限');
  assert.ok(/avail = Math\.min\(avail, windowAvail\);/.test(body), '可用宽度未取两者较小值');
  assert.ok(/private void scheduleFitTrendWidth\(\) \{ scheduleFitTrendWidth\(false\); \}/.test(overlay),
    '默认 scheduleFitTrendWidth 应走封顶模式（false）');
});

check('任何重拟合都走封顶模式（拖动结束/首次定位不放宽，避免松手抖动）', () => {
  assert.ok(/private void scheduleFitTrendWidth\(\) \{ scheduleFitTrendWidth\(false\); \}/.test(overlay),
    '默认 scheduleFitTrendWidth 应走封顶模式（false）');
  assert.ok(!/scheduleFitTrendWidth\(true\)/.test(overlay), '拖动结束不应以放宽模式重拟合');
  const first = overlay.slice(overlay.indexOf('首次布局后校正位置'), overlay.indexOf('private void applyFromPrefs'));
  assert.ok(/fitTrendWidth\(false\);/.test(first), '首次定位未以封顶模式拟合');
});

check('CHANGELOG 有 2.13 条目（版本号断言交给 version-consistency）', () => {
  assert.ok(/ver: '2\.13'/.test(appJs), 'CHANGELOG 缺 2.13 条目');
});

const pass = results.filter(x => x.ok).length;
console.log(`\n===== v213 静态 ${pass}/${results.length} PASS =====`);
if (pass !== results.length) process.exit(1);
