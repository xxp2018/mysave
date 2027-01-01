/* v2.01 回归：删除历史记录时，两套预测（算力 / AI）里对应的命中记录同步删除，
 * 准确率计数（correct/total）一并回退；撤销删除时原样恢复；无对应命中记录时不误删。
 *
 * 覆盖：
 *  1. 删除命中记录（算力命中 / AI 未命中）→ 两边对应条目移除、计数回退；
 *  2. 撤销 → 记录、两套命中记录的位置顺序与计数完全恢复；
 *  3. 删除算力未命中、AI 命中的记录 → 对应条目移除、两边命中数各自回退；
 *  4. 和局条目（isTie，不进 total/correct）→ 只移除展示条目，不改计数；
 *  5. 无期号记录 → 按红蓝匹配移除对应无期号条目；
 *  6. 没有任何命中记录的记录 → 两套命中记录与计数保持不变，日志不写「同步删除命中记录」；
 *  7. 全程 0 JS 报错。
 */
const { chromium } = require('playwright');
const fs = require('fs');
const http = require('http');
const path = require('path');
const assert = require('assert');

const ROOT = path.resolve(__dirname, '..');
const MIME = {
  '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css',
  '.json': 'application/json', '.png': 'image/png', '.webmanifest': 'application/manifest+json'
};

const results = [];
function check(name, fn) {
  try { fn(); results.push({ name, ok: true }); console.log('  PASS  ' + name); }
  catch (e) { results.push({ name, ok: false }); console.log('  FAIL  ' + name + ' — ' + e.message); }
}

const server = http.createServer((rq, rp) => {
  let u = decodeURIComponent(rq.url.split('?')[0]);
  if (u === '/') u = '/index.html';
  const f = path.join(ROOT, u);
  if (!f.startsWith(ROOT) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { rp.writeHead(404); rp.end(); return; }
  rp.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' });
  fs.createReadStream(f).pipe(rp);
});

function seedState() {
  const t = Date.now();
  const rec = (id, issue, red, blue, result, time) => ({ id, issue, time, red, blue, result, source: 'manual', abnormal: false, note: '' });
  const hist = (issue, hit, red, blue, extra) => Object.assign({
    time: t, pick: 'red', pickProb: 0.6, red, blue,
    actual: hit ? 'red' : 'blue', actualLabel: hit ? 'redBig' : 'blueBig',
    hit, strength: 60, issue
  }, extra || {});
  return {
    records: [
      rec('r1', '期 1001', 8, 2, 'redBig', t - 5000),
      rec('r2', '期 1002', 1, 8, 'blueBig', t - 4000),
      rec('r3', '期 1003', 7, 0, 'redBig', t - 3000),
      rec('r4', '期 1004', 5, 5, 'tie', t - 2000),
      rec('r5', '', 3, 4, 'blueBig', t - 1000),
      rec('r6', '期 1009', 6, 1, 'redBig', t)
    ],
    prediction: {
      correct: 3, total: 4, pending: null,
      history: [
        { time: t, pick: 'red', pickProb: 0.5, red: 5, blue: 5, actual: 'tie', actualLabel: 'tie', isTie: true, strength: 50, issue: '期 1004' },
        hist('期 1003', true, 7, 0),
        hist('期 1002', false, 1, 8),
        hist('期 1001', true, 8, 2),
        hist('', true, 3, 4)
      ]
    },
    aiPrediction: {
      correct: 1, total: 3, pending: null,
      history: [
        hist('期 1003', false, 7, 0),
        hist('期 1002', true, 1, 8),
        hist('', false, 3, 4)
      ]
    }
  };
}

(async () => {
  await new Promise(res => server.listen(0, '127.0.0.1', res));
  const base = 'http://127.0.0.1:' + server.address().port + '/index.html';
  const browser = await chromium.launch({ headless: true });
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, serviceWorkers: 'block' });
  const page = await ctx.newPage();
  const errs = []; page.on('pageerror', e => errs.push(String(e)));

  // 假 Capacitor 原生桥（避免原生路径报错，保持与真机页面一致的初始化流程）
  await page.addInitScript(() => {
    window.Capacitor = {
      isNativePlatform: () => true,
      addListener() { return { remove() {} }; },
      nativePromise(plugin, method) {
        if (method === 'getStatus') return Promise.resolve({ ready: true, running: false, region: '' });
        if (method === 'getOverlayStatus') return Promise.resolve({ granted: true });
        if (method === 'getDesktopStatus') return Promise.resolve({ enabled: false });
        if (method === 'getAbi') return Promise.resolve({ abi: 'arm64-v8a' });
        return Promise.resolve({ ok: true });
      }
    };
  });

  await page.goto(base, { waitUntil: 'load' });
  await page.waitForTimeout(800);
  await page.evaluate((s) => { localStorage.setItem('datamonitor.v1', JSON.stringify(s)); }, seedState());
  await page.reload({ waitUntil: 'load' });
  await page.waitForTimeout(1500);

  await page.evaluate(() => document.querySelector('.nav-item[data-view="history"]').click());
  await page.waitForTimeout(400);

  const snap = () => page.evaluate(() => {
    const st = window.Store.state;
    const pick = (box) => (box && box.history || []).map(h => h.issue === '' ? '(无期号)' : h.issue);
    return {
      recs: (st.records || []).map(r => r.issue === '' ? '(无期号)' : r.issue),
      pred: { issues: pick(st.prediction), correct: st.prediction.correct, total: st.prediction.total },
      ai: { issues: pick(st.aiPrediction), correct: st.aiPrediction.correct, total: st.aiPrediction.total },
      logs: (st.logs || []).map(l => l.text),
      domHistory: (document.getElementById('forecastHistory') || {}).textContent || '',
      undoText: (document.getElementById('undoText') || {}).textContent || '',
      undoHidden: (document.getElementById('undoBar') || {}).hidden
    };
  });
  const del = async (rid) => {
    await page.evaluate((id) => {
      const btn = document.querySelector('#historyBody [data-op="del"][data-rid="' + id + '"]');
      if (!btn) throw new Error('delete button not found: ' + id);
      btn.click();
    }, rid);
    await page.waitForTimeout(450);
  };
  const undo = async () => {
    await page.click('#undoBtn');
    await page.waitForTimeout(500);
  };

  // 初始态确认（seed 未被启动流程改写）
  let s = await snap();
  check('初始种子：命中记录与计数按预置载入', () => {
    assert.deepStrictEqual(s.recs, ['期 1001', '期 1002', '期 1003', '期 1004', '(无期号)', '期 1009']);
    assert.deepStrictEqual(s.pred.issues, ['期 1004', '期 1003', '期 1002', '期 1001', '(无期号)']);
    assert.strictEqual(s.pred.correct, 3); assert.strictEqual(s.pred.total, 4);
    assert.deepStrictEqual(s.ai.issues, ['期 1003', '期 1002', '(无期号)']);
    assert.strictEqual(s.ai.correct, 1); assert.strictEqual(s.ai.total, 3);
  });

  // 1) 删除 期 1003：算力命中（correct-1,total-1）+ AI 未命中（correct 不变,total-1）
  await del('r3');
  s = await snap();
  check('删除期 1003：两套对应命中记录移除、计数各自回退', () => {
    assert.deepStrictEqual(s.recs, ['期 1001', '期 1002', '期 1004', '(无期号)', '期 1009']);
    assert.deepStrictEqual(s.pred.issues, ['期 1004', '期 1002', '期 1001', '(无期号)']);
    assert.strictEqual(s.pred.correct, 2); assert.strictEqual(s.pred.total, 3);
    assert.deepStrictEqual(s.ai.issues, ['期 1002', '(无期号)']);
    assert.strictEqual(s.ai.correct, 1); assert.strictEqual(s.ai.total, 2);
    assert.ok(!s.domHistory.includes('期 1003'), '首页命中记录列表不应再出现期 1003');
    assert.ok(s.domHistory.includes('期 1002') && s.domHistory.includes('期 1004'), '其他命中记录应保留');
    assert.ok(s.logs.some(t => t.indexOf('同步删除命中记录 2 条') >= 0), '日志应记录同步删除命中记录条数');
    assert.ok(!s.undoHidden && s.undoText.indexOf('含命中记录') >= 0, '撤销条应提示含命中记录');
  });

  // 撤销条提示文字在窄屏也不折行、不被挤下去（v2.01 补充修复）
  {
    await page.setViewportSize({ width: 320, height: 844 });
    await page.waitForTimeout(150);
    const layout = await page.evaluate(() => {
      const bar = document.getElementById('undoBar');
      const txt = document.getElementById('undoText');
      const btn = document.getElementById('undoBtn');
      const rb = bar.getBoundingClientRect(), rt = txt.getBoundingClientRect(), rbtn = btn.getBoundingClientRect();
      return {
        barLeft: rb.left, barRight: rb.right, vw: window.innerWidth,
        txtH: rt.height, barH: rb.height, btnH: rbtn.height,
        btnWhiteSpace: getComputedStyle(btn).whiteSpace,
        txtWhiteSpace: getComputedStyle(txt).whiteSpace
      };
    });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(150);
    try {
      assert.strictEqual(layout.txtWhiteSpace, 'nowrap');
      assert.strictEqual(layout.btnWhiteSpace, 'nowrap');
      assert.ok(layout.txtH < 22, '撤销文字应为单行（实测高度 ' + layout.txtH + '）');
      assert.ok(layout.btnH < 42, '撤销按钮文字不应折成两行（实测高度 ' + layout.btnH + '）');
      assert.ok(Math.abs((layout.barLeft + layout.barRight) / 2 - layout.vw / 2) < 2, '撤销条应水平居中');
      assert.ok(layout.barLeft >= 0 && layout.barRight <= layout.vw, '撤销条不应超出屏幕');
      results.push({ name: '撤销条单行布局', ok: true });
      console.log('  PASS  撤销条提示文字单行、按钮不折行、水平居中不超出屏幕（320px）');
    } catch (e) {
      results.push({ name: '撤销条单行布局', ok: false });
      console.log('  FAIL  撤销条单行布局 — ' + e.message);
    }
  }

  // 2) 撤销：记录、两套命中记录原位置与计数全部恢复
  await undo();
  s = await snap();
  check('撤销删除：记录、两套命中记录顺序与计数原样恢复', () => {
    assert.deepStrictEqual(s.recs, ['期 1001', '期 1002', '期 1003', '期 1004', '(无期号)', '期 1009']);
    assert.deepStrictEqual(s.pred.issues, ['期 1004', '期 1003', '期 1002', '期 1001', '(无期号)']);
    assert.strictEqual(s.pred.correct, 3); assert.strictEqual(s.pred.total, 4);
    assert.deepStrictEqual(s.ai.issues, ['期 1003', '期 1002', '(无期号)']);
    assert.strictEqual(s.ai.correct, 1); assert.strictEqual(s.ai.total, 3);
    assert.ok(s.domHistory.includes('期 1003'), '首页命中记录列表应恢复期 1003');
    assert.ok(s.logs.some(t => t.indexOf('撤销删除：期 1003（含命中记录 2 条）') >= 0), '撤销日志应注明恢复命中记录');
  });

  // 3) 删除 期 1002：算力未命中（total-1，correct 不变）+ AI 命中（correct-1,total-1）
  await del('r2');
  s = await snap();
  check('删除期 1002：算力未命中与 AI 命中条目分别移除、命中数回退', () => {
    assert.deepStrictEqual(s.recs, ['期 1001', '期 1003', '期 1004', '(无期号)', '期 1009']);
    assert.deepStrictEqual(s.pred.issues, ['期 1004', '期 1003', '期 1001', '(无期号)']);
    assert.strictEqual(s.pred.correct, 3); assert.strictEqual(s.pred.total, 3);
    assert.deepStrictEqual(s.ai.issues, ['期 1003', '(无期号)']);
    assert.strictEqual(s.ai.correct, 0); assert.strictEqual(s.ai.total, 2);
    assert.ok(s.domHistory.indexOf('期 1002') < 0, '首页命中记录列表不应再出现期 1002');
  });
  await undo();

  // 4) 删除和局 期 1004：只移除展示条目，不动 total/correct
  await del('r4');
  s = await snap();
  check('删除和局期 1004：和局条目移除但准确率计数不变', () => {
    assert.deepStrictEqual(s.pred.issues, ['期 1003', '期 1002', '期 1001', '(无期号)']);
    assert.strictEqual(s.pred.correct, 3); assert.strictEqual(s.pred.total, 4);
    assert.deepStrictEqual(s.ai.issues, ['期 1003', '期 1002', '(无期号)']);
    assert.strictEqual(s.ai.correct, 1); assert.strictEqual(s.ai.total, 3);
  });
  await undo();

  // 5) 删除无期号记录（r5）：按红蓝匹配移除两套的无期号条目
  await del('r5');
  s = await snap();
  check('删除无期号记录：按红蓝匹配移除两套无期号命中条目并回退计数', () => {
    assert.deepStrictEqual(s.pred.issues, ['期 1004', '期 1003', '期 1002', '期 1001']);
    assert.strictEqual(s.pred.correct, 2); assert.strictEqual(s.pred.total, 3);
    assert.deepStrictEqual(s.ai.issues, ['期 1003', '期 1002']);
    assert.strictEqual(s.ai.correct, 1); assert.strictEqual(s.ai.total, 2);
  });
  await undo();

  // 6) 删除 期 1009：没有对应命中记录，不得改动命中记录/计数
  await del('r6');
  s = await snap();
  check('删除无命中记录的期 1009：命中记录与计数保持不变', () => {
    assert.deepStrictEqual(s.recs, ['期 1001', '期 1002', '期 1003', '期 1004', '(无期号)']);
    assert.deepStrictEqual(s.pred.issues, ['期 1004', '期 1003', '期 1002', '期 1001', '(无期号)']);
    assert.strictEqual(s.pred.correct, 3); assert.strictEqual(s.pred.total, 4);
    assert.deepStrictEqual(s.ai.issues, ['期 1003', '期 1002', '(无期号)']);
    assert.strictEqual(s.ai.correct, 1); assert.strictEqual(s.ai.total, 3);
    const lastDelLog = s.logs.find(t => t.indexOf('删除记录：期 1009') === 0);
    assert.ok(lastDelLog && lastDelLog.indexOf('同步删除命中记录') < 0, '无对应命中记录时日志不应写同步删除');
  });
  await undo();

  // 7) 页面无未捕获异常
  check('全程 0 JS 报错', () => {
    assert.deepStrictEqual(errs, []);
  });

  const failed = results.filter(r => !r.ok);
  console.log('\n===== ' + (results.length - failed.length) + '/' + results.length + ' PASS =====');
  await browser.close();
  server.close();
  process.exit(failed.length ? 1 : 0);
})().catch(e => { console.error('TEST CRASH', e && e.stack || e); process.exit(1); });
