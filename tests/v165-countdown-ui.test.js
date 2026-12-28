/* v1.65 倒计时选区前端同步回归：
 *  1) 四段选区协议（蓝;红[;期号][;倒计时]，空第三段兼容）
 *  2) 选区记忆与 startCapture 传 countdownRegion
 *  3) captureCountdown 事件同步到采集引擎面板（倒计时数字、识别阶段 2 秒重试、识别后重新读秒）
 */
const { chromium } = require('playwright');
const fs = require('fs');
const http = require('http');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const PORT = 8977;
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

const REGIONS = {
  blue: { x: 0.1, y: 0.3, w: 0.2, h: 0.15 },
  red:  { x: 0.7, y: 0.3, w: 0.2, h: 0.15 },
  countdown: { x: 0.8, y: 0.08, w: 0.12, h: 0.06 }
};

function fakeCapacitorScript() {
  window.__listeners = {};
  window.__nativeCalls = [];
  window.__nativeStatus = { ready: true, running: true, region: '' };
  window.Capacitor = {
    isNativePlatform: () => true,
    addListener(plugin, event, cb) {
      (window.__listeners[event] = window.__listeners[event] || []).push(cb);
      return { remove() {} };
    },
    nativePromise(plugin, method, opts) {
      window.__nativeCalls.push({ plugin, method, opts });
      if (method === 'getStatus') return Promise.resolve(window.__nativeStatus);
      if (method === 'requestPermission') return Promise.resolve({ granted: true, reason: '' });
      if (method === 'startCapture') return Promise.resolve({ ok: true });
      if (method === 'stopCapture') return Promise.resolve({ ok: true });
      if (method === 'getOverlayStatus') return Promise.resolve({ granted: true });
      if (method === 'getDesktopStatus') return Promise.resolve({ overlayGranted: false, overlayEnabled: false, overlayShowing: false, widgetPinned: false });
      return Promise.resolve({});
    }
  };
  window.__fire = function (event, data) {
    (window.__listeners[event] || []).forEach(cb => cb(data));
  };
}

(async () => {
  const server = await serve();
  const b = await chromium.launch({ headless: true });
  const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
  await ctx.addInitScript(fakeCapacitorScript);
  const p = await ctx.newPage();
  const errs = [];
  p.on('pageerror', e => errs.push(e.message));
  p.on('console', m => { if (m.type() === 'error') errs.push(m.text()); });
  await p.route('**/mysoft/latest.json*', r => r.fulfill({
    status: 200, contentType: 'application/json',
    body: JSON.stringify({ version: '1.0', versionCode: 100 })
  }));
  await p.addInitScript((regions) => {
    try {
      const st = JSON.parse(localStorage.getItem('datamonitor.v1') || '{}');
      st.settings = Object.assign({}, st.settings, { regions });
      localStorage.setItem('datamonitor.v1', JSON.stringify(st));
    } catch (e) {}
  }, REGIONS);

  try {
    await p.goto(`http://127.0.0.1:${PORT}/index.html`, { waitUntil: 'load' });

    const protocol = await p.evaluate(() => {
      const N = window.NativeCapture;
      const pair = { blue: { x: 0.1, y: 0.2, w: 0.1, h: 0.1 }, red: { x: 0.7, y: 0.2, w: 0.1, h: 0.1 },
        countdown: { x: 0.8, y: 0.05, w: 0.1, h: 0.05 } };
      const s = N.formatRegionPair(pair);
      const back = N.parseRegionPair(s);
      const sparse = N.parseRegionPair('0.1,0.2,0.1,0.1;0.7,0.2,0.1,0.1;;0.8,0.05,0.1,0.05');
      return { s, back, sparse, legacy: N.parseRegionPair('0.1,0.2,0.1,0.1;0.7,0.2,0.1,0.1') };
    });
    check('四段选区序列化/反序列化完整', protocol.s.split(';').length === 4
      && !!protocol.back.countdown && protocol.back.countdown.x === 0.8, protocol.s);
    check('空第三段（只框倒计时）兼容', !!protocol.sparse.countdown && !protocol.sparse.issue, JSON.stringify(protocol.sparse));
    check('旧两段协议无倒计时字段', !protocol.legacy.countdown && !protocol.legacy.issue);

    const init = await p.evaluate(() => ({
      cd: document.getElementById('capCountdown').textContent,
      badge: document.getElementById('engineBadge').textContent
    }));
    check('采集引擎含倒计时选区行且显示已框选待开始', init.cd === '已框选 · 待开始' && init.badge === '已就绪', JSON.stringify(init));

    // 点「开始」→ 校验原生 startCapture 携带 countdownRegion
    await p.click('#btnStart');
    await p.waitForTimeout(400);
    const call = await p.evaluate(() => {
      const c = window.__nativeCalls.filter(x => x.method === 'startCapture').pop();
      return c && c.opts;
    });
    check('startCapture 携带倒计时选区', call && call.countdownRegion === '0.8,0.08,0.12,0.06', JSON.stringify(call));

    // 倒计时读秒同步
    await p.evaluate(() => window.__fire('captureCountdown', { seconds: 9, phase: 'countdown', retryStreak: 0 }));
    const cd9 = await p.evaluate(() => ({
      cd: document.getElementById('capCountdown').textContent,
      live: document.getElementById('capCountdown').classList.contains('cd-live'),
      badge: document.getElementById('engineBadge').textContent
    }));
    check('倒计时 9 秒同步到采集引擎', cd9.cd === '倒计时 9 秒 · 等待结束' && cd9.live, JSON.stringify(cd9));
    check('倒计时阶段徽标显示「倒计时中」', cd9.badge === '倒计时中', cd9.badge);

    await p.evaluate(() => window.__fire('captureCountdown', { seconds: 3, phase: 'countdown', retryStreak: 0 }));
    const cd3 = await p.evaluate(() => document.getElementById('capCountdown').textContent);
    check('读秒变化实时更新', cd3 === '倒计时 3 秒 · 等待结束', cd3);

    // 倒计时结束 → 识别阶段 2 秒重试
    await p.evaluate(() => window.__fire('captureCountdown', { seconds: -1, phase: 'recognize', retryStreak: 1 }));
    const rec1 = await p.evaluate(() => ({
      cd: document.getElementById('capCountdown').textContent,
      live: document.getElementById('capCountdown').classList.contains('cd-live'),
      badge: document.getElementById('engineBadge').textContent
    }));
    check('识别阶段显示 2 秒/帧与重试次数', rec1.cd === '识别中 · 2 秒/帧（重试 1 次）' && !rec1.live, JSON.stringify(rec1));
    check('识别阶段徽标恢复「采集中」', rec1.badge === '采集中', rec1.badge);

    // 识别出来 → 重新读倒计时
    await p.evaluate(() => window.__fire('captureCountdown', { seconds: -1, phase: 'countdown', retryStreak: 0 }));
    const back = await p.evaluate(() => document.getElementById('capCountdown').textContent);
    check('识别出来后回到等待读秒', back === '等待读秒…', back);
    await p.evaluate(() => window.__fire('captureCountdown', { seconds: 12, phase: 'countdown', retryStreak: 0 }));
    const cd12 = await p.evaluate(() => document.getElementById('capCountdown').textContent);
    check('重新读到下一轮倒计时 12 秒', cd12 === '倒计时 12 秒 · 等待结束', cd12);

    // 停止采集后倒计时显示复位
    await p.click('#btnStop');
    await p.waitForTimeout(350);
    const stopped = await p.evaluate(() => ({
      cd: document.getElementById('capCountdown').textContent,
      badge: document.getElementById('engineBadge').textContent
    }));
    check('停止采集后倒计时状态复位', stopped.cd === '已框选 · 待开始' && stopped.badge === '已就绪', JSON.stringify(stopped));

    /* ---- 原生侧静态断言 ---- */
    const plugin = fs.readFileSync(path.join(ROOT, 'android/app/src/main/java/com/example/datamonitor/ScreenCapturePlugin.java'), 'utf8');
    const svc = fs.readFileSync(path.join(ROOT, 'android/app/src/main/java/com/example/datamonitor/CaptureService.java'), 'utf8');
    const mgr = fs.readFileSync(path.join(ROOT, 'android/app/src/main/java/com/example/datamonitor/ScreenCaptureManager.java'), 'utf8');
    const sel = fs.readFileSync(path.join(ROOT, 'android/app/src/main/java/com/example/datamonitor/RegionSelectActivity.java'), 'utf8');
    check('框选界面含倒计时框按钮与青色画笔', sel.includes('COUNTDOWN = 3') && sel.includes('pickCountdown') && sel.includes('#22D3EE'));
    check('原生 startCapture 支持 countdownRegion', plugin.includes('countdownRegion') && plugin.includes('emitCountdown'));
    check('前台服务按阶段动态间隔轮询', svc.includes('delay = ScreenCaptureManager.get().tick') && svc.includes('Thread.sleep(delay)'));
    check('抓帧核心倒计时结束才识别、识别不出 2 秒重试', mgr.includes('countdownGate.isCountdownPhase()')
      && mgr.includes('countdownGate.onCountdownRead') && mgr.includes('countdownGate.nextDelayMs()')
      && mgr.includes('finishRecognizePhase'));

    check('页面无 JS 错误', errs.length === 0, errs.join(' | '));
    const pass = results.filter(r => r.ok).length;
    console.log(`\n${pass}/${results.length} 项通过`);
    if (pass !== results.length) process.exitCode = 1;
  } finally {
    await b.close();
    server.close();
  }
})().catch(e => { console.error(e); process.exit(1); });
