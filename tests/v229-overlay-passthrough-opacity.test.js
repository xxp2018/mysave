/* v2.27 悬浮窗白色透明背景 + 仅顶部把手/关闭可触摸 + 其余全穿透 + 整体透明度滑块回归
 *  1. 静态：内容窗口 FLAG_NOT_TOUCHABLE、白色半透明底与深色文字；三个黑点/黑色 × 视觉；
 *     独立透明把手/关闭窗口；拖动夹紧屏内；关闭不启动主应用；透明度仅改内容窗口 alpha；
 *  2. 端到端：设置页滑块 20–100%、默认 100%、实时调用原生并持久化，重载后保持。
 */
const { chromium } = require('playwright');
const fs = require('fs');
const http = require('http');
const path = require('path');
const assert = require('assert');

const ROOT = path.resolve(__dirname, '..');
const read = f => fs.readFileSync(path.join(ROOT, f), 'utf8');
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
  const ov = read('android/app/src/main/java/com/example/datamonitor/PredictOverlay.java');
  const ds = read('android/app/src/main/java/com/example/datamonitor/DesktopState.java');
  const pl = read('android/app/src/main/java/com/example/datamonitor/ScreenCapturePlugin.java');
  const html = read('index.html');
  const app = read('js/app.js');
  const nat = read('js/native.js');
  const store = read('js/store.js');

  check('静态：白色透明背景 + 深色文字 + 黑色三点与 ×', () => {
    assert.ok(ov.includes('COLOR_BG = 0xEBFFFFFF'), '背景不是白色半透明');
    assert.ok(ov.includes('COLOR_TEXT = 0xFF1C2130') && ov.includes('COLOR_DOT = 0xFF1C2130'), '缺少深色文字/黑点');
    assert.ok(ov.includes('closeMark.setTextColor(COLOR_DOT)'), '× 不是黑色');
    assert.ok(/class DragDotsView extends View/.test(ov) && /for \(int i = -1; i <= 1; i\+\+\)/.test(ov), '未绘制三个黑点');
    assert.ok(!/root\.setOnTouchListener/.test(ov), '内容窗口仍监听触摸');
  });

  check('静态：内容窗口全穿透，仅顶部把手与 × 两个透明小窗口可触摸', () => {
    assert.ok(/FLAG_NOT_FOCUSABLE\s*\|\s*WindowManager\.LayoutParams\.FLAG_NOT_TOUCHABLE/.test(ov), '内容窗口未设 FLAG_NOT_TOUCHABLE');
    assert.ok(/dragLp = new WindowManager\.Params|dragLp = new WindowManager\.LayoutParams/.test(ov), '缺少把手窗口参数');
    assert.ok(/closeLp = new WindowManager\.LayoutParams/.test(ov), '缺少关闭窗口参数');
    assert.ok(ov.includes('dragView.setOnTouchListener') && ov.includes('closeView.setOnClickListener'), '热区事件未挂到独立窗口');
    assert.ok(ov.includes('wm.addView(root, lp);') && ov.includes('wm.addView(dragView, dragLp);') && ov.includes('wm.addView(closeView, closeLp);'), '未挂三个窗口');
    assert.ok(ov.includes('removeWindow(dragView)') && ov.includes('removeWindow(closeView)'), 'detach 未移除热区窗口');
    assert.ok(ov.includes('syncHotspotLayout();'), '热区未随窗口同步');
  });

  check('静态：拖动不越屏，点 × 只关悬浮窗不退出主应用', () => {
    assert.ok(/int maxX = Math\.max\(0, dm\.widthPixels - root\.getWidth\(\)\);/.test(ov), '未夹紧右边界');
    assert.ok(/int maxY = Math\.max\(minY, dm\.heightPixels - root\.getHeight\(\)\);/.test(ov), '未夹紧下边界');
    assert.ok(ov.includes('DesktopState.savePos(ctx, lp.x, lp.y)'), '松手未保存位置');
    const closeStart = ov.indexOf('closeView.setOnClickListener');
    const closeBody = ov.slice(closeStart, ov.indexOf('applyFromPrefs();', closeStart));
    assert.ok(closeBody.includes('DesktopState.setOverlayEnabled(ctx, false)') && closeBody.includes('detach()'), '× 未关闭悬浮窗');
    assert.ok(!closeBody.includes('openApp()') && !closeBody.includes('startActivity'), '× 仍会拉起/退出主应用');
  });

  check('静态：透明度 20–100% 默认 100%，仅改内容窗口 alpha，不影响热区与穿透', () => {
    assert.ok(ds.includes('K_OPACITY = "overlay_opacity"') && ds.includes('DEFAULT_OPACITY = 100f')
      && ds.includes('MIN_OPACITY = 20f') && ds.includes('MAX_OPACITY = 100f'), 'DesktopState 缺透明度常量');
    assert.ok(ds.includes('saveOpacity') && ds.includes('getOpacity'), '缺透明度存取');
    assert.ok(ov.includes('lp.alpha = opacity / 100f;') && ov.includes('lp.alpha = a;'), '内容窗口 alpha 未联动');
    assert.ok(!/dragLp\.alpha|closeLp\.alpha/.test(ov), '热区窗口不应设 alpha');
    assert.ok(pl.includes('public void setOverlayOpacity(PluginCall call)') && pl.includes('r.put("overlayOpacity", DesktopState.getOpacity(ctx));'), '插件缺透明度方法/状态');
    assert.ok(nat.includes('setOverlayOpacity: function (o)') && nat.includes('function setOverlayOpacity(opacity)'), 'JS 桥缺方法');
    assert.ok(store.includes('overlayOpacity: 100'), 'Store 默认透明度不是 100');
  });

  check('静态：设置页滑块范围 20–100 且实时生效并持久化', () => {
    assert.ok(/id="overlayOpacityRange"[^>]*min="20"[^>]*max="100"[^>]*value="100"/.test(html), '滑块范围/默认值不对');
    assert.ok(app.includes("range.addEventListener('input'"), '滑块未绑定实时 input');
    assert.ok(app.includes('Store.state.settings.overlayOpacity = n;') && app.includes('Store.save();'), '未持久化到 Store');
    assert.ok(app.includes('Native.setOverlayOpacity(n)'), '未实时推给原生');
  });

  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const base = 'http://127.0.0.1:' + server.address().port + '/index.html';
  const chromePath = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
  const browser = await chromium.launch(Object.assign({ headless: true },
    fs.existsSync(chromePath) ? { executablePath: chromePath } : {}));
  const errs = [];
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
  const page = await ctx.newPage();
  page.on('pageerror', e => errs.push(String(e)));
  await page.addInitScript(() => {
    window.__capEvents = {};
    window.__opacityCalls = [];
    window.__desktopOpacity = 100;
    window.Capacitor = {
      isNativePlatform: () => true,
      nativePromise: (p, method, options) => {
        if (method === 'getStatus') return Promise.resolve({ ready: true, running: false, region: '0,0,100,100;120,0,100,100' });
        if (method === 'getOverlayStatus') return Promise.resolve({ granted: true });
        if (method === 'getDesktopStatus') return Promise.resolve({ granted: true, overlayEnabled: false, overlayShowing: false, overlayOpacity: window.__desktopOpacity });
        if (method === 'setOverlayOpacity') {
          window.__opacityCalls.push(options.opacity);
          window.__desktopOpacity = options.opacity;
          return Promise.resolve({ ok: true, opacity: options.opacity });
        }
        return Promise.resolve({ ok: true, granted: true });
      },
      addListener: (plugin, event, cb) => { (window.__capEvents[event] = window.__capEvents[event] || []).push(cb); return { remove() {} }; }
    };
  });
  await page.goto(base, { waitUntil: 'load' });
  await page.waitForTimeout(900);
  await page.click('[data-view="settings"]');
  await page.waitForTimeout(150);

  const snap = () => page.evaluate(() => ({
    value: document.getElementById('overlayOpacityRange').value,
    label: document.getElementById('overlayOpacityVal').textContent,
    store: window.Store.state.settings.overlayOpacity,
    calls: window.__opacityCalls.slice(),
    native: window.__desktopOpacity
  }));

  const init = await snap();
  check('默认透明度 100%，滑块与标签一致', () => {
    assert.strictEqual(init.value, '100');
    assert.strictEqual(init.label, '100%');
    assert.strictEqual(init.store, 100);
  });

  await page.evaluate(() => {
    const r = document.getElementById('overlayOpacityRange');
    r.value = '20'; r.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await page.waitForTimeout(120);
  const low = await snap();
  check('调到 20%：实时调用原生并持久化', () => {
    assert.strictEqual(low.label, '20%');
    assert.strictEqual(low.store, 20);
    assert.ok(low.calls.indexOf(20) >= 0, '未调用 setOverlayOpacity(20)');
    assert.strictEqual(low.native, 20);
  });

  await page.evaluate(() => {
    const r = document.getElementById('overlayOpacityRange');
    r.value = '100'; r.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await page.waitForTimeout(120);
  const high = await snap();
  check('调到 100%：实时调用原生并持久化', () => {
    assert.strictEqual(high.label, '100%');
    assert.strictEqual(high.store, 100);
    assert.ok(high.calls.indexOf(100) >= 0, '未调用 setOverlayOpacity(100)');
    assert.strictEqual(high.native, 100);
  });

  await page.reload({ waitUntil: 'load' });
  await page.waitForTimeout(900);
  await page.click('[data-view="settings"]');
  await page.waitForTimeout(150);
  const afterReload = await snap();
  check('退出重进后保持上次设置（100%）', () => {
    assert.strictEqual(afterReload.value, '100');
    assert.strictEqual(afterReload.label, '100%');
    assert.strictEqual(afterReload.store, 100);
    assert.ok(afterReload.calls.indexOf(100) >= 0, '启动未同步到原生');
  });

  await page.evaluate(() => { window.__desktopOpacity = 45; });
  await page.evaluate(() => {
    // 模拟桌面关闭/重开后原生 prefs 中的透明度为准
    window.dispatchEvent(new Event('dm-desktop-overlay-closed'));
  });
  await page.waitForTimeout(200);
  const synced = await snap();
  check('原生状态回读同步滑块，全程 0 JS 报错', () => {
    assert.strictEqual(synced.value, '45');
    assert.strictEqual(synced.label, '45%');
    assert.deepStrictEqual(errs, []);
  });

  await browser.close();
  server.close();
  const failed = results.filter(r => !r.ok);
  console.log('\n' + (results.length - failed.length) + '/' + results.length + ' passed');
  process.exit(failed.length ? 1 : 0);
})().catch(e => { console.error(e); server.close(); process.exit(1); });
