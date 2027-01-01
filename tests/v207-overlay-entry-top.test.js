/* v2.07 回归：「开启悬浮窗」入口挪到「我的」页面顶部
 *
 * 覆盖：
 *  1. 「我的」页第一个 panel 就是「桌面显示」面板（含实时悬浮窗开关）
 *  2. 悬浮窗开关按钮可见、文案正常、点击后走 setOverlayEnabled
 *  3. 页面上只有一个「开启悬浮窗」按钮（未重复留旧入口）
 *  4. 面板顺序：桌面显示 → 外观主题 → 统计设置
 *  5. 全程 0 JS 报错
 */
const fs = require('fs');
const path = require('path');
const http = require('http');
const { chromium } = require('playwright');

const ROOT = path.resolve(__dirname, '..');
const PORT = 9097;
const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const MIME = { '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png' };

const results = [];
function check(name, ok, detail) {
  results.push({ name, ok: !!ok, detail });
  console.log((ok ? '  PASS  ' : '  FAIL  ') + name + (detail ? '  — ' + detail : ''));
}

const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');

const server = http.createServer((rq, rp) => {
  let u = decodeURIComponent(rq.url.split('?')[0]);
  if (u === '/') u = '/index.html';
  if (u === '/favicon.ico') { rp.writeHead(204); rp.end(); return; }   // 避免浏览器请求 favicon 产生无关 404
  const f = path.join(ROOT, u);
  if (!f.startsWith(ROOT) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { rp.writeHead(404); rp.end(); return; }
  rp.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' });
  fs.createReadStream(f).pipe(rp);
});

(async () => {
  // —— 静态结构检查 ——
  check('「我的」页第一个面板就是「桌面显示」', (() => {
    const i = html.indexOf('id="view-settings"');
    if (i < 0) return false;
    const seg = html.slice(i, i + 1200);
    const firstPanel = seg.indexOf('<section class="panel"');
    const desktop = seg.indexOf('id="desktopPanel"');
    return firstPanel > 0 && desktop > 0 && desktop < firstPanel + 40;
  })());

  check('页面只有一个 #btnFloatOverlay（未留重复入口）', (html.match(/id="btnFloatOverlay"/g) || []).length === 1);

  check('面板顺序：桌面显示在「外观主题」「统计设置」之前', (() => {
    const i = html.indexOf('id="view-settings"');
    const seg = html.slice(i);
    const a = seg.indexOf('id="desktopPanel"');
    const b = seg.indexOf('外观主题');
    const c = seg.indexOf('统计设置');
    return a > 0 && b > 0 && c > 0 && a < b && b < c;
  })());

  await new Promise(r => server.listen(PORT, '127.0.0.1', r));
  const browser = await chromium.launch(Object.assign({ headless: true },
    fs.existsSync(CHROME) ? { executablePath: CHROME } : {}));
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
  await ctx.addInitScript(() => {
    window.__setCalls = [];
    window.Capacitor = {
      isNativePlatform: () => true,
      addListener: () => ({ remove() {} }),
      nativePromise: (p, m, o) => {
        if (m === 'getDesktopStatus') return Promise.resolve({ overlayGranted: true, overlayEnabled: false, overlayShowing: false });
        if (m === 'setOverlayEnabled') { window.__setCalls.push(o); return Promise.resolve({ ok: true }); }
        if (m === 'getStatus') return Promise.resolve({ ready: true, running: false, region: '' });
        return Promise.resolve({ ok: true });
      }
    };
  });
  const page = await ctx.newPage();
  const errs = [];
  page.on('pageerror', e => errs.push('pageerror: ' + e.message));
  page.on('console', m => { if (m.type() === 'error' && m.text().indexOf('favicon') < 0) errs.push('console: ' + m.text()); });

  await page.goto(`http://127.0.0.1:${PORT}/index.html`, { waitUntil: 'load' });
  await page.waitForTimeout(900);
  await page.evaluate(() => {
    [...document.querySelectorAll('.nav-item')].find(b => b.dataset.view === 'settings').click();
  });
  await page.waitForTimeout(500);

  const r = await page.evaluate(() => {
    const v = document.getElementById('view-settings');
    const first = v.querySelector('section.panel');
    const h2 = first && first.querySelector('h2');
    const btn = document.getElementById('btnFloatOverlay');
    const rc = btn ? btn.getBoundingClientRect() : null;
    const vh = window.innerHeight;
    return {
      firstTitle: h2 ? h2.textContent.trim() : '',
      inFirstPanel: !!(first && btn && first.contains(btn)),
      btnVisible: !!(rc && rc.height > 0 && rc.width > 0 && rc.top >= 0 && rc.top < vh),
      btnText: btn ? btn.textContent.trim() : '',
      btnCount: document.querySelectorAll('#btnFloatOverlay').length
    };
  });

  check('首个面板标题为「桌面显示」', r.firstTitle === '桌面显示', r.firstTitle);
  check('悬浮窗按钮位于首个面板内', r.inFirstPanel === true);
  check('悬浮窗按钮在首屏可见', r.btnVisible === true);
  check('按钮文案为「开启悬浮窗」', r.btnText === '开启悬浮窗', r.btnText);
  check('按钮唯一', r.btnCount === 1);

  // 点击应走 setOverlayEnabled(true)
  await page.evaluate(() => document.getElementById('btnFloatOverlay').click());
  await page.waitForTimeout(400);
  const calls = await page.evaluate(() => window.__setCalls || []);
  check('点击「开启悬浮窗」调用 setOverlayEnabled(true)', calls.some(c => c && c.enabled === true), JSON.stringify(calls));
  check('全程 0 JS 报错', errs.length === 0, errs.slice(0, 2).join(' | '));

  await browser.close();
  server.close();
  const pass = results.filter(x => x.ok).length;
  console.log(`\n===== ${pass}/${results.length} PASS =====`);
  process.exit(pass === results.length ? 0 : 1);
})();
