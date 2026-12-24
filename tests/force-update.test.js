/* 强制更新（force=true）回归：
 *  - 隐藏「暂不更新」和关闭按钮
 *  - 返回键 / 遮罩点击都不能关弹窗
 *  - 下载中也不能关
 */
const { chromium } = require('playwright');
const fs = require('fs');
const http = require('http');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const PORT = 8933;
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

(async () => {
  const server = await serve();
  const b = await chromium.launch({ headless: true });
  const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
  const p = await ctx.newPage();
  const errs = [];
  p.on('pageerror', e => errs.push(e.message));
  p.on('console', m => { if (m.type() === 'error') errs.push(m.text()); });

  try {
    // 启动自动检查时返回低版本，避免提前弹窗；手动检查时才返回强制更新清单
    let currentManifest = { version: '1.0', versionCode: 100, url: 'https://example.com/x.zip', notes: '旧版' };
    await p.route('**/mysoft/latest.json*', route => route.fulfill({
      status: 200, contentType: 'application/json', body: JSON.stringify(currentManifest)
    }));
    await p.goto(`http://127.0.0.1:${PORT}/index.html`, { waitUntil: 'load' });
    await p.waitForTimeout(800);
    currentManifest = {
      version: '9.99', versionCode: 999, force: true, date: '2026-12-21',
      url: 'https://example.com/x.zip', sha256: 'a'.repeat(64), notes: '强制更新测试'
    };
    await p.evaluate(() => document.getElementById('btnAbout').click());
    await p.waitForTimeout(150);
    await p.evaluate(() => document.getElementById('btnCheckUpdate').click());
    await p.waitForTimeout(600);

    const open = await p.evaluate(() => ({
      laterHidden: document.getElementById('btnUpdateLater').hidden,
      closeHidden: document.getElementById('btnUpdateClose').hidden,
      state: document.getElementById('updateState').textContent,
      count: window.__dmBackCount()
    }));
    check('强制更新隐藏「暂不更新」', open.laterHidden === true);
    check('强制更新隐藏关闭按钮', open.closeHidden === true);
    check('强制更新标注必须更新', /必须更新/.test(open.state), open.state);

    await p.evaluate(() => window.__dmBackHandle());
    await p.waitForTimeout(200);
    const afterBack = await p.evaluate(() => ({
      hidden: document.getElementById('updateOverlay').hidden,
      count: window.__dmBackCount()
    }));
    check('返回键不能关强制更新弹窗', afterBack.hidden === false, JSON.stringify(afterBack));
    check('返回层仍保留', afterBack.count === open.count, `${open.count} → ${afterBack.count}`);

    await p.evaluate(() => {
      const ov = document.getElementById('updateOverlay');
      ov.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    await p.waitForTimeout(200);
    const afterMask = await p.evaluate(() => document.getElementById('updateOverlay').hidden);
    check('遮罩点击不能关强制更新弹窗', afterMask === false);

    check('0 报错', errs.length === 0, errs.slice(0, 2).join(' | '));
    const pass = results.filter(x => x.ok).length;
    console.log(`\n===== ${pass}/${results.length} PASS =====`);
    process.exitCode = pass === results.length ? 0 : 1;
  } finally {
    await b.close();
    server.close();
  }
})().catch(e => { console.error(e); process.exit(1); });
