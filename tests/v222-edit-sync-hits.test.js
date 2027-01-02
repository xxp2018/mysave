/* v2.22 编辑历史记录同步命中记录 回归：
 *  旧版 saveRecordEdit() 只改记录本身，prediction / aiPrediction.history 里
 *  同期的命中条目（实际结果 / 红蓝 / 期号 / hit）与准确率计数都不跟随。
 *  现在编辑时同步改对：
 *   - 非和局 → 和局：条目标记 isTie，计数回退；
 *   - 和局 → 非和局：按原预测方向重算 hit，计数加回；
 *   - 改成「异常」：条目移除、计数回退（等同删除口径）。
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
  if (u === '/favicon.ico') { rp.writeHead(204); rp.end(); return; }
  const f = path.join(ROOT, u);
  if (!f.startsWith(ROOT) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { rp.writeHead(404); rp.end(); return; }
  rp.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' });
  fs.createReadStream(f).pipe(rp);
});

(async () => {
  check('静态接线：syncHitRecordsForEdit 存在且在编辑保存前调用', () => {
    const app = fs.readFileSync(path.join(ROOT, 'js/app.js'), 'utf8');
    assert.ok(app.includes('function syncHitRecordsForEdit'), '缺少同步函数');
    assert.ok(app.includes('var synced = syncHitRecordsForEdit(rec,'), '编辑保存未调用同步');
    assert.ok(app.indexOf('syncHitRecordsForEdit(rec,') < app.indexOf('rec.issue = issue;'), '同步必须发生在改 rec 之前');
    assert.ok(app.includes('同期命中记录与准确率一并改对'), '弹层说明未更新');
  });

  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const base = 'http://127.0.0.1:' + server.address().port + '/index.html';
  const chromePath = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
  const browser = await chromium.launch(Object.assign({ headless: true },
    fs.existsSync(chromePath) ? { executablePath: chromePath } : {}));
  const errs = [];
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, serviceWorkers: 'block' });
  const page = await ctx.newPage();
  page.on('pageerror', e => errs.push(String(e)));
  await page.addInitScript(() => {
    window.__capEvents = {};
    window.Capacitor = {
      isNativePlatform: () => true,
      nativePromise: (p, method) => {
        if (method === 'getStatus') return Promise.resolve({ ready: true, running: false, region: '0,0,100,100;120,0,100,100' });
        if (method === 'getOverlayStatus') return Promise.resolve({ granted: true });
        if (method === 'getDesktopStatus') return Promise.resolve({ enabled: false });
        return Promise.resolve({ ok: true, granted: true });
      },
      addListener: (plugin, event, cb) => { (window.__capEvents[event] = window.__capEvents[event] || []).push(cb); return { remove() {} }; }
    };
    window.__emitCap = (event, data) => (window.__capEvents[event] || []).forEach(cb => { try { cb(data); } catch (e) {} });
  });
  await page.goto(base, { waitUntil: 'load' });
  await page.waitForTimeout(1200);

  const T = Date.now();
  await page.evaluate(T => {
    const S = window.Store.state;
    S.records = [
      { id: 'r1', issue: '期 1001', time: T - 60000, red: 8, blue: 2, result: 'redBig', source: 'manual' },
      { id: 'r2', issue: '期 1002', time: T - 30000, red: 1, blue: 9, result: 'blueBig', source: 'manual' }
    ];
    S.prediction = {
      correct: 1, total: 2, pending: null,
      history: [
        { time: 1, pick: 'red', red: 8, blue: 2, actual: 'red', actualLabel: 'redBig', hit: true, issue: '1001' },
        { time: 2, pick: 'red', red: 1, blue: 9, actual: 'blue', actualLabel: 'blueBig', hit: false, issue: '1002' }
      ]
    };
    S.aiPrediction = {
      correct: 0, total: 1, pending: null,
      history: [
        { time: 3, pick: 'blue', red: 8, blue: 2, actual: 'red', actualLabel: 'redBig', hit: false, issue: '1001' }
      ]
    };
    window.Store.save();
  }, T);
  await page.evaluate(() => document.querySelector('[data-view="history"]').click());
  await page.waitForTimeout(250);
  await page.click('[data-op="edit"][data-rid="r1"]');
  await page.waitForSelector('#recordEditOverlay:not([hidden])');

  // 步骤 1：改成和局（红5 蓝5）
  await page.selectOption('#recEditRed', '5');
  await page.selectOption('#recEditBlue', '5');
  await page.click('#btnRecordEditSave');
  await page.waitForTimeout(250);
  const afterTie = await page.evaluate(() => {
    const S = window.Store.state;
    return {
      rec: S.records.find(r => r.id === 'r1'),
      p: { total: S.prediction.total, correct: S.prediction.correct, h: S.prediction.history.find(h => /^期 1001$|^1001$/.test(h.issue || '')) },
      a: { total: S.aiPrediction.total, correct: S.aiPrediction.correct, h: S.aiPrediction.history.find(h => /^期 1001$|^1001$/.test(h.issue || '')) },
      log: ((S.logs || [])[0] || {}).text
    };
  });
  check('改成和局：两套命中条目标记 isTie，计数回退', () => {
    assert.strictEqual(afterTie.rec.result, 'tie');
    assert.strictEqual(afterTie.rec.red, 5);
    assert.strictEqual(afterTie.p.h.actual, 'tie');
    assert.strictEqual(afterTie.p.h.isTie, true);
    assert.strictEqual(afterTie.p.h.hit, undefined);
    assert.strictEqual(afterTie.p.h.red, 5);
    assert.strictEqual(afterTie.p.total, 1);
    assert.strictEqual(afterTie.p.correct, 0);
    assert.strictEqual(afterTie.a.h.isTie, true);
    assert.strictEqual(afterTie.a.total, 0);
    assert.strictEqual(afterTie.a.correct, 0);
    assert.ok(String(afterTie.log || '').includes('同步命中记录 2 条'), '操作日志未注明同步：' + afterTie.log);
  });

  // 步骤 2：从和局改成红大（红7 蓝3）
  await page.click('[data-op="edit"][data-rid="r1"]');
  await page.waitForSelector('#recordEditOverlay:not([hidden])');
  await page.selectOption('#recEditRed', '7');
  await page.selectOption('#recEditBlue', '3');
  await page.click('#btnRecordEditSave');
  await page.waitForTimeout(250);
  const afterRed = await page.evaluate(() => {
    const S = window.Store.state;
    return {
      p: { total: S.prediction.total, correct: S.prediction.correct, h: S.prediction.history.find(h => /^期 1001$|^1001$/.test(h.issue || '')) },
      a: { total: S.aiPrediction.total, correct: S.aiPrediction.correct, h: S.aiPrediction.history.find(h => /^期 1001$|^1001$/.test(h.issue || '')) }
    };
  });
  check('从和局改回红大：按原预测方向重算 hit，计数加回', () => {
    assert.strictEqual(afterRed.p.h.actual, 'red');
    assert.strictEqual(afterRed.p.h.actualLabel, 'redBig');
    assert.strictEqual(afterRed.p.h.hit, true);
    assert.strictEqual(afterRed.p.h.red, 7);
    assert.strictEqual(afterRed.p.total, 2);
    assert.strictEqual(afterRed.p.correct, 1);
    assert.strictEqual(afterRed.a.h.hit, false);
    assert.strictEqual(afterRed.a.total, 1);
    assert.strictEqual(afterRed.a.correct, 0);
  });

  // 步骤 3：改成「异常」→ 条目移除、计数回退
  await page.click('[data-op="edit"][data-rid="r1"]');
  await page.waitForSelector('#recordEditOverlay:not([hidden])');
  await page.evaluate(() => { document.getElementById('recEditAbnormal').checked = true; });
  await page.click('#btnRecordEditSave');
  await page.waitForTimeout(250);
  const afterAbn = await page.evaluate(() => {
    const S = window.Store.state;
    return {
      rec: S.records.find(r => r.id === 'r1'),
      pTotal: S.prediction.total, pCorrect: S.prediction.correct,
      pHas: S.prediction.history.some(h => /^期 1001$|^1001$/.test(h.issue || '')),
      aTotal: S.aiPrediction.total, aCorrect: S.aiPrediction.correct,
      aHas: S.aiPrediction.history.some(h => /^期 1001$|^1001$/.test(h.issue || ''))
    };
  });
  check('改成异常：命中条目移除、计数回退（等同删除口径）', () => {
    assert.strictEqual(afterAbn.rec.abnormal, true);
    assert.strictEqual(afterAbn.pHas, false);
    assert.strictEqual(afterAbn.pTotal, 1);
    assert.strictEqual(afterAbn.pCorrect, 0);
    assert.strictEqual(afterAbn.aHas, false);
    assert.strictEqual(afterAbn.aTotal, 0);
    assert.strictEqual(afterAbn.aCorrect, 0);
  });

  check('全程 0 JS 报错', () => assert.strictEqual(errs.length, 0, errs.join(' | ')));

  console.log('\n' + results.filter(r => r.ok).length + '/' + results.length + ' passed');
  await browser.close();
  server.close();
  if (results.some(r => !r.ok)) process.exit(1);
})().catch(e => { console.error(e); server.close(); process.exit(1); });
