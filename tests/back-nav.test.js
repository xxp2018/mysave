/* 验证返回栈：更新弹窗 / 选区 / 帮助 / 文件选择 / 关于子页 都只退一层，不退 App
 *
 * 关键前提：原生 onBackPressed 用 WebView.canGoBack() 判断，有占位记录就 goBack()。
 * 所以「关掉一层之后 canGoBack() 仍应为 true（只要还有层）」是这套机制的核心不变量，
 * 本脚本用 page.evaluate(() => history.length) 的变化 + popstate 真触发来校验。
 */
const { chromium } = require('playwright');
const fs = require('fs');
const http = require('http');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const PORT = 8917;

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
  results.push({ name, ok, detail });
  console.log((ok ? '  PASS  ' : '  FAIL  ') + name + (detail ? '  — ' + detail : ''));
}

(async () => {
  const server = await serve();
  const b = await chromium.launch({ headless: true });
  const ctx = await b.newContext({
    viewport: { width: 390, height: 844 }, deviceScaleFactor: 2,
    // 必须屏蔽 Service Worker：否则 latest.json 走 SW 缓存，route 打桩不生效
    serviceWorkers: 'block'
  });
  const p = await ctx.newPage();
  const errs = [];
  p.on('pageerror', e => errs.push('pageerror: ' + e.message));
  p.on('console', m => { if (m.type() === 'error') errs.push('console: ' + m.text()); });

  await p.goto(`http://127.0.0.1:${PORT}/index.html`, { waitUntil: 'load' });
  await p.waitForTimeout(900);   // 等首屏拆拍跑完

  // ---- 0. 基线：无层时不压 history ----
  const base = await p.evaluate(() => ({
    len: history.length,
    count: window.__dmBackCount(),
    canBack: window.__dmBackCount() > 0
  }));
  check('初始无返回层', base.count === 0, `count=${base.count}`);
  const baseLen = base.len;

  // ---- 1. 更新弹窗：走真实「检查更新」流程，返回键只关弹窗、不退 App ----
  await p.route('**/mysoft/latest.json*', route => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({
      version: '9.99', versionCode: 999, date: '2026-12-21',
      url: 'https://softprogram.tos-cn-beijing.volces.com/mysoft/x.zip',
      notes: '测试用清单'
    })
  }));

  const updOpen = await p.evaluate(() => {
    if (!window.__dmBackCount) return { err: '无 __dmBackCount' };
    return { count: window.__dmBackCount() };
  });
  check('__dmBackCount 暴露给原生', !updOpen.err, JSON.stringify(updOpen));

  // 进「关于」→ 点「检查更新」
  await p.evaluate(() => document.getElementById('btnAbout').click());
  await p.waitForTimeout(120);
  const beforeCheck = await p.evaluate(() => window.__dmBackCount());
  await p.evaluate(() => document.getElementById('btnCheckUpdate').click());
  await p.waitForTimeout(700);

  const upd = await p.evaluate(() => ({
    visible: !document.getElementById('updateOverlay').hidden,
    title: document.getElementById('updateTitle').textContent,
    count: window.__dmBackCount()
  }));
  check('检查更新弹出新版本弹窗', upd.visible && upd.title.indexOf('9.99') >= 0,
    `title=${upd.title}`);
  check('弹窗进返回栈', upd.count === beforeCheck + 1, `count=${upd.count} before=${beforeCheck}`);

  // 返回键：只关弹窗
  await p.goBack();
  await p.waitForTimeout(250);
  const afterUpdBack = await p.evaluate(() => ({
    visible: !document.getElementById('updateOverlay').hidden,
    view: document.querySelector('.view.active').id,
    count: window.__dmBackCount(),
    url: location.pathname
  }));
  check('返回键关掉更新弹窗', !afterUpdBack.visible, `visible=${afterUpdBack.visible}`);
  check('关弹窗后仍在关于页（未退出 App）',
    afterUpdBack.view === 'view-about' && afterUpdBack.url.indexOf('index.html') >= 0,
    `view=${afterUpdBack.view}`);
  check('关弹窗后还剩关于页一层', afterUpdBack.count === 1, `count=${afterUpdBack.count}`);

  // 再返回一次 → 回「我的」
  await p.goBack();
  await p.waitForTimeout(200);
  const afterAboutBack = await p.evaluate(() => ({
    view: document.querySelector('.view.active').id,
    count: window.__dmBackCount()
  }));
  check('再返回回到我的、层清空',
    afterAboutBack.view === 'view-settings' && afterAboutBack.count === 0,
    `view=${afterAboutBack.view} count=${afterAboutBack.count}`);

  // ---- 2. 关于页子页：关于 → 功能介绍，逐层退 ----
  await p.evaluate(() => {
    [...document.querySelectorAll('.nav-item')].find(b => b.dataset.view === 'settings').click();
  });
  await p.waitForTimeout(120);
  await p.evaluate(() => document.getElementById('btnAbout').click());
  await p.waitForTimeout(120);
  const atAbout = await p.evaluate(() => ({
    view: document.querySelector('.view.active').id,
    count: window.__dmBackCount(),
    len: history.length
  }));
  check('重新进入关于页入栈', atAbout.view === 'view-about' && atAbout.count === 1,
    `view=${atAbout.view} count=${atAbout.count}`);
  check('入栈后压了 history 占位', atAbout.len === baseLen + 1, `len=${atAbout.len} base=${baseLen}`);

  await p.evaluate(() => document.getElementById('btnFeatures').click());
  await p.waitForTimeout(120);
  const atFeat = await p.evaluate(() => ({
    view: document.querySelector('.view.active').id,
    count: window.__dmBackCount(),
    len: history.length
  }));
  check('功能介绍再入一层', atFeat.view === 'view-about-features' && atFeat.count === 2,
    `view=${atFeat.view} count=${atFeat.count}`);
  check('多层只占一条 history（不累加）', atFeat.len === baseLen + 1, `len=${atFeat.len}`);

  // 模拟原生返回键：canGoBack → goBack
  await p.goBack();
  await p.waitForTimeout(200);
  const back1 = await p.evaluate(() => ({
    view: document.querySelector('.view.active').id,
    count: window.__dmBackCount(),
    len: history.length,
    url: location.pathname
  }));
  check('返回 1 次：功能介绍 → 关于', back1.view === 'view-about', `view=${back1.view}`);
  check('返回后仍在 app 内（未离开页面）', back1.url.indexOf('index.html') >= 0, back1.url);
  check('返回后仍有层（可继续退）', back1.count === 1, `count=${back1.count}`);

  await p.goBack();
  await p.waitForTimeout(200);
  const back2 = await p.evaluate(() => ({
    view: document.querySelector('.view.active').id,
    count: window.__dmBackCount()
  }));
  check('返回 2 次：关于 → 我的', back2.view === 'view-settings', `view=${back2.view}`);
  check('层已清空', back2.count === 0, `count=${back2.count}`);

  // ---- 3. 其余弹层：帮助 / 选区 / 文件选择，逐一验证「返回只关一层」 ----
  await p.evaluate(() => {
    [...document.querySelectorAll('.nav-item')].find(b => b.dataset.view === 'settings').click();
  });
  await p.waitForTimeout(150);

  // 帮助弹窗
  const helpOpen = await p.evaluate(() => {
    document.getElementById('btnHelp').click();
    return {
      visible: !document.getElementById('helpOverlay').hidden,
      count: window.__dmBackCount()
    };
  });
  check('帮助弹窗打开并入栈', helpOpen.visible && helpOpen.count === 1,
    `visible=${helpOpen.visible} count=${helpOpen.count}`);
  await p.goBack();
  await p.waitForTimeout(200);
  const helpClosed = await p.evaluate(() => ({
    visible: !document.getElementById('helpOverlay').hidden,
    count: window.__dmBackCount()
  }));
  check('返回只关帮助弹窗', !helpClosed.visible && helpClosed.count === 0,
    `visible=${helpClosed.visible} count=${helpClosed.count}`);

  // 选区弹层（浏览器降级路径，原生模式走系统级界面）
  await p.evaluate(() => document.getElementById('btnSelect').click());
  await p.waitForTimeout(500);   // 选区按钮走 stopCaptureBeforeSelect().then()，异步打开
  const selOpen = await p.evaluate(() => ({
    visible: !document.getElementById('selectOverlay').hidden,
    count: window.__dmBackCount()
  }));
  check('选区弹层打开并入栈', selOpen.visible && selOpen.count === 1,
    `visible=${selOpen.visible} count=${selOpen.count}`);
  await p.goBack();
  await p.waitForTimeout(200);
  const selClosed = await p.evaluate(() => ({
    visible: !document.getElementById('selectOverlay').hidden,
    count: window.__dmBackCount()
  }));
  check('返回只关选区弹层', !selClosed.visible && selClosed.count === 0,
    `visible=${selClosed.visible} count=${selClosed.count}`);

  // ---- 4. 更新弹窗的两条关闭路径（× 按钮 / 点遮罩）都要一并出栈 ----
  async function reopenUpdate() {
    await p.evaluate(() => document.getElementById('btnCheckUpdate').click());
    await p.waitForTimeout(600);
    return p.evaluate(() => ({
      visible: !document.getElementById('updateOverlay').hidden,
      count: window.__dmBackCount()
    }));
  }

  await p.evaluate(() => document.getElementById('btnAbout').click());
  await p.waitForTimeout(150);

  const r1 = await reopenUpdate();
  check('再开更新弹窗', r1.visible && r1.count === 2, `visible=${r1.visible} count=${r1.count}`);
  // 点「×」关闭
  const c1 = await p.evaluate(() => {
    document.getElementById('btnUpdateClose').click();
    return {
      visible: !document.getElementById('updateOverlay').hidden,
      count: window.__dmBackCount()
    };
  });
  check('点 × 关闭并出栈', !c1.visible && c1.count === 1,
    `visible=${c1.visible} count=${c1.count}`);

  const r2 = await reopenUpdate();
  check('第三次打开更新弹窗', r2.visible && r2.count === 2, `count=${r2.count}`);
  // 点遮罩关闭
  const c2 = await p.evaluate(() => {
    const ov = document.getElementById('updateOverlay');
    ov.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    return {
      visible: !ov.hidden,
      count: window.__dmBackCount()
    };
  });
  check('点遮罩关闭并出栈', !c2.visible && c2.count === 1,
    `visible=${c2.visible} count=${c2.count}`);

  // 收尾：退回根，确认彻底清干净（history.back 是异步的，需等一拍）
  await p.evaluate(() => {
    [...document.querySelectorAll('.nav-item')].find(b => b.dataset.view === 'settings').click();
  });
  await p.waitForTimeout(300);
  const root = await p.evaluate(() => ({
    count: window.__dmBackCount(),
    state: JSON.stringify(history.state)
  }));
  check('回到底部导航根视图后栈清空', root.count === 0 && root.state.indexOf('dmBack') < 0,
    `count=${root.count} state=${root.state}`);

  // ---- 5. 原生返回键入口语义：true=已消费 / false=到底 ----
  const nativeSem = await p.evaluate(() => {
    // 空栈：应返回 false（原生据此退出 App）
    const atRoot = window.__dmBackHandle();

    // 打开帮助弹窗后再问：应返回 true 且弹窗被关掉
    document.getElementById('btnHelp').click();
    const before = !document.getElementById('helpOverlay').hidden;
    const withLayer = window.__dmBackHandle();
    const after = !document.getElementById('helpOverlay').hidden;
    return { atRoot, before, withLayer, after };
  });
  check('空栈时 __dmBackHandle 返回 false（可退出）', nativeSem.atRoot === false,
    `atRoot=${nativeSem.atRoot}`);
  check('有层时返回 true 并关掉该层',
    nativeSem.before === true && nativeSem.withLayer === true && nativeSem.after === false,
    `before=${nativeSem.before} ret=${nativeSem.withLayer} after=${nativeSem.after}`);

  // ---- 6. 窄屏不崩、无报错 ----
  check('全过程无 JS 报错', errs.length === 0, errs.slice(0, 3).join(' | '));

  await b.close();
  server.close();

  const fail = results.filter(r => !r.ok);
  console.log('\n===== ' + (fail.length ? `FAIL ${fail.length}/${results.length}` : `全部通过 ${results.length}/${results.length}`) + ' =====');
  process.exit(fail.length ? 1 : 0);
})().catch(e => { console.error('脚本异常：', e); process.exit(2); });
