/* v2.25 证据详情页「转发证据包」改为「删除证据」回归：
 *  1. 静态接线：详情底部按钮换为删除证据，转发入口 / 函数移除，正文无重复删除按钮；
 *  2. 端到端：打开详情 → 点底部「删除证据」→ 证据与徽标归零、返回列表空态、不触发转发，0 JS 报错。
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
  check('静态接线：底部「删除证据」替换「转发证据包」，转发函数已移除', () => {
    const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
    const app = fs.readFileSync(path.join(ROOT, 'js/app.js'), 'utf8');
    assert.ok(!html.includes('id="btnEvidenceShare"'), '仍存在转发证据包按钮');
    assert.ok(!html.includes('转发证据包'), '仍存在转发证据包文案');
    assert.ok(html.includes('id="btnEvidenceDelete"') && html.includes('>删除证据<'), '缺少删除证据按钮');
    assert.ok(html.includes('btn-danger-outline" id="btnEvidenceDelete"'), '删除证据按钮未用危险样式');
    assert.ok(!app.includes('function shareEvidenceJson'), '仍存在转发证据包函数');
    assert.ok(app.includes('function deleteCurrentEvidence'), '缺少删除证据函数');
    assert.ok(app.includes("$('btnEvidenceDelete').addEventListener('click', deleteCurrentEvidence)"), '删除按钮未绑定 deleteCurrentEvidence');
    assert.ok(!app.includes('id="btnEvidenceDelete"'), '正文仍有重复的删除按钮');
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
    window.__shares = [];
    window.NativeCapture.shareFile = function (content, fileName, mimeType, opts) {
      window.__shares.push({ content, fileName, mimeType, opts });
      return Promise.resolve({ ok: true, name: fileName });
    };
    window.CorrectionEvidence.addEvidence({
      id: 'evdel01', createdAt: Date.now(), createdText: '2027-01-02 10:00:00', appVersion: '2.25',
      recognized: { issue: '82866', blue: 6, red: 8 },
      corrected: { issue: '82866', blue: 4, red: 8 },
      diffs: ['blue: 6 → 4'], note: '', recordId: '', frameTime: 0, recordTime: 0,
      captions: { issue: '期号 82866', blue: '蓝 4', red: '红 8' },
      images: { issue: '', blue: '', red: '' },
      timeline: [], region: '', source: 'screen',
      frameIssue: 82866, frameIssueMatched: true,
      fileName: '识别证据_期82866.json'
    });
  });

  await page.click('[data-view="settings"]');
  await page.waitForTimeout(200);
  const badgeBefore = (await page.textContent('#evidenceBadge')).trim();
  check('设置页证据徽标为 1 条', () => assert.strictEqual(badgeBefore, '1 条'));
  await page.click('#btnEvidenceList');
  await page.waitForSelector('#evidenceOverlay:not([hidden])');
  await page.click('#evidenceList .evidence-item');
  await page.waitForSelector('#evidenceDetailOverlay:not([hidden])');

  const actions = await page.evaluate(() => ({
    btns: Array.from(document.querySelectorAll('#evidenceDetailOverlay .select-sheet-actions .btn')).map(b => ({ id: b.id, text: b.textContent.trim() })),
    bodyHasDel: !!document.querySelector('#evidenceDetailBody #btnEvidenceDelete'),
    countBefore: window.CorrectionEvidence.loadEvidence().length
  }));
  check('详情底部按钮为「导出证据图 / 下载证据包 / 删除证据」，正文无重复删除按钮', () => {
    assert.deepStrictEqual(actions.btns.map(b => b.text), ['导出证据图', '下载证据包', '删除证据']);
    assert.strictEqual(actions.btns[2].id, 'btnEvidenceDelete');
    assert.strictEqual(actions.bodyHasDel, false);
    assert.strictEqual(actions.countBefore, 1);
  });

  await page.click('#btnEvidenceDelete');
  await page.waitForTimeout(250);
  const after = await page.evaluate(() => ({
    count: window.CorrectionEvidence.loadEvidence().length,
    badge: document.getElementById('evidenceBadge').textContent.trim(),
    detailHidden: document.getElementById('evidenceDetailOverlay').hidden,
    listHidden: document.getElementById('evidenceOverlay').hidden,
    listText: document.getElementById('evidenceList').textContent,
    shares: window.__shares.length
  }));
  check('点「删除证据」后证据与徽标归零、回到列表空态、不触发转发', () => {
    assert.strictEqual(after.count, 0);
    assert.strictEqual(after.badge, '0 条');
    assert.strictEqual(after.detailHidden, true);
    assert.strictEqual(after.listHidden, false);
    assert.ok(after.listText.includes('还没有留存的纠错证据'));
    assert.strictEqual(after.shares, 0);
  });
  check('全程 0 JS 报错', () => assert.strictEqual(errs.length, 0, errs.join(' | ')));

  console.log('\n' + results.filter(r => r.ok).length + '/' + results.length + ' passed');
  await browser.close();
  server.close();
  if (results.some(r => !r.ok)) process.exit(1);
})().catch(e => { console.error(e); process.exit(1); });
