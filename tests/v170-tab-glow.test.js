/* v1.70 两个回归问题：
 *  1) 算力预测 / AI 预测 tab 点不动 —— renderForecastCaveat 内引用 state 但未声明
 *     （v1.69 加 AI 分支时引入），点 AI 页签抛 ReferenceError，渲染中断、tab 不切
 *  2) 蜡笔小新主题实时数据变化时顶栏/底栏闪变 —— 终极6 四边红光层 z-index:900
 *     压过 topbar/bottom-nav 的 z-index:40，顶部/底部 34px 光带盖在导航栏上，
 *     概率跨 50% 阈值时反复亮灭
 */
const { chromium } = require('playwright');
const fs = require('fs');
const http = require('http');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const PORT = 8990;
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
      if (!f.startsWith(ROOT) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { rp.writeHead(404); rp.end('nf'); return; }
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

(async () => {
  /* ---- 静态断言 ---- */
  const appjs = fs.readFileSync(path.join(ROOT, 'js/app.js'), 'utf8');
  const css = fs.readFileSync(path.join(ROOT, 'css/style.css'), 'utf8');

  console.log('\n---- 问题 1：预测 tab 切换（state 未声明）----');
  check('renderForecastCaveat 内声明了 state',
    /function renderForecastCaveat\(source, laneData\) \{[\s\S]{0,200}var state = Store\.state;/.test(appjs));
  // 整个函数里所有 state 引用都应能解析到函数内声明
  const fnBody = (appjs.match(/function renderForecastCaveat\(source, laneData\) \{[\s\S]*?\n  \}/) || [''])[0];
  check('renderForecastCaveat 函数体内存在 var state 声明', /var state = Store\.state;/.test(fnBody));
  check('renderForecastCaveat 的 walkforward 调用使用已声明的 state', /AIPredict\.walkforward\(state\)/.test(fnBody) && /var state = Store\.state;/.test(fnBody));

  console.log('\n---- 问题 2：终极6 红光层不得覆盖导航栏 ----');
  check('u6-edge-glow 的 z-index 低于 topbar/bottom-nav（< 40）', (() => {
    const m = css.match(/\.u6-edge-glow\s*\{[^}]*z-index:\s*(\d+)/);
    return m && parseInt(m[1], 10) < 40;
  })(), (css.match(/\.u6-edge-glow\s*\{[^}]*z-index:\s*\d+/) || [''])[0]);
  check('topbar / bottom-nav 仍为 z-index 40', /\.topbar\s*\{[^}]*z-index:\s*40/.test(css) && /\.bottom-nav\s*\{[^}]*z-index:\s*40/.test(css));
  check('u6-edge-glow 仍为 fixed 全屏且不拦截点击', /\.u6-edge-glow\s*\{[^}]*position:\s*fixed;[^}]*pointer-events:\s*none/.test(css));

  /* ---- 前端行为 ---- */
  const server = await serve();
  const b = await chromium.launch({ headless: true });
  const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
  const p = await ctx.newPage();
  const errs = [];
  p.on('pageerror', e => errs.push('PAGEERROR: ' + e.message));
  p.on('console', m => { if (m.type() === 'error' && !/favicon|404/.test(m.text())) errs.push('CONSOLE: ' + m.text()); });
  await p.route('**/mysoft/latest.json*', r => r.fulfill({
    status: 200, contentType: 'application/json',
    body: JSON.stringify({ version: '1.0', versionCode: 100 })
  }));
  await p.addInitScript(() => {
    const recs = [];
    for (let i = 1; i <= 200; i++) {
      const red = (i * 7) % 10, blue = (i * 3 + 1) % 10;
      const res = red > blue ? 'redBig' : (blue > red ? 'blueBig' : 'tie');
      recs.push({ id: 'r' + i, issue: '期 ' + i, time: Date.now() - (200 - i) * 60000, red, blue, result: res, source: 'screen', abnormal: false, note: '' });
    }
    localStorage.setItem('datamonitor.v1', JSON.stringify({ settings: { theme: 'action', color: 'red', forecastTab: 'calc', nextIssue: 201 }, records: recs }));
  });

  try {
    await p.goto(`http://127.0.0.1:${PORT}/index.html`, { waitUntil: 'load' });
    await p.waitForTimeout(1000);

    const snap = () => p.evaluate(() => ({
      tabs: [...document.querySelectorAll('#forecastTabs .ftab')].map(b => b.dataset.ftab + ':' + b.classList.contains('active')),
      badge: (document.getElementById('forecastBadge') || {}).textContent,
      setting: window.Store.state.settings.forecastTab,
      caveat: (document.getElementById('forecastCaveat') || {}).textContent || '',
      strength: (document.getElementById('forecastStrength') || {}).textContent || ''
    }));

    console.log('\n---- 前端：tab 切换 ----');
    const s0 = await snap();
    check('初始为算力预测页签', s0.tabs.join(',') === 'calc:true,ai:false' && s0.setting === 'calc', JSON.stringify(s0.tabs));

    await p.click('#forecastTabs .ftab[data-ftab="ai"]');
    await p.waitForTimeout(400);
    const s1 = await snap();
    check('点 AI 预测：页签切到 ai', s1.tabs.join(',') === 'calc:false,ai:true', JSON.stringify(s1.tabs));
    check('点 AI 预测：设置持久化为 ai', s1.setting === 'ai');
    check('点 AI 预测：徽章变为 XGBoost', s1.badge === 'XGBoost', s1.badge);
    check('点 AI 预测：口径声明显示 AI 样本外回放', /XGBoost/.test(s1.caveat), s1.caveat.slice(0, 60));

    await p.click('#forecastTabs .ftab[data-ftab="calc"]');
    await p.waitForTimeout(400);
    const s2 = await snap();
    check('点回算力预测：页签切回 calc', s2.tabs.join(',') === 'calc:true,ai:false', JSON.stringify(s2.tabs));
    check('点回算力预测：徽章变为六算法并行', s2.badge === '六算法并行', s2.badge);

    console.log('\n---- 前端：红光层与导航层级 ----');
    const z = await p.evaluate(() => {
      const glow = document.getElementById('u6EdgeGlow');
      glow.classList.add('on');
      const cs = getComputedStyle(glow);
      const top = getComputedStyle(document.querySelector('.topbar'));
      const nav = getComputedStyle(document.querySelector('.bottom-nav'));
      const gz = parseInt(cs.zIndex, 10) || 0;
      const tz = parseInt(top.zIndex, 10) || 0;
      const nz = parseInt(nav.zIndex, 10) || 0;
      return { gz, tz, nz, ok: gz < tz && gz < nz };
    });
    check('红光层 z-index 低于顶栏与底栏', z.ok, JSON.stringify(z));

    // 红光层开启时，导航栏区域像素不应被染红（采样顶栏中心点）
    const sample = async () => {
      const buf = await p.screenshot({ clip: { x: 190, y: 20, width: 8, height: 8 } });
      return buf.toString('base64');
    };
    const offShot = await sample();
    await p.evaluate(() => { document.getElementById('u6EdgeGlow').classList.remove('on'); });
    await p.waitForTimeout(500);
    const offShot2 = await sample();
    check('红光层亮/灭不影响顶栏像素', offShot === offShot2);

    check('页面无 JS 错误（含 tab 切换全程）', errs.length === 0, errs.join(' | '));

    const pass = results.filter(r => r.ok).length;
    console.log(`\n${pass}/${results.length} 项通过`);
    if (pass !== results.length) process.exitCode = 1;
  } finally {
    await b.close();
    server.close();
  }
})();
