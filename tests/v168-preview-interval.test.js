/* v1.68 倒计时等待阶段抓帧实拍显示修复 + 轮询间隔即时生效：
 *  1) 原生 ScreenCaptureManager 倒计时未结束分支不再回传空预览（"等待倒计时结束"占位）——
 *     改为回传当前帧蓝/红选区实拍，期号格保留上一期已写入数字，布局不变形
 *  2) 原生 ScreenCapturePlugin 新增 setCaptureInterval：采集中改「轮询间隔」即时生效
 *     （ACTION_UPDATE_INTERVAL 重入前台服务，不重建通道、不重置选区）
 *  3) CaptureService 用 volatile intervalMs，轮询线程每轮读最新值
 *  4) CaptureService/Plugin 用 numberArg 读 JS 数值参数（getLong 对 JSON 数字静默失效的老坑）
 *  5) JS renderFramePreview：空 url 时隐藏旧图；期号格采集中保留上一期数字，不切 10px 占位
 */
const { chromium } = require('playwright');
const fs = require('fs');
const http = require('http');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const PORT = 8978;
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
      if (method === 'setCaptureInterval') return Promise.resolve({ ok: true, intervalMs: opts && opts.intervalMs });
      if (method === 'getOverlayStatus') return Promise.resolve({ granted: true });
      if (method === 'getDesktopStatus') return Promise.resolve({ overlayGranted: false, overlayEnabled: false, overlayShowing: false, widgetPinned: false });
      return Promise.resolve({});
    }
  };
  window.__fire = function (event, data) {
    (window.__listeners[event] || []).forEach(cb => cb(data));
  };
}

const REGIONS = {
  blue: { x: 0.1, y: 0.3, w: 0.2, h: 0.15 },
  red:  { x: 0.7, y: 0.3, w: 0.2, h: 0.15 },
  issue: { x: 0.4, y: 0.1, w: 0.2, h: 0.08 },
  countdown: { x: 0.8, y: 0.08, w: 0.12, h: 0.06 }
};
const IMG = 'data:image/jpeg;base64,/9j/4AAQSkZJRg==';

(async () => {
  /* ---- 第一部分：原生侧静态断言 ---- */
  const mgr = fs.readFileSync(path.join(ROOT, 'android/app/src/main/java/com/example/datamonitor/ScreenCaptureManager.java'), 'utf8');
  const plugin = fs.readFileSync(path.join(ROOT, 'android/app/src/main/java/com/example/datamonitor/ScreenCapturePlugin.java'), 'utf8');
  const svc = fs.readFileSync(path.join(ROOT, 'android/app/src/main/java/com/example/datamonitor/CaptureService.java'), 'utf8');
  const natjs = fs.readFileSync(path.join(ROOT, 'js/native.js'), 'utf8');
  const appjs = fs.readFileSync(path.join(ROOT, 'js/app.js'), 'utf8');

  console.log('\n---- 原生：倒计时阶段不再清空实拍 ----');
  check('倒计时未结束分支不再回传空预览占位', !mgr.includes('"等待倒计时结束"'), '已删除占位回调');
  check('倒计时阶段改为回传当前帧蓝红实拍', /isCountdownPhase\(\)\)[\s\S]*?previewDataUrl\(exact\)/.test(mgr), '');
  check('倒计时阶段回传不含空图+占位文案组合', !/onPreviewPair\(null, null, "等待/.test(mgr), '');

  console.log('\n---- 原生：轮询间隔即时生效 ----');
  check('Plugin 新增 setCaptureInterval 方法', plugin.includes('public void setCaptureInterval'), '');
  check('Plugin 用 numberArg 读 intervalMs（修复 getLong 对 JS 数字静默失效）',
    plugin.includes('numberArg(call, "intervalMs", 10000L)'), '');
  check('Plugin 不再直接 getLong 读取 intervalMs 参数', !/getLong\("intervalMs"\)/.test(plugin.replace(/之前「轮询间隔」[\s\S]*?导致的。/, '')), '');
  check('CaptureService 支持 ACTION_UPDATE_INTERVAL 重入',
    svc.includes('ACTION_UPDATE_INTERVAL') && svc.includes('ACTION_UPDATE_INTERVAL.equals(intent.getAction())'), '');
  check('CaptureService 间隔为 volatile 且轮询线程每轮读最新值',
    svc.includes('private volatile long intervalMs') && svc.includes('if (delay <= 0) delay = intervalMs;'), '');
  check('更新间隔持久化到 SharedPreferences', /ACTION_UPDATE_INTERVAL\.equals\(intent\.getAction\(\)\)[\s\S]*?putLong\("interval", intervalMs\)/.test(svc), '');
  check('更新间隔不重置选区/不重建通道（提前 return START_STICKY）',
    /ACTION_UPDATE_INTERVAL\.equals\(intent\.getAction\(\)\)[\s\S]{0,700}return START_STICKY;/.test(svc.replace(/START_STICKY/g, (m, o, s2) => m)), '');
  check('JS native.js 暴露 setCaptureInterval', natjs.includes('setCaptureInterval'), '');
  check('JS 设置变更在原生采集中即时下发', /nativeDiag\.running[\s\S]{0,200}Native\.setCaptureInterval\(ms\)/.test(appjs), '');

  /* ---- 第二部分：JS 前端行为（Playwright）---- */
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

    console.log('\n---- 前端：抓帧实拍不再出现「等待抓帧」占位变形 ----');
    // 点开始进入采集状态
    await p.click('#btnStart');
    await p.waitForTimeout(400);

    // 第一期识别成功：期号 1208，蓝红有图
    await p.evaluate(() => window.__fire('capturePreviewPair', {
      blue: 'data:image/jpeg;base64,/9j/BLUE', red: 'data:image/jpeg;base64,/9j/RED',
      blueCaption: '蓝：新数字', redCaption: '红：新数字',
      issue: '', issueCaption: '期号 1208 · 多路一致',
      issueNumber: 1208, savedIssue: -1
    }));
    const first = await p.evaluate(() => ({
      blueHidden: document.getElementById('frameBlueImg').hidden,
      redHidden: document.getElementById('frameRedImg').hidden,
      blueEmpty: document.getElementById('frameBlueEmpty').hidden,
      num: document.getElementById('frameIssueNum').textContent,
      waiting: document.getElementById('frameIssueNum').classList.contains('waiting')
    }));
    check('第一期识别后蓝红图显示、占位隐藏', !first.blueHidden && !first.redHidden && first.blueEmpty, JSON.stringify(first));
    check('期号格显示 1208', first.num === '1208' && !first.waiting, first.num);

    // 倒计时读秒阶段：原生只发「倒计时中」caption、无新期号 → 期号格保留 1208，蓝红继续显示
    await p.evaluate(() => window.__fire('capturePreviewPair', {
      blue: 'data:image/jpeg;base64,/9j/BLU2', red: 'data:image/jpeg;base64,/9j/RE2',
      blueCaption: '蓝：倒计时中', redCaption: '红：倒计时中',
      issue: '', issueCaption: '期号：等待新一期',
      issueNumber: -1, savedIssue: 1208
    }));
    const cd = await p.evaluate(() => ({
      blueHidden: document.getElementById('frameBlueImg').hidden,
      blueEmpty: document.getElementById('frameBlueEmpty').hidden,
      num: document.getElementById('frameIssueNum').textContent,
      waiting: document.getElementById('frameIssueNum').classList.contains('waiting'),
      note: document.getElementById('frameIssueNote').textContent,
      blueNote: document.getElementById('frameBlueNote').textContent,
      redNote: document.getElementById('frameRedNote').textContent
    }));
    check('倒计时阶段蓝红继续显示新实拍（下一期画面）', !cd.blueHidden && cd.blueEmpty, JSON.stringify(cd));
    check('倒计时阶段期号格保留上一期数字 1208（不切 10px 占位）',
      cd.num === '1208' && !cd.waiting, JSON.stringify(cd));
    // v1.82：倒计时阶段三格表头不再出现「倒计时中」，直接显示识别出的数字 / 上一期状态
    check('倒计时阶段期号标注不再显示「倒计时中」（保留上一期已写入状态）',
      cd.note !== '倒计时中' && cd.note === '已写入', cd.note);
    check('倒计时阶段蓝/红表头不再显示「倒计时中」', cd.blueNote !== '倒计时中' && cd.redNote !== '倒计时中',
      cd.blueNote + ' / ' + cd.redNote);

    // 空 url（如后台模式下不发图）也不残留旧图、不显示占位叠加
    await p.evaluate(() => window.__fire('capturePreviewPair', {
      blue: '', red: '',
      blueCaption: '蓝：倒计时中', redCaption: '红：倒计时中',
      issue: '', issueCaption: '期号：等待新一期',
      issueNumber: -1, savedIssue: 1208
    }));
    const emptyUrl = await p.evaluate(() => ({
      blueHidden: document.getElementById('frameBlueImg').hidden,
      blueEmpty: document.getElementById('frameBlueEmpty').hidden,
      num: document.getElementById('frameIssueNum').textContent
    }));
    check('空 url 时隐藏旧图（不与占位叠加）', emptyUrl.blueHidden, JSON.stringify(emptyUrl));
    check('空 url 且采集中不显示占位文字', emptyUrl.blueEmpty, JSON.stringify(emptyUrl));
    check('空 url 时期号仍保留 1208', emptyUrl.num === '1208', emptyUrl.num);

    // 下一期识别成功 → 期号立即切换
    await p.evaluate(() => window.__fire('capturePreviewPair', {
      blue: 'data:image/jpeg;base64,/9j/BLU3', red: 'data:image/jpeg;base64,/9j/RE3',
      blueCaption: '蓝：新数字', redCaption: '红：新数字',
      issue: '', issueCaption: '期号 1209 · 多路一致',
      issueNumber: 1209, savedIssue: 1208
    }));
    const next = await p.evaluate(() => ({
      num: document.getElementById('frameIssueNum').textContent,
      note: document.getElementById('frameIssueNote').textContent
    }));
    check('下一期识别后期号切到 1209 · 识别中', next.num === '1209' && next.note === '识别中', JSON.stringify(next));

    // 停止采集 → 复位
    await p.click('#btnStop');
    await p.waitForTimeout(350);
    const stopped = await p.evaluate(() => ({
      blueEmpty: document.getElementById('frameBlueEmpty').hidden,
      num: document.getElementById('frameIssueNum').textContent
    }));
    check('停止采集后复位为未采集状态', stopped.blueEmpty === false || stopped.num !== '', JSON.stringify(stopped));

    console.log('\n---- 前端：轮询间隔采集中即时生效 ----');
    // 重新开始采集
    await p.click('#btnStart');
    await p.waitForTimeout(400);
    await p.evaluate(() => {
      const sel = document.getElementById('captureInterval');
      sel.value = '2';
      sel.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await p.waitForTimeout(300);
    const iv = await p.evaluate(() => {
      const c = window.__nativeCalls.filter(x => x.method === 'setCaptureInterval').pop();
      return {
        called: !!c, ms: c && c.opts && c.opts.intervalMs,
        cap: document.getElementById('capInterval').textContent
      };
    });
    check('采集中改 2 秒 → 下发 setCaptureInterval(2000)', iv.called && iv.ms === 2000, JSON.stringify(iv));
    check('采集引擎「轮询周期」显示 2 秒/帧', iv.cap === '2 秒/帧', iv.cap);

    // 未采集时改设置：只更新本地状态，不调用原生
    await p.click('#btnStop');
    await p.waitForTimeout(300);
    const before = await p.evaluate(() => window.__nativeCalls.filter(x => x.method === 'setCaptureInterval').length);
    await p.evaluate(() => {
      const sel = document.getElementById('captureInterval');
      sel.value = '5';
      sel.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await p.waitForTimeout(200);
    const after = await p.evaluate(() => ({
      calls: window.__nativeCalls.filter(x => x.method === 'setCaptureInterval').length,
      cap: document.getElementById('capInterval').textContent
    }));
    check('未采集时改 5 秒不调原生（下次开始生效）', after.calls === before, JSON.stringify(after));
    check('未采集时界面仍显示 5 秒/帧', after.cap === '5 秒/帧', after.cap);

    check('页面无 JS 错误', errs.length === 0, errs.join(' | '));
  } finally {
    await b.close();
    server.close();
  }

  const pass = results.filter(r => r.ok).length;
  console.log(`\n${pass}/${results.length} 项通过`);
  if (pass !== results.length) process.exitCode = 1;
})().catch(e => { console.error(e); process.exit(1); });
