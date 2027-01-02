/* v2.27「我的」页 AI 模型：已就绪标签前显示最新训练日期回归
 *  1. 静态接线：modelInfo 暴露 trainedAt，renderAIModelPanel 在已就绪前拼日期；
 *  2. 端到端：默认内置模型显示「2027-01-02 · 已就绪」，title 为完整训练时间；
 *     320px 窄屏徽章不折行、不横向溢出；0 JS 报错。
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
  const meta = JSON.parse(fs.readFileSync(path.join(ROOT, 'ai-models/meta.json'), 'utf8'));
  const day = String(meta.trainedAt || '').slice(0, 10);
  check('静态接线：modelInfo 暴露 trainedAt 且徽章在已就绪前拼训练日期', () => {
    const app = fs.readFileSync(path.join(ROOT, 'js/app.js'), 'utf8');
    const ai = fs.readFileSync(path.join(ROOT, 'js/ai-predict.js'), 'utf8');
    assert.ok(ai.includes('trainedAt: meta ? (meta.trainedAt || \'\') : \'\''), 'modelInfo 未返回 trainedAt');
    assert.ok(app.includes("trainDay + ' · 已就绪'"), '已就绪标签前未拼日期');
    assert.ok(app.includes("badge.title = info.trainedAt"), '徽章未带完整训练时间提示');
    assert.ok(/^\d{4}-\d{2}-\d{2}$/.test(day), 'meta.trainedAt 不是 ISO 日期：' + day);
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
  });
  await page.goto(base, { waitUntil: 'load' });
  await page.waitForTimeout(1200);
  await page.click('[data-view="settings"]');
  await page.waitForTimeout(300);

  const badge = await page.evaluate(() => {
    const b = document.getElementById('aiModelBadge');
    return { text: b.textContent.trim(), title: b.title || '', cls: b.className, infoTrainedAt: window.AIPredict.modelInfo().trainedAt };
  });
  check('AI 模型徽章显示「最新训练日期 · 已就绪」', () => {
    assert.strictEqual(badge.text, day + ' · 已就绪');
    assert.ok(badge.cls.includes('ready'));
    assert.strictEqual(badge.infoTrainedAt, meta.trainedAt);
    assert.ok(badge.title.includes(meta.trainedAt.slice(0, 16)), badge.title);
  });

  await page.setViewportSize({ width: 320, height: 700 });
  await page.waitForTimeout(200);
  const narrow = await page.evaluate(() => {
    const b = document.getElementById('aiModelBadge');
    const r = b.getBoundingClientRect();
    return {
      scrollW: document.documentElement.scrollWidth,
      clientW: document.documentElement.clientWidth,
      right: Math.round(r.right),
      h: Math.round(r.height)
    };
  });
  check('320px 窄屏徽章不折行、不横向溢出', () => {
    assert.ok(narrow.scrollW <= narrow.clientW + 1, narrow.scrollW + '>' + narrow.clientW);
    assert.ok(narrow.right <= narrow.clientW + 1, '徽章越界：' + narrow.right);
    assert.ok(narrow.h <= 26, '徽章折行，高度 ' + narrow.h);
  });
  check('全程 0 JS 报错', () => assert.strictEqual(errs.length, 0, errs.join(' | ')));

  console.log('\n' + results.filter(r => r.ok).length + '/' + results.length + ' passed');
  await browser.close();
  server.close();
  if (results.some(r => !r.ok)) process.exit(1);
})().catch(e => { console.error(e); process.exit(1); });
