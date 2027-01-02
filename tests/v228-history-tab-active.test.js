/* v2.28 历史明细 / 导出记录 tab 与首页「算力预测 / AI预测」统一切换效果
 *  1. 静态：历史页直接复用 .forecast-tabs / .ftab，无独立 .hist-tab 样式，自动跟随皮肤；
 *  2. 端到端：6 套皮肤（浅色 / 深色 / 赛博 / 液态玻璃 / 蜡笔小新 / 漫画波点）下，
 *     历史页选中/未选中按钮与首页选中/未选中按钮的计算样式逐项一致；
 *     切换后 aria-selected、面板 hidden 与 active 同步，0 JS 报错。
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
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  const css = fs.readFileSync(path.join(ROOT, 'css/style.css'), 'utf8');
  check('静态：历史页 tab 复用首页 .forecast-tabs / .ftab，且无独立 .hist-tab 样式', () => {
    assert.ok(/<div class="forecast-tabs hist-tabs"[^>]*role="tablist"/.test(html), '历史页容器未复用 forecast-tabs');
    assert.ok(/class="ftab active" id="tabHistoryList"/.test(html), '历史明细按钮未复用 ftab');
    assert.ok(/class="ftab" id="tabExportLog"/.test(html), '导出记录按钮未复用 ftab');
    assert.ok(!/\.hist-tab\b/.test(css), 'CSS 仍残留独立 .hist-tab 规则，会覆盖皮肤效果');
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
  await page.waitForTimeout(900);

  const PROPS = ['backgroundImage', 'backgroundColor', 'color', 'boxShadow', 'fontWeight',
    'fontSize', 'borderRadius', 'transform', 'minHeight', 'padding', 'borderTopWidth', 'borderTopColor'];
  // display:none 的元素在 Chromium 中 transform 会退化为 none，因此分别在可见视图下取样
  const readVisible = scope => page.evaluate(args => {
    const pick = el => {
      const s = getComputedStyle(el);
      const o = {};
      args.props.forEach(p => { o[p] = s[p]; });
      return o;
    };
    const root = document.querySelector(args.scope);
    return {
      active: pick(root.querySelector('.ftab.active')),
      inactive: pick(root.querySelector('.ftab:not(.active)'))
    };
  }, { scope, props: PROPS });
  const readHistoryState = () => page.evaluate(() => ({
    theme: document.documentElement.getAttribute('data-theme') || 'light',
    histSelected: document.getElementById('tabHistoryList').getAttribute('aria-selected'),
    logSelected: document.getElementById('tabExportLog').getAttribute('aria-selected'),
    listHidden: document.getElementById('historyListWrap').hidden,
    logHidden: document.getElementById('exportLogWrap').hidden
  }));

  const assertSame = (a, b, label, props = PROPS) => {
    props.forEach(p => assert.strictEqual(a[p], b[p], label + ' 的 ' + p + ' 不一致：' + a[p] + ' vs ' + b[p]));
  };
  const compareWithHome = async (label, expectedTheme = label) => {
    await page.click('[data-view="monitor"]');
    await page.waitForTimeout(220);
    const home = await readVisible('#forecastTabs');
    await page.click('[data-view="history"]');
    await page.waitForTimeout(220);
    const hist = await readVisible('.hist-tabs');
    const state = await readHistoryState();
    check('皮肤 ' + label + '：历史页 tab 与首页预测 tab 样式完全一致', () => {
      assert.strictEqual(state.theme, expectedTheme);
      assertSame(hist.active, home.active, label + ' 选中态');
      assertSame(hist.inactive, home.inactive, label + ' 未选中态');
      assert.ok(hist.active.backgroundImage !== hist.inactive.backgroundImage ||
                hist.active.backgroundColor !== hist.inactive.backgroundColor, label + ' 选中与未选中背景应不同');
      assert.notStrictEqual(hist.active.color, hist.inactive.color, label + ' 选中与未选中文字颜色应不同');
    });
  };

  const themes = ['light', 'dark', 'cyber', 'glass', 'action', 'comic-pop'];
  for (const theme of themes) {
    await page.click('[data-view="settings"]');
    await page.click('#themeSeg button[data-theme="' + theme + '"]');
    await page.waitForTimeout(220);
    await compareWithHome(theme, theme);
  }

  await page.click('[data-view="settings"]');
  await page.click('#themeSeg button[data-theme="light"]');
  await page.waitForTimeout(220);
  await page.click('[data-view="history"]');
  await page.waitForTimeout(220);
  const before = await readHistoryState();
  check('默认「历史明细」选中且面板对应', () => {
    assert.strictEqual(before.histSelected, 'true');
    assert.strictEqual(before.logSelected, 'false');
    assert.strictEqual(before.listHidden, false);
    assert.strictEqual(before.logHidden, true);
  });

  await page.click('#tabExportLog');
  await page.waitForTimeout(220);
  const after = await readHistoryState();
  await compareWithHome('light（切换后）', 'light');
  check('点击「导出记录」后选中态与面板切换', () => {
    assert.strictEqual(after.histSelected, 'false');
    assert.strictEqual(after.logSelected, 'true');
    assert.strictEqual(after.listHidden, true);
    assert.strictEqual(after.logHidden, false);
  });

  await page.click('#tabHistoryList');
  await page.waitForTimeout(220);
  const back = await readHistoryState();
  check('切回「历史明细」正常，全程 0 JS 报错', () => {
    assert.strictEqual(back.histSelected, 'true');
    assert.strictEqual(back.listHidden, false);
    assert.strictEqual(back.logHidden, true);
    assert.deepStrictEqual(errs, []);
  });

  await browser.close();
  server.close();
  const failed = results.filter(r => !r.ok);
  console.log('\n' + (results.length - failed.length) + '/' + results.length + ' passed');
  process.exit(failed.length ? 1 : 0);
})().catch(e => { console.error(e); server.close(); process.exit(1); });
