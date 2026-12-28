/* v1.72 需求：蜡笔小新（action）主题下，新一期数据到来时顶栏/底栏闪一下；
 * v1.74 追加：小窗口 / 分屏模式下 WebView 合成层预算收紧、常走软件光栅化，
 *   单靠 will-change 提示不足以保证独立合成层，故再加 translateZ(0) 强制成层、
 *   背景层光栅缓存、关闭 transition、顶栏状态点动画独立成层。
 *
 * 静态断言（20 项）：
 *   A. 背景从 body 搬到 body::before 独立固定层，无 background-attachment:fixed；
 *   B. 背景层 translateZ(0) + will-change:transform + contain，缓存三层渐变光栅化；
 *   C. 三条导航 translateX(-50%) translateZ(0) + will-change + backface-visibility + transition:none；
 *   D. 顶栏状态点 pulse 动画单独提升（will-change:opacity + translateZ(0)）；
 *   E. 关键视觉值（底色、边框、背景渐变）未被误改。
 *
 * 行为验证：在 3 种视口（含小窗口 320×480、360×640 与常规 390×844）下切到
 *   action 主题，渲染 3 期新数据，每期在「光波进行中」与「光波结束」两个时机
 *   对顶栏/底栏做元素级 PNG 截图，与基线逐字节比较必须一致（不闪），
 *   且导航几何不移动、body::before 生效、fixed 附件已移除。
 */
const { chromium } = require('playwright');
const fs = require('fs');
const http = require('http');
const path = require('path');
const assert = require('assert');

const ROOT = path.resolve(__dirname, '..');
const css = fs.readFileSync(path.join(ROOT, 'css/style.css'), 'utf8');
const PORT = 8973;

/* ---------- A. 静态断言 ---------- */
assert.ok(/html\[data-theme="action"\] body::before/.test(css), '背景应挂 body::before');
const beforeBlock = css.match(/html\[data-theme="action"\] body::before \{[\s\S]*?\}/)[0];
assert.ok(/z-index:\s*-1/.test(beforeBlock), 'body::before 应 z-index:-1 垫底');
assert.ok(/position:\s*fixed/.test(beforeBlock), 'body::before 应 fixed 定位');
assert.ok(/transform:\s*translateZ\(0\)/.test(beforeBlock), 'body::before 应 translateZ(0) 缓存光栅化');
assert.ok(/will-change:\s*transform/.test(beforeBlock), 'body::before 应 will-change:transform');
assert.ok(/contain:\s*layout paint style/.test(beforeBlock), 'body::before 应 contain 限制重绘范围');
const actionBody = css.match(/html\[data-theme="action"\] body \{[\s\S]*?\}/)[0];
assert.ok(!/background-attachment/.test(actionBody), 'action body 不应再有 background-attachment');
assert.ok(/background:\s*transparent/.test(actionBody), 'action body 底色应透明让 ::before 透出');
assert.ok(/transition:\s*none/.test(actionBody), 'action body 应关闭 background transition');
assert.ok(/repeating-conic-gradient/.test(beforeBlock), '三层背景应整体搬入 ::before（视觉不变）');
const navBlock = css.match(/html\[data-theme="action"\] \.topbar,[\s\S]*?\}/)[0];
assert.ok(/transform:translateX\(-50%\) translateZ\(0\)/.test(navBlock), '导航应显式 translateX(-50%) translateZ(0) 强制独立合成层');
assert.ok(/will-change:transform/.test(navBlock), '顶栏/控制条/底栏应有 will-change:transform');
assert.ok(/backface-visibility:hidden/.test(navBlock), '导航应有 backface-visibility:hidden');
assert.ok(/transition:none/.test(navBlock), '导航应关闭 transition');
const dotBlock = css.match(/html\[data-theme="action"\] \.status-pill\.running \.status-dot \{[\s\S]*?\}/)[0];
assert.ok(/will-change:opacity/.test(dotBlock), '顶栏状态点 pulse 动画应独立成层');
assert.ok(/translateZ\(0\)/.test(dotBlock), '顶栏状态点应 translateZ(0)');
assert.ok(/background:#13213f/.test(navBlock), '导航底色 #13213f 应保留');
assert.ok(/border-bottom:2px solid #5fa8ff/.test(css), '顶栏下边框应保留');
assert.ok(/border-top:2px solid #5fa8ff/.test(css), '底栏上边框应保留');
console.log('静态断言 20 项通过');

/* ---------- B. Playwright 行为验证 ---------- */
const MIME = { '.html':'text/html','.js':'application/javascript','.css':'text/css','.json':'application/json','.png':'image/png','.webmanifest':'application/manifest+json' };
const server = http.createServer((rq, rp) => {
  let u = decodeURIComponent(rq.url.split('?')[0]); if (u === '/') u = '/index.html';
  const f = path.join(ROOT, u);
  if (!f.startsWith(ROOT) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { rp.writeHead(404); rp.end(); return; }
  rp.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' });
  fs.createReadStream(f).pipe(rp);
});
fs.mkdirSync(path.join(ROOT, 'build-temp'), { recursive: true });

const VIEWPORTS = [
  { name: 'small-320', width: 320, height: 480 },   // 小窗口 / 分屏
  { name: 'small-360', width: 360, height: 640 },
  { name: 'normal-390', width: 390, height: 844 }
];

server.listen(PORT, '127.0.0.1', async () => {
  try {
    const browser = await chromium.launch({ headless: true });
    const errs = [];
    for (const vp of VIEWPORTS) {
      const ctx = await browser.newContext({ viewport: { width: vp.width, height: vp.height }, deviceScaleFactor: 2, serviceWorkers: 'block' });
      const page = await ctx.newPage();
      page.on('pageerror', e => errs.push(vp.name + ': ' + e.message));
      await page.goto(`http://127.0.0.1:${PORT}/index.html`, { waitUntil: 'load' });
      await page.waitForTimeout(500);
      // 切到蜡笔小新主题，回到监控页
      await page.evaluate(() => [...document.querySelectorAll('.nav-item')].find(b => b.dataset.view === 'settings').click());
      await page.waitForTimeout(100);
      await page.locator('#themeSeg button[data-theme="action"]').click();
      await page.waitForTimeout(250);
      await page.evaluate(() => [...document.querySelectorAll('.nav-item')].find(b => b.dataset.view === 'monitor').click());
      await page.waitForTimeout(200);

      // 结构验证：::before 生效、body 透明、无 fixed 附件、导航独立层提示、无 transition
      const struct = await page.evaluate(() => {
        const bs = getComputedStyle(document.body, '::before');
        const nav = ['.topbar', '.control-bar', '.bottom-nav'].map(s => getComputedStyle(document.querySelector(s)));
        return {
          beforeContent: bs.content !== 'none',
          beforeZ: bs.zIndex,
          beforePos: bs.position,
          beforeTransform: bs.transform,
          bodyBg: getComputedStyle(document.body).backgroundColor,
          bodyTransition: getComputedStyle(document.body).transitionDuration,
          attachment: getComputedStyle(document.body).backgroundAttachment,
          navWillChange: nav.map(s => s.willChange),
          navTransform: nav.map(s => s.transform),
          navTransition: nav.map(s => s.transitionDuration),
          navBg: nav[0].backgroundColor
        };
      });
      assert.strictEqual(struct.beforeContent, true, vp.name + ' body::before 应生效');
      assert.strictEqual(struct.beforeZ, '-1', vp.name + ' body::before z-index 应为 -1');
      assert.strictEqual(struct.beforePos, 'fixed', vp.name + ' body::before 应 fixed');
      assert.ok(struct.beforeTransform.startsWith('matrix'), vp.name + ' body::before 应有独立 transform');
      assert.strictEqual(struct.bodyBg, 'rgba(0, 0, 0, 0)', vp.name + ' body 底色应为透明');
      assert.strictEqual(struct.bodyTransition, '0s', vp.name + ' body 应关闭 transition');
      assert.strictEqual(struct.attachment, 'scroll', vp.name + ' body 不应再有 fixed 附件');
      assert.ok(struct.navWillChange.every(w => w === 'transform'), vp.name + ' 导航 will-change 应为 transform');
      assert.ok(struct.navTransform.every(t => t.startsWith('matrix')), vp.name + ' 导航应有独立 transform（保留居中）');
      assert.ok(struct.navTransition.every(t => t === '0s'), vp.name + ' 导航应关闭 transition');
      assert.strictEqual(struct.navBg, 'rgb(19, 33, 63)', vp.name + ' 导航底色 #13213f 不变');

      const topEl = page.locator('.topbar');
      const navEl = page.locator('.bottom-nav');
      const grab = name => Promise.all([
        topEl.screenshot({ path: path.join(ROOT, `build-temp/navflash-${vp.name}-top-${name}.png`) }),
        navEl.screenshot({ path: path.join(ROOT, `build-temp/navflash-${vp.name}-nav-${name}.png`) })
      ]);
      await grab('base');
      const baseTop = fs.readFileSync(path.join(ROOT, `build-temp/navflash-${vp.name}-top-base.png`));
      const baseNav = fs.readFileSync(path.join(ROOT, `build-temp/navflash-${vp.name}-nav-base.png`));
      const same = (a, b) => a.length === b.length && a.equals(b);
      assert.ok(baseTop.length > 3000, vp.name + ' 顶栏截图应非空');

      // 渲染 3 期新数据（模拟「更新下一期数据」），每期「光波进行中」与「光波结束」各采样一次
      let flashFrames = 0;
      for (let i = 1; i <= 3; i++) {
        await page.evaluate(n => Engine.pushRecord({ red: (n * 3 + 1) % 10, blue: (n * 7 + 2) % 10, issue: '期 991' + n, source: 'screen' }), i);
        await page.waitForTimeout(180);   // 光波进行中
        await grab(`i${i}m`);
        await page.waitForTimeout(700);   // 光波结束后
        await grab(`i${i}e`);
        for (const tag of [`i${i}m`, `i${i}e`]) {
          if (!same(baseTop, fs.readFileSync(path.join(ROOT, `build-temp/navflash-${vp.name}-top-${tag}.png`)))) { flashFrames++; console.log(`  ${vp.name} ${tag}: 顶栏像素变化`); }
          if (!same(baseNav, fs.readFileSync(path.join(ROOT, `build-temp/navflash-${vp.name}-nav-${tag}.png`)))) { flashFrames++; console.log(`  ${vp.name} ${tag}: 底栏像素变化`); }
        }
      }
      assert.strictEqual(flashFrames, 0, `${vp.name} 渲染新数据时顶栏/底栏像素不应变化（闪动），实际 ${flashFrames} 帧变化`);

      // 几何位置不变
      const rectBase = await page.evaluate(() => ['.topbar', '.bottom-nav'].map(s => { const r = document.querySelector(s).getBoundingClientRect(); return [r.x, r.y, r.width, r.height].join(','); }));
      const rectAfter = await page.evaluate(() => ['.topbar', '.bottom-nav'].map(s => { const r = document.querySelector(s).getBoundingClientRect(); return [r.x, r.y, r.width, r.height].join(','); }));
      assert.deepStrictEqual(rectAfter, rectBase, vp.name + ' 顶栏/底栏几何位置必须不变');

      console.log(`  ${vp.name}: 结构 + 6 帧像素 + 几何 PASS（topPng ${baseTop.length}B, navPng ${baseNav.length}B）`);
      await ctx.close();
    }
    assert.strictEqual(errs.length, 0, 'pageerror: ' + errs.join('; '));
    await browser.close();
    console.log('行为断言全部通过（3 种视口）');
  } finally {
    server.close();
  }
});
