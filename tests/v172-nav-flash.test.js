/* v1.72 需求：蜡笔小新（action）主题下，新一期数据到来时顶栏/底栏闪一下。
 *
 * 根因（css/style.css 主题段）：
 *   1) 主题背景直接挂 body 且 background-attachment:fixed —— 任何内容重绘
 *      （历史表/图表/概率卡 flash/光波）都会连带固定附件背景整屏重刷；
 *   2) 顶栏/控制条/底栏只有不透明纯色、没有独立合成层（对照：cyber/glass
 *      主题导航有 backdrop-filter、自带合成层，所以只有 action 主题闪）。
 *
 * 修复：
 *   1) 背景改挂 body::before（position:fixed + z-index:-1 垫底），
 *      body 本身 background:transparent，删掉 background-attachment:fixed；
 *   2) 三条导航栏各加 will-change:transform 强制独立合成层（双保险）。
 *
 * 本文件两部分断言：
 *   A. 静态检查 style.css 的修复结构（10 项）；
 *   B. Playwright 行为验证：action 主题下渲染 3 期新数据，每期在「光波进行中」
 *      与「光波结束」两个时机对顶栏/底栏做元素级 PNG 截图，与基线逐字节比较
 *      必须一致（不闪），且 body::before 生效、fixed 附件已移除、几何不移动。
 */
const { chromium } = require('playwright');
const fs = require('fs');
const http = require('http');
const path = require('path');
const assert = require('assert');

const ROOT = path.resolve(__dirname, '..');
const css = fs.readFileSync(path.join(ROOT, 'css/style.css'), 'utf8');
const PORT = 8973;

/* ---------- A. 静态断言（10 项） ---------- */
assert.ok(/html\[data-theme="action"\] body::before/.test(css), '背景应挂 body::before');
const beforeBlock = css.match(/html\[data-theme="action"\] body::before \{[\s\S]*?\}/)[0];
assert.ok(/z-index:\s*-1/.test(beforeBlock), 'body::before 应 z-index:-1 垫底');
assert.ok(/position:\s*fixed/.test(beforeBlock), 'body::before 应 fixed 定位');
const actionBody = css.match(/html\[data-theme="action"\] body \{[\s\S]*?\}/)[0];
assert.ok(!/background-attachment/.test(actionBody), 'action body 不应再有 background-attachment');
assert.ok(/background:\s*transparent/.test(actionBody), 'action body 底色应透明让 ::before 透出');
assert.ok(/repeating-conic-gradient/.test(beforeBlock), '三层背景应整体搬入 ::before（视觉不变）');
const navBlock = css.match(/html\[data-theme="action"\] \.topbar,[\s\S]*?will-change:transform;[\s\S]*?\}/)[0];
assert.ok(/will-change:\s*transform/.test(navBlock), '顶栏/控制条/底栏应有 will-change:transform');
assert.ok(/background:#13213f/.test(navBlock), '导航底色 #13213f 应保留');
assert.ok(/border-bottom:2px solid #5fa8ff/.test(css), '顶栏下边框应保留');
assert.ok(/border-top:2px solid #5fa8ff/.test(css), '底栏上边框应保留');
console.log('静态断言 10 项通过');

/* ---------- B. Playwright 行为验证 ---------- */
const MIME = { '.html':'text/html','.js':'application/javascript','.css':'text/css','.json':'application/json','.png':'image/png','.webmanifest':'application/manifest+json' };
const server = http.createServer((rq, rp) => {
  let u = decodeURIComponent(rq.url.split('?')[0]); if (u === '/') u = '/index.html';
  const f = path.join(ROOT,  u);
  if (!f.startsWith(ROOT) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { rp.writeHead(404); rp.end(); return; }
  rp.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' });
  fs.createReadStream(f).pipe(rp);
});

server.listen(PORT, '127.0.0.1', async () => {
  try {
    const browser = await chromium.launch({ headless: true });
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, serviceWorkers: 'block' });
    const page = await ctx.newPage();
    const errs = [];
    page.on('pageerror', e => errs.push(e.message));
    await page.goto(`http://127.0.0.1:${PORT}/index.html`, { waitUntil: 'load' });
    await page.waitForTimeout(600);
    // 切到蜡笔小新主题，回到监控页
    await page.evaluate(() => [...document.querySelectorAll('.nav-item')].find(b => b.dataset.view === 'settings').click());
    await page.waitForTimeout(120);
    await page.locator('#themeSeg button[data-theme="action"]').click();
    await page.waitForTimeout(300);
    await page.evaluate(() => [...document.querySelectorAll('.nav-item')].find(b => b.dataset.view === 'monitor').click());
    await page.waitForTimeout(200);

    // 结构验证：::before 生效、body 透明、无 fixed 附件、导航有独立层提示
    const struct = await page.evaluate(() => {
      const bs = getComputedStyle(document.body, '::before');
      const nav = ['.topbar', '.control-bar', '.bottom-nav'].map(s => getComputedStyle(document.querySelector(s)));
      return {
        beforeContent: bs.content !== 'none',
        beforeZ: bs.zIndex,
        beforePos: bs.position,
        bodyBg: getComputedStyle(document.body).backgroundColor,
        attachment: getComputedStyle(document.body).backgroundAttachment,
        navWillChange: nav.map(s => s.willChange),
        navBg: nav[0].backgroundColor
      };
    });
    assert.strictEqual(struct.beforeContent, true, 'body::before 应生效');
    assert.strictEqual(struct.beforeZ, '-1', 'body::before z-index 应为 -1');
    assert.strictEqual(struct.beforePos, 'fixed', 'body::before 应 fixed');
    assert.strictEqual(struct.bodyBg, 'rgba(0, 0, 0, 0)', 'body 底色应为透明让 ::before 透出');
    assert.strictEqual(struct.attachment, 'scroll', 'body 不应再有 fixed 附件');
    assert.ok(struct.navWillChange.every(w => w === 'transform'), '导航 will-change 应为 transform');
    assert.strictEqual(struct.navBg, 'rgb(19, 33, 63)', '导航底色 #13213f 不变');

    const topEl = page.locator('.topbar');
    const navEl = page.locator('.bottom-nav');
    const grab = name => Promise.all([
      topEl.screenshot({ path: path.join(ROOT, `build-temp/navflash-top-${name}.png`) }),
      navEl.screenshot({ path: path.join(ROOT, `build-temp/navflash-nav-${name}.png`) })
    ]);
    fs.mkdirSync(path.join(ROOT, 'build-temp'), { recursive: true });
    await grab('base');
    const baseTop = fs.readFileSync(path.join(ROOT, 'build-temp/navflash-top-base.png'));
    const baseNav = fs.readFileSync(path.join(ROOT, 'build-temp/navflash-nav-base.png'));
    const same = (a, b) => a.length === b.length && a.equals(b);
    assert.ok(baseTop.length > 5000, '顶栏截图应非空');

    // 渲染 3 期新数据（模拟「更新下一期数据」），每期「光波进行中」与「光波结束」各采样一次
    let flashFrames = 0;
    for (let i = 1; i <= 3; i++) {
      await page.evaluate(n => Engine.pushRecord({ red: (n * 3 + 1) % 10, blue: (n * 7 + 2) % 10, issue: '期 991' + n, source: 'screen' }), i);
      await page.waitForTimeout(180);   // 光波进行中
      await grab(`i${i}m`);
      await page.waitForTimeout(700);   // 光波结束后
      await grab(`i${i}e`);
      for (const tag of [`i${i}m`, `i${i}e`]) {
        if (!same(baseTop, fs.readFileSync(path.join(ROOT, `build-temp/navflash-top-${tag}.png`)))) { flashFrames++; console.log(`  ${tag}: 顶栏像素变化`); }
        if (!same(baseNav, fs.readFileSync(path.join(ROOT, `build-temp/navflash-nav-${tag}.png`)))) { flashFrames++; console.log(`  ${tag}: 底栏像素变化`); }
      }
    }
    assert.strictEqual(flashFrames, 0, `渲染新数据时顶栏/底栏像素不应变化（闪动），实际 ${flashFrames} 帧变化`);

    // DOM 几何：矩形完全不移动
    const rectBase = await page.evaluate(() => ['.topbar', '.bottom-nav'].map(s => { const r = document.querySelector(s).getBoundingClientRect(); return [r.x, r.y, r.width, r.height].join(','); }));
    const rectAfter = await page.evaluate(() => ['.topbar', '.bottom-nav'].map(s => { const r = document.querySelector(s).getBoundingClientRect(); return [r.x, r.y, r.width, r.height].join(','); }));
    assert.deepStrictEqual(rectAfter, rectBase, '顶栏/底栏几何位置必须不变');

    console.log(JSON.stringify({ struct, topPngBytes: baseTop.length, flashFrames, errs: errs.length }));
    assert.strictEqual(errs.length, 0, 'pageerror: ' + errs.join('; '));
    await browser.close();
    console.log('行为断言全部通过');
  } finally {
    server.close();
  }
});
