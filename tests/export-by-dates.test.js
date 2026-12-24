/* 历史记录按多个日期导出：
 *  - 多个离散日期选择（添加 / 去重 / 移除）
 *  - 日期区间模式
 *  - JSON 与 CSV 两种导出内容正确
 *  - 返回键只关弹层
 */
const { chromium } = require('playwright');
const fs = require('fs');
const http = require('http');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const PORT = 8936;
const MIME = {
  '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css',
  '.json': 'application/json', '.png': 'image/png', '.webmanifest': 'application/manifest+json'
};
function serve() {
  return new Promise((res) => {
    const s = http.createServer((req, rp) => {
      let p = decodeURIComponent(req.url.split('?')[0]);
      if (p === '/') p = '/index.html';
      const f = path.join(ROOT, p);
      if (!f.startsWith(ROOT) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) {
        rp.writeHead(404); rp.end('nf'); return;
      }
      rp.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' });
      fs.createReadStream(f).pipe(rp);
    });
    s.listen(PORT, '127.0.0.1', () => res(s));
  });
}
const results = [];
function check(name, ok, detail) {
  results.push({ name, ok: !!ok, detail });
  console.log((ok ? '  PASS  ' : '  FAIL  ') + name + (detail ? '  — ' + detail : ''));
}

const day = (y, m, d) => new Date(y, m - 1, d, 12, 0, 0).getTime();
const RECS = [
  { id: 'a', issue: '期 1', time: day(2026, 12, 18), red: 1, blue: 2, result: 'blueBig', source: 'manual', abnormal: false, note: '' },
  { id: 'b', issue: '期 2', time: day(2026, 12, 19), red: 3, blue: 4, result: 'blueBig', source: 'manual', abnormal: false, note: '' },
  { id: 'c', issue: '期 3', time: day(2026, 12, 20), red: 5, blue: 6, result: 'blueBig', source: 'manual', abnormal: false, note: '' }
];

(async () => {
  const server = await serve();
  const b = await chromium.launch({ headless: true });
  const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
  const p = await ctx.newPage();
  const errs = [];
  p.on('pageerror', e => errs.push(e.message));
  p.on('console', m => { if (m.type() === 'error') errs.push(m.text()); });

  try {
    await p.route('**/mysoft/latest.json*', r => r.fulfill({
      status: 200, contentType: 'application/json', body: JSON.stringify({ version: '1.0', versionCode: 100 })
    }));
    await p.goto(`http://127.0.0.1:${PORT}/index.html`, { waitUntil: 'load' });
    await p.waitForTimeout(700);   // 等首屏 init 跑完，否则注入的 records 会被空状态覆盖
    await p.evaluate((recs) => {
      const st = JSON.parse(localStorage.getItem('datamonitor.v1') || '{}');
      st.records = recs;
      localStorage.setItem('datamonitor.v1', JSON.stringify(st));
    }, RECS);
    await p.reload({ waitUntil: 'load' });
    await p.waitForTimeout(700);

    // 捕获原生导出调用
    await p.evaluate(() => {
      window.__exports = [];
      window.NativeCapture.exportFile = (text, name, mime) => {
        window.__exports.push({ text, name, mime });
        return Promise.resolve({ ok: true });
      };
    });

    await p.evaluate(() => {
      const nav = [...document.querySelectorAll('.nav-item')].find(x => x.dataset.view === 'history');
      if (nav) nav.click();
    });
    await p.waitForTimeout(200);
    await p.evaluate(() => document.getElementById('btnExportDates').click());
    await p.waitForTimeout(200);
    check('弹层打开', await p.evaluate(() => document.getElementById('exportDatesOverlay').hidden === false));

    await p.evaluate(() => {
      document.getElementById('exportDateInput').value = '2026-12-18';
      document.getElementById('btnAddExportDate').click();
    });
    await p.waitForTimeout(100);
    await p.evaluate(() => {
      document.getElementById('exportDateInput').value = '2026-12-20';
      document.getElementById('btnAddExportDate').click();
    });
    await p.waitForTimeout(150);
    const multi = await p.evaluate(() => ({
      chips: document.querySelectorAll('#exportDateChips .chip').length,
      hint: document.getElementById('exportDatesHint').textContent
    }));
    check('添加两个日期', multi.chips === 2, JSON.stringify(multi));
    check('多日期筛选为 2 条', /2 条记录/.test(multi.hint), multi.hint);

    // 重复添加不生效
    await p.evaluate(() => {
      document.getElementById('exportDateInput').value = '2026-12-18';
      document.getElementById('btnAddExportDate').click();
    });
    await p.waitForTimeout(100);
    check('重复日期不重复添加', await p.evaluate(() => document.querySelectorAll('#exportDateChips .chip').length) === 2);

    // 导出 JSON
    await p.evaluate(() => document.getElementById('btnExportDatesGo').click());
    await p.waitForTimeout(300);
    const jsonExp = await p.evaluate(() => window.__exports.slice(-1)[0]);
    let parsed = null;
    try { parsed = JSON.parse(jsonExp.text); } catch (e) {}
    check('JSON 导出含 2 条记录', parsed && parsed.records.length === 2, parsed ? String(parsed.records.length) : 'parse fail');
    check('JSON 记录为所选日期', parsed && parsed.records.map(r => r.id).sort().join(',') === 'a,c',
      parsed ? parsed.records.map(r => r.id).join(',') : '-');
    check('JSON scope 为 dates', parsed && parsed.scope === 'dates', parsed && parsed.scope);

    // 重新打开，切区间 + CSV
    await p.evaluate(() => document.getElementById('btnExportDates').click());
    await p.waitForTimeout(150);
    await p.evaluate(() => {
      [...document.querySelectorAll('#exportDatesMode button')].find(b => b.dataset.mode === 'range').click();
      document.getElementById('exportDateFrom').value = '2026-12-19';
      document.getElementById('exportDateTo').value = '2026-12-20';
      document.getElementById('exportDateFrom').dispatchEvent(new Event('change'));
      document.getElementById('btnExportDatesGo').click();
    });
    await p.waitForTimeout(300);
    const rangeHint = await p.evaluate(() => document.getElementById('exportDatesHint').textContent);
    check('区间筛选为 2 条', /2 条记录/.test(rangeHint), rangeHint);

    await p.evaluate(() => document.getElementById('btnExportDates').click());
    await p.waitForTimeout(150);
    await p.evaluate(() => {
      [...document.querySelectorAll('#exportDatesMode button')].find(b => b.dataset.mode === 'range').click();
      document.getElementById('exportDateFrom').value = '2026-12-19';
      document.getElementById('exportDateTo').value = '2026-12-20';
      document.getElementById('exportDateFrom').dispatchEvent(new Event('change'));
      [...document.querySelectorAll('#exportFormat button')].find(b => b.dataset.format === 'csv').click();
      document.getElementById('btnExportDatesGo').click();
    });
    await p.waitForTimeout(300);
    const csvExp = await p.evaluate(() => window.__exports.slice(-1)[0]);
    check('CSV 导出 mime 正确', csvExp && csvExp.mime === 'text/csv', csvExp && csvExp.mime);
    check('CSV 含表头与 2 行数据', csvExp && /期号,时间戳/.test(csvExp.text) && csvExp.text.trim().split(/\r?\n/).length === 3,
      csvExp ? String(csvExp.text.trim().split(/\r?\n/).length) : '-');

    // 返回键关弹层
    await p.evaluate(() => document.getElementById('btnExportDates').click());
    await p.waitForTimeout(150);
    await p.evaluate(() => window.__dmBackHandle());
    await p.waitForTimeout(150);
    check('返回键关闭导出弹层', await p.evaluate(() => document.getElementById('exportDatesOverlay').hidden === true));

    check('0 报错', errs.length === 0, errs.slice(0, 3).join(' | '));
    const pass = results.filter(x => x.ok).length;
    console.log(`\n===== ${pass}/${results.length} PASS =====`);
    process.exitCode = pass === results.length ? 0 : 1;
  } finally {
    await b.close();
    server.close();
  }
})().catch(e => { console.error(e); process.exit(1); });
