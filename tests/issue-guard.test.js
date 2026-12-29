/* 期号判定器：纯 JS 单元测试（不依赖浏览器/原生）
 *
 * 覆盖：
 *  1. 期号文本解析（含中文/全角/多数字歧义/无期号）
 *  2. 同号同数字重复帧同样写入（不再跳过重复）
 *  3. 新期号但红蓝数字与上一期相同 → 仍写入；不再推断漏采期数
 *  4. 期号不可读 → 直接写入（不回退视觉判定，不跳过）
 *  5. 期号回退 / 同号不同数字 / 期号区画面未变但期号变化 / 跳变 → 需复核不写入
 *  6. confirmReads 连续确认
 */
const fs = require('fs');
const vm = require('vm');
const path = require('path');
const assert = require('assert');

const ROOT = path.resolve(__dirname, '..');
const ctx = { console: console };
ctx.window = ctx;
vm.createContext(ctx);
vm.runInContext(fs.readFileSync(path.join(ROOT, 'js/issue-tracker.js'), 'utf8'), ctx);
const IT = ctx.IssueTrack;

const results = [];
function check(name, fn) {
  try { fn(); results.push({ name, ok: true }); console.log('  PASS  ' + name); }
  catch (e) { results.push({ name, ok: false, detail: e.message }); console.log('  FAIL  ' + name + ' — ' + e.message); }
}

/* ---------------- 1. 期号解析 ---------------- */
check('parseIssue 解析常见期号文本', () => {
  assert.strictEqual(IT.parseIssue('第 1203 期').number, 1203);
  assert.strictEqual(IT.parseIssue('期1203').number, 1203);
  assert.strictEqual(IT.parseIssue('1203').number, 1203);
  assert.strictEqual(IT.parseIssue('1203/05').number, 1203);
  assert.strictEqual(IT.parseIssue('1203').label, '期 1203');
});
check('parseIssue 无数字 / 歧义 / 空值返回 null', () => {
  assert.strictEqual(IT.parseIssue(''), null);
  assert.strictEqual(IT.parseIssue(null), null);
  assert.strictEqual(IT.parseIssue('期'), null);
  assert.strictEqual(IT.parseIssue('1203 1204'), null);
  assert.strictEqual(IT.parseIssue('0'), null);
});
check('normalizeIssue 支持数字与字符串', () => {
  assert.strictEqual(IT.normalizeIssue(1203), 1203);
  assert.strictEqual(IT.normalizeIssue('第1203期'), 1203);
  assert.strictEqual(IT.normalizeIssue(null), null);
});

/* ---------------- 2. 同号重复 ---------------- */
check('同号同数字重复帧同样写入，不再跳过', () => {
  const g = IT.createGuard();
  const a = g.push({ issue: '第 10 期', blue: 3, red: 7, issueHash: 'i10' });
  assert.strictEqual(a.action, 'save');
  assert.strictEqual(a.issue, '期 10');
  const b = g.push({ issue: '第 10 期', blue: 3, red: 7, issueHash: 'i10' });
  assert.strictEqual(b.action, 'save');
  assert.strictEqual(b.issue, '期 10');
  assert.strictEqual(g.snapshot().saved, 2);
});

/* ---------------- 3. 新期同数字 ---------------- */
check('新期号但红蓝数字与上一期相同 → 仍写入', () => {
  const g = IT.createGuard();
  assert.strictEqual(g.push({ issue: '10', blue: 3, red: 7, issueHash: 'i10' }).action, 'save');
  const d = g.push({ issue: '11', blue: 3, red: 7, issueHash: 'i11' });
  assert.strictEqual(d.action, 'save');
  assert.strictEqual(d.issue, '期 11');
  assert.strictEqual(d.missed, undefined);
});
check('跨多期跳变不再推断漏采期数', () => {
  const g = IT.createGuard();
  g.push({ issue: '10', blue: 1, red: 2, issueHash: 'i10' });
  const d = g.push({ issue: '13', blue: 4, red: 5, issueHash: 'i13' });
  assert.strictEqual(d.action, 'save');
  assert.strictEqual(d.missed, undefined);
  assert.strictEqual(g.snapshot().missed, undefined);
});

/* ---------------- 4. 期号不可读直接写入 ---------------- */
check('期号不可读时直接写入，不跳过也不回退视觉判定', () => {
  const g = IT.createGuard();
  const a = g.push({ issue: '', blue: 1, red: 2 });
  assert.strictEqual(a.action, 'save');
  assert.strictEqual(a.issue, null);
  assert.strictEqual(a.fallback, undefined);
  const b = g.push({ issue: '', blue: 1, red: 2 });
  assert.strictEqual(b.action, 'save');
  const c = g.push({ issue: null, blue: 4, red: 5 });
  assert.strictEqual(c.action, 'save');
  assert.strictEqual(g.snapshot().unreadable, 3);
});
check('期号不可读后接可读期号 → 正常写入', () => {
  const g = IT.createGuard();
  g.push({ issue: '', blue: 1, red: 2 });
  const d = g.push({ issue: '10', blue: 1, red: 2, issueHash: 'i10' });
  assert.strictEqual(d.action, 'save');
  assert.strictEqual(d.issue, '期 10');
});

/* ---------------- 5. 异常期需复核 ---------------- */
check('期号回退 → review，不写入', () => {
  const g = IT.createGuard();
  g.push({ issue: '10', blue: 1, red: 2, issueHash: 'i10' });
  const r = g.push({ issue: '9', blue: 1, red: 2, issueHash: 'i9' });
  assert.strictEqual(r.action, 'review');
  assert.strictEqual(r.code, 'rewind');
});
check('同号不同数字 → review', () => {
  const g = IT.createGuard();
  g.push({ issue: '10', blue: 1, red: 2, issueHash: 'i10' });
  const r = g.push({ issue: '10', blue: 1, red: 3, issueHash: 'i10' });
  assert.strictEqual(r.action, 'review');
  assert.strictEqual(r.code, 'conflict');
});
check('期号区画面未变但期号变化 → review（疑误识别）', () => {
  const g = IT.createGuard();
  g.push({ issue: '10', blue: 1, red: 2, issueHash: 'same' });
  const r = g.push({ issue: '11', blue: 1, red: 2, issueHash: 'same' });
  assert.strictEqual(r.action, 'review');
  assert.strictEqual(r.code, 'issue-conflict');
});
check('期号跳变超过上限 → review', () => {
  const g = IT.createGuard({ maxJump: 2 });
  g.push({ issue: '10', blue: 1, red: 2, issueHash: 'i10' });
  const r = g.push({ issue: '15', blue: 1, red: 2, issueHash: 'i15' });
  assert.strictEqual(r.action, 'review');
  assert.strictEqual(r.code, 'jump');
});
check('红蓝数字缺失 → review', () => {
  const g = IT.createGuard();
  const r = g.push({ issue: '10', blue: -1, red: 2 });
  assert.strictEqual(r.action, 'review');
  assert.strictEqual(r.code, 'values');
});

/* ---------------- 6. 连续确认 ---------------- */
check('confirmReads=2 时新期号需连续两帧一致才写入', () => {
  const g = IT.createGuard({ confirmReads: 2 });
  const a = g.push({ issue: '10', blue: 1, red: 2, issueHash: 'i10' });
  assert.strictEqual(a.action, 'review');
  assert.strictEqual(a.code, 'confirming');
  const b = g.push({ issue: '10', blue: 1, red: 2, issueHash: 'i10' });
  assert.strictEqual(b.action, 'save');
  // 误读一帧不应写入
  const c = g.push({ issue: '11', blue: 1, red: 2, issueHash: 'i11' });
  assert.strictEqual(c.action, 'review');
  const d = g.push({ issue: '12', blue: 1, red: 2, issueHash: 'i12' });
  assert.strictEqual(d.action, 'review');
  assert.strictEqual(g.snapshot().saved, 1);
});

const pass = results.filter(x => x.ok).length;
console.log(`\n===== ${pass}/${results.length} PASS =====`);
process.exitCode = pass === results.length ? 0 : 1;
