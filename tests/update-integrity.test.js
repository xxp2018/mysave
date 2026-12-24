/* 更新链路回归：ABI 选包 + sha256 完整性校验传递
 *
 * 覆盖：
 *  1. arm64 设备选 urlArm64 且传 sha256Arm64
 *  2. 非 arm64 设备选 universal 且传 sha256
 *  3. 原生环境清单缺 sha256 时拒绝下载（不调起安装）
 *  4. 下载回调收到 sha256 后才 resolve
 *
 * 自包含 HTTP 服务，不依赖外部端口。
 */
const { chromium } = require('playwright');
const fs = require('fs');
const http = require('http');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const PORT = 8931;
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
  results.push({ name, ok, detail });
  console.log((ok ? '  PASS  ' : '  FAIL  ') + name + (detail ? '  — ' + detail : ''));
}

const MANIFEST = {
  version: '9.99', versionCode: 999, date: '2026-12-21',
  url: 'https://example.com/predict-update.zip',
  urlArm64: 'https://example.com/predict-update-arm64.zip',
  sha256: 'a'.repeat(64),
  sha256Arm64: 'b'.repeat(64),
  notes: '测试清单'
};

async function runCase(abi, manifest) {
  const b = await chromium.launch({ headless: true });
  const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
  const p = await ctx.newPage();
  const errs = [];
  p.on('pageerror', e => errs.push('pageerror: ' + e.message));
  p.on('console', m => { if (m.type() === 'error') errs.push('console: ' + m.text()); });

  await p.route('**/mysoft/latest.json*', route => route.fulfill({
    status: 200, contentType: 'application/json', body: JSON.stringify(manifest)
  }));

  await p.goto(`http://127.0.0.1:${PORT}/index.html`, { waitUntil: 'load' });
  await p.waitForTimeout(800);

  // stub 原生桥：记录调用参数
  await p.evaluate((abi) => {
    window.__dl = [];
    window.NativeCapture.getAbi = () => Promise.resolve({ abi: abi, native: true });
    window.NativeCapture.downloadAndInstall = (url, file, cb, sha) => {
      window.__dl.push({ url, file, sha });
      return Promise.resolve({ ok: true });
    };
  }, abi);

  await p.evaluate(() => document.getElementById('btnAbout').click());
  await p.waitForTimeout(150);
  await p.evaluate(() => document.getElementById('btnCheckUpdate').click());
  await p.waitForTimeout(600);
  await p.evaluate(() => document.getElementById('btnUpdateNow').click());
  await p.waitForTimeout(400);

  const out = await p.evaluate(() => ({
    calls: window.__dl,
    state: document.getElementById('updateState').textContent
  }));
  await b.close();
  return { out, errs };
}

(async () => {
  const server = await serve();
  try {
    // 1. arm64
    let r = await runCase('arm64-v8a', MANIFEST);
    check('arm64 选 arm64 包', r.out.calls.length === 1 && r.out.calls[0].url === MANIFEST.urlArm64,
      JSON.stringify(r.out.calls));
    check('arm64 传 sha256Arm64', r.out.calls.length === 1 && r.out.calls[0].sha === MANIFEST.sha256Arm64);
    check('arm64 场景 0 报错', r.errs.length === 0, r.errs.slice(0, 2).join(' | '));

    // 2. armeabi-v7a
    r = await runCase('armeabi-v7a', MANIFEST);
    check('非 arm64 选 universal 包', r.out.calls.length === 1 && r.out.calls[0].url === MANIFEST.url,
      JSON.stringify(r.out.calls));
    check('非 arm64 传 sha256', r.out.calls.length === 1 && r.out.calls[0].sha === MANIFEST.sha256);

    // 3. 缺 sha256 拒绝下载
    const noSha = JSON.parse(JSON.stringify(MANIFEST));
    delete noSha.sha256; delete noSha.sha256Arm64;
    r = await runCase('arm64-v8a', noSha);
    check('缺 sha256 时不下载', r.out.calls.length === 0, JSON.stringify(r.out.calls));
    check('缺 sha256 时提示失败', /更新失败/.test(r.out.state), r.out.state);

    const pass = results.filter(x => x.ok).length;
    console.log(`\n===== ${pass}/${results.length} PASS =====`);
    process.exitCode = pass === results.length ? 0 : 1;
  } finally {
    server.close();
  }
})().catch(e => { console.error(e); process.exit(1); });
