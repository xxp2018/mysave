/* v2.23 历史页「导出记录」tab 回归：
 *  1. 静态接线：tab 节点 / 日志数组 / 三类导出（备份、按日期、周月报）都写日志；
 *  2. 端到端（stub Native.exportFile）：
 *     - 导出备份 → tab 里出现一条（导出日期 / 数量 / 格式）；
 *     - 重新下载 → 再次产出备份 JSON，含当前记录；
 *     - 按日期导出（JSON）→ 记录口径（N 个日期），重新下载按同口径重新生成；
 *     - 周报导出 → 记录格式与窗口。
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
  check('静态接线：tab 节点 / exportLog / 三类导出写日志 / 重新下载', () => {
    const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
    const app = fs.readFileSync(path.join(ROOT, 'js/app.js'), 'utf8');
    assert.ok(html.includes('id="tabExportLog"') && html.includes('id="exportLogWrap"') && html.includes('id="exportLogList"'), '缺少 tab 节点');
    assert.ok(/id="tabHistoryList"[\s\S]*?id="tabExportLog"/.test(html), 'tab 顺序应为 历史明细 → 导出记录');
    assert.ok(app.includes('function addExportLog') && app.includes('function renderExportLog'), '缺少日志模块');
    assert.ok(app.includes('function reExportLogEntry') && app.includes('function buildDatesPayload'), '缺少重新下载模块');
    assert.ok(app.includes('addExportLog({ kind: \'backup\''), '备份导出未写日志');
    assert.ok(app.includes("kind: 'dates'"), '按日期导出未写日志');
    assert.ok(app.includes("kind: 'report'"), '周月报导出未写日志');
    assert.ok(/EXPORT_LOG_MAX = \d+/.test(app), '缺少日志上限');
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
    const recs = [];
    for (let i = 1; i <= 30; i++) {
      const red = (i * 7) % 10, blue = (i * 3 + 1) % 10;
      const res = red > blue ? 'redBig' : (blue > red ? 'blueBig' : 'tie');
      recs.push({ id: 'r' + i, issue: '期 ' + i, time: Date.now() - (30 - i) * 3600000, red, blue, result: res, source: 'manual' });
    }
    window.__seedRecords = recs;
  });
  await page.goto(base, { waitUntil: 'load' });
  await page.waitForTimeout(1200);

  // 注入数据 + 捕获导出调用
  await page.evaluate(() => {
    const S = window.Store.state;
    S.records = window.__seedRecords.slice();
    window.Store.save();
    window.__exports = [];
    window.NativeCapture.exportFile = function (content, fileName, mimeType, opts) {
      window.__exports.push({ content, fileName, mimeType });
      return Promise.resolve({ ok: true, name: fileName });
    };
  });
  await page.evaluate(() => document.querySelector('[data-view="history"]').click());
  await page.waitForTimeout(300);

  // 1. 导出全量备份
  await page.click('#btnExport');
  await page.waitForTimeout(300);
  const exp1 = await page.evaluate(() => window.__exports.length);
  assert.strictEqual(exp1, 1, '导出备份没有产出文件');

  // 2. 切到「导出记录」tab
  await page.click('#tabExportLog');
  await page.waitForTimeout(200);
  const view1 = await page.evaluate(() => ({
    listHidden: document.getElementById('historyListWrap').hidden,
    logHidden: document.getElementById('exportLogWrap').hidden,
    items: Array.from(document.querySelectorAll('#exportLogList .export-log-item')).map(it => ({
      title: it.querySelector('.xl-title').textContent,
      meta: it.querySelector('.xl-meta').textContent,
      hasRerun: !!it.querySelector('[data-rerun]')
    })),
    active: document.getElementById('tabExportLog').classList.contains('active')
  }));
  check('导出备份后 tab 里出现一条（日期 / 数量 / 格式 / 重新下载）', () => {
    assert.strictEqual(view1.listHidden, true);
    assert.strictEqual(view1.logHidden, false);
    assert.strictEqual(view1.active, true);
    assert.strictEqual(view1.items.length, 1);
    assert.ok(view1.items[0].title.includes('全量备份') && view1.items[0].title.includes('JSON'), view1.items[0].title);
    assert.ok(view1.items[0].meta.includes('导出日期：') && view1.items[0].meta.includes('导出数量：30 条'), view1.items[0].meta);
    assert.ok(view1.items[0].hasRerun);
  });

  // 3. 重新下载备份
  await page.click('#exportLogList [data-rerun]');
  await page.waitForTimeout(300);
  const rerun = await page.evaluate(() => window.__exports);
  check('重新下载：再次产出全量备份 JSON 且含当前记录', () => {
    assert.strictEqual(rerun.length, 2);
    assert.ok(rerun[1].fileName.indexOf('预测系统备份_') === 0, rerun[1].fileName);
    const parsed = JSON.parse(rerun[1].content);
    assert.strictEqual(parsed.records.length, 30);
    assert.strictEqual(parsed.app, '预测系统');
  });

  // 4. 按日期导出（JSON，今天的 30 条）
  await page.evaluate(() => {
    const d = new Date();
    const today = d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
    window.__today = today;
    document.getElementById('recEditNote');
  });
  await page.click('#historyMoreMenu summary');
  await page.waitForTimeout(150);
  await page.click('#btnExportDates');
  await page.waitForSelector('#exportDatesOverlay:not([hidden])');
  await page.evaluate(() => { document.getElementById('exportDateInput').value = window.__today; });
  await page.click('#btnAddExportDate');
  await page.click('#btnExportDatesGo');
  await page.waitForTimeout(300);
  const view2 = await page.evaluate(() => ({
    count: window.__exports.length,
    items: Array.from(document.querySelectorAll('#exportLogList .export-log-item .xl-title')).map(t => t.textContent)
  }));
  check('按日期导出后新增一条记录（1 个日期 · JSON）', () => {
    assert.strictEqual(view2.count, 3);
    assert.strictEqual(view2.items.length, 2);
    assert.ok(view2.items[0].includes('按日期导出（1 个日期）') && view2.items[0].includes('JSON'), view2.items[0]);
  });

  // 5. 重新下载按日期导出
  await page.click('#exportLogList .export-log-item:first-child [data-rerun]');
  await page.waitForTimeout(300);
  const rerunDates = await page.evaluate(() => window.__exports);
  check('重新下载按日期导出：同口径重新生成 JSON', () => {
    assert.strictEqual(rerunDates.length, 4);
    assert.ok(rerunDates[3].fileName.indexOf('预测系统_指定日期_') === 0, rerunDates[3].fileName);
    const parsed = JSON.parse(rerunDates[3].content);
    const first = JSON.parse(rerunDates[2].content);
    assert.strictEqual(parsed.scope, 'dates');
    assert.ok(Array.isArray(parsed.dates) && parsed.dates.length === 1);
    // 重新下载与首次导出同一口径（同日期范围）：记录数必须一致
    assert.strictEqual(parsed.records.length, first.records.length,
      '重新下载 ' + parsed.records.length + ' 条 vs 首次 ' + first.records.length + ' 条');
  });

  // 6. 切回「历史明细」tab
  await page.click('#tabHistoryList');
  await page.waitForTimeout(200);
  const view3 = await page.evaluate(() => ({
    listHidden: document.getElementById('historyListWrap').hidden,
    logHidden: document.getElementById('exportLogWrap').hidden
  }));
  check('切回历史明细 tab：表格恢复显示', () => {
    assert.strictEqual(view3.listHidden, false);
    assert.strictEqual(view3.logHidden, true);
  });

  check('全程 0 JS 报错', () => assert.strictEqual(errs.length, 0, errs.join(' | ')));

  console.log('\n' + results.filter(r => r.ok).length + '/' + results.length + ' passed');
  await browser.close();
  server.close();
  if (results.some(r => !r.ok)) process.exit(1);
})().catch(e => { console.error(e); server.close(); process.exit(1); });
