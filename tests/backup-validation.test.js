/* 备份 JSON 严格校验：防止损坏/构造的备份污染全局状态 */
const fs = require('fs');
const vm = require('vm');
const path = require('path');
const assert = require('assert');

const ROOT = path.resolve(__dirname, '..');
function makeStore() {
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
  return ctx.Store;
}

const results = [];
function check(name, fn) {
  try { fn(); results.push({ name, ok: true }); console.log('  PASS  ' + name); }
  catch (e) { results.push({ name, ok: false, detail: e.message }); console.log('  FAIL  ' + name + ' — ' + e.message); }
}

const good = {
  app: '预测系统', version: 1,
  records: [
    { id: 'r1', issue: '期 1', time: 1700000000000, red: 6, blue: 2, result: 'redBig', source: 'screen', abnormal: false, note: '' },
    { id: 'r2', issue: '期 2', time: 1700000010000, red: 3, blue: 3, result: 'tie', source: 'manual', abnormal: false }
  ]
};

check('合法备份通过校验', () => {
  assert.strictEqual(makeStore().validateBackup(good).ok, true);
});
check('records 不是数组时拒绝', () => {
  const r = makeStore().validateBackup({ records: {} });
  assert.strictEqual(r.ok, false);
  assert.ok(/没有记录/.test(r.error), r.error);
});
check('red 越界时拒绝', () => {
  const d = JSON.parse(JSON.stringify(good)); d.records[0].red = 12;
  assert.strictEqual(makeStore().validateBackup(d).ok, false);
});
check('red 为字符串时拒绝', () => {
  const d = JSON.parse(JSON.stringify(good)); d.records[0].red = '6';
  assert.strictEqual(makeStore().validateBackup(d).ok, false);
});
check('result 非法时拒绝', () => {
  const d = JSON.parse(JSON.stringify(good)); d.records[0].result = '任意值';
  assert.strictEqual(makeStore().validateBackup(d).ok, false);
});
check('abnormal 非布尔时拒绝', () => {
  const d = JSON.parse(JSON.stringify(good)); d.records[0].abnormal = 'yes';
  assert.strictEqual(makeStore().validateBackup(d).ok, false);
});
check('超大记录数拒绝', () => {
  const d = { records: new Array(100001).fill(good.records[0]) };
  assert.strictEqual(makeStore().validateBackup(d).ok, false);
});
check('replaceState 拒绝非法备份且不污染状态', () => {
  const S = makeStore();
  S.addRecord({ issue: '期 1', red: 1, blue: 2, result: 'blueBig' });
  const before = S.state.records.length;
  assert.throws(() => S.replaceState({ records: [{ red: 99, blue: 2, result: 'blueBig' }] }), /红值非法/);
  assert.strictEqual(S.state.records.length, before);
});
check('replaceState 接受合法备份并同步期号', () => {
  const S = makeStore();
  S.replaceState(JSON.parse(JSON.stringify(good)));
  assert.strictEqual(S.state.records.length, 2);
  assert.strictEqual(S.state.settings.nextIssue, 3);
});

const pass = results.filter(x => x.ok).length;
console.log(`\n===== ${pass}/${results.length} PASS =====`);
process.exitCode = pass === results.length ? 0 : 1;
