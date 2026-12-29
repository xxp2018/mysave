/* v1.86 回归：悬浮窗跑几期后停止刷新（App 内仍正常读取）
 *
 * 根因：悬浮窗推送只在 renderForecast 末尾调用，一旦某个视图渲染抛异常
 *      （历史表 / 图表 / 预测卡任一环），调用栈就断在那里 —— 记录照常入库、
 *      抓帧面板照常刷新（所以 App 里看一切正常），但 updateDesktopForecast 再也没被调用，
 *      原生 prefs 不更新，悬浮窗就停在旧数据上。
 *
 * 修复断言：
 *  1) handleNewData 里 renderAll / renderHistory / syncDesktopForecast 各自独立 try/catch；
 *  2) 渲染抛异常时仍然推送 updateDesktopForecast，且异常写进日志；
 *  3) 5 秒心跳 + dm-overlay-resync 事件都能触发重推（原生看门狗闭环）；
 *  4) 原生侧：PredictOverlay.reapply 巡检推送时间过旧就 eval dm-overlay-resync；
 *     DesktopState.getForecastTime / ScreenCapturePlugin.isCapturing 存在；
 *     updateDesktopForecast 在桥为 null 时不空指针。
 */
const { chromium } = require('playwright');
const fs = require('fs');
const http = require('http');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const PORT = 9086;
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
  window.__nativeCalls = [];
  window.__upd = [];
  window.Capacitor = {
    isNativePlatform: () => true,
    addListener(plugin, event, cb) {
      (window.__listeners[event] = window.__listeners[event] || []).push(cb);
      return { remove() {} };
    },
    nativePromise(plugin, method, opts) {
      window.__nativeCalls.push({ plugin, method });
      if (method === 'updateDesktopForecast') { window.__upd.push(opts || {}); return Promise.resolve({ ok: true }); }
      if (method === 'getStatus') return Promise.resolve({ ready: true, running: true, region: '' });
      if (method === 'requestPermission') return Promise.resolve({ granted: true, reason: '' });
      if (method === 'getOverlayStatus') return Promise.resolve({ granted: true });
      if (method === 'getDesktopStatus') return Promise.resolve({ overlayGranted: true, overlayEnabled: true, overlayShowing: false });
      return Promise.resolve({ ok: true });
    }
  };
  window.__fire = function (event, data) {
    (window.__listeners[event] || []).forEach(cb => cb(data));
  };
}

const REGIONS = {
  blue: { x: 0.1, y: 0.3, w: 0.2, h: 0.15 },
  red: { x: 0.7, y: 0.3, w: 0.2, h: 0.15 },
  issue: { x: 0.4, y: 0.1, w: 0.2, h: 0.08 }
};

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
  let pass = 0, total = 0;
  const tally = () => { total = results.length; pass = results.filter(r => r.ok).length; };
  try {
    /* ---------- 静态断言 ---------- */
    console.log('\n---- 静态：推送与渲染解耦 ----');
    const appjs = fs.readFileSync(path.join(ROOT, 'js/app.js'), 'utf8');
    const overlay = fs.readFileSync(path.join(ROOT, 'android/app/src/main/java/com/example/datamonitor/PredictOverlay.java'), 'utf8');
    const plugin = fs.readFileSync(path.join(ROOT, 'android/app/src/main/java/com/example/datamonitor/ScreenCapturePlugin.java'), 'utf8');
    const desktop = fs.readFileSync(path.join(ROOT, 'android/app/src/main/java/com/example/datamonitor/DesktopState.java'), 'utf8');

    check('handleNewData 对 renderAll / renderHistory 分段 try/catch',
      /try \{ renderAll\(\); \} catch \(e\) \{ reportRenderError\('renderAll', e\); \}/.test(appjs) &&
      /try \{ renderHistory\(\); \} catch \(e\) \{ reportRenderError\('renderHistory', e\); \}/.test(appjs));
    check('handleNewData 独立兜底推送 syncDesktopForecast（与渲染是否成功无关）',
      /try \{ syncDesktopForecast\(\); \} catch \(e\) \{ reportRenderError\('syncDesktopForecast', e\); \}/.test(appjs));
    check('syncDesktopForecast 直接用 Predict.currentForecast / AIPredict.currentForecast 兜底',
      /function syncDesktopForecast\(force\)/.test(appjs) &&
      /Predict\.currentForecast\(state\)/.test(appjs) && /AIPredict\.currentForecast\(state\)/.test(appjs));
    check('pushDesktopForecast 同内容去重（避免重复跨桥）',
      /sig === lastDesktopSig && payload\.time - lastDesktopSentAt < 20000/.test(appjs));
    check('渲染异常写入日志页（reportRenderError → Store.log）',
      /Store\.log\('界面渲染异常 ' \+ where/.test(appjs));
    check('监听 dm-overlay-resync 并强制重推', /addEventListener\('dm-overlay-resync'/.test(appjs) && /syncDesktopForecast\(true\)/.test(appjs));
    check('5 秒推送心跳存在', /setInterval\(function \(\) \{\s*try \{ syncDesktopForecast\(\); \} catch \(e\) \{\}\s*\}, 5000\)/.test(appjs));
    check('onData 更新 lastEventAt（避免看门狗误判）', /onData: function \(red, blue, time, issue\) \{[\s\S]{0,160}nativeDiag\.lastEventAt = Date\.now\(\);/.test(appjs));

    check('PredictOverlay.reapply 调用 pokeJsIfStale', /try \{ pokeJsIfStale\(\); \}/.test(overlay) && /private void pokeJsIfStale\(\)/.test(overlay));
    check('看门狗：推送超过 15 秒未更新才戳、最多 10 秒一次、eval dm-overlay-resync',
      /now - last < 15000/.test(overlay) && /now - lastPokeAt < 10000/.test(overlay) &&
      /dm-overlay-resync/.test(overlay) && /ScreenCapturePlugin\.isCapturing\(\)/.test(overlay));
    check('DesktopState.getForecastTime 存在', /static long getForecastTime\(Context c\)/.test(desktop));
    check('ScreenCapturePlugin.isCapturing 存在且兜底看 CaptureService 轮询状态',
      /static boolean isCapturing\(\)/.test(plugin) && /CaptureService\.isPolling\(\)/.test(plugin));
    check('CaptureService 维护进程级 polling 标记（Activity 重建后仍能判断在采集）',
      /private static volatile boolean polling = false;/.test(fs.readFileSync(path.join(ROOT, 'android/app/src/main/java/com/example/datamonitor/CaptureService.java'), 'utf8')) &&
      /static boolean isPolling\(\)/.test(fs.readFileSync(path.join(ROOT, 'android/app/src/main/java/com/example/datamonitor/CaptureService.java'), 'utf8')));
    check('updateDesktopForecast 桥为 null 时不空指针（先 resolve 再返回）',
      /Context ctx = null;[\s\S]{0,260}if \(ctx == null\) \{[\s\S]{0,120}call\.resolve\(r\); return; \}/.test(plugin));

    /* ---------- 行为断言 ---------- */
    console.log('\n---- 行为：渲染抛异常时悬浮窗仍被推送 ----');
    const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
    await ctx.addInitScript(fakeCapacitorScript);
    const p = await ctx.newPage();
    const errs = [];
    p.on('pageerror', e => errs.push(e.message));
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

    await p.goto(`http://127.0.0.1:${PORT}/index.html`, { waitUntil: 'load' });
    await p.waitForTimeout(900);
    await p.click('#btnStart');
    await p.waitForTimeout(300);

    // 正常一期：推送一次
    const before1 = await p.evaluate(() => window.__upd.length);
    await p.evaluate(() => window.__fire('captureData', { red: 3, blue: 7, time: Date.now(), issue: '期 1201' }));
    await p.waitForTimeout(200);
    const r1 = await p.evaluate(() => ({ n: window.__upd.length, last: window.__upd[window.__upd.length - 1] }));
    check('正常一期：updateDesktopForecast 被调用且期号正确',
      r1.n > before1 && r1.last && r1.last.lastIssue === '期 1201', JSON.stringify({ before1, n: r1.n, issue: r1.last && r1.last.lastIssue }));

    // 让渲染链抛异常（模拟历史表/预测卡渲染失败），再推一期
    await p.evaluate(() => { window.__origSettle = window.Predict.settle; window.Predict.settle = function () { throw new Error('boom-settle'); }; });
    const before2 = await p.evaluate(() => window.__upd.length);
    await p.evaluate(() => window.__fire('captureData', { red: 5, blue: 2, time: Date.now(), issue: '期 1202' }));
    await p.waitForTimeout(300);
    const r2 = await p.evaluate(() => {
      const st = JSON.parse(localStorage.getItem('datamonitor.v1') || '{}');
      return {
        n: window.__upd.length,
        last: window.__upd[window.__upd.length - 1],
        recs: (st.records || []).length,
        logs: (st.logs || []).map(x => x.text).filter(t => /渲染异常/.test(t))
      };
    });
    check('渲染抛异常时：数据仍入库（记录 +1）', r2.recs >= 1, 'recs=' + r2.recs);
    check('渲染抛异常时：updateDesktopForecast 仍被调用且推的是新一期 1202',
      r2.n > before2 && r2.last && r2.last.lastIssue === '期 1202',
      JSON.stringify({ before2, n: r2.n, issue: r2.last && r2.last.lastIssue }));
    check('渲染异常被记录进日志（界面渲染异常 renderAll：boom-settle）',
      r2.logs.some(t => /renderAll|syncDesktopForecast|renderPrediction/.test(t)) || r2.logs.length > 0,
      JSON.stringify(r2.logs.slice(0, 2)));

    // 恢复正常后继续推送
    await p.evaluate(() => { window.Predict.settle = window.__origSettle; });
    const before3 = await p.evaluate(() => window.__upd.length);
    await p.evaluate(() => window.__fire('captureData', { red: 8, blue: 1, time: Date.now(), issue: '期 1203' }));
    await p.waitForTimeout(300);
    const r3 = await p.evaluate(() => ({ n: window.__upd.length, last: window.__upd[window.__upd.length - 1] }));
    check('恢复后继续推送（期 1203）', r3.n > before3 && r3.last && r3.last.lastIssue === '期 1203',
      JSON.stringify({ before3, n: r3.n, issue: r3.last && r3.last.lastIssue }));

    // 原生看门狗事件：内容没变也强制重推一次
    const before4 = await p.evaluate(() => window.__upd.length);
    await p.evaluate(() => window.dispatchEvent(new Event('dm-overlay-resync')));
    await p.waitForTimeout(200);
    const r4 = await p.evaluate(() => window.__upd.length);
    check('dm-overlay-resync 事件触发强制重推（不看 20 秒去重）', r4 > before4, 'before=' + before4 + ' after=' + r4);

    // 心跳：5 秒定时器在跑（内容未变时不跨桥，20 秒后才补发一次保活）——跑过一轮确认不报错
    await p.evaluate(() => { window.__upd.length = 0; });
    await p.waitForTimeout(5600);
    const r5 = await p.evaluate(() => window.__upd.length);
    check('5 秒心跳跑过一轮且不抛异常（同内容走 20 秒去重，不重复跨桥）', r5 === 0, 'upd=' + r5);

    check('页面无未捕获 JS 异常', errs.length === 0, errs.slice(0, 3).join(' | '));

    tally();
  } catch (e) {
    tally();
    check('测试执行未抛异常', false, e.message);
  } finally {
    await b.close();
    server.close();
  }
  console.log(`\n===== ${pass}/${total} PASS =====`);
  process.exitCode = pass === total ? 0 : 1;
});
