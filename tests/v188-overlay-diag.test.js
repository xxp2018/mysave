/* v1.88 回归：悬浮窗刷新链路诊断 + 原生每次采集都实时刷新悬浮窗
 *
 * 目标：把「停更」卡在哪一环变成一眼可见的数字/文字——
 *   JS 推送次数不涨        → JS 没推或没到原生（桥/线程问题）
 *   推送在涨、视图刷新不涨 → 原生视图更新失败（异常原文显示在「悬浮窗错误」）
 *   原生续读在涨           → 兜底路径在跑（至少期号/命中记录一直在走）
 */
const fs = require('fs');
const path = require('path');
const http = require('http');
const { chromium } = require('playwright');

const ROOT = path.resolve(__dirname, '..');
const PORT = 9088;
const MIME = { '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png' };

const results = [];
function check(name, ok, detail) {
  results.push({ name, ok: !!ok, detail });
  console.log((ok ? '  PASS  ' : '  FAIL  ') + name + (detail ? '  — ' + detail : ''));
}

const read = f => fs.readFileSync(path.join(ROOT, f), 'utf8');
const plugin = read('android/app/src/main/java/com/example/datamonitor/ScreenCapturePlugin.java');
const overlay = read('android/app/src/main/java/com/example/datamonitor/PredictOverlay.java');
const desktop = read('android/app/src/main/java/com/example/datamonitor/DesktopState.java');
const appjs = read('js/app.js');

const server = http.createServer((rq, rp) => {
  let u = decodeURIComponent(rq.url.split('?')[0]);
  if (u === '/') u = '/index.html';
  const f = path.join(ROOT, u);
  if (!f.startsWith(ROOT) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { rp.writeHead(404); rp.end(); return; }
  rp.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' });
  fs.createReadStream(f).pipe(rp);
});

/* ---------- 静态 ---------- */
console.log('\n---- 静态：原生每次采集都刷新悬浮窗 ----');
check('emitData 不再提前 return：入队后无条件调 nativeLiveUpdate',
  /if \(!safeNotify\("captureData", d\)\) \{[\s\S]*?PENDING_DATA\.add\(d\);[\s\S]*?\}[\s\S]{0,200}nativeLiveUpdate\(red, blue, issue\)/.test(plugin));

check('nativeLiveUpdate 记一次 live 计数并刷新悬浮窗', () => {
  const m = plugin.match(/private static void nativeLiveUpdate\(int red, int blue, String issue\) \{[\s\S]*?\n    \}/);
  if (!m) return false;
  return /DesktopState\.noteOverlayLive\(app\)/.test(m[0]) && /PredictOverlay\.refresh\(app\)/.test(m[0]);
});

check('updateDesktopForecast 记推送次数；桥不在/参数非法返回 ok:false + reason', () => {
  return /DesktopState\.noteOverlayPush\(ctx\)/.test(plugin) &&
    /r\.put\("ok", false\); r\.put\("reason", "no-bridge"\)/.test(plugin) &&
    /r\.put\("reason", "bad-pick"\)/.test(plugin);
});

check('applyFromPrefs 记录成功次数与异常原文（不再静默吞掉）', () => {
  const m = overlay.match(/private void applyFromPrefs\(\) \{[\s\S]*?\n    \}/);
  if (!m) return false;
  return /applyFromPrefsInner\(\)/.test(m[0]) &&
    /DesktopState\.noteOverlayApply\(ctx\)/.test(m[0]) &&
    /DesktopState\.noteOverlayError\(ctx, DesktopState\.K_ERR_APPLY, String\.valueOf\(t\)\)/.test(m[0]);
});

check('refresh() 的 catch 记录 K_ERR_REFRESH，成功时清空', () => {
  return /DesktopState\.noteOverlayError\(app, DesktopState\.K_ERR_REFRESH, String\.valueOf\(t\)\)/.test(overlay) &&
    /DesktopState\.clearOverlayError\(app, DesktopState\.K_ERR_REFRESH\)/.test(overlay);
});

check('DesktopState 诊断键与读取器齐全', () => {
  ['K_DBG_PUSH_COUNT', 'K_DBG_PUSH_AT', 'K_DBG_APPLY_COUNT', 'K_DBG_LIVE_COUNT', 'K_ERR_APPLY', 'K_ERR_REFRESH'].forEach(k => {
    if (!new RegExp('static final String ' + k).test(desktop)) throw new Error('缺 ' + k);
  });
  return ['noteOverlayPush', 'noteOverlayApply', 'noteOverlayLive', 'noteOverlayError', 'clearOverlayError',
    'getOverlayPushCount', 'getOverlayPushAgoMs', 'getOverlayApplyCount', 'getOverlayLiveCount', 'getOverlayError']
    .every(n => new RegExp('static [a-zA-Z<>]+ ' + n + '\\(').test(desktop));
});

check('getDiag 暴露悬浮窗刷新字段', () => {
  return ['overlayShowing', 'overlayPushCount', 'overlayPushAgoMs', 'overlayLiveCount', 'overlayApplyCount', 'overlayErr']
    .every(k => plugin.includes('r.put("' + k + '"'));
});

check('JS 采集健康面板新增「悬浮窗刷新」与「悬浮窗错误」行', () => {
  return /diagLine\('悬浮窗刷新'/.test(appjs) && /diagLine\('悬浮窗错误'/.test(appjs) &&
    /JS 推送 ' \+ \(d\.overlayPushCount \|\| 0\)/.test(appjs) &&
    /原生续读 ' \+ \(d\.overlayLiveCount \|\| 0\)/.test(appjs);
});

check('JS 推送被拒（ok:false）写入操作日志（60 秒节流）', () => {
  return /悬浮窗推送未生效：/.test(appjs) && /lastPushFailLogAt > 60000/.test(appjs);
});

/* ---------- 行为：诊断面板能显示这些数字 ---------- */
server.listen(PORT, '127.0.0.1', async () => {
  const b = await chromium.launch({ headless: true });
  try {
    const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
    await ctx.addInitScript(() => {
      window.__listeners = {};
      window.__updResult = { ok: true };
      window.Capacitor = {
        isNativePlatform: () => true,
        addListener(plugin, event, cb) { (window.__listeners[event] = window.__listeners[event] || []).push(cb); return { remove() {} }; },
        nativePromise(plugin, method, opts) {
          if (method === 'updateDesktopForecast') return Promise.resolve(window.__updResult);
          if (method === 'getStatus') return Promise.resolve({ ready: true, running: true, region: '' });
          if (method === 'requestPermission') return Promise.resolve({ granted: true, reason: '' });
          if (method === 'getOverlayStatus') return Promise.resolve({ granted: true });
          if (method === 'getDesktopStatus') return Promise.resolve({ overlayGranted: true, overlayEnabled: true, overlayShowing: true });
          if (method === 'getDiag') return Promise.resolve({
            ready: true, running: true, mlKitReady: true, lastError: '', lastGrabBlack: false, region: '',
            pageReclaimed: 0, pendingFlushed: 0,
            overlayShowing: true, overlayPushCount: 7, overlayPushAgoMs: 4000,
            overlayLiveCount: 9, overlayApplyCount: 120, overlayErr: ''
          });
          return Promise.resolve({ ok: true });
        }
      };
      window.__fire = function (event, data) { (window.__listeners[event] || []).forEach(cb => cb(data)); };
    });
    const p = await ctx.newPage();
    const errs = [];
    p.on('pageerror', e => errs.push(e.message));
    await p.route('**/mysoft/latest.json*', r => r.fulfill({ status: 200, contentType: 'application/json', body: '{"version":"1.0","versionCode":100}' }));
    await p.goto(`http://127.0.0.1:${PORT}/index.html`, { waitUntil: 'load' });
    await p.waitForTimeout(800);
    // 切到「我的」页触发 renderCaptureDiag
    await p.click('.nav-item[data-view="settings"]');
    await p.waitForTimeout(500);
    const body = await p.evaluate(() => (document.getElementById('captureDiagBody') || {}).textContent || '');
    check('采集健康面板显示「悬浮窗刷新」：推送 7 次 / 原生续读 9 次 / 视图刷新 120 次',
      /悬浮窗刷新/.test(body) && /JS 推送 7 次/.test(body) && /原生续读 9 次/.test(body) && /视图刷新 120 次/.test(body),
      body.replace(/\s+/g, ' ').slice(0, 160));

    // 推送被原生拒绝 → 写日志
    await p.evaluate(() => { window.__updResult = { ok: false, reason: 'no-bridge' }; });
    await p.evaluate(() => window.__fire('captureData', { red: 3, blue: 7, time: Date.now(), issue: '期 9001' }));
    await p.waitForTimeout(300);
    const logs = await p.evaluate(() => (JSON.parse(localStorage.getItem('datamonitor.v1') || '{}').logs || []).map(x => x.text));
    check('推送被拒时操作日志出现「悬浮窗推送未生效：no-bridge」', logs.some(t => /悬浮窗推送未生效：no-bridge/.test(t)), JSON.stringify(logs.slice(0, 2)));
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
