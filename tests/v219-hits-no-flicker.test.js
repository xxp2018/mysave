/* v2.19 回归：命中记录刷新不闪动（内容 diff + 列宽稳定）
 *
 * 用户反馈：新纪录读取时命中记录动作有点大、微微闪一下。
 * 根因：每秒 reapply 无条件新建 SpannableString 并 lastView.setText(ss)，
 *       即使文本未变也会 requestLayout → WRAP_CONTENT 窗口整块重排；
 *       新纪录到来时「和/命中/未中」字数差异还会改变列宽，连带趋势图左右晃。
 * 修复：标题/概率/命中记录/描边加 diff，未变不碰视图；记录列 minWidth 单调锁宽。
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

console.log('\n========== v219-hits-no-flicker.test.js ==========');

check('标题/概率/描边加 diff，内容未变不重设', () => {
  assert.ok(/private String cachedTitle = "";/.test(overlay), '缺 cachedTitle');
  assert.ok(/private String cachedMain = "";/.test(overlay), '缺 cachedMain');
  assert.ok(/private int cachedStrokeColor = 0;/.test(overlay), '缺 cachedStrokeColor');
  assert.ok(/private void setTextIfChanged\(TextView v, String text, boolean isTitle\)/.test(overlay), '缺 setTextIfChanged');
  assert.ok(/if \(safe\.equals\(cache\)\) return;/.test(overlay), '文本未变未跳过 setText');
  assert.ok(/private void setStrokeIfChanged\(int color\)/.test(overlay), '缺 setStrokeIfChanged');
  assert.ok(/if \(bg == null \|\| cachedStrokeColor == color\) return;/.test(overlay), '描边未变未跳过 setStroke');
  assert.ok(!/titleView\.setText\(/.test(overlay.slice(overlay.indexOf('private void applyFromPrefsInner'))), '仍有无条件 titleView.setText');
});

check('命中记录文本 diff：内容未变完全不碰 lastView / contentRow', () => {
  const body = overlay.slice(overlay.indexOf('private void applyRecentHits'), overlay.indexOf('private void detach'));
  assert.ok(/private String cachedHits/.test(overlay), '缺 cachedHits');
  assert.ok(/String text = sb\.toString\(\);/.test(body), '未先拼完整文本');
  assert.ok(/if \(text\.equals\(cachedHits\) && lastView\.getVisibility\(\) == View\.VISIBLE\) return;/.test(body),
    '命中记录未变时未提前返回');
});

check('记录列 minWidth 单调锁宽，避免字数差异带动趋势图左右晃', () => {
  assert.ok(/private int maxHitsWidth = 0;/.test(overlay), '缺 maxHitsWidth');
  const body = overlay.slice(overlay.indexOf('private void applyRecentHits'), overlay.indexOf('private void detach'));
  assert.ok(/hits\.getWidth\(\) > maxHitsWidth/.test(body), '未比较历史最大宽度');
  assert.ok(/hits\.setMinWidth\(maxHitsWidth\);/.test(body), '未锁定记录列最小宽度');
});

check('视图重建时清空缓存，避免新视图沿用旧内容不刷新', () => {
  assert.ok(/cachedTitle = "";[\s\S]*?cachedMain = "";[\s\S]*?cachedHits = "";[\s\S]*?cachedStrokeColor = 0;[\s\S]*?maxHitsWidth = 0;/.test(overlay),
    'attach 时未清空缓存');
});

check('版本号四处同步到 2.19 且 CHANGELOG 有 2.19 条目', () => {
  assert.ok(/APP_VERSION = '2\.19'/.test(appJs), 'APP_VERSION 未到 2.19');
  assert.ok(/versionCode 219/.test(gradle), 'versionCode 未到 219');
  assert.ok(/ver: '2\.19'/.test(appJs), 'CHANGELOG 缺 2.19 条目');
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.ok(pkg.version === '2.1.9', 'package.json 版本未到 2.1.9');
});

const pass = results.filter(x => x.ok).length;
console.log(`\n===== v219 静态 ${pass}/${results.length} PASS =====`);
if (pass !== results.length) process.exit(1);
