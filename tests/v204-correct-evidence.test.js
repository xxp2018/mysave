/* v2.04 抓帧一键纠正 + 识别错误证据留存 回归：
 *  1. 纯 Node 校验 CorrectionEvidence 的证据构造、JSON 包、摘要、增删与上限；
 *  2. 静态接线：按钮 / 弹层 / 设置页入口 / 构建与 SW 同步；
 *  3. 假原生桥端到端：识别帧 → 三格实拍 + 识别依据 → 一键纠正 → 记录改对 + 证据落盘；
 *  4. 证据包转发 / 下载（application/json，含三格原图 base64 与识别依据）、证据图 PNG 导出；
 *  5. 设置页证据列表 / 详情 / 删除；
 *  6. 320px 视口不横向溢出，全程 0 JS 报错。
 */
const { chromium } = require('playwright');
const fs = require('fs');
const http = require('http');
const path = require('path');
const assert = require('assert');
const vm = require('vm');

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
  const f = path.join(ROOT, u);
  if (!f.startsWith(ROOT) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { rp.writeHead(404); rp.end(); return; }
  rp.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' });
  fs.createReadStream(f).pipe(rp);
});

// ---- 纯 Node：correction.js 逻辑 ----
function nodeCtx() {
  const store = {};
  const sandbox = {
    window: {}, console, Date, Math, JSON, String, Number, Array, Object,
    localStorage: {
      getItem: k => (k in store ? store[k] : null),
      setItem: (k, v) => { store[k] = String(v); },
      removeItem: k => { delete store[k]; }
    }
  };
  sandbox.window.localStorage = sandbox.localStorage;
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'js/correction.js'), 'utf8'), sandbox);
  return sandbox.window.CorrectionEvidence;
}

const IMG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

(async () => {
  check('证据模块：构造 / JSON 包 / 摘要 / 增删 / 上限 20 条', () => {
    const CE = nodeCtx();
    assert.strictEqual(CE.loadEvidence().length, 0);
    let built = null;
    CE.buildEvidence({
      appVersion: '2.04',
      recognized: { issue: '1003', blue: 6, red: 2 },
      corrected: { issue: '1003', blue: 9, red: 2 },
      images: { issue: IMG, blue: IMG, red: '' },
      captions: { issue: '期号 1003', blue: '蓝 6 · 字形 6/9 裁决(模板一致)', red: '红 2 · 单字直读' },
      note: '9 被识别成 6',
      timeline: [{ type: 'ok', text: '期号 1003 已写入' }],
      region: '100,100,200,80;300,100,200,80',
      source: 'screen'
    }, ev => { built = ev; });
    assert.ok(built && built.id, '证据 id 缺失');
    assert.strictEqual(built.diffs.join(';'), 'blue: 6 → 9');
    assert.strictEqual(built.images.blue, IMG, '无 canvas 环境原图应原样保留');
    assert.strictEqual(built.images.red, '');
    const json = JSON.parse(CE.buildEvidenceJson(built));
    assert.strictEqual(json.format, 'predict-ocr-correction-evidence');
    assert.strictEqual(json.recognized.blue, 6);
    assert.strictEqual(json.corrected.blue, 9);
    assert.ok(json.captions.blue.includes('字形 6/9 裁决'));
    assert.strictEqual(json.images.blue, IMG);
    const summary = CE.buildEvidenceSummary(built);
    assert.ok(summary.includes('蓝 6') && summary.includes('蓝 9') && summary.includes('9 被识别成 6'));
    assert.ok(CE.addEvidence(built).ok);
    assert.strictEqual(CE.loadEvidence().length, 1);
    assert.strictEqual(CE.getEvidence(built.id).id, built.id);
    for (let i = 0; i < 25; i++) {
      CE.addEvidence({ id: 'x' + i, createdAt: i, diffs: [], images: {}, captions: {} });
    }
    assert.strictEqual(CE.loadEvidence().length, CE.MAX_EVIDENCE, '超过上限未滚动清理');
    assert.ok(CE.removeEvidence('x24').ok);
    assert.strictEqual(CE.getEvidence('x24'), null);
    assert.ok(CE.clearEvidence().ok);
    assert.strictEqual(CE.loadEvidence().length, 0);
  });

  check('页面接线：一键纠正入口 / 三个弹层 / 设置页入口 / 构建与离线缓存同步', () => {
    const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
    const app = fs.readFileSync(path.join(ROOT, 'js/app.js'), 'utf8');
    const sync = fs.readFileSync(path.join(ROOT, 'build-sync.js'), 'utf8');
    const sw = fs.readFileSync(path.join(ROOT, 'sw.js'), 'utf8');
    assert.ok(html.includes('id="btnCorrectFrame"') && html.includes('本期不准？一键纠正'));
    ['correctOverlay', 'evidenceOverlay', 'evidenceDetailOverlay', 'evidencePanel', 'btnEvidenceList'].forEach(id => {
      assert.ok(html.includes('id="' + id + '"'), '缺少 ' + id);
    });
    assert.ok(html.includes('js/correction.js') && sync.includes('js/correction.js') && sw.includes('./js/correction.js'));
    assert.ok(app.includes('function openCorrectDialog') && app.includes('function saveCorrection'));
    assert.ok(app.includes('function downloadEvidenceJson') && app.includes('function deleteCurrentEvidence'));
    assert.ok(!html.includes('id="btnEvidenceShare"') && !app.includes('function shareEvidenceJson'));
    assert.ok(html.includes('id="btnEvidenceDelete"') && html.includes('>删除证据<'));
    assert.ok(app.includes('function downloadEvidenceImage'));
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
    window.__emitCap = (event, data) => (window.__capEvents[event] || []).forEach(cb => { try { cb(data); } catch (e) {} });
  });
  await page.goto(base, { waitUntil: 'load' });
  await page.waitForTimeout(1200);

  const btn0 = await page.evaluate(() => document.getElementById('btnCorrectFrame').disabled);
  check('未采集时「本期不准？一键纠正」按钮禁用', () => assert.strictEqual(btn0, true));

  // 模拟一帧识别：期 1003 蓝 6（真值 9）/ 红 2，回传三格实拍与识别依据
  const T = Date.now();
  await page.evaluate(({ T, IMG }) => {
    window.__capEvents.captureEvent && window.__capEvents.captureEvent.forEach(cb => cb({ type: 'ok', text: '期 1003 已写入', detail: '蓝 6 / 红 2' }));
    window.__emitCap('capturePreviewPair', {
      blue: IMG, red: IMG,
      blueCaption: '蓝 6 · 字形 6/9 裁决(环位/笔画/模板一致) 三次结果 6/6/6',
      redCaption: '红 2 · 单字直读 三次结果 2/2/2',
      issue: IMG, issueCaption: '期号 1003 · 单字直读',
      issueNumber: 1003, savedIssue: 1003
    });
    window.__dmOnCaptureData(2, 6, T, '期 1003');
  }, { T, IMG });
  await page.waitForTimeout(300);

  const btn1 = await page.evaluate(() => document.getElementById('btnCorrectFrame').disabled);
  check('识别帧到达后纠正按钮启用', () => assert.strictEqual(btn1, false));

  await page.click('#btnCorrectFrame');
  await page.waitForSelector('#correctOverlay:not([hidden])');
  const dlg = await page.evaluate(() => ({
    imgs: Array.from(document.querySelectorAll('#correctEvidenceGrid img')).map(i => i.getAttribute('src')),
    captions: document.getElementById('correctCaptions').textContent,
    recognized: document.getElementById('correctRecognized').textContent
  }));
  check('纠错弹层展示三格实拍与原生识别依据', () => {
    assert.strictEqual(dlg.imgs.length, 3);
    assert.ok(dlg.imgs.every(s => s && s.indexOf('data:image/') === 0));
    assert.ok(dlg.captions.includes('字形 6/9 裁决'), '缺少识别依据：' + dlg.captions);
    assert.ok(dlg.recognized.includes('蓝 6') && dlg.recognized.includes('红 2'));
  });

  // 把蓝 6 纠正成 9
  await page.click('#correctBluePick button[data-digit="9"]');
  await page.fill('#correctNote', '9 被识别成 6');
  await page.click('#btnCorrectSave');
  await page.waitForSelector('#evidenceDetailOverlay:not([hidden])', { timeout: 6000 });
  await page.waitForTimeout(300);

  const after = await page.evaluate(() => {
    const recs = window.Store.state.records;
    const list = window.CorrectionEvidence.loadEvidence();
    return {
      recs: recs.map(r => ({ issue: r.issue, blue: r.blue, red: r.red, result: r.result })),
      evCount: list.length,
      ev: list[0],
      detail: document.getElementById('evidenceDetailBody').textContent,
      imgs: document.querySelectorAll('#evidenceDetailBody img').length,
      correctHidden: document.getElementById('correctOverlay').hidden
    };
  });
  check('保存纠正：本期记录数字改对并自动生成证据', () => {
    assert.strictEqual(after.recs.length, 1);
    assert.strictEqual(after.recs[0].blue, 9);
    assert.strictEqual(after.recs[0].red, 2);
    assert.strictEqual(after.evCount, 1);
    assert.strictEqual(after.ev.recognized.blue, 6);
    assert.strictEqual(after.ev.corrected.blue, 9);
    assert.ok(after.ev.diffs.join(';').includes('blue: 6 → 9'));
    assert.strictEqual(after.ev.note, '9 被识别成 6');
    assert.ok(after.ev.images.blue && after.ev.images.issue && after.ev.images.red, '三格原图不完整');
    assert.ok(after.ev.captions.blue.includes('字形 6/9 裁决'));
    assert.strictEqual(after.imgs, 3);
    assert.ok(after.detail.includes('blue: 6 → 9'));
    assert.strictEqual(after.correctHidden, true);
  });

  // 捕获下载 / 证据图 / 转发
  await page.evaluate(() => {
    window.__evCalls = { export: [], share: [] };
    window.__origExportFile = window.NativeCapture.exportFile;
    window.__origShareFile = window.NativeCapture.shareFile;
    window.NativeCapture.exportFile = function (content, fileName, mimeType, opts) {
      window.__evCalls.export.push({ content, fileName, mimeType, opts });
      return Promise.resolve({ ok: true, name: fileName });
    };
    window.NativeCapture.shareFile = function (content, fileName, mimeType, opts) {
      window.__evCalls.share.push({ content, fileName, mimeType, opts });
      return Promise.resolve({ ok: true, name: fileName });
    };
  });
  const detailActions = await page.evaluate(() =>
    Array.from(document.querySelectorAll('#evidenceDetailOverlay .select-sheet-actions .btn')).map(b => ({
      id: b.id, text: b.textContent.trim(), cls: b.className
    })));
  await page.click('#btnEvidenceDownload');
  await page.waitForTimeout(200);
  await page.click('#btnEvidenceImg');
  await page.waitForTimeout(600);
  const calls = await page.evaluate(() => {
    const c = window.__evCalls;
    return {
      shareCount: c.share.length,
      exports: c.export.map(e => ({ name: e.fileName, mime: e.mimeType, content: e.content, sig: e.content.slice(0, 12), b64: !!(e.opts && e.opts.base64), len: e.content.length }))
    };
  });
  check('证据详情底部为「删除证据」而非「转发证据包」', () => {
    assert.deepStrictEqual(detailActions.map(a => a.text), ['导出证据图', '下载证据包', '删除证据']);
    assert.strictEqual(detailActions[2].id, 'btnEvidenceDelete');
    assert.ok(detailActions[2].cls.includes('btn-danger-outline'));
    assert.strictEqual(calls.shareCount, 0, '详情页仍有转发调用');
  });
  check('下载证据包：application/json 且含原图、识别依据与识别→纠正', () => {
    const json = JSON.parse(calls.exports[0].content);
    assert.strictEqual(json.format, 'predict-ocr-correction-evidence');
    assert.strictEqual(json.recognized.blue, 6);
    assert.strictEqual(json.corrected.blue, 9);
    assert.ok(json.images.blue.indexOf('data:image/') === 0);
    assert.ok(json.captions.blue.includes('字形 6/9 裁决'));
  });
  check('下载证据包与证据图：JSON 与 PNG 输出正确', () => {
    assert.strictEqual(calls.exports.length, 2);
    const json = calls.exports[0], png = calls.exports[1];
    assert.strictEqual(json.mime, 'application/json');
    assert.ok(json.name.endsWith('.json') && !json.b64);
    const parsed = JSON.parse(json.content);
    assert.strictEqual(parsed.corrected.blue, 9);
    assert.strictEqual(png.mime, 'image/png');
    assert.ok(png.name.endsWith('.png') && png.b64);
    assert.strictEqual(png.sig.indexOf('iVBORw0KGgo'), 0, '证据图不是 PNG');
  });

  // 320px 视口检查详情弹层不溢出
  await page.setViewportSize({ width: 320, height: 700 });
  await page.waitForTimeout(200);
  const narrow = await page.evaluate(() => ({
    scrollW: document.documentElement.scrollWidth,
    clientW: document.documentElement.clientWidth,
    sheetRight: Math.round(document.querySelector('#evidenceDetailOverlay .select-sheet').getBoundingClientRect().right),
    actions: Array.from(document.querySelectorAll('#evidenceDetailOverlay .select-sheet-actions .btn')).map(b => Math.round(b.getBoundingClientRect().right))
  }));
  check('320px 视口下证据详情弹层不横向溢出', () => {
    assert.ok(narrow.scrollW <= narrow.clientW + 1, '页面横向溢出：' + narrow.scrollW + '>' + narrow.clientW);
    assert.ok(narrow.sheetRight <= narrow.clientW + 1);
    assert.ok(narrow.actions.every(r => r <= narrow.clientW + 1));
  });

  // 设置页入口与删除
  await page.evaluate(() => document.getElementById('btnEvidenceDetailClose').click());
  await page.waitForTimeout(150);
  await page.click('[data-view="settings"]');
  await page.waitForTimeout(300);
  const badge = await page.textContent('#evidenceBadge');
  check('设置页「识别纠错证据」徽标显示已留存条数', () => assert.strictEqual(badge.trim(), '1 条'));
  await page.click('#btnEvidenceList');
  await page.waitForSelector('#evidenceOverlay:not([hidden])');
  await page.click('#evidenceList .evidence-item');
  await page.waitForSelector('#evidenceDetailOverlay:not([hidden])');
  await page.click('#btnEvidenceDelete');
  await page.waitForTimeout(200);
  const deleted = await page.evaluate(() => ({
    count: window.CorrectionEvidence.loadEvidence().length,
    badge: document.getElementById('evidenceBadge').textContent,
    list: document.getElementById('evidenceList').textContent
  }));
  check('证据列表可打开详情并删除，徽标同步归零', () => {
    assert.strictEqual(deleted.count, 0);
    assert.strictEqual(deleted.badge.trim(), '0 条');
    assert.ok(deleted.list.includes('还没有留存的纠错证据'));
  });

  check('全程 0 JS 报错', () => assert.strictEqual(errs.length, 0, errs.join(' | ')));

  console.log('\n' + results.filter(r => r.ok).length + '/' + results.length + ' passed');
  await browser.close();
  server.close();
  if (results.some(r => !r.ok)) process.exit(1);
})().catch(e => { console.error(e); server.close(); process.exit(1); });
