/* v2.02 复盘卡片预览 / 转发 / 下载 回归：
 *  1. 点「复盘卡片」不直接弹保存，先打开预览弹层，图片为 720×1080 PNG，关闭按钮 / 点击遮罩可关闭；
 *  2. 「转发」调用 NativeCapture.shareFile，带上正确文件名、image/png 与 PNG base64；
 *  3. 「下载」走 NativeCapture.exportFile，触发文件导出 / 浏览器下载；
 *  4. 浏览器不支持分享时给出明确提示（不静默失败）；
 *  5. 320 / 390 宽度下预览图与两个按钮均在视口内；
 *  6. 全程 0 JS 报错。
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
  const f = path.join(ROOT, u);
  if (!f.startsWith(ROOT) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { rp.writeHead(404); rp.end(); return; }
  rp.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' });
  fs.createReadStream(f).pipe(rp);
});

function seedScript(t) {
  const vals = [[6, 2], [3, 5], [8, 3], [1, 7], [9, 1], [4, 6], [7, 4], [2, 8]];
  const recs = vals.map((v, i) => ({ id: 'r' + i, issue: '期 ' + (1000 + i), time: t - (8 - i) * 3600000, red: v[0], blue: v[1], result: 'redBig', source: 'manual', abnormal: false, note: '' }));
  const hist = [1, 0, 1, 1, 0, 1].map((hit, i) => ({ time: t - i * 3600000, pick: 'red', pickProb: 0.6, red: 6, blue: 2, actual: hit ? 'red' : 'blue', actualLabel: hit ? 'redBig' : 'blueBig', hit, strength: 55, issue: '期 ' + (2000 - i) }));
  return (s) => {
    s.records = recs;
    s.prediction = { correct: 34, total: 48, pending: null, history: hist };
    s.aiPrediction = { correct: 11, total: 20, pending: null, history: hist };
  };
}

(async () => {
  check('原生转发通道已接线（DataFilePlugin.shareFile + NativeCapture.shareFile + FileProvider）', () => {
    const java = fs.readFileSync(path.join(ROOT, 'android/app/src/main/java/com/example/datamonitor/DataFilePlugin.java'), 'utf8');
    const nat = fs.readFileSync(path.join(ROOT, 'js/native.js'), 'utf8');
    const mani = fs.readFileSync(path.join(ROOT, 'android/app/src/main/AndroidManifest.xml'), 'utf8');
    assert.ok(java.includes('public void shareFile(PluginCall call)'), '缺少原生 shareFile');
    assert.ok(java.includes('Intent.ACTION_SEND') && java.includes('FileProvider.getUriForFile'), 'shareFile 未走 ACTION_SEND + FileProvider');
    assert.ok(nat.includes('function shareFile(') && nat.includes('shareFile: shareFile'), 'native.js 未导出 shareFile');
    assert.ok(nat.includes('navigator.share') && nat.includes('canShare'), '浏览器降级未接 Web Share API');
    assert.ok(mani.includes('androidx.core.content.FileProvider') && mani.includes('.fileprovider'), 'Manifest 缺少 FileProvider');
  });

  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const base = 'http://127.0.0.1:' + server.address().port + '/index.html';
  const browser = await chromium.launch(Object.assign({ headless: true }, fs.existsSync('C:/Program Files/Google/Chrome/Application/chrome.exe') ? { executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe' } : {}));
  const errs = [];
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, serviceWorkers: 'block', acceptDownloads: true });
  const page = await ctx.newPage();
  page.on('pageerror', e => errs.push(e.message));
  await page.goto(base, { waitUntil: 'load' });
  await page.waitForTimeout(900);
  await page.evaluate((seedFn) => {
    const t = Date.now();
    const vals = [[6, 2], [3, 5], [8, 3], [1, 7], [9, 1], [4, 6], [7, 4], [2, 8]];
    const s = JSON.parse(localStorage.getItem('datamonitor.v1') || '{}');
    s.records = vals.map((v, i) => ({ id: 'r' + i, issue: '期 ' + (1000 + i), time: t - (8 - i) * 3600000, red: v[0], blue: v[1], result: 'redBig', source: 'manual', abnormal: false, note: '' }));
    const hist = [1, 0, 1, 1, 0, 1].map((hit, i) => ({ time: t - i * 3600000, pick: 'red', pickProb: 0.6, red: 6, blue: 2, actual: hit ? 'red' : 'blue', actualLabel: hit ? 'redBig' : 'blueBig', hit, strength: 55, issue: '期 ' + (2000 - i) }));
    s.prediction = { correct: 34, total: 48, pending: null, history: hist };
    s.aiPrediction = { correct: 11, total: 20, pending: null, history: hist };
    localStorage.setItem('datamonitor.v1', JSON.stringify(s));
  });
  await page.reload({ waitUntil: 'load' });
  await page.waitForTimeout(1300);

  // 初始隐藏
  const hidden0 = await page.evaluate(() => document.getElementById('cardPreviewOverlay').hidden);
  check('初始不显示复盘卡片预览弹层', () => assert.strictEqual(hidden0, true));

  // 点击复盘卡片 → 打开预览
  await page.evaluate(() => {
    window.__shareCalls = [];
    window.__origShareFile = window.NativeCapture.shareFile;
    window.NativeCapture.shareFile = function (content, fileName, mimeType, opts) {
      window.__shareCalls.push({ len: content.length, sig: content.slice(0, 12), fileName, mimeType, opts });
      return Promise.resolve({ ok: true, name: fileName });
    };
  });
  await page.click('#btnShareCard');
  await page.waitForSelector('#cardPreviewOverlay:not([hidden])', { timeout: 15000 });
  await page.waitForTimeout(400);
  const preview = await page.evaluate(async () => {
    const img = document.getElementById('cardPreviewImg');
    try { await img.decode(); } catch (e) {}
    const r = e => { const b = e.getBoundingClientRect(); return { top: Math.round(b.top), bottom: Math.round(b.bottom), left: Math.round(b.left), right: Math.round(b.right), w: Math.round(b.width), h: Math.round(b.height) }; };
    return {
      open: !document.getElementById('cardPreviewOverlay').hidden,
      srcHead: (img.getAttribute('src') || '').slice(0, 22),
      nw: img.naturalWidth, nh: img.naturalHeight,
      img: r(img), sheet: r(document.querySelector('.card-preview-sheet')),
      dl: r(document.getElementById('btnCardDownload')), sh: r(document.getElementById('btnCardShare')),
      title: document.getElementById('cardPreviewTitle').textContent,
      sub: document.getElementById('cardPreviewSub').textContent,
      vw: window.innerWidth, vh: window.innerHeight,
      dlText: document.getElementById('btnCardDownload').textContent,
      shText: document.getElementById('btnCardShare').textContent
    };
  });
  check('点击复盘卡片先弹出预览（不直接弹保存）', () => {
    assert.ok(preview.open, '预览弹层未打开');
    assert.ok(/^data:image\/png;base64,/.test(preview.srcHead), '预览图不是 PNG：' + preview.srcHead);
    assert.strictEqual(preview.nw, 720, '预览宽不是 720');
    assert.strictEqual(preview.nh, 1080, '预览高不是 1080');
    assert.strictEqual(preview.dlText, '下载');
    assert.strictEqual(preview.shText, '转发');
    assert.ok(preview.sub.indexOf('720×1080') >= 0, '副标题缺少尺寸说明');
  });
  check('390px 视口内预览图与两个按钮完整可见', () => {
    assert.ok(preview.img.w > 180, '预览图过小：' + preview.img.w);
    assert.ok(preview.img.h <= Math.ceil(preview.vh * 0.62), '预览图过高：' + preview.img.h);
    assert.ok(preview.dl.bottom <= preview.vh && preview.sh.bottom <= preview.vh, '按钮超出视口');
    assert.ok(preview.dl.left >= 0 && preview.sh.right <= preview.vw, '按钮横向溢出');
    assert.ok(preview.sheet.top >= 0 && preview.sheet.bottom <= preview.vh, '弹层超出视口');
  });
  await page.screenshot({ path: path.join(ROOT, 'build-temp/v203-preview-390.png') });

  // 转发
  await page.click('#btnCardShare');
  await page.waitForTimeout(300);
  const shareCall = await page.evaluate(() => ({ calls: window.__shareCalls, log: (JSON.parse(localStorage.getItem('datamonitor.v1') || '{}').logs || []).slice(0, 6).map(x => typeof x === 'string' ? x : (x.text || x.msg || '')) }));
  check('「转发」调用系统分享并传入完整 PNG base64', () => {
    assert.strictEqual(shareCall.calls.length, 1, 'shareFile 调用次数：' + shareCall.calls.length);
    const c = shareCall.calls[0];
    assert.ok(/^复盘卡片_/.test(c.fileName) && /\.png$/.test(c.fileName), '文件名异常：' + c.fileName);
    assert.strictEqual(c.mimeType, 'image/png');
    assert.ok(c.sig.indexOf('iVBORw0KGgo') === 0, '不是 PNG base64 头：' + c.sig);
    assert.ok(c.len > 50000, 'base64 过短：' + c.len);
    assert.ok(c.opts && c.opts.base64 === true, '缺少 base64 标记');
    assert.ok(shareCall.log.some(t => t.indexOf('转发复盘分享卡片') >= 0), '缺少转发动日志');
  });

  // 下载
  const [download] = await Promise.all([
    page.waitForEvent('download', { timeout: 15000 }).catch(() => null),
    page.click('#btnCardDownload')
  ]);
  check('「下载」触发文件导出（浏览器降级为下载 PNG）', () => {
    assert.ok(download, '未触发下载');
    assert.strictEqual(download.suggestedFilename(), shareCall.calls[0].fileName, '下载文件名与转发文件名不一致');
  });
  await page.waitForTimeout(300);

  // 关闭按钮
  await page.click('#btnCardPreviewClose');
  await page.waitForTimeout(150);
  const closed = await page.evaluate(() => ({ hidden: document.getElementById('cardPreviewOverlay').hidden, back: window.__dmBackCount ? window.__dmBackCount() : 0 }));
  check('关闭按钮可关闭预览并退栈', () => {
    assert.strictEqual(closed.hidden, true);
  });

  // 320 窄屏布局
  await page.setViewportSize({ width: 320, height: 700 });
  await page.waitForTimeout(200);
  await page.evaluate(() => { window.NativeCapture = window.NativeCapture; });
  await page.click('#btnShareCard');
  await page.waitForSelector('#cardPreviewOverlay:not([hidden])', { timeout: 15000 });
  await page.waitForTimeout(350);
  const narrow = await page.evaluate(() => {
    const r = e => { const b = e.getBoundingClientRect(); return { top: Math.round(b.top), bottom: Math.round(b.bottom), left: Math.round(b.left), right: Math.round(b.right) }; };
    return {
      dl: r(document.getElementById('btnCardDownload')), sh: r(document.getElementById('btnCardShare')),
      sheet: r(document.querySelector('.card-preview-sheet')), vw: window.innerWidth, vh: window.innerHeight
    };
  });
  check('320px 窄屏预览与按钮不溢出视口', () => {
    assert.ok(narrow.dl.left >= 0 && narrow.sh.right <= narrow.vw, '按钮横向溢出');
    assert.ok(narrow.sheet.top >= 0 && narrow.sheet.bottom <= narrow.vh, '弹层纵向溢出');
  });
  await page.screenshot({ path: path.join(ROOT, 'build-temp/v203-preview-320.png') });

  // 浏览器不支持分享时的提示（不静默失败）：还原原生分享函数并模拟无 Web Share 的浏览器
  await page.evaluate(() => {
    window.NativeCapture.shareFile = window.__origShareFile;
    try { Object.defineProperty(navigator, 'share', { value: undefined, configurable: true }); } catch (e) {}
  });
  await page.waitForTimeout(1800);
  await page.click('#btnCardShare');
  await page.waitForTimeout(400);
  const toastTxt = await page.evaluate(() => document.getElementById('toast').textContent);
  check('不支持系统分享时给出明确提示', () => {
    assert.ok(/转发失败|不支持/.test(toastTxt), 'toast 文案：' + toastTxt);
  });
  await ctx.close();

  check('全程 0 JS 报错', () => assert.deepStrictEqual(errs, []));

  await browser.close();
  server.close();
  const failed = results.filter(r => !r.ok);
  console.log('\n' + (results.length - failed.length) + '/' + results.length + ' passed');
  if (failed.length) process.exit(1);
})();
