/* v1.76.1 回归：设置页主题皮肤组（4 个按钮）在窄屏不得横向溢出，
 * 不得把 fixed 顶栏/底栏挤出视口，按钮文字不得被裁切。 */
const { chromium } = require('playwright');
const fs = require('fs'), http = require('http'), path = require('path');
const ROOT = path.resolve(__dirname, '..');
const PORT = 9031;
const MIME = { '.html':'text/html','.js':'application/javascript','.css':'text/css','.json':'application/json','.png':'image/png','.webmanifest':'application/manifest+json' };
const results = [];
function check(name, ok, detail) { results.push({ name, ok: !!ok }); console.log((ok ? '  PASS  ' : '  FAIL  ') + name + (detail ? '  — ' + detail : '')); }
const server = http.createServer((rq, rp) => {
  let u = decodeURIComponent(rq.url.split('?')[0]); if (u === '/') u = '/index.html';
  const f = path.join(ROOT, u);
  if (!f.startsWith(ROOT) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { rp.writeHead(404); rp.end(); return; }
  rp.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' });
  fs.createReadStream(f).pipe(rp);
});
server.listen(PORT, '127.0.0.1', async () => {
  const b = await chromium.launch({ headless: true });
  try {
    for (const w of [320, 360, 390]) {
      const ctx = await b.newContext({ viewport: { width: w, height: 780 }, serviceWorkers: 'block' });
      const p = await ctx.newPage();
      const errs = []; p.on('pageerror', e => errs.push(e.message));
      await p.route('**/mysoft/latest.json*', r => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ version: '1.0', versionCode: 100 }) }));
      await p.goto(`http://127.0.0.1:${PORT}/index.html`, { waitUntil: 'load' });
      await p.waitForTimeout(500);
      await p.evaluate(() => [...document.querySelectorAll('.nav-item')].find(x => x.dataset.view === 'settings').click());
      await p.waitForTimeout(250);
      const r = await p.evaluate(() => {
        const de = document.documentElement;
        const btns = [...document.querySelectorAll('#themeSeg .theme-seg-skins button')];
        const info = btns.map(x => {
          const rr = x.getBoundingClientRect();
          const range = document.createRange(); range.selectNodeContents(x);
          const tw = range.getBoundingClientRect().width;
          return { w: Math.round(rr.width), h: Math.round(rr.height), top: Math.round(rr.top), clip: x.scrollWidth > x.clientWidth + 1, tw: Math.round(tw), cw: x.clientWidth };
        });
        const nav = document.querySelector('.bottom-nav').getBoundingClientRect();
        const top = document.querySelector('.topbar').getBoundingClientRect();
        return {
          overflow: de.scrollWidth > window.innerWidth + 1,
          scrollW: de.scrollWidth, vw: window.innerWidth,
          btnCount: btns.length,
          anyClip: info.some(i => i.clip),
          singleRow: new Set(info.map(i => i.top)).size === 1,
          minH: Math.min(...info.map(i => i.h)),
          navInView: nav.bottom <= window.innerHeight + 1 && nav.top >= 0 && Math.round(nav.width) === window.innerWidth,
          topInView: Math.round(top.top) === 0 && Math.round(top.width) === window.innerWidth
        };
      });
      check(w + 'px 设置页无横向溢出', !r.overflow, 'scrollW=' + r.scrollW + ' vw=' + r.vw);
      check(w + 'px 皮肤按钮 4 个且文字不裁切', r.btnCount === 4 && !r.anyClip, JSON.stringify({ btnCount: r.btnCount, anyClip: r.anyClip }));
      check(w + 'px 皮肤按钮一行展示', r.singleRow, 'singleRow=' + r.singleRow);
      check(w + 'px 按钮触控高度 ≥44', r.minH >= 44, 'minH=' + r.minH);
      check(w + 'px 顶栏与底栏都在视口内', r.navInView && r.topInView, JSON.stringify({ navInView: r.navInView, topInView: r.topInView }));
      check(w + 'px 无 JS 报错', errs.length === 0, errs.slice(0, 2).join(' | '));
      await ctx.close();
    }
    const pass = results.filter(x => x.ok).length;
    console.log(`\n===== ${pass}/${results.length} PASS =====`);
    process.exitCode = pass === results.length ? 0 : 1;
  } finally { await b.close(); server.close(); }
});
