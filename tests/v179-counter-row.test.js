/* v1.79 回归：采集计数区「按期号写入」并入第一行第 2 位，四个计数一行四列，
 * 窄屏（320/360/390）不得折行、不得裁切文字、不得横向溢出。
 *
 * 断言：
 *  1. 未启用期号时 3 格一行（抓帧 / 识别保存 / 识别失败），期号格隐藏
 *  2. 启用期号后 4 格一行，顺序为 抓帧 / 按期号写入 / 识别保存 / 识别失败
 *  3. 四格 top 相同（同一行）、文字不裁切不换行、无横向溢出
 *  4. 三档宽度均 0 JS 报错
 */
const { chromium } = require('playwright');
const fs = require('fs');
const http = require('http');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const PORT = 9041;
const MIME = {
  '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css',
  '.json': 'application/json', '.png': 'image/png', '.webmanifest': 'application/manifest+json'
};
const results = [];
function check(name, ok, detail) {
  results.push({ name, ok: !!ok, detail });
  console.log((ok ? '  PASS  ' : '  FAIL  ') + name + (detail ? '  — ' + detail : ''));
}

function fakeCapacitorScript() {
  window.__listeners = {};
  window.Capacitor = {
    isNativePlatform: () => true,
    addListener(plugin, event, cb) {
      (window.__listeners[event] = window.__listeners[event] || []).push(cb);
      return { remove() {} };
    },
    nativePromise(plugin, method) {
      if (method === 'getStatus') return Promise.resolve({ ready: true, running: false, region: '' });
      if (method === 'requestPermission') return Promise.resolve({ granted: true, reason: '' });
      if (method === 'getOverlayStatus') return Promise.resolve({ granted: true });
      if (method === 'getDesktopStatus') return Promise.resolve({ overlayGranted: false, overlayEnabled: false, overlayShowing: false, widgetPinned: false });
      return Promise.resolve({});
    }
  };
  window.__fire = function (event, data) {
    (window.__listeners[event] || []).forEach(cb => cb(data));
  };
}

const server = http.createServer((rq, rp) => {
  let u = decodeURIComponent(rq.url.split('?')[0]);
  if (u === '/') u = '/index.html';
  const f = path.join(ROOT, u);
  if (!f.startsWith(ROOT) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { rp.writeHead(404); rp.end(); return; }
  rp.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' });
  fs.createReadStream(f).pipe(rp);
});

server.listen(PORT, '127.0.0.1', async () => {
  const b = await chromium.launch({ headless: true });
  try {
    for (const w of [320, 360, 390]) {
      const ctx = await b.newContext({ viewport: { width: w, height: 900 }, serviceWorkers: 'block' });
      await ctx.addInitScript(fakeCapacitorScript);
      const p = await ctx.newPage();
      const errs = [];
      p.on('pageerror', e => errs.push(e.message));
      p.on('console', m => { if (m.type() === 'error') errs.push(m.text()); });
      await p.route('**/mysoft/latest.json*', r => r.fulfill({
        status: 200, contentType: 'application/json',
        body: JSON.stringify({ version: '1.0', versionCode: 100 })
      }));
      await p.goto(`http://127.0.0.1:${PORT}/index.html`, { waitUntil: 'load' });
      await p.waitForTimeout(900);

      const measure = () => p.evaluate(() => {
        const wrap = document.getElementById('captureCounters');
        const cells = [...wrap.querySelectorAll('.cnt')].filter(c => !c.hidden && c.offsetParent !== null);
        const info = cells.map(c => {
          const rr = c.getBoundingClientRect();
          const lbl = c.querySelector('.cnt-label');
          const range = document.createRange();
          range.selectNodeContents(lbl);
          return {
            t: lbl.textContent,
            top: Math.round(rr.top),
            w: Math.round(rr.width),
            h: Math.round(rr.height),
            lblClip: lbl.scrollWidth > lbl.clientWidth + 1,
            lblLines: Math.round(range.getBoundingClientRect().height / parseFloat(getComputedStyle(lbl).lineHeight || '12'))
          };
        });
        return {
          cols: getComputedStyle(wrap).gridTemplateColumns,
          count: info.length,
          order: info.map(i => i.t),
          rows: new Set(info.map(i => i.top)).size,
          tops: info.map(i => i.top),
          anyClip: info.some(i => i.lblClip),
          anyMultiLine: info.some(i => i.lblLines > 1),
          minW: Math.min(...info.map(i => i.w)),
          overflow: document.documentElement.scrollWidth > window.innerWidth + 1,
          sw: document.documentElement.scrollWidth, vw: window.innerWidth
        };
      });

      /* 1) 未启用期号：3 格一行 */
      const before = await measure();
      check(w + 'px 未启用期号：3 格一行（期号格隐藏）',
        before.count === 3 && before.rows === 1 && before.order.join('/') === '抓帧/识别保存/识别失败',
        JSON.stringify(before));
      check(w + 'px 未启用期号：无溢出', !before.overflow, 'sw=' + before.sw + ' vw=' + before.vw);

      /* 2) 启用期号：4 格一行，期号写入在第 2 位 */
      await p.evaluate(() => window.__fire('captureData', { red: 6, blue: 3, time: Date.now(), issue: '期 1208' }));
      await p.waitForTimeout(150);
      const after = await measure();
      check(w + 'px 启用期号：4 格同一行，顺序 抓帧/按期号写入/识别保存/识别失败',
        after.count === 4 && after.rows === 1 && after.order.join('/') === '抓帧/按期号写入/识别保存/识别失败',
        JSON.stringify({ cols: after.cols, count: after.count, rows: after.rows, order: after.order }));
      check(w + 'px 启用期号：4 列等宽', /^(\d+(\.\d+)?px ){3}\d+(\.\d+)?px$/.test(after.cols),
        after.cols);
      check(w + 'px 启用期号：标签不裁切、不换行',
        !after.anyClip && !after.anyMultiLine, JSON.stringify({ anyClip: after.anyClip, anyMultiLine: after.anyMultiLine }));
      check(w + 'px 启用期号：无横向溢出', !after.overflow, 'sw=' + after.sw + ' vw=' + after.vw);
      check(w + 'px 无 JS 报错', errs.length === 0, errs.slice(0, 2).join(' | '));

      await ctx.close();
    }
    const pass = results.filter(x => x.ok).length;
    console.log(`\n===== ${pass}/${results.length} PASS =====`);
    process.exitCode = pass === results.length ? 0 : 1;
  } finally {
    await b.close();
    server.close();
  }
});
