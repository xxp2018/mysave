/* v2.28 悬浮窗三个黑点：不占独立整行 + 单击打开应用 + 有拖动动作即拖动（v2.30 移除长按门槛）
 *  1. 静态：三个黑点与标题/概率/×同处 topRow，不新增 24dp 行高，hotspot 对齐视觉元素；
 *  2. 静态：滑动超过 6dp 即进入拖动；无拖动动作的单击打开本应用；松手保存坐标并夹紧屏内；
 *  3. 静态：设置页说明同步为「单击回应用 / 拖动即可移动」。
 */
const fs = require('fs');
const path = require('path');
const assert = require('assert');

const ROOT = path.resolve(__dirname, '..');
const read = f => fs.readFileSync(path.join(ROOT, f), 'utf8');
const results = [];
function check(name, fn) {
  try { fn(); results.push({ name, ok: true }); console.log('  PASS  ' + name); }
  catch (e) { results.push({ name, ok: false }); console.log('  FAIL  ' + name + ' — ' + e.message); }
}

const ov = read('android/app/src/main/java/com/example/datamonitor/PredictOverlay.java');
const app = read('js/app.js');

check('静态：三个黑点并入标题/概率同一行，不占独立 24dp 整行', () => {
  const topStart = ov.indexOf('RelativeLayout topRow = new RelativeLayout(ctx);');
  const topEnd = ov.indexOf('root.addView(topRow, barLp);');
  assert.ok(topStart > 0 && topEnd > topStart, '缺少 topRow 顶行容器');
  const top = ov.slice(topStart, topEnd);
  assert.ok(top.includes('topRow.setId(ID_TOP);'), '顶行容器未设 ID_TOP');
  assert.ok(top.includes('topRow.addView(titleView, tlp);'), '期号/标题不在顶行');
  assert.ok(top.includes('topRow.addView(mainView, mlp);'), '概率不在顶行');
  assert.ok(top.includes('topRow.addView(dotsView, dvLp);'), '三个黑点不在顶行');
  assert.ok(top.includes('topRow.addView(closeMark, cmLp);'), '× 不在顶行');
  assert.ok(/barLp = new RelativeLayout\.LayoutParams\(\s*RelativeLayout\.LayoutParams\.MATCH_PARENT,\s*RelativeLayout\.LayoutParams\.WRAP_CONTENT\)/.test(ov), '顶行高度不是 WRAP_CONTENT');
  assert.ok(!/dp\(24\)\);/.test(ov), '仍存在旧的 24dp 整行把手条');
  assert.ok(/rlp\.addRule\(RelativeLayout\.BELOW, ID_TOP\);/.test(ov), '内容行未挂在顶行下方');
  assert.ok(/DOTS_W_DP = 26;/.test(ov) && /DOTS_H_DP = 16;/.test(ov), '三个黑点视觉尺寸应紧凑');
});

check('静态：三个黑点动态避让期号与概率，并尽量靠近水平中线', () => {
  const pos = ov.slice(ov.indexOf('private void positionDots()'), ov.indexOf('/** 把「三个黑点」与「×」'));
  assert.ok(pos.includes('titleView.getRight() + dp(6)'), '未避让左侧标题/期号');
  assert.ok(pos.includes('mainView.getLeft() - dp(6)'), '未避让右侧概率');
  assert.ok(pos.includes('(rowW - dotsW) / 2'), '未优先取水平中线');
  assert.ok(pos.includes('rowW - dp(28) - dotsW'), '未给右上角 × 留出空间');
  assert.ok(ov.includes('positionDots();') && ov.includes('syncHotspotLayout();'), '未随布局同步黑点位置');
});

check('静态：热区窗口对齐三个黑点与 × 的实际视觉位置', () => {
  const sync = ov.slice(ov.indexOf('private void syncHotspotLayout()'), ov.indexOf('/** 实时应用设置页整体透明度'));
  assert.ok(sync.includes('dotsView.getLeft() + dotsView.getWidth() / 2'), '拖动热区未对齐三个黑点');
  assert.ok(sync.includes('closeMark.getLeft() + closeMark.getWidth() / 2'), '关闭热区未对齐 ×');
  assert.ok(sync.includes('dragLp.y = Math.max(minY, lp.y + dragCy - h / 2);'), '拖动热区纵向未跟随顶行');
});

check('静态：有拖动动作即拖动，无拖动单击打开应用（无长按门槛）', () => {
  assert.ok(/DRAG_SLOP_DP = 6f;/.test(ov), '缺少拖动位移阈值常量');
  assert.ok(!/longPress|longPressed|LONG_PRESS_MS|aborted/.test(ov), '仍残留长按门槛逻辑');
  const touch = ov.slice(ov.indexOf('dragView.setOnTouchListener'), ov.indexOf('// 右上角「×」关闭热区窗口'));
  assert.ok(touch.includes('if (!moved && (Math.abs(dx) > slop || Math.abs(dy) > slop)) moved = true;'), '位移超过阈值未进入拖动');
  assert.ok(touch.includes('if (moved && root != null)'), '拖动动作未移动窗口');
  assert.ok(/if \(moved\) \{\s*DesktopState\.savePos/.test(touch), '拖动松手未保存坐标');
  assert.ok(/\} else \{\s*openApp\(\);/.test(touch), '无拖动的单击未打开本应用');
  assert.ok(touch.includes('int maxX = Math.max(0, dm.widthPixels - root.getWidth());')
    && touch.includes('int maxY = Math.max(minY, dm.heightPixels - root.getHeight());'), '拖动未夹紧屏幕');
  assert.ok(touch.includes('dotsView.setPressed(true)') && ov.includes('isPressed() ? 120 : 255'), '缺少按下视觉反馈');
});

check('静态：设置页说明已同步「单击回应用 / 拖动即可移动」', () => {
  assert.ok(app.includes('单击顶部三个黑点可回到本应用，直接在三个黑点上滑动即可拖动（无需长按）'), '已开启说明未同步');
  assert.ok(app.includes('单击顶部三个黑点回到本应用、有拖动动作即可移动'), '未开启说明未同步');
});

check('静态：左上角期号/标题为不透明黑色，与三个黑点同色', () => {
  assert.ok(/COLOR_TEXT = 0xFF1C2130;/.test(ov) && !/COLOR_TEXT_2/.test(ov), '标题仍使用半透明灰字常量');
  assert.ok(ov.includes('titleView.setTextColor(COLOR_TEXT);'), '左上角期号未设为黑色');
  assert.ok(ov.includes('COLOR_DOT = 0xFF1C2130;'), '三个黑点颜色不同');
  assert.ok(/DEFAULT_OPACITY = 100f;/.test(read('android/app/src/main/java/com/example/datamonitor/DesktopState.java')),
    '原生默认透明度不是 100%');
});

const failed = results.filter(r => !r.ok);
console.log('\n' + (results.length - failed.length) + '/' + results.length + ' passed');
process.exit(failed.length ? 1 : 0);
