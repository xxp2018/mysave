/* 期号生成器回归：期号与记录始终同步
 *
 * 覆盖：
 *  1. 初始 nextIssue = 1，nextIssueNo 自增
 *  2. API / 导入带 issue 的记录后，nextIssue 跳到 max+1
 *  3. clearRecords 后 nextIssue 重置为 1
 *  4. replaceState 导入备份后按记录期号推进
 *  5. 无 issue 的记录不影响期号
 */
const fs = require('fs');
const vm = require('vm');
const path = require('path');
const assert = require('assert');

const ROOT = path.resolve(__dirname, '..');
const mem = {};
const ctx = {
  localStorage: {
    getItem: k => (k in mem ? mem[k] : null),
    setItem: (k, v) => { mem[k] = String(v); },
    removeItem: k => { delete mem[k]; }
  },
  document: { documentElement: { setAttribute() {} } },
  console: { warn() {} }
};
ctx.window = ctx;
vm.createContext(ctx);
vm.runInContext(fs.readFileSync(path.join(ROOT, 'js/store.js'), 'utf8'), ctx);
const Store = ctx.Store;

const results = [];
function check(name, fn) {
  try { fn(); results.push({ name, ok: true }); console.log('  PASS  ' + name); }
  catch (e) { results.push({ name, ok: false, detail: e.message }); console.log('  FAIL  ' + name + ' — ' + e.message); }
}

check('初始 nextIssue=1，nextIssueNo 返回 1 并自增', () => {
  assert.strictEqual(Store.state.settings.nextIssue, 1);
  assert.strictEqual(Store.nextIssueNo(), 1);
  assert.strictEqual(Store.state.settings.nextIssue, 2);
});

check('带 issue 的记录推进 nextIssue 到 max+1', () => {
  Store.addRecord({ issue: '期 1202', red: 1, blue: 2, result: 'blueBig' });
  assert.strictEqual(Store.state.settings.nextIssue, 1203);
  assert.strictEqual(Store.nextIssueNo(), 1203);
  assert.strictEqual(Store.state.settings.nextIssue, 1204);
});

check('无 issue 记录不影响期号', () => {
  const before = Store.state.settings.nextIssue;
  Store.addRecord({ red: 3, blue: 4, result: 'blueBig' });
  assert.strictEqual(Store.state.settings.nextIssue, before);
});

check('clearRecords 后 nextIssue 重置为 1', () => {
  Store.clearRecords();
  assert.strictEqual(Store.state.records.length, 0);
  assert.strictEqual(Store.state.settings.nextIssue, 1);
  assert.strictEqual(Store.nextIssueNo(), 1);
});

check('replaceState 导入备份后按记录期号推进', () => {
  Store.replaceState({ records: [
    { issue: '期 30', red: 1, blue: 2, result: 'blueBig' },
    { issue: '期 50', red: 3, blue: 4, result: 'blueBig' }
  ] });
  assert.strictEqual(Store.state.settings.nextIssue, 51);
});

check('replaceState 不带 issue 时保留默认 1', () => {
  Store.replaceState({ records: [{ red: 1, blue: 2, result: 'blueBig' }] });
  assert.strictEqual(Store.state.settings.nextIssue, 1);
});

const pass = results.filter(x => x.ok).length;
console.log(`\n===== ${pass}/${results.length} PASS =====`);
process.exitCode = pass === results.length ? 0 : 1;
