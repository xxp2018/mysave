/* v1.89 回归：后台时 captureData 走 bridge.eval 直投（postMessage 在 ColorOS 后台会排队延迟）
 *
 * 真机日志证据：
 *  - 后台期间 captureData 的 notifyListeners 日志照常打印，但 JS 直到回前台才一次性处理 5 期
 *    （记录在回前台瞬间 0.4s 内入库、推送），说明 WebMessageListener.postMessage 被渲染进程排队；
 *  - 同期 native 看门狗的 bridge.eval 却能立刻让 JS 执行（每 15 秒一次的推送），
 *    证明 evaluateJavascript 在后台可靠。
 *
 * 修复断言：
 *  1) native.js 暴露 window.__dmOnCaptureData，与监听通道共用 handleCaptureData，按 time 去重；
 *  2) 原生 emitData 同时走 notifyListeners 与 bridge.eval（__dmOnCaptureData）；
 *  3) 原生侧防回退：原生刚更新过更新的一期时，迟到的 JS 推送不会把期号/命中记录顶回去；
 *  4) 启动窗口 windowBackground 也透明（任务切换启动窗口不再用浅色 #f2f4f8）。
 */
const fs = require('fs');
const path = require('path');
const http = require('http');
const { chromium } = require('playwright');

const ROOT = path.resolve(__dirname, '..');
const PORT = 9089;
const MIME = { '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png' };

const results = [];
function check(name, ok, detail) {
  results.push({ name, ok: !!ok, detail });
  console.log((ok ? '  PASS  ' : '  FAIL  ') + name + (detail ? '  — ' + detail : ''));
}

const read = f => fs.readFileSync(path.join(ROOT, f), 'utf8');
const nativeJs = read('js/native.js');
const plugin = read('android/app/src/main/java/com/example/datamonitor/ScreenCapturePlugin.java');
const desktop = read('android/app/src/main/java/com/example/datamonitor/DesktopState.java');
const styles = read('android/app/src/main/res/values/styles.xml');

const server = http.createServer((rq, rp) => {
  let u = decodeURIComponent(rq.url.split('?')[0]);
  if (u === '/') u = '/index.html';
  const f = path.join(ROOT, u);
  if (!f.startsWith(ROOT) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { rp.writeHead(404); rp.end(); return; }
  rp.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' });
  fs.createReadStream(f).pipe(rp);
});

console.log('\n---- 静态：双通道 + 去重 + 防回退 ----');
check('native.js 暴露 window.__dmOnCaptureData 并走 handleCaptureData',
  /global\.__dmOnCaptureData = function \(red, blue, time, issue\)/.test(nativeJs) &&
  /handleCaptureData\(\{ red: red, blue: blue, time: time, issue: issue \}\)/.test(nativeJs));

check('handleCaptureData 按「最近处理过的 time 集合」去重（含延迟补送的旧消息）', () => {
  const m = nativeJs.match(/function handleCaptureData\(d\) \{[\s\S]*?\n  \}/);
  return !!m && /if \(seenDataTimes\[t\]\) return;/.test(m[0]) && /seenDataTimes\[t\] = 1;/.test(m[0]) &&
    /seenDataOrder\.push\(t\)/.test(m[0]);
});

check('原生 emitData 双通道投递：notifyListeners + bridge.eval', () => {
  const m = plugin.match(/public static void emitData\(int red, int blue, long timeMs, String issue\) \{[\s\S]*?\n    \}/);
  if (!m) return false;
  return /safeNotify\("captureData", d\)/.test(m[0]) && /evalCaptureData\(red, blue, timeMs, issue\)/.test(m[0]);
});

check('evalCaptureData 用 bridge.eval 调 __dmOnCaptureData 且转义期号', () => {
  const m = plugin.match(/private static void evalCaptureData\(int red, int blue, long timeMs, String issue\) \{[\s\S]*?\n    \}/);
  if (!m) return false;
  return /b\.eval\("window\.__dmOnCaptureData&&window\.__dmOnCaptureData\("/.test(m[0]) &&
    /replace\("\\\\", "\\\\\\\\"\)/.test(m[0]) && /replace\("\\"", "\\\\\\""\)/.test(m[0]);
});

check('appendNativeCapture 记录 K_ISSUE_AT；saveForecast 防迟到 JS 推送回退期号', () => {
  const a = desktop.match(/static boolean appendNativeCapture\([\s\S]*?\n    \}/);
  const b = desktop.match(/static void saveForecast\(Context c, String pick, String pickLabel, float pickProb,\s*\n\s*String otherLabel, float otherProb, String source, long time,\s*\n\s*String lastResult, String lastActual,\s*\n\s*int lastBlue, int lastRed, String lastIssue, String recentHits\) \{[\s\S]*?\n    \}/);
  if (!a || !b) return false;
  return /putLong\(K_ISSUE_AT, System\.currentTimeMillis\(\)\)/.test(a[0]) &&
    /issueNum\(curIssue\) > issueNum\(lastIssue\)/.test(b[0]) &&
    /recentHits = sp\.getString\(K_RECENT, recentHits\)/.test(b[0]) &&
    /static int issueNum\(String issue\)/.test(desktop);
});

check('init 启动时清理旧版双通道重复入库留下的重复记录（按 time|red|blue 去重）', () => {
  const appjs = read('js/app.js');
  return /_k = \(_r && _r\.time != null\) \? \(_r\.time \+ '\|' \+ _r\.red \+ '\|' \+ _r\.blue\)/.test(appjs) &&
    /已清理重复记录 ' \+ _removed \+ ' 条/.test(appjs);
});

check('启动主题关闭预览窗口（windowDisablePreview）且背景透明，切回 App 不再闪白', () => {
  const m = styles.match(/<style name="AppTheme\.NoActionBarLaunch"[\s\S]*?<\/style>/);
  if (!m) return false;
  return /android:windowDisablePreview">true/.test(m[0]) &&
    /android:windowBackground">@android:color\/transparent/.test(m[0]) &&
    /windowSplashScreenBackground">@android:color\/transparent/.test(m[0]);
});

server.listen(PORT, '127.0.0.1', async () => {
  const b = await chromium.launch({ headless: true });
  try {
    const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
    await ctx.addInitScript(() => {
      window.__listeners = {};
      window.__upd = [];
      window.Capacitor = {
        isNativePlatform: () => true,
        addListener(plugin, event, cb) { (window.__listeners[event] = window.__listeners[event] || []).push(cb); return { remove() {} }; },
        nativePromise(plugin, method, opts) {
          if (method === 'updateDesktopForecast') { window.__upd.push(opts || {}); return Promise.resolve({ ok: true }); }
          if (method === 'getStatus') return Promise.resolve({ ready: true, running: true, region: '' });
          if (method === 'requestPermission') return Promise.resolve({ granted: true, reason: '' });
          if (method === 'getOverlayStatus') return Promise.resolve({ granted: true });
          if (method === 'getDesktopStatus') return Promise.resolve({ overlayGranted: true, overlayEnabled: true, overlayShowing: false });
          if (method === 'getDiag') return Promise.resolve({ ready: true, running: true, mlKitReady: true, lastError: '', region: '', overlayShowing: true, overlayPushCount: 1, overlayPushAgoMs: 1000, overlayLiveCount: 1, overlayApplyCount: 1, overlayErr: '' });
          return Promise.resolve({ ok: true });
        }
      };
      window.__fire = function (event, data) { (window.__listeners[event] || []).forEach(cb => cb(data)); };
    });
    const p = await ctx.newPage();
    const errs = [];
    p.on('pageerror', e => errs.push(e.message));
    await p.route('**/mysoft/latest.json*', r => r.fulfill({ status: 200, contentType: 'application/json', body: '{"version":"1.0","versionCode":100}' }));
    await p.addInitScript((regions) => {
      try {
        const st = JSON.parse(localStorage.getItem('datamonitor.v1') || '{}');
        st.settings = Object.assign({}, st.settings, { regions });
        localStorage.setItem('datamonitor.v1', JSON.stringify(st));
      } catch (e) {}
    }, { blue: { x: 0.1, y: 0.3, w: 0.2, h: 0.15 }, red: { x: 0.7, y: 0.3, w: 0.2, h: 0.15 }, issue: { x: 0.4, y: 0.1, w: 0.2, h: 0.08 } });
    await p.goto(`http://127.0.0.1:${PORT}/index.html`, { waitUntil: 'load' });
    await p.waitForTimeout(800);
    await p.click('#btnStart');
    await p.waitForTimeout(300);

    const count = () => p.evaluate(() => (JSON.parse(localStorage.getItem('datamonitor.v1') || '{}').records || []).length);

    // 1) 只有 eval 通道（模拟后台：postMessage 还没送达）
    const c0 = await count();
    await p.evaluate(() => { const t = Date.now(); window.__dmOnCaptureData(3, 7, t, '期 9101'); });
    await p.waitForTimeout(200);
    const c1 = await count();
    check('仅 eval 通道（后台场景）也能入库一期', c1 === c0 + 1, `before=${c0} after=${c1}`);

    // 2) 同一帧两通道都到：不重复入库
    await p.evaluate(() => {
      const t = Date.now();
      window.__dmOnCaptureData(5, 2, t, '期 9102');
      window.__fire('captureData', { red: 5, blue: 2, time: t, issue: '期 9102' });
    });
    await p.waitForTimeout(200);
    const c2 = await count();
    check('同一 time 两通道各来一次：只入库一期（按 time 去重）', c2 === c1 + 1, `before=${c1} after=${c2}`);

    // 2b) 模拟后台排队：eval 先送到 9102b、9103b，回前台后 postMessage 才按旧顺序补送同两帧 → 不应重复入库
    const beforeQ = await count();
    await p.evaluate(() => {
      const t1 = Date.now(), t2 = t1 + 1;
      window.__dmOnCaptureData(4, 4, t1, '期 9104');
      window.__dmOnCaptureData(6, 6, t2, '期 9105');
      window.__fire('captureData', { red: 4, blue: 4, time: t1, issue: '期 9104' });
      window.__fire('captureData', { red: 6, blue: 6, time: t2, issue: '期 9105' });
    });
    await p.waitForTimeout(250);
    const afterQ = await count();
    check('排队的旧消息按旧顺序补送时不重复入库（期 9104/9105 各只记一次）', afterQ === beforeQ + 2, `before=${beforeQ} after=${afterQ}`);

    // 3) 只有 postMessage 通道（前台正常路径）也能入库
    await p.evaluate(() => { const t = Date.now() + 5000; window.__fire('captureData', { red: 1, blue: 9, time: t, issue: '期 9103' }); });
    await p.waitForTimeout(200);
    const c3 = await count();
    check('仅 postMessage 通道（前台路径）也照常入库', c3 === afterQ + 1, `before=${afterQ} after=${c3}`);

    const last = await p.evaluate(() => window.__upd[window.__upd.length - 1] || null);
    check('入库后照常推送 updateDesktopForecast 且期号为最新', !!last && last.lastIssue === '期 9103', last && last.lastIssue);
    check('页面无未捕获 JS 异常', errs.length === 0, errs.slice(0, 2).join(' | '));
  } catch (e) {
    check('测试执行未抛异常', false, e.message);
  } finally {
    await b.close();
    server.close();
  }
  const pass = results.filter(x => x.ok).length;
  console.log(`\n===== ${pass}/${results.length} PASS =====`);
  process.exitCode = pass === results.length ? 0 : 1;
});
