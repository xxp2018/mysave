/* v2.26「我的」页备份与恢复：备份文件列表过长自动折叠 + 行内精简回归
 *  1. 静态接线：折叠阈值 / 展开状态 / 头部与按钮 / 事件绑定；
 *  2. 端到端（7 份假备份，乱序 mtime）：
 *     - 默认只列最近 3 份（按 mtime 降序），头部显示「最近 3 / 7 份」+「展开全部 7 份」；
 *     - 行内只显示日期时间 + 体积 +「恢复」，完整文件名在 title 与 data-name；
 *     - 展开 → 7 份 +「收起」；再收起 → 3 份；
 *     - 折叠状态下恢复按钮仍传完整文件名；
 *     - 320px 窄屏不横向溢出，折叠态面板高度明显小于展开态；
 *     - 少于等于阈值时不显示折叠头。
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
  check('静态接线：折叠阈值 / 头部按钮 / 事件绑定', () => {
    const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
    const app = fs.readFileSync(path.join(ROOT, 'js/app.js'), 'utf8');
    assert.ok(html.includes('id="backupListHead"') && html.includes('id="btnToggleBackupList"'));
    assert.ok(/backupListHead[\s\S]*?backupFileList/.test(html), '头部应在备份列表之前');
    assert.ok(app.includes('BACKUP_LIST_COLLAPSE_MAX = 3') && app.includes('backupListExpanded = false'));
    assert.ok(app.includes("function setBackupListHead"));
    assert.ok(app.includes("$('btnToggleBackupList').addEventListener('click'"));
  });

  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const base = 'http://127.0.0.1:' + server.address().port + '/index.html';
  const chromePath = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
  const browser = await chromium.launch(Object.assign({ headless: true },
    fs.existsSync(chromePath) ? { executablePath: chromePath } : {}));
  const errs = [];
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, serviceWorkers: 'block' });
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
  await page.waitForTimeout(1000);

  await page.evaluate(() => {
    const now = Date.now();
    // 故意乱序，验证按 mtime 降序展示最近 3 份
    window.__backupFiles = [0, 3, 1, 6, 2, 5, 4].map(i => ({
      name: '自动备份_2026-12-' + String(26 - i).padStart(2, '0') + '.json',
      size: (20 - i) * 1024,
      mtime: now - i * 3600000
    }));
    window.__readNames = [];
    window.NativeCapture.isNative = true;
    window.NativeCapture.listPrivateFiles = () => Promise.resolve({ files: window.__backupFiles.slice() });
    window.NativeCapture.readPrivateFile = (name) => {
      window.__readNames.push(name);
      return Promise.resolve({ content: JSON.stringify({ app: '预测系统', records: [{ id: 'r1', issue: '期 1', red: 2, blue: 3, result: 'blueBig', time: now }] }) });
    };
    window.confirm = () => false;
  });
  await page.click('[data-view="settings"]');
  await page.waitForTimeout(350);

  const collapsed = await page.evaluate(() => ({
    headHidden: document.getElementById('backupListHead').hidden,
    headTitle: document.getElementById('backupListTitle').textContent,
    toggleText: document.getElementById('btnToggleBackupList').textContent,
    items: Array.from(document.querySelectorAll('#backupFileList .backup-file')).map(el => ({
      name: el.querySelector('.bf-name').textContent,
      meta: el.querySelector('.bf-meta').textContent,
      title: el.getAttribute('title'),
      dataName: el.querySelector('.bf-restore').getAttribute('data-name'),
      btnText: el.querySelector('.bf-restore').textContent.trim()
    })),
    panelH: Math.round(document.getElementById('backupPanel').getBoundingClientRect().height)
  }));
  check('默认折叠：只列最近 3 份（按 mtime 降序），显示展开按钮', () => {
    assert.strictEqual(collapsed.headHidden, false);
    assert.ok(collapsed.headTitle.includes('最近 3 / 7 份'), collapsed.headTitle);
    assert.strictEqual(collapsed.toggleText, '展开全部 7 份');
    assert.strictEqual(collapsed.items.length, 3);
    assert.ok(collapsed.items[0].dataName === '自动备份_2026-12-26.json', collapsed.items[0].dataName);
    assert.ok(collapsed.items[2].dataName === '自动备份_2026-12-24.json', collapsed.items[2].dataName);
  });
  check('行内精简：显示日期时间 + 体积 +「恢复」，完整文件名在 title / data-name', () => {
    collapsed.items.forEach(it => {
      assert.ok(/^\d{1,2}月\d{1,2}日 \d{2}:\d{2}$/.test(it.name), it.name);
      assert.ok(/^\d+KB$/.test(it.meta), it.meta);
      assert.strictEqual(it.btnText, '恢复');
      assert.ok(!it.name.includes('自动备份_') && !it.name.includes('.json'));
      assert.ok(it.title.startsWith('自动备份_') && it.title.endsWith('.json'), it.title);
      assert.strictEqual(it.dataName, it.title);
    });
  });

  // 折叠状态下点恢复，data-name 必须是完整文件名
  await page.evaluate(() => document.querySelector('#backupFileList .bf-restore').click());
  await page.waitForTimeout(200);
  const readNames = await page.evaluate(() => window.__readNames);
  check('折叠态恢复按钮仍传完整文件名', () => assert.deepStrictEqual(readNames, ['自动备份_2026-12-26.json']));

  await page.click('#btnToggleBackupList');
  await page.waitForTimeout(250);
  const expanded = await page.evaluate(() => ({
    headTitle: document.getElementById('backupListTitle').textContent,
    toggleText: document.getElementById('btnToggleBackupList').textContent,
    count: document.querySelectorAll('#backupFileList .backup-file').length,
    panelH: Math.round(document.getElementById('backupPanel').getBoundingClientRect().height)
  }));
  check('展开全部：7 份全列出，按钮变「收起」', () => {
    assert.strictEqual(expanded.count, 7);
    assert.ok(expanded.headTitle.includes('共 7 份'), expanded.headTitle);
    assert.strictEqual(expanded.toggleText, '收起');
    assert.ok(expanded.panelH > collapsed.panelH + 100, '展开后高度未增加：' + expanded.panelH + ' vs ' + collapsed.panelH);
  });

  await page.click('#btnToggleBackupList');
  await page.waitForTimeout(250);
  const recollapsed = await page.evaluate(() => ({
    count: document.querySelectorAll('#backupFileList .backup-file').length,
    toggleText: document.getElementById('btnToggleBackupList').textContent
  }));
  check('再点收起：回到 3 份与「展开全部」', () => {
    assert.strictEqual(recollapsed.count, 3);
    assert.strictEqual(recollapsed.toggleText, '展开全部 7 份');
  });

  // 320px 窄屏下不横向溢出
  await page.setViewportSize({ width: 320, height: 700 });
  await page.waitForTimeout(200);
  const narrow = await page.evaluate(() => ({
    scrollW: document.documentElement.scrollWidth,
    clientW: document.documentElement.clientWidth,
    names: Array.from(document.querySelectorAll('#backupFileList .bf-name')).map(el => Math.round(el.getBoundingClientRect().right))
  }));
  check('320px 窄屏不横向溢出', () => {
    assert.ok(narrow.scrollW <= narrow.clientW + 1, narrow.scrollW + '>' + narrow.clientW);
    assert.ok(narrow.names.every(r => r <= narrow.clientW + 1));
  });

  // 少于等于阈值时不显示折叠头
  await page.evaluate(() => {
    window.__backupFiles = window.__backupFiles.slice(0, 2);
    document.getElementById('btnRefreshBackup').click();
  });
  await page.waitForTimeout(250);
  const few = await page.evaluate(() => ({
    headHidden: document.getElementById('backupListHead').hidden,
    count: document.querySelectorAll('#backupFileList .backup-file').length
  }));
  check('2 份备份时不显示展开/收起头', () => {
    assert.strictEqual(few.headHidden, true);
    assert.strictEqual(few.count, 2);
  });

  check('全程 0 JS 报错', () => assert.strictEqual(errs.length, 0, errs.join(' | ')));

  console.log('\n' + results.filter(r => r.ok).length + '/' + results.length + ' passed');
  await browser.close();
  server.close();
  if (results.some(r => !r.ok)) process.exit(1);
})().catch(e => { console.error(e); process.exit(1); });
