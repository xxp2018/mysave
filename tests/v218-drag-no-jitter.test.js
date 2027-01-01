/* v2.18 回归：拖动悬浮窗松手不抖动
 *
 * 现象：拖动悬浮窗放开时窗口抖一下。
 * 根因：ACTION_UP 走 allowExpand=true 放宽趋势图 → 系统窗口宽度上限钳制 → 自检收窄，
 *       松手瞬间这一轮「放宽→收窄」肉眼可见。
 * 修复：拖动结束（UP/CANCEL）与首次定位统一走封顶模式（allowExpand=false），不再放宽。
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

console.log('\n========== v218-drag-no-jitter.test.js ==========');

check('拖动结束（ACTION_UP / ACTION_CANCEL）走封顶模式，不再放宽', () => {
  const up = overlay.slice(overlay.indexOf('case MotionEvent.ACTION_UP'), overlay.indexOf('case MotionEvent.ACTION_CANCEL'));
  assert.ok(/if \(moved\)/.test(up) && /scheduleFitTrendWidth\(\);/.test(up),
    'ACTION_UP 未以封顶模式重拟合');
  assert.ok(!/scheduleFitTrendWidth\(true\)/.test(up), 'ACTION_UP 仍以放宽模式重拟合（松手会抖）');
  const cancel = overlay.slice(overlay.indexOf('case MotionEvent.ACTION_CANCEL'), overlay.indexOf('private void openApp'));
  assert.ok(/scheduleFitTrendWidth\(\);/.test(cancel), 'ACTION_CANCEL 未以封顶模式重拟合');
  assert.ok(!/scheduleFitTrendWidth\(true\)/.test(overlay), '全局不应再有放宽模式拖动重拟合');
});

check('默认 scheduleFitTrendWidth 与首次定位均为封顶模式', () => {
  assert.ok(/private void scheduleFitTrendWidth\(\) \{ scheduleFitTrendWidth\(false\); \}/.test(overlay),
    '默认重拟合未封顶');
  const first = overlay.slice(overlay.indexOf('首次布局后校正位置'), overlay.indexOf('private void applyFromPrefs'));
  assert.ok(/fitTrendWidth\(false\);/.test(first), '首次定位未封顶');
});

check('封顶逻辑仍以窗口实际宽度为准（宽度恒定不来回跳）', () => {
  const body = overlay.slice(overlay.indexOf('private void fitTrendWidth'));
  assert.ok(/if \(!allowExpand && root\.getWidth\(\) > 0\)/.test(body), '缺封顶分支');
  assert.ok(/avail = Math\.min\(avail, windowAvail\);/.test(body), '未取窗口实际宽度封顶');
  assert.ok(/centerProbOverTrend\(colF\);/.test(body), '宽度重算后概率未同步居中');
});

check('版本号四处同步到 2.18 且 CHANGELOG 有 2.18 条目', () => {
  assert.ok(/APP_VERSION = '2\.18'/.test(appJs), 'APP_VERSION 未到 2.18');
  assert.ok(/versionCode 218/.test(gradle), 'versionCode 未到 218');
  assert.ok(/ver: '2\.18'/.test(appJs), 'CHANGELOG 缺 2.18 条目');
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.ok(pkg.version === '2.1.8', 'package.json 版本未到 2.1.8');
});

const pass = results.filter(x => x.ok).length;
console.log(`\n===== v218 静态 ${pass}/${results.length} PASS =====`);
if (pass !== results.length) process.exit(1);
