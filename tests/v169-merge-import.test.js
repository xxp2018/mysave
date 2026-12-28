/* v1.69 增量导入（mergeRecords）：导入不再是替换，期号相同覆盖更新、新期追加、非法跳过 */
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

function rec(issue, red, blue, extra) {
  return Object.assign({ issue: issue, time: 1700000000000, red: red, blue: blue, source: 'screen', abnormal: false, note: '' }, extra || {});
}

/* ---- Store.mergeRecords 单元 ---- */
check('空库导入：全部新增且 nextIssue 推进', () => {
  const S = makeStore();
  const r = S.mergeRecords([rec('期 1', 6, 2, { result: 'redBig' }), rec('期 2', 3, 3, { result: 'tie' }), rec('期 3', 1, 8, { result: 'blueBig' })]);
  assert.strictEqual(r.added, 3);
  assert.strictEqual(r.updated, 0);
  assert.strictEqual(r.skipped, 0);
  assert.strictEqual(S.state.records.length, 3);
  assert.strictEqual(S.state.settings.nextIssue, 4);
});

check('增量导入不删除现有记录（原 2 条 + 新 2 条 = 4 条）', () => {
  const S = makeStore();
  S.addRecord({ issue: '期 1', red: 6, blue: 2, result: 'redBig' });
  S.addRecord({ issue: '期 2', red: 3, blue: 3, result: 'tie' });
  const r = S.mergeRecords([rec('期 3', 1, 8, { result: 'blueBig' }), rec('期 4', 5, 5, { result: 'tie' })]);
  assert.strictEqual(r.added, 2);
  assert.strictEqual(S.state.records.length, 4);
  assert.ok(S.state.records.some(x => x.issue === '期 1') && S.state.records.some(x => x.issue === '期 2'));
  assert.strictEqual(S.state.settings.nextIssue, 5);
});

check('期号相同 → 覆盖更新修正误录，不新增行', () => {
  const S = makeStore();
  S.addRecord({ issue: '期 7', red: 9, blue: 0, result: 'redBig', note: '误录' });
  const before = S.state.records.length;
  const r = S.mergeRecords([rec('期 7', 2, 7, { result: 'blueBig', note: '改正', time: 1700000099999 })]);
  assert.deepStrictEqual({ added: r.added, updated: r.updated }, { added: 0, updated: 1 });
  assert.strictEqual(S.state.records.length, before);
  const fixed = S.state.records.find(x => x.issue === '期 7');
  assert.strictEqual(fixed.red, 2);
  assert.strictEqual(fixed.blue, 7);
  assert.strictEqual(fixed.result, 'blueBig');
  assert.strictEqual(fixed.note, '改正');
});

check('非法记录跳过且不影响其余导入', () => {
  const S = makeStore();
  // null → 跳过；{red:1,blue:1} 无期号 → 按追加；期2 红值 12 越界 → 跳过；期1/期3 合法追加
  const r = S.mergeRecords([rec('期 1', 6, 2), null, { red: 1, blue: 1 }, rec('期 2', 12, 3), rec('期 3', 1, 8, { result: 'blueBig' })]);
  assert.strictEqual(r.added, 3);
  assert.strictEqual(r.skipped, 2);
  assert.strictEqual(S.state.records.length, 3);
  assert.ok(S.state.records.some(x => x.issue === '期 1') && S.state.records.some(x => x.issue === '期 3'));
});

check('同批重复期号：第二条覆盖第一条，只加一次', () => {
  const S = makeStore();
  const r = S.mergeRecords([rec('期 5', 1, 2, { result: 'blueBig' }), rec('期 5', 3, 4, { result: 'tie' })]);
  assert.strictEqual(r.added, 1);
  assert.strictEqual(r.updated, 1);
  assert.strictEqual(S.state.records.length, 1);
  assert.strictEqual(S.state.records[0].red, 3);
  assert.strictEqual(S.state.records[0].result, 'tie');
});

check('无期号记录按追加处理', () => {
  const S = makeStore();
  const r = S.mergeRecords([rec('', 6, 2, { result: 'redBig' })]);
  assert.strictEqual(r.added, 1);
  assert.strictEqual(S.state.records.length, 1);
  assert.ok(S.state.records[0].id, '新记录应有 id');
});

check('传入非数组时抛错', () => {
  const S = makeStore();
  assert.throws(() => S.mergeRecords({ records: [] }), /没有可合并的记录/);
});

check('导入后持久化到 localStorage', () => {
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
  ctx.Store.mergeRecords([rec('期 1', 6, 2, { result: 'redBig' })]);
  const saved = JSON.parse(mem['datamonitor.v1']);
  assert.strictEqual(saved.records.length, 1);
});

/* ---- app.js 静态断言：四条导入路径都走 mergeRecords ---- */
const appSrc = fs.readFileSync(path.join(ROOT, 'js/app.js'), 'utf8');

check('JSON 备份导入改走 mergeRecords', () => {
  assert.ok(/Store\.mergeRecords\(data\.records\)/.test(appSrc), '应调用 Store.mergeRecords(data.records)');
});

check('CSV 导入改走 mergeRecords', () => {
  assert.ok(/Store\.mergeRecords\(recs\)/.test(appSrc), '应调用 Store.mergeRecords(recs)');
});

check('导入确认文案说明增量导入', () => {
  assert.ok(/增量导入/.test(appSrc), 'confirm 文案应包含「增量导入」');
  assert.ok(/现有数据不会被删除/.test(appSrc), '文案应说明不删除现有数据');
});

check('应用代码不再调用 replaceState 整体替换导入', () => {
  // app.js 中不允许出现 replaceState 导入调用（store.js 自身定义除外）
  const calls = appSrc.match(/Store\.replaceState\s*\(/g) || [];
  assert.strictEqual(calls.length, 0, 'app.js 不应再调用 Store.replaceState，实际 ' + calls.length + ' 处');
});

check('store.js 保留 replaceState 导出（恢复出厂/旧测试兼容）', () => {
  const storeSrc = fs.readFileSync(path.join(ROOT, 'js/store.js'), 'utf8');
  assert.ok(/replaceState: replaceState/.test(storeSrc));
});

const pass = results.filter(x => x.ok).length;
console.log(`\n===== ${pass}/${results.length} PASS =====`);
process.exitCode = pass === results.length ? 0 : 1;
