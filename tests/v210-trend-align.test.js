/* v2.10 回归：悬浮窗趋势图再放大 + 与命中记录最后一行对齐
 *
 * 校验 PredictOverlay.java（静态检查，不依赖 Android 运行时）：
 *   1. 趋势图宽度 TREND_W_DP 由 200dp 再放大到 240dp，仍用 TREND_W_DP 定宽、仍 16 列 × 6 行；
 *   2. 内容行抽成字段 contentRow，挂载 mainView/lastView 与 trendView；
 *   3. 命中记录满 5 行 → 内容行切 Gravity.BOTTOM（趋势图最后一行与最后一条记录齐平）；
 *      记录为空 / 不足 5 行 / 异常 → 回 Gravity.CENTER_VERTICAL（不把主文字压到底部）；
 *   4. 回收路径（attach 失败与 detach）同步置空 contentRow，避免持有旧视图。
 */
const fs = require('fs');
const path = require('path');
const assert = require('assert');

const ROOT = path.resolve(__dirname, '..');
const overlayPath = path.join(ROOT, 'android/app/src/main/java/com/example/datamonitor/PredictOverlay.java');
const overlay = fs.readFileSync(overlayPath, 'utf8');

const results = [];
function check(name, fn) {
  try { fn(); results.push({ name, ok: true }); console.log('  PASS  ' + name); }
  catch (e) { results.push({ name, ok: false, detail: e.message }); console.log('  FAIL  ' + name + ' — ' + e.message); }
}

console.log('\n========== v210-trend-align.test.js ==========');

check('趋势图宽度再放大到 240dp（v2.09 为 200dp），仍 16 列 × 6 行', () => {
  const m = overlay.match(/private static final int TREND_W_DP = (\d+);/);
  assert.ok(m, '缺 TREND_W_DP 常量');
  assert.strictEqual(Number(m[1]), 240, '趋势图宽度应为 240dp，当前 ' + m[1]);
  assert.ok(/new LinearLayout\.LayoutParams\(dp\(TREND_W_DP\),/.test(overlay), '趋势图未用 TREND_W_DP 定宽');
  assert.ok(/MAX_COLS = 16;/.test(overlay) && /MAX_ROWS = 6;/.test(overlay), '网格规格被改动');
});

check('内容行抽成 contentRow，左侧文字列与右侧趋势图一起挂到 contentRow 再进 root', () => {
  assert.ok(/private LinearLayout contentRow;/.test(overlay), '缺 contentRow 字段');
  assert.ok(/contentRow = new LinearLayout\(ctx\);/.test(overlay), 'contentRow 未初始化');
  assert.ok(/contentRow\.setOrientation\(LinearLayout\.HORIZONTAL\);/.test(overlay), 'contentRow 不是横排');
  assert.ok(/contentRow\.addView\(col,/.test(overlay) && /contentRow\.addView\(trendView, trlp\);/.test(overlay),
    'contentRow 未挂载文字列与趋势图');
  assert.ok(/root\.addView\(row, rlp\);/.test(overlay) && /LinearLayout row = contentRow;/.test(overlay),
    'root 挂载的不是 contentRow');
  assert.ok(/trlp\.leftMargin = dp\(4\);/.test(overlay), '趋势图与文字列间距应为 4dp（放大后收紧给宽度腾空间）');
});

check('命中记录满 5 行 → 内容行底部对齐（趋势图最后一行贴住最后一条记录）', () => {
  const body = overlay.slice(overlay.indexOf('private void applyRecentHits'), overlay.indexOf('private void detach'));
  assert.ok(/int lines = 0;/.test(body), '未统计已渲染的命中记录行数');
  assert.ok(/lines\+\+;/.test(body), '未累加行数');
  assert.ok(/lines >= 5 \? Gravity\.BOTTOM : Gravity\.CENTER_VERTICAL/.test(body),
    '满 5 行未切 Gravity.BOTTOM（不足 5 行应回 CENTER_VERTICAL）');
  assert.ok(/lastView\.setVisibility\(View\.VISIBLE\);[\s\S]*?contentRow\.setGravity\(/.test(body),
    '对齐设置应在命中记录可见之后执行');
});

check('命中记录为空 / 数量不足时保持或恢复垂直居中', () => {
  const body = overlay.slice(overlay.indexOf('private void applyRecentHits'), overlay.indexOf('private void detach'));
  const resets = body.match(/contentRow\.setGravity\(Gravity\.CENTER_VERTICAL\);/g) || [];
  assert.ok(resets.length >= 3, '空记录 / 无有效行 / 异常 三条分支都应回垂直居中，当前只有 ' + resets.length + ' 处');
  assert.ok(!/lines > 0 \? Gravity\.BOTTOM/.test(body), '不足 5 行不得底部对齐');
});

check('主文字空状态（尚未预测）重置为垂直居中', () => {
  assert.ok(/if \(contentRow != null\) contentRow\.setGravity\(Gravity\.CENTER_VERTICAL\);/.test(overlay),
    '空状态未重置 contentRow 对齐');
});

check('attach 失败与 detach 同步置空 contentRow', () => {
  const nulls = overlay.match(/contentRow = null;/g) || [];
  assert.ok(nulls.length >= 3, 'attach 失败清理与 detach 两处都应置空 contentRow，当前 ' + nulls.length + ' 处');
});

check('窄屏自适应：按屏宽 - 内边距 - 文字列宽 - 间距收窄趋势图（保底 120dp），不裁最后一列', () => {
  assert.ok(/private void fitTrendWidth\(\)/.test(overlay), '缺 fitTrendWidth');
  assert.ok(/dm\.widthPixels - root\.getPaddingLeft\(\) - root\.getPaddingRight\(\)\s*-\s*col\.getWidth\(\) - dp\(4\)/.test(overlay),
    '未按可用宽度计算');
  assert.ok(/Math\.min\(dp\(TREND_W_DP\), Math\.max\(dp\(120\), avail\)\)/.test(overlay), '收窄公式异常');
  assert.ok(/scheduleFitTrendWidth\(\);/.test(overlay), '未在刷新/首帧后触发宽度校正');
});

const pass = results.filter(x => x.ok).length;
console.log(`\n===== v210 静态 ${pass}/${results.length} PASS =====`);
if (pass !== results.length) process.exit(1);
