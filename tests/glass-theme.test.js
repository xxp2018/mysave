/* 验证 v1.46 液态玻璃主题：切换、磨砂计算样式、四色主色调、布局、回归 */
const { chromium } = require('playwright');
const fs = require('fs'), http = require('http'), path = require('path');
const ROOT = path.resolve(__dirname, '..'), PORT = 8923;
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

  // 进入设置页
  await p.evaluate(() => [...document.querySelectorAll('.nav-item')].find(b => b.dataset.view === 'settings').click());
  await p.waitForTimeout(200);

  const btnCount = await p.locator('#themeSeg button').count();
  const hasGlassBtn = await p.locator('#themeSeg button[data-theme="glass"]').count();

  // 点击液态玻璃
  await p.locator('#themeSeg button[data-theme="glass"]').click();
  await p.waitForTimeout(300);

  const r = await p.evaluate(() => {
    const body = getComputedStyle(document.body);
    const panel = document.querySelector('#view-settings .panel');
    const ps = getComputedStyle(panel);
    const top = getComputedStyle(document.querySelector('.topbar'));
    const nav = getComputedStyle(document.querySelector('.bottom-nav'));
    const active = document.querySelector('#themeSeg button.active');
    const meta = document.querySelector('meta[name="theme-color"]');
    return {
      themeAttr: document.documentElement.getAttribute('data-theme'),
      metaColor: meta && meta.getAttribute('content'),
      activeLabel: active && active.textContent.trim(),
      bodyHasGradient: body.backgroundImage.indexOf('radial-gradient') >= 0,
      panelBackdrop: ps.backdropFilter || ps.webkitBackdropFilter,
      panelBorder: ps.borderTopColor,
      panelShadow: ps.boxShadow.slice(0, 60),
      panelAnim: ps.animationName,
      topBackdrop: top.backdropFilter || top.webkitBackdropFilter,
      navBackdrop: nav.backdropFilter || nav.webkitBackdropFilter,
      overflowX: document.documentElement.scrollWidth > window.innerWidth + 1,
      scrollW: document.documentElement.scrollWidth,
      viewW: window.innerWidth,
      accent: getComputedStyle(document.documentElement).getPropertyValue('--accent').trim(),
      version: (window.Store && window.Store.state && document.title) || ''
    };
  });

  // 四色主色调在 glass 下仍可切换
  const accents = {};
  for (const c of ['red', 'blue', 'purple', 'teal']) {
    await p.locator(`#colorOptions button[data-color="${c}"]`).click();
    await p.waitForTimeout(80);
    accents[c] = await p.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--accent').trim());
  }

  // 回到首页，确认面板未溢出
  await p.evaluate(() => [...document.querySelectorAll('.nav-item')].find(b => b.dataset.view === 'monitor').click());
  await p.waitForTimeout(250);
  const r2 = await p.evaluate(() => ({
    themeAttr: document.documentElement.getAttribute('data-theme'),
    overflowX: document.documentElement.scrollWidth > window.innerWidth + 1,
    panels: document.querySelectorAll('.panel').length,
    firstPanelBackdrop: getComputedStyle(document.querySelector('.panel')).backdropFilter,
    backCount: window.__dmBackCount ? window.__dmBackCount() : -1
  }));

  await p.screenshot({ path: path.join(__dirname, 'glass-app.png'), fullPage: false });

  const ok =
    btnCount === 6 && hasGlassBtn === 1 &&
    r.themeAttr === 'glass' && r.metaColor === '#f3ece2' && r.activeLabel === '液态玻璃' &&
    r.bodyHasGradient && r.panelBackdrop.indexOf('blur') >= 0 &&
    r.topBackdrop.indexOf('blur') >= 0 && r.navBackdrop.indexOf('blur') >= 0 &&
    r.panelAnim === 'glass-sheen' && !r.overflowX &&
    accents.red !== accents.blue && accents.blue !== accents.purple && accents.purple !== accents.teal &&
    r2.themeAttr === 'glass' && !r2.overflowX && r2.firstPanelBackdrop.indexOf('blur') >= 0 &&
    r2.backCount === 0 && errs.length === 0;

  console.log(JSON.stringify({ btnCount, hasGlassBtn, ...r, accents, r2 }, null, 2));
  console.log('报错:', errs.length ? errs.slice(0, 4) : '(无)');
  console.log(ok ? '\n===== PASS =====' : '\n===== FAIL =====');
  await b.close(); s.close();
  process.exit(ok ? 0 : 1);
});
