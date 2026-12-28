/* 采集链路失效自愈：原生 stop 事件 + 心跳看门狗（浏览器里用假 Capacitor 模拟原生环境）
 *
 * 覆盖：
 *  1. 原生发 captureEvent{type:'stop'} 时，界面从「采集中」复位为「未采集」，并提示重新授权
 *  2. 重复收到 stop 事件不会重复提示（只处理一次）
 *  3. 长时间收不到原生事件时，看门狗调 getStatus() 自检：ready=false 则复位并提示重新授权
 *  4. 原生连续多帧失败（text 含「连续」）会写日志并弹提示，让用户看得见
 */
const { chromium } = require('playwright');
const fs = require('fs');
const http = require('http');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const PORT = 8947;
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
  blue: { x: 0.1, y: 0.2, w: 0.1, h: 0.1 },
  red: { x: 0.7, y: 0.2, w: 0.1, h: 0.1 }
};

/** 注入假 Capacitor：isNativePlatform=true，记录 addListener 回调与 nativePromise 调用 */
function fakeCapacitorScript() {
  window.__listeners = {};
  window.__nativeCalls = [];
  window.__nativeStatus = { ready: true, running: true, region: '' };
  window.Capacitor = {
    isNativePlatform: function () { return true; },
    addListener: function (plugin, event, cb) {
      (window.__listeners[event] = window.__listeners[event] || []).push(cb);
      return { remove: function () {} };
    },
    nativePromise: function (plugin, method, opts) {
      window.__nativeCalls.push({ plugin: plugin, method: method, opts: opts });
      if (method === 'getStatus') return Promise.resolve(window.__nativeStatus);
      if (method === 'requestPermission') return Promise.resolve({ granted: true, reason: '' });
      if (method === 'startCapture') return Promise.resolve({ ok: true });
      if (method === 'stopCapture') return Promise.resolve({ ok: true });
      if (method === 'getOverlayStatus') return Promise.resolve({ granted: true });
      if (method === 'getDesktopStatus') {
        return Promise.resolve({ overlayGranted: false, overlayEnabled: false, overlayShowing: false, widgetPinned: false });
      }
      return Promise.resolve({});
    }
  };
  window.__fire = function (event, data) {
    (window.__listeners[event] || []).forEach(function (cb) { cb(data); });
  };
}

async function newPage(b) {
  const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
  const p = await ctx.newPage();
  const errs = [];
  p.on('pageerror', e => errs.push('pageerror: ' + e.message));
  p.on('console', m => { if (m.type() === 'error') errs.push('console: ' + m.text()); });
  await p.route('**/mysoft/latest.json*', r => r.fulfill({
    status: 200, contentType: 'application/json',
    body: JSON.stringify({ version: '1.0', versionCode: 100 })
  }));
  await p.addInitScript(fakeCapacitorScript);
  await p.addInitScript((regions) => {
    try {
      const st = JSON.parse(localStorage.getItem('datamonitor.v1') || '{}');
      st.settings = Object.assign({}, st.settings, { regions: regions, captureInterval: '2' });
      localStorage.setItem('datamonitor.v1', JSON.stringify(st));
    } catch (e) {}
  }, REGIONS);
  await p.goto(`http://127.0.0.1:${PORT}/index.html`, { waitUntil: 'load' });
  await p.waitForTimeout(800);
  return { p, errs };
}

async function startNativeCapture(p) {
  await p.evaluate(() => document.getElementById('btnStart').click());
  await p.waitForTimeout(500);
}

(async () => {
  const server = await serve();
  const b = await chromium.launch({ headless: true });
  try {
    // ---- 1/2. stop 事件复位状态，且只处理一次 ----
    let { p, errs } = await newPage(b);
    await startNativeCapture(p);
    const started = await p.evaluate(() => ({
      startDisabled: document.getElementById('btnStart').disabled,
      stopDisabled: document.getElementById('btnStop').disabled,
      runningClass: document.getElementById('btnStart').classList.contains('is-running')
    }));
    check('模拟原生开始采集后按钮进入采集中态', started.runningClass && started.startDisabled && !started.stopDisabled,
      JSON.stringify(started));

    await p.evaluate(() => window.__fire('captureEvent', {
      type: 'stop', text: '系统已停止屏幕采集', detail: '请回到应用重新点击「开始」或「选区」重新授权'
    }));
    await p.waitForTimeout(200);
    const afterStop = await p.evaluate(() => ({
      startDisabled: document.getElementById('btnStart').disabled,
      stopDisabled: document.getElementById('btnStop').disabled,
      runningClass: document.getElementById('btnStart').classList.contains('is-running'),
      toast: document.getElementById('toast').textContent,
      timeline: document.getElementById('captureTimeline').textContent,
      logs: window.Store.state.logs.filter(l => l.text.indexOf('系统已停止屏幕采集') >= 0).length
    }));
    check('stop 事件后界面复位为未采集', !afterStop.runningClass && !afterStop.startDisabled && afterStop.stopDisabled,
      JSON.stringify({ runningClass: afterStop.runningClass, startDisabled: afterStop.startDisabled, stopDisabled: afterStop.stopDisabled }));
    check('stop 事件给出重新授权提示', /重新/.test(afterStop.toast), afterStop.toast);
    check('stop 事件写入日志与时间线', afterStop.logs === 1 && /系统已停止屏幕采集/.test(afterStop.timeline),
      JSON.stringify({ logs: afterStop.logs, timeline: afterStop.timeline.slice(0, 60) }));

    // 再来一次 stop：不应重复写日志
    await p.evaluate(() => window.__fire('captureEvent', {
      type: 'stop', text: '系统已停止屏幕采集', detail: '重复'
    }));
    await p.waitForTimeout(150);
    const dupLogs = await p.evaluate(() => window.Store.state.logs.filter(l => l.text.indexOf('系统已停止屏幕采集') >= 0).length);
    check('重复 stop 事件只处理一次', dupLogs === 1, String(dupLogs));
    check('场景 1 无报错', errs.length === 0, errs.slice(0, 3).join(' | '));

    // ---- 3. 心跳看门狗：长时间无事件 + getStatus 报 ready=false ----
    ({ p, errs } = await newPage(b));
    await startNativeCapture(p);
    await p.evaluate(() => {
      // 把时间拨快 2 分钟，模拟「长时间没有收到原生事件」
      window.__realNow = Date.now;
      Date.now = () => window.__realNow() + 120000;
      window.__nativeStatus = { ready: false, running: false, region: '' };
      window.__dmCaptureHealth();
    });
    await p.waitForTimeout(300);
    const wd = await p.evaluate(() => ({
      runningClass: document.getElementById('btnStart').classList.contains('is-running'),
      startDisabled: document.getElementById('btnStart').disabled,
      toast: document.getElementById('toast').textContent,
      logs: window.Store.state.logs.map(l => l.text)
    }));
    check('看门狗发现投影失效后复位状态', !wd.runningClass && !wd.startDisabled, JSON.stringify({ runningClass: wd.runningClass, startDisabled: wd.startDisabled }));
    check('看门狗提示重新授权', /失效|重新/.test(wd.toast), wd.toast);
    check('看门狗记录日志', wd.logs.some(t => t.indexOf('屏幕采集已失效') >= 0), JSON.stringify(wd.logs.slice(0, 3)));
    check('场景 3 无报错', errs.length === 0, errs.slice(0, 3).join(' | '));

    // ---- 4. 原生连续失败上报 ----
    ({ p, errs } = await newPage(b));
    await startNativeCapture(p);
    await p.evaluate(() => window.__fire('captureEvent', {
      type: 'fail', text: '连续多帧识别失败 · 请检查选区或屏幕', detail: '已连续 8 帧识别不出数字'
    }));
    await p.waitForTimeout(200);
    const failUi = await p.evaluate(() => ({
      toast: document.getElementById('toast').textContent,
      logs: window.Store.state.logs.map(l => l.text),
      runningClass: document.getElementById('btnStart').classList.contains('is-running')
    }));
    check('连续失败事件弹出可见提示', /连续多帧识别失败/.test(failUi.toast), failUi.toast);
    check('连续失败写入日志', failUi.logs.some(t => t.indexOf('连续多帧识别失败') >= 0), JSON.stringify(failUi.logs.slice(0, 3)));
    check('连续失败不误判为停止采集', failUi.runningClass, String(failUi.runningClass));
    check('场景 4 无报错', errs.length === 0, errs.slice(0, 3).join(' | '));

    const pass = results.filter(x => x.ok).length;
    console.log(`\n===== ${pass}/${results.length} PASS =====`);
    process.exitCode = pass === results.length ? 0 : 1;
  } finally {
    await b.close();
    server.close();
  }
})().catch(e => { console.error(e); process.exit(1); });
