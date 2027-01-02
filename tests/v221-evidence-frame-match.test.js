/* v2.21 抓帧证据错帧修复 回归（证据：期 82866「蓝 4 识别成 6」事故）：
 *  事故链路：入库帧（期 1003 蓝 6）之后画面滚到历史行（期号 998 蓝 4），
 *  旧版「一键纠正」把最新帧的实拍/依据与入库帧的识别值混在一起，
 *  证据里「识别 蓝6 / 实拍 蓝4」互相矛盾，无法定位真正的误读帧。
 *  修复：
 *  1. onData 写 pendingSave，由同帧 previewPair 绑定成「入库帧」条目（frameHistory）；
 *  2. currentFrameEvidence 选帧：入库帧绑定 → 期号一致帧 → 最新帧（并标记不一致）；
 *  3. 证据对象 / JSON / 摘要 / 证据图带 frameIssue / frameIssueMatched，不一致时警示；
 *  4. 原生字形守卫 tinyRingOn69：小环 + 环位相反 + 模板倾向非 6/9 → 否决 OCR 的 6/9。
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
  if (!f.startsWith(ROOT) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) {
    if (u === '/favicon.ico') { rp.writeHead(204); rp.end(); return; }
    rp.writeHead(404); rp.end(); return;
  }
  rp.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' });
  fs.createReadStream(f).pipe(rp);
});

// ---- 纯 Node：correction.js 的 frameIssue / 警示 ----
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

const IMG_A = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const IMG_B = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

(async () => {
  check('证据模块：frameIssue / frameIssueMatched 进证据对象、JSON 与摘要', () => {
    const CE = nodeCtx();
    let ev = null;
    CE.buildEvidence({
      appVersion: '2.21',
      recognized: { issue: '1003', blue: 6, red: 2 },
      corrected: { issue: '1003', blue: 4, red: 2 },
      images: { issue: IMG_A, blue: IMG_A, red: '' },
      captions: { issue: '期号 1003', blue: '蓝 6 · 整块与单字一致', red: '红 2' },
      note: '', frameIssue: 1003, frameIssueMatched: true
    }, e => { ev = e; });
    assert.strictEqual(ev.frameIssue, 1003);
    assert.strictEqual(ev.frameIssueMatched, true);
    const json = JSON.parse(CE.buildEvidenceJson(ev));
    assert.strictEqual(json.frameIssue, 1003);
    assert.strictEqual(json.frameIssueMatched, true);
    assert.ok(!CE.buildEvidenceSummary(ev).includes('不一致'), '一致时摘要不应警示');

    let ev2 = null;
    CE.buildEvidence({
      appVersion: '2.21',
      recognized: { issue: '1003', blue: 6, red: 2 },
      corrected: { issue: '1003', blue: 4, red: 2 },
      images: {}, captions: {},
      note: '', frameIssue: 998, frameIssueMatched: false
    }, e => { ev2 = e; });
    const sum = CE.buildEvidenceSummary(ev2);
    assert.ok(sum.includes('实拍帧期号 998') && sum.includes('1003'), '不一致时摘要应警示：' + sum);
    assert.ok(!CE.buildEvidenceSummary({ recognized: {}, corrected: {}, frameIssue: null, frameIssueMatched: false }).includes('不一致'));
  });

  check('静态接线：frameHistory / pendingSave / 选帧与警示函数 / 原生 tinyRingOn69', () => {
    const app = fs.readFileSync(path.join(ROOT, 'js/app.js'), 'utf8');
    assert.ok(app.includes('frameHistory') && app.includes('pendingSave'), '缺少帧历史缓存');
    assert.ok(app.includes('function pickEvidenceFrame') && app.includes('function frameMismatchWarning'), '缺少选帧/警示函数');
    assert.ok(app.includes('entry.saved = nativeDiag.pendingSave'), '缺少入库帧绑定');
    assert.ok(app.includes('frameIssueMatched: !!evIn.frameIssueMatched'), '证据未带期号匹配标记');
    const mgr = fs.readFileSync(path.join(ROOT, 'android/app/src/main/java/com/example/datamonitor/ScreenCaptureManager.java'), 'utf8');
    const gs = fs.readFileSync(path.join(ROOT, 'android/app/src/main/java/com/example/datamonitor/GlyphShape.java'), 'utf8');
    assert.ok(gs.includes('tinyRingOn69'), 'GlyphShape 缺少 tinyRingOn69');
    assert.ok(mgr.includes('GlyphShape.tinyRingOn69(glyph, picked)'), '识别链未接入小环否决');
    assert.ok(mgr.includes('字形小环否决6/9'), '缺少小环否决标注');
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

  // ===== 复刻期 82866 场景：入库帧(1003 蓝6) → 画面滚到历史行(998 蓝4) =====
  // 原生同帧回调顺序固定为 onData → previewPair，按真实顺序注入
  const T = Date.now();
  await page.evaluate(T => {
    window.__dmOnCaptureData(2, 6, T, '期 1003');
  }, T);
  await page.evaluate(IMG_A => {
    window.__emitCap('capturePreviewPair', {
      blue: IMG_A, red: IMG_A, issue: IMG_A,
      blueCaption: '蓝 6 · 整块与单字一致 四次结果 6/?/?/6',
      redCaption: '红 2 · 整块多路一致 三次结果 2/2/2',
      issueCaption: '期号 1003 · 多路一致 [01003]',
      issueNumber: 1003, savedIssue: null
    });
  }, IMG_A);
  await page.waitForTimeout(200);
  await page.evaluate(IMG_B => {
    window.__emitCap('capturePreviewPair', {
      blue: IMG_B, red: IMG_B, issue: IMG_B,
      blueCaption: '蓝 4 · 整块与单字一致 四次结果 4/?/?/4',
      redCaption: '红 2 · 整块多路一致 三次结果 2/2/2',
      issueCaption: '期号 998 · 多路一致 [0998]',
      issueNumber: 998, savedIssue: 1003
    });
  }, IMG_B);
  await page.waitForTimeout(300);

  await page.click('#btnCorrectFrame');
  await page.waitForSelector('#correctOverlay:not([hidden])');
  const dlg = await page.evaluate(() => ({
    imgs: Array.from(document.querySelectorAll('#correctEvidenceGrid img')).map(i => i.getAttribute('src')),
    captions: document.getElementById('correctCaptions').textContent,
    warn: document.querySelectorAll('#correctCaptions .cap-warn').length
  }));
  check('错帧修复：弹层实拍与依据用「入库帧」而非最新帧', () => {
    assert.strictEqual(dlg.imgs.length, 3);
    assert.ok(dlg.imgs.every(s => s === IMG_A), '实拍不是入库帧的图（混入了最新帧）');
    assert.ok(dlg.captions.includes('蓝 6 · 整块与单字一致'), '依据不是入库帧的：' + dlg.captions);
    assert.ok(!dlg.captions.includes('蓝 4'), '混入了历史行的识别依据');
    assert.strictEqual(dlg.warn, 0, '期号一致时不应有警示行');
  });

  await page.click('#correctBluePick button[data-digit="4"]');
  await page.fill('#correctNote', '蓝4识别成6');
  await page.click('#btnCorrectSave');
  await page.waitForSelector('#evidenceDetailOverlay:not([hidden])', { timeout: 6000 });
  await page.waitForTimeout(300);
  const saved = await page.evaluate(() => {
    const recs = window.Store.state.records;
    const ev = window.CorrectionEvidence.loadEvidence()[0];
    return {
      recBlue: recs.length ? recs[recs.length - 1].blue : null,
      evBlue: ev.recognized.blue, evFix: ev.corrected.blue,
      frameIssue: ev.frameIssue, matched: ev.frameIssueMatched,
      capBlue: ev.captions.blue, imgBlue: ev.images.blue,
      detail: document.getElementById('evidenceDetailBody').textContent,
      warnInDetail: document.querySelectorAll('#evidenceDetailBody .cap-warn').length
    };
  });
  check('保存纠正：记录改对、证据绑定入库帧且 frameIssue=1003', () => {
    assert.strictEqual(saved.recBlue, 4, '记录未改对');
    assert.strictEqual(saved.evBlue, 6);
    assert.strictEqual(saved.evFix, 4);
    assert.strictEqual(saved.frameIssue, 1003);
    assert.strictEqual(saved.matched, true);
    assert.ok(saved.capBlue.includes('蓝 6'), '证据依据不是入库帧');
    assert.ok(saved.imgBlue.indexOf('data:image/') === 0 && saved.imgBlue !== IMG_B, '证据原图异常');
    // 浏览器环境会重压缩为 JPEG，原图内容用弹层级的精确比对覆盖（见上一断言）
    assert.strictEqual(saved.warnInDetail, 0, '一致时详情不应有警示');
    assert.ok(!saved.detail.includes('期号不一致'));
  });
  await page.evaluate(() => document.getElementById('btnEvidenceDetailClose').click());
  await page.waitForTimeout(150);

  // ===== 无入库帧绑定时：期号一致帧优先，不一致则详情警示 =====
  await page.evaluate(b => window.CorrectionEvidence.addEvidence({
    id: 'evmismatch01', createdAt: Date.now(), createdText: '2027-01-02 01:00:00', appVersion: '2.21',
    recognized: { issue: '1003', blue: 6, red: 2 }, corrected: { issue: '1003', blue: 4, red: 2 },
    diffs: ['blue: 6 → 4'], note: '', recordId: '', frameTime: 0, recordTime: 0,
    captions: { issue: '期号 998 · 多路一致 [0998]', blue: '蓝 4 · 整块与单字一致', red: '红 2' },
    images: { issue: b, blue: b, red: '' },
    timeline: [], region: '', source: 'screen',
    frameIssue: 998, frameIssueMatched: false,
    fileName: '识别证据_期1003_mismatch.json'
  }), IMG_B);
  await page.evaluate(() => document.querySelector('[data-view="settings"]').click());
  await page.waitForTimeout(250);
  await page.click('#btnEvidenceList');
  await page.waitForSelector('#evidenceOverlay:not([hidden])');
  await page.click('#evidenceList .evidence-item');
  await page.waitForSelector('#evidenceDetailOverlay:not([hidden])');
  await page.waitForTimeout(200);
  const mismatch = await page.evaluate(() => ({
    text: document.getElementById('evidenceDetailBody').textContent,
    warns: Array.from(document.querySelectorAll('#evidenceDetailBody .cap-warn')).map(w => w.textContent)
  }));
  check('期号不一致的证据：详情页展示警示', () => {
    assert.ok(mismatch.warns.length >= 1, '详情页缺少警示行');
    assert.ok(mismatch.warns[0].includes('期号 998') && mismatch.warns[0].includes('1003'), '警示未指明两个期号');
    assert.ok(mismatch.text.includes('实拍帧期号 998'), '摘要缺少不一致说明');
  });
  await page.evaluate(() => document.getElementById('btnEvidenceDetailClose').click());
  await page.waitForTimeout(150);
  await page.evaluate(() => window.CorrectionEvidence.removeEvidence('evmismatch01'));

  check('全程 0 JS 报错', () => assert.strictEqual(errs.length, 0, errs.join(' | ')));

  console.log('\n' + results.filter(r => r.ok).length + '/' + results.length + ' passed');
  await browser.close();
  server.close();
  if (results.some(r => !r.ok)) process.exit(1);
})().catch(e => { console.error(e); server.close(); process.exit(1); });
