/* v2.12 回归：悬浮窗窗口宽度自适应修复（右侧列被裁根因）
 *
 * 真机诊断结论：悬浮窗是可拖动的 WRAP_CONTENT 窗口，WindowManager 只允许窗口
 * 从 lp.x 延伸到屏幕右缘；旧 fitTrendWidth 按整条屏宽计算可用宽度，窗口拖到
 * 偏右时内容超宽被窗口边界裁掉，趋势图最右 1~2 列不可见。
 *
 * 校验 PredictOverlay.java（静态检查，不依赖 Android 运行时）：
 *   1. fitTrendWidth 可用宽度 = 屏宽 - max(0, lp.x) - 内边距 - 文字列宽 - 间距；
 *   2. 布局自检兜底：内容需要宽度 > 窗口实际宽度时按差值收窄趋势图（保底 140dp）并循环复查；
 *   3. 首次定位先落定坐标再拟合宽度（fitTrendWidth 在 updateViewLayout 之后）；
 *   4. 拖动结束（UP/CANCEL 且 moved）重新拟合（拖回左侧可恢复完整 270dp）；
 *   5. 默认宽度仍 270dp、16 列 × 6 行不被改动。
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

console.log('\n========== v212-overlay-window-fit.test.js ==========');

check('可用宽度扣除窗口 x 坐标（屏宽 - max(0, lp.x)）', () => {
  const body = overlay.slice(overlay.indexOf('private void fitTrendWidth'));
  assert.ok(/dm\.widthPixels - Math\.max\(0, lp\.x\)/.test(body),
    'fitTrendWidth 未扣除窗口左缘 x，窗口拖到偏右时内容仍会被窗口边界裁掉');
  assert.ok(/if \(root == null \|\| trendView == null \|\| contentRow == null \|\| lp == null\) return;/.test(body),
    'fitTrendWidth 未加 lp 判空（lp 可能尚未初始化）');
});
check('布局自检兜底：内容超宽时按差值收窄趋势图并循环复查（保底 140dp）', () => {
  const body = overlay.slice(overlay.indexOf('private void fitTrendWidth'));
  assert.ok(/int want = r\.getPaddingLeft\(\) \+ r\.getPaddingRight\(\)\s*\+\s*colF\.getWidth\(\) \+ dp\(1\)/.test(body),
    '未计算内容需要宽度（根内边距 + 文字列 + 间距 + 趋势图）');
  assert.ok(/int over = want - r\.getWidth\(\);/.test(body), '未与窗口实际宽度比较');
  assert.ok(/over > 0 && tlp2 != null && tlp2\.width > dp\(140\)/.test(body), '收窄分支缺保底 140dp 判断');
  assert.ok(/tlp2\.width = Math\.max\(dp\(140\), tlp2\.width - over\);/.test(body), '未按差值收窄');
  assert.ok(/r\.post\(this\);/.test(body), '收窄后未循环复查（WRAP_CONTENT 窗口可能被系统钳制需多轮收敛）');
  assert.ok(/lp\.x = maxX;\s*wm\.updateViewLayout\(r, lp\);/.test(body), '自检后未夹紧窗口 x 回屏内');
});

check('首次定位先落定坐标，再按实际 x 拟合趋势图宽度', () => {
  const block = overlay.slice(overlay.indexOf('首次布局后校正位置'), overlay.indexOf('} catch (Throwable t) {\n            attached = false;'));
  const ux = block.indexOf('wm.updateViewLayout(root, lp);');
  const uf = block.indexOf('fitTrendWidth(false);');
  assert.ok(ux >= 0 && uf >= 0, '定位块缺少 updateViewLayout 或 fitTrendWidth');
  assert.ok(uf > ux, 'fitTrendWidth 应在位置落定（updateViewLayout）之后调用，否则用旧 x 算错宽度');
});

check('拖动结束（UP / CANCEL 且 moved）以封顶模式重新拟合（不再放宽以免抖动）', () => {
  const up = overlay.slice(overlay.indexOf('case MotionEvent.ACTION_UP'), overlay.indexOf('case MotionEvent.ACTION_CANCEL'));
  assert.ok(/if \((moved|longPressed)\)/.test(up) && /scheduleFitTrendWidth\(\);/.test(up),
    'ACTION_UP 拖动结束后未重新拟合');
  const cancel = overlay.slice(overlay.indexOf('case MotionEvent.ACTION_CANCEL'), overlay.indexOf('private void openApp'));
  assert.ok(/scheduleFitTrendWidth\(\);/.test(cancel), 'ACTION_CANCEL 拖动结束后未重新拟合');
  assert.ok(!/scheduleFitTrendWidth\(true\)/.test(overlay), '拖动结束仍以放宽模式重拟合（松手会抖）');
});

check('默认宽度仍 270dp、16 列 × 6 行、间距 1dp 不被改动', () => {
  const m = overlay.match(/private static final int TREND_W_DP = (\d+);/);
  assert.ok(m && Number(m[1]) === 270, 'TREND_W_DP 应保持 270dp');
  assert.ok(/MAX_COLS = 16;/.test(overlay) && /MAX_ROWS = 6;/.test(overlay), '网格规格被改动');
  assert.ok(/trlp\.leftMargin = dp\(1\);/.test(overlay), '间距 1dp 被改动');
});

check('CHANGELOG 有 2.12 条目（版本号断言交给 version-consistency）', () => {
  assert.ok(/ver: '2\.12'/.test(appJs), 'app.js CHANGELOG 缺 2.12 条目');
});

const pass = results.filter(x => x.ok).length;
console.log(`\n===== v212 静态 ${pass}/${results.length} PASS =====`);
if (pass !== results.length) process.exit(1);
