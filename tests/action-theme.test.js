/* 验证 v1.52 红蓝联名主题：导航统一色、角色不遮数字、无大块横幅、号码变化光波、切回回归 */
const { chromium } = require('playwright');
const fs = require('fs');
const http = require('http');
const path = require('path');
const assert = require('assert');

const ROOT = path.resolve(__dirname, '..');
const PORT = 8971;
const MIME = { '.html':'text/html','.js':'application/javascript','.css':'text/css','.json':'application/json','.png':'image/png','.webmanifest':'application/manifest+json' };
const server = http.createServer((rq, rp) => {
  let u = decodeURIComponent(rq.url.split('?')[0]); if (u === '/') u = '/index.html';
  const f = path.join(ROOT, u);
  if (!f.startsWith(ROOT) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { rp.writeHead(404); rp.end(); return; }
  rp.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' });
  fs.createReadStream(f).pipe(rp);
});

['action', 'shin', 'shin_head', 'shiro', 'himawari'].forEach(n => {
  assert.ok(fs.existsSync(path.join(ROOT, 'assets/cast', n + '.png')), '缺少角色素材 ' + n);
});

server.listen(PORT, '127.0.0.1', async () => {
  const browser = await chromium.launch({ headless: true });
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, serviceWorkers: 'block' });
  const page = await ctx.newPage();
  const errs = [];
  page.on('pageerror', e => errs.push(e.message));
  await page.goto(`http://127.0.0.1:${PORT}/index.html`, { waitUntil: 'load' });
  await page.waitForTimeout(600);
  await page.evaluate(() => [...document.querySelectorAll('.nav-item')].find(b => b.dataset.view === 'settings').click());
  await page.waitForTimeout(150);

  const count = await page.locator('#themeSeg button').count();
  assert.strictEqual(count, 6, '主题按钮应为 6 个');
  await page.locator('#themeSeg button[data-theme="action"]').click();
  await page.waitForTimeout(300);
  await page.evaluate(() => [...document.querySelectorAll('.nav-item')].find(b => b.dataset.view === 'monitor').click());
  await page.waitForTimeout(150);

  const on = await page.evaluate(() => Promise.all([...document.images].map(async i => {
    await i.decode().catch(() => {});
    return { src: i.src.split('/').pop(), w: i.naturalWidth };
  })).then(rows => {
    const cast = rows.filter(r => r.src.includes('.png') && /action|shin|shiro|himawari/.test(r.src));
    const textRect = el => { const r = document.createRange(); r.selectNodeContents(el); return r.getBoundingClientRect(); };
    const figB = document.querySelector('.value-blue .cast-fig');
    const figR = document.querySelector('.value-red .cast-fig');
    const numB = textRect(document.querySelector('#latestBlue'));
    const numR = textRect(document.querySelector('#latestRed'));
    const rectB = figB.getBoundingClientRect();
    const rectR = figR.getBoundingClientRect();
    const nav = ['.topbar', '.control-bar', '.bottom-nav'].map(s => getComputedStyle(document.querySelector(s)));
    return {
      theme: document.documentElement.getAttribute('data-theme'),
      meta: document.querySelector('meta[name="theme-color"]').getAttribute('content'),
      active: document.querySelector('#themeSeg button.active').textContent,
      overflowX: document.documentElement.scrollWidth > window.innerWidth + 1,
      heroGone: !document.querySelector('.cast-hero-stage'),
      brandVisible: getComputedStyle(document.querySelector('.cast-brand-ico')).display !== 'none',
      originalBrandHidden: getComputedStyle(document.querySelector('.brand-icon')).display === 'none',
      castCount: cast.length,
      broken: cast.filter(r => r.w === 0),
      blueGlow: getComputedStyle(figB.querySelector('img')).filter,
      redGlow: getComputedStyle(figR.querySelector('img')).filter,
      probBadges: document.querySelectorAll('.prob-card .cast-av').length,
      navUniform: nav.every(s => s.backgroundImage === 'none' && s.backgroundColor === nav[0].backgroundColor),
      navBg: nav[0].backgroundColor,
      blueClear: rectB.left >= numB.right - 1,
      redClear: rectR.left >= numR.right - 1,
      blueGap: Math.round(rectB.left - numB.right),
      redGap: Math.round(rectR.left - numR.right),
      figAlignBottom: Math.round(rectB.bottom) === Math.round(rectR.bottom),
      figAlignHeight: Math.round(rectB.height) === Math.round(rectR.height),
      figImgH: [figB.querySelector('img').getBoundingClientRect().height, figR.querySelector('img').getBoundingClientRect().height].map(v => Math.round(v)),
      ultimateBadge: (document.querySelector('.prob-card[data-key="ultimate6"] .cast-av img') || {}).getAttribute('src'),
      waveIdle: !document.querySelector('.issue-row.latest.wave-fire')
    };
  }));

  assert.strictEqual(on.theme, 'action');
  assert.strictEqual(on.meta, '#0b1024');
  assert.strictEqual(on.active, '蜡笔小新');
  assert.strictEqual(on.overflowX, false, '不应出现横向溢出');
  assert.strictEqual(on.heroGone, true, '实时屏幕数据下的大块角色横幅应已移除');
  assert.strictEqual(on.brandVisible, true);
  assert.strictEqual(on.originalBrandHidden, true);
  assert.strictEqual(on.broken.length, 0, '角色素材不应加载失败');
  assert.strictEqual(on.probBadges, 4);
  assert.ok(on.blueGlow.includes('drop-shadow') && on.redGlow.includes('drop-shadow'), '角色应有光晕');
  assert.strictEqual(on.navUniform, true, '顶栏/控制栏/底栏应统一纯色，无左右硬切色块');
  assert.strictEqual(on.blueClear, true, '蓝色守护角色不应遮挡蓝色数字');
  assert.strictEqual(on.redClear, true, '红色守护角色不应遮挡红色数字');
  assert.strictEqual(on.figAlignBottom, true, '左右数值卡角色应水平对齐（底部一致）');
  assert.strictEqual(on.figAlignHeight, true, '左右数值卡角色容器高度应一致');
  assert.strictEqual(on.figImgH[0], on.figImgH[1], '左右角色图像高度应一致');
  assert.strictEqual(on.ultimateBadge, 'assets/cast/himawari.png', '终极6 角标应是小葵');
  assert.strictEqual(on.waveIdle, true, '首次加载不应误触发光波');

  // 新号码到来：应触发一次光波（扫光 + 蓝红能量环）
  await page.evaluate(() => Engine.pushRecord({ red: 7, blue: 3, issue: '期 9901', source: 'screen' }));
  await page.waitForFunction(() => document.querySelector('.issue-row.latest').classList.contains('wave-fire'), null, { timeout: 3000 });
  const wave = await page.evaluate(() => {
    const row = document.querySelector('.issue-row.latest');
    return {
      fire: row.classList.contains('wave-fire'),
      blue: document.querySelector('.value-blue').classList.contains('wave-blue'),
      red: document.querySelector('.value-red').classList.contains('wave-red'),
      sweep: getComputedStyle(row, '::before').animationName,
      ring: getComputedStyle(document.querySelector('.value-blue'), '::after').animationName
    };
  });
  assert.strictEqual(wave.fire, true, '号码变化应触发光波扫光');
  assert.strictEqual(wave.blue, true, '蓝色号码变化应有蓝色能量环');
  assert.strictEqual(wave.red, true, '红色号码变化应有红色能量环');
  assert.strictEqual(wave.sweep, 'cast-wave-sweep');
  assert.strictEqual(wave.ring, 'cast-wave-ring');

  // 光波结束后类自动清理，下一次换号可再次触发
  await page.waitForFunction(() => !document.querySelector('.issue-row.latest.wave-fire'), null, { timeout: 3000 });
  await page.evaluate(() => Engine.pushRecord({ red: 9, blue: 2, issue: '期 9902', source: 'screen' }));
  await page.waitForFunction(() => document.querySelector('.issue-row.latest').classList.contains('wave-fire'), null, { timeout: 3000 });
  const wave2 = await page.evaluate(() => document.querySelector('.issue-row.latest').classList.contains('wave-fire'));
  assert.strictEqual(wave2, true, '连续换号应可再次触发光波');

  // 切回浅色：角色层全部隐藏，原品牌图标恢复
  await page.evaluate(() => [...document.querySelectorAll('.nav-item')].find(b => b.dataset.view === 'settings').click());
  await page.locator('#themeSeg button[data-theme="light"]').click();
  await page.waitForTimeout(200);
  const off = await page.evaluate(() => ({
    theme: document.documentElement.getAttribute('data-theme'),
    fig: getComputedStyle(document.querySelector('.value-blue .cast-fig')).display,
    badge: getComputedStyle(document.querySelector('.prob-card .cast-av')).display,
    brand: getComputedStyle(document.querySelector('.brand-icon')).display,
    castBrand: getComputedStyle(document.querySelector('.cast-brand-ico')).display,
    meta: document.querySelector('meta[name="theme-color"]').getAttribute('content')
  }));
  assert.strictEqual(off.theme, 'light');
  assert.strictEqual(off.fig, 'none');
  assert.strictEqual(off.badge, 'none');
  assert.strictEqual(off.brand, 'block');
  assert.strictEqual(off.castBrand, 'none');
  assert.strictEqual(off.meta, '#f2f4f8');
  assert.strictEqual(errs.length, 0, 'pageerror: ' + errs.join('; '));

  console.log(JSON.stringify({ count, on, wave, wave2, off, errs: errs.length }, null, 2));
  await browser.close();
  server.close();
});
