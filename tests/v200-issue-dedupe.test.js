/* v2.00 回归：抓帧识别入库前按期号去重
 *
 * 保存时先判断期号是否已存在（与历史任一记录期号数字相同即算存在），存在则不新增记录；
 * 只在第一次遇到重复时写一条操作日志，避免同一期每帧刷屏。
 */
const fs = require('fs');
const vm = require('vm');
const path = require('path');
const assert = require('assert');

const ROOT = path.resolve(__dirname, '..');

function makeEnv() {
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
  ['js/store.js', 'js/stats.js', 'js/engine.js'].forEach(f =>
    vm.runInContext(fs.readFileSync(path.join(ROOT, f), 'utf8'), ctx, { filename: f }));
  return ctx;
}

const results = [];
function check(name, fn) {
  try { fn(); results.push({ name, ok: true }); console.log('  PASS  ' + name); }
  catch (e) { results.push({ name, ok: false, detail: e.message }); console.log('  FAIL  ' + name + ' — ' + e.message); }
}

console.log('\n========== v200-issue-dedupe.test.js ==========');

check('同一期号连续回传：只新增第一条，后续返回 null 不再入库', () => {
  const { Engine, Store } = makeEnv();
  const r1 = Engine.pushRecord({ red: 6, blue: 2, issue: '期 1001', source: 'screen', time: 1000 });
  assert.ok(r1 && r1.issue === '期 1001');
  assert.strictEqual(Store.state.records.length, 1);
  const r2 = Engine.pushRecord({ red: 6, blue: 2, issue: '期 1001', source: 'screen', time: 2000 });
  const r3 = Engine.pushRecord({ red: 6, blue: 2, issue: '期 1001', source: 'screen', time: 3000 });
  assert.strictEqual(r2, null);
  assert.strictEqual(r3, null);
  assert.strictEqual(Store.state.records.length, 1);
  assert.strictEqual(Store.state.records[0].time, 1000, '保留第一次写入的记录');
});

check('换到新期号照常新增；期号推进 nextIssue 正确', () => {
  const { Engine, Store } = makeEnv();
  Engine.pushRecord({ red: 6, blue: 2, issue: '期 1001', source: 'screen' });
  const r = Engine.pushRecord({ red: 3, blue: 3, issue: '期 1002', source: 'screen' });
  assert.ok(r && r.result === 'tie');
  assert.strictEqual(Store.state.records.length, 2);
  assert.strictEqual(Store.state.settings.nextIssue, 1003);
});

check('回头再出现旧期号也跳过（期号已存在，不是只比上一条）', () => {
  const { Engine, Store } = makeEnv();
  Engine.pushRecord({ red: 1, blue: 2, issue: '期 1001', source: 'screen' });
  Engine.pushRecord({ red: 3, blue: 4, issue: '期 1002', source: 'screen' });
  const dup = Engine.pushRecord({ red: 9, blue: 0, issue: '期 1001', source: 'screen' });
  assert.strictEqual(dup, null);
  assert.strictEqual(Store.state.records.length, 2);
});

check('期号写法不同但数字相同（"期 1003" / "第1003期" / "1003"）视为同一期', () => {
  const { Engine, Store } = makeEnv();
  assert.ok(Engine.pushRecord({ red: 5, blue: 1, issue: '期 1003', source: 'screen' }));
  assert.strictEqual(Engine.pushRecord({ red: 5, blue: 1, issue: '第1003期', source: 'screen' }), null);
  assert.strictEqual(Engine.pushRecord({ red: 5, blue: 1, issue: '1003', source: 'screen' }), null);
  assert.strictEqual(Store.state.records.length, 1);
});

check('红蓝数字相同但期号不同：仍然新增（去重只看期号，不看数值）', () => {
  const { Engine, Store } = makeEnv();
  Engine.pushRecord({ red: 7, blue: 7, issue: '期 2001', source: 'screen' });
  Engine.pushRecord({ red: 7, blue: 7, issue: '期 2002', source: 'screen' });
  assert.strictEqual(Store.state.records.length, 2);
});

check('未带期号（自动生成「期 N」）不受去重影响，每期都新增', () => {
  const { Engine, Store } = makeEnv();
  Engine.pushRecord({ red: 1, blue: 2, source: 'manual' });
  Engine.pushRecord({ red: 1, blue: 2, source: 'manual' });
  Engine.pushRecord({ red: 1, blue: 2, source: 'manual' });
  assert.strictEqual(Store.state.records.length, 3);
  assert.strictEqual(Store.state.records.map(r => r.issue).join(','), '期 1,期 2,期 3');
});

check('重复跳过不触发 onNewData（不刷新界面、不重复推送）', () => {
  const { Engine } = makeEnv();
  let calls = 0;
  Engine.onNewData(() => { calls++; });
  Engine.pushRecord({ red: 2, blue: 8, issue: '期 3001', source: 'screen' });
  Engine.pushRecord({ red: 2, blue: 8, issue: '期 3001', source: 'screen' });
  Engine.pushRecord({ red: 2, blue: 8, issue: '期 3001', source: 'screen' });
  assert.strictEqual(calls, 1);
});

check('重复日志只记一条（同一期连回 5 帧不刷屏），换新期后再重复会重新记', () => {
  const { Engine, Store } = makeEnv();
  for (let i = 0; i < 5; i++) Engine.pushRecord({ red: 4, blue: 1, issue: '期 4001', source: 'screen' });
  const dupLogs = () => Store.state.logs.filter(l => /期号 4001 已存在/.test(l.text)).length;
  assert.strictEqual(dupLogs(), 1);
  Engine.pushRecord({ red: 4, blue: 1, issue: '期 4002', source: 'screen' });
  Engine.pushRecord({ red: 4, blue: 1, issue: '期 4002', source: 'screen' });
  Engine.pushRecord({ red: 4, blue: 1, issue: '期 4002', source: 'screen' });
  assert.strictEqual(Store.state.logs.filter(l => /期号 4002 已存在/.test(l.text)).length, 1);
  assert.strictEqual(dupLogs(), 1);
});

check('记录被删除后再捕获同一期号可以重新入库', () => {
  const { Engine, Store } = makeEnv();
  const r = Engine.pushRecord({ red: 8, blue: 3, issue: '期 5001', source: 'screen' });
  assert.ok(r);
  Store.state.records.length = 0;   // 模拟删除该记录
  const again = Engine.pushRecord({ red: 8, blue: 3, issue: '期 5001', source: 'screen' });
  assert.ok(again && again.issue === '期 5001');
  assert.strictEqual(Store.state.records.length, 1);
});

check('首条记录的判定结果与字段保持原样（red/blue/result/source/note）', () => {
  const { Engine } = makeEnv();
  const r = Engine.pushRecord({ red: 6, blue: 2, issue: '期 6001', source: 'screen', time: 12345, note: '系统选区 · 离线识别 · 期 6001' });
  assert.strictEqual(r.red, 6);
  assert.strictEqual(r.blue, 2);
  assert.strictEqual(r.result, 'ultimate6');
  assert.strictEqual(r.source, 'screen');
  assert.strictEqual(r.time, 12345);
  assert.ok(r.id, '记录带 id');
});

check('页面侧：onData 区分「已写入」与「已存在」，dupIssue 只在重复时设置', () => {
  const appjs = fs.readFileSync(path.join(ROOT, 'js/app.js'), 'utf8');
  assert.ok(/var savedRec = Engine\.pushRecord\(\{/.test(appjs), 'onData 取得 pushRecord 返回值');
  assert.ok(/nativeDiag\.dupIssue = num;/.test(appjs), '重复时标记 dupIssue');
  assert.ok(/nativeDiag\.dupIssue === num\) noteText = '已存在'/.test(appjs), '抓帧实拍期号格显示「已存在」');
  assert.ok(/d\.dupIssue === d\.recogIssue \? ' · 已存在，未新增'/.test(appjs), '采集引擎面板显示「已存在，未新增」');
  assert.ok(/期号 ' \+ num \+ ' 已存在 · 未新增'/.test(appjs), '时间线记一条重复跳过');
  assert.ok(/if \(savedRec\) \{\s*if \(num !== null\) nativeDiag\.savedIssue = num;\s*nativeDiag\.dupIssue = null;\s*nativeDiag\.issueSaves\+\+;/.test(appjs),
    '只有真正新增时才累计「按期号写入」');
});

const pass = results.filter(x => x.ok).length;
console.log(`\n===== ${pass}/${results.length} PASS =====`);
process.exitCode = pass === results.length ? 0 : 1;
