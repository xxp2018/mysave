/* 验证「我的」页面数据源接入方式模块已隐藏，且 renderSettings 不报错 */
const { chromium } = require('playwright');
const fs = require('fs'), http = require('http'), path = require('path');
const ROOT = path.resolve(__dirname, '..'), PORT = 8920;
const MIME = { '.html':'text/html','.js':'application/javascript','.css':'text/css','.json':'application/json','.png':'image/png','.webmanifest':'application/manifest+json' };
const s = http.createServer((rq, rp) => {
  let p = decodeURIComponent(rq.url.split('?')[0]); if (p === '/') p = '/index.html';
  const f = path.join(ROOT, p);
  if (!f.startsWith(ROOT) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { rp.writeHead(404); rp.end(); return; }
  rp.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' });
  fs.createReadStream(f).pipe(rp);
});
s.listen(PORT, '127.0.0.1', async () => {
  const b = await chromium.launch({ headless: true });
  const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
  const p = await ctx.newPage();
  const errs = [];
  p.on('pageerror', e => errs.push('pageerror: ' + e.message));
  p.on('console', m => { if (m.type() === 'error') errs.push('console: ' + m.text()); });
  await p.goto(`http://127.0.0.1:${PORT}/index.html`, { waitUntil: 'load' });
  await p.waitForTimeout(700);
  await p.evaluate(() => [...document.querySelectorAll('.nav-item')].find(b => b.dataset.view === 'settings').click());
  await p.waitForTimeout(250);
  const r = await p.evaluate(() => {
    const sec = [...document.querySelectorAll('#view-settings section.panel')]
      .find(s => (s.querySelector('.panel-head h2') || {}).textContent === '数据源');
    const cs = sec ? getComputedStyle(sec) : null;
    const row = document.querySelector('#view-settings .setting-label');
    // 仍应能看到的首页模块
    const theme = [...document.querySelectorAll('#view-settings section.panel')]
      .some(s => (s.querySelector('.panel-head h2') || {}).textContent === '外观主题' && getComputedStyle(s).display !== 'none');
    return {
      found: !!sec,
      hasHiddenAttr: sec ? sec.hasAttribute('hidden') : false,
      display: cs ? cs.display : null,
      visible: cs ? cs.display !== 'none' : null,
      themeVisible: theme,
      dataSourceValue: (document.getElementById('dataSource') || {}).value,
      simIntervalValue: (document.getElementById('simInterval') || {}).value,
      backCount: window.__dmBackCount ? window.__dmBackCount() : -1
    };
  });
  const ok = r.found && r.hasHiddenAttr && r.display === 'none' && !r.visible &&
             r.themeVisible && r.dataSourceValue === 'simulate' && r.simIntervalValue === '12' &&
             r.backCount === 0 && errs.length === 0;
  console.log(JSON.stringify(r, null, 2));
  console.log('报错:', errs.length ? errs.slice(0, 4) : '(无)');
  console.log(ok ? '\n===== PASS =====' : '\n===== FAIL =====');
  await b.close(); s.close();
  process.exit(ok ? 0 : 1);
});
