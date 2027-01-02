/* v2.36 期号识别接入 PP-OCRv6 主引擎 + 抓帧实拍「未读出 / 等待新一期」区分：
 *  1) PpOcrDigitRecognizer 新增 readText（整行多位数，允许宽高比 ≤16 的 tightLineBox 行裁切），
 *     read 仍走单字 tightCropBox；
 *  2) ScreenCaptureManager：recognizeIssue / recognizeCountdown 先走 PP-OCRv6 主引擎，
 *     读不出再回退 ML Kit 多变异投票 / Tesseract；期号失败时 caption 回传具体原因；
 *  3) JS renderFramePreview：期号已抓帧但未读出时显示「未读出 · 本帧需复核」、
 *     倒计时等待新一期显示「等待新一期」，不再误显示「等待抓帧」；有上一期数字仍保留上一期。
 */
const { chromium } = require('playwright');
const fs = require('fs');
const http = require('http');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const PORT = 8991;
const MIME = { '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };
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
function fakeCapacitorScript() {
  window.__listeners = {};
  window.__nativeStatus = { ready: true, running: true, region: '' };
  window.Capacitor = {
    isNativePlatform: () => true,
    addListener(plugin, event, cb) { (window.__listeners[event] = window.__listeners[event] || []).push(cb); return { remove() {} }; },
    nativePromise(plugin, method, opts) {
      if (method === 'getStatus') return Promise.resolve(window.__nativeStatus);
      if (method === 'requestPermission') return Promise.resolve({ granted: true, reason: '' });
      if (method === 'startCapture') return Promise.resolve({ ok: true });
      if (method === 'stopCapture') return Promise.resolve({ ok: true });
      if (method === 'getOverlayStatus') return Promise.resolve({ granted: true });
      if (method === 'getDesktopStatus') return Promise.resolve({ overlayGranted: false, overlayEnabled: false, overlayShowing: false, widgetPinned: false });
      return Promise.resolve({});
    }
  };
  window.__fire = function (event, data) { (window.__listeners[event] || []).forEach(cb => cb(data)); };
}
const REGIONS = {
  blue: { x: 0.1, y: 0.3, w: 0.2, h: 0.15 }, red: { x: 0.7, y: 0.3, w: 0.2, h: 0.15 },
  issue: { x: 0.4, y: 0.1, w: 0.2, h: 0.08 }, countdown: { x: 0.8, y: 0.08, w: 0.12, h: 0.06 }
};
const IMG = 'data:image/jpeg;base64,/9j/4AAQSkZJRg==';

(async () => {
  console.log('\n========== v236-issue-ocr.test.js ==========');
  const SRC = 'android/app/src/main/java/';
  const mgr = fs.readFileSync(path.join(ROOT, SRC + 'com/example/datamonitor/ScreenCaptureManager.java'), 'utf8');
  const wrapper = fs.readFileSync(path.join(ROOT, SRC + 'com/example/datamonitor/PpOcrDigitRecognizer.java'), 'utf8');
  const appjs = fs.readFileSync(path.join(ROOT, 'js/app.js'), 'utf8');

  console.log('\n---- 1. 原生：期号/倒计时接入 PP-OCRv6 主引擎 ----');
  check('PpOcrDigitRecognizer 新增整行 readText + tightLineBox（允许一行多位数宽高比）',
    /static synchronized Read readText\(Bitmap bmp\)/.test(wrapper)
    && /private static Read infer\(Bitmap bmp, boolean lineMode\)/.test(wrapper)
    && /int\[\] lineBox = tightLineBox\(srcPx, w, h\);/.test(wrapper)
    && /private static int\[\] tightLineBox\(int\[\] px, int w, int h\)/.test(wrapper)
    && /if \(bw > bh \* 16 \|\| bw < bh \* 0\.08\) return null;/.test(wrapper));
  check('read() 仍走单字 tightCropBox（未改 v2.35 行为）',
    /static synchronized Read read\(Bitmap bmp\) \{\s*return infer\(bmp, false\);/.test(wrapper)
    && /int\[\] box = tightCropBox\(srcPx, w, h\);/.test(wrapper));
  check('recognizeIssue 先走 PP-OCR readText，失败才回退 ML Kit',
    /public int recognizeIssue\(Bitmap wide, Rect exact, int idx\)[\s\S]{0,2000}?PpOcrDigitRecognizer\.available\(appCtx\)[\s\S]{0,800}?exactCrop\(wide, ex\)[\s\S]{0,600}?PpOcrDigitRecognizer\.readText\(exactBmp\)[\s\S]{0,1600}?if \(n == 0 && MlKitDigitRecognizer\.available\(\)\)/.test(mgr));
  check('recognizeCountdown 同样先走 PP-OCR readText，失败才回退 ML Kit',
    /private int recognizeCountdown[\s\S]{0,2000}?PpOcrDigitRecognizer\.available\(appCtx\)[\s\S]{0,800}?exactCrop\(wide, exact\)[\s\S]{0,600}?PpOcrDigitRecognizer\.readText\(exactBmp\)[\s\S]{0,1600}?if \(n == 0 && MlKitDigitRecognizer\.available\(\)\)/.test(mgr));
  check('期号失败 caption 回传具体原因（未读出/矛盾/裁剪失败/识别异常），不再一律笼统未读出',
    /captions\[2\] = issueNumber > 0\s*\?\s*detectNote\[2\]\s*:\s*\(\(detectNote\[2\] != null && !detectNote\[2\]\.isEmpty\(\)\) \? detectNote\[2\] : "期号：未读出"\);/.test(mgr));

  console.log('\n---- 2. 前端：期号不再误显示「等待抓帧」 ----');
  check('renderFramePreview 区分未读出 / 等待新一期 / 从未采集',
    /var issueUnread = !!\(issueEnabled && \/未读出\|矛盾\|裁剪失败\|识别异常\/\.test\(String\(issueCaption \|\| ''\)\)\);/.test(appjs)
    && /var emptyText = issueUnread \? '未读出' : \(issueWaitingNew \? '等待新一期' : '等待抓帧'\);/.test(appjs)
    && /noteText = '本帧未读出 · 需复核';/.test(appjs)
    && /noteText = '等待新一期…';/.test(appjs));
  check('采集引擎「期号判定」同步显示本帧未读出，不再停留在等待读出',
    /else if \(d\.issueUnread\) \{\s*issueMain = '本帧未读出 · 需复核';/.test(appjs));

  const server = await serve();
  const b = await chromium.launch({ headless: true });
  const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
  await ctx.addInitScript(fakeCapacitorScript);
  const p = await ctx.newPage();
  const errs = [];
  p.on('pageerror', e => errs.push(e.message));
  p.on('console', m => { if (m.type() === 'error') errs.push(m.text()); });
  await p.route('**/mysoft/latest.json*', r => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ version: '1.0', versionCode: 100 }) }));
  await p.addInitScript((regions) => {
    try {
      const st = JSON.parse(localStorage.getItem('datamonitor.v1') || '{}');
      st.settings = Object.assign({}, st.settings, { regions });
      localStorage.setItem('datamonitor.v1', JSON.stringify(st));
    } catch (e) {}
  }, REGIONS);
  await p.goto(`http://127.0.0.1:${PORT}/index.html`, { waitUntil: 'load' });
  await p.click('#btnStart');
  await p.waitForTimeout(400);
  const read = () => p.evaluate(() => ({
    num: document.getElementById('frameIssueNum').textContent,
    waiting: document.getElementById('frameIssueNum').classList.contains('waiting'),
    issueNote: document.getElementById('frameIssueNote').textContent,
    blueNote: document.getElementById('frameBlueNote').textContent,
    redNote: document.getElementById('frameRedNote').textContent,
    capIssue: document.getElementById('capIssue').textContent
  }));

  await p.evaluate((img) => window.__fire('capturePreviewPair', {
    blue: img, red: img, blueCaption: '蓝：倒计时中', redCaption: '红：倒计时中',
    issue: '', issueCaption: '期号：等待新一期', issueNumber: -1, savedIssue: -1
  }), IMG);
  const cd = await read();
  check('倒计时读秒阶段显示「等待新一期」而不是「等待抓帧」',
    cd.num === '等待新一期' && cd.waiting && cd.issueNote === '等待新一期…', JSON.stringify(cd));

  await p.evaluate((img) => window.__fire('capturePreviewPair', {
    blue: img, red: img,
    blueCaption: '蓝 8 · 单字直读+字形一致 五次结果 ?/?/?/?/8',
    redCaption: '红 6 · 单字直读+字形一致 五次结果 ?/?/?/?/6',
    issue: img, issueCaption: '期号：未读出 · 需复核', issueNumber: -1, savedIssue: -1
  }), IMG);
  const unread = await read();
  check('红蓝识别成功但期号未读出：期号格显示「未读出」而非「等待抓帧」',
    unread.num === '未读出' && unread.waiting && unread.issueNote === '本帧未读出 · 需复核', JSON.stringify(unread));
  check('红蓝数字正常显示、期号判定行同步「本帧未读出 · 需复核」',
    unread.blueNote === '8' && unread.redNote === '6' && unread.capIssue === '本帧未读出 · 需复核', JSON.stringify(unread));

  await p.evaluate((img) => window.__fire('capturePreviewPair', {
    blue: img, red: img, blueCaption: '蓝：倒计时中', redCaption: '红：倒计时中',
    issue: img, issueCaption: '期号 82001 · 多路一致 [PP 082001]', issueNumber: 82001, savedIssue: -1
  }), IMG);
  const ok = await read();
  check('PP-OCR 读出期号后直接显示期号数字（标注识别中）',
    ok.num === '82001' && !ok.waiting && ok.issueNote === '识别中', JSON.stringify(ok));

  check('页面无 JS 错误', errs.length === 0, errs.join(' | '));

  await b.close();
  server.close();
  const pass = results.filter(x => x.ok).length;
  console.log(`\n===== ${pass}/${results.length} PASS =====`);
  process.exitCode = pass === results.length ? 0 : 1;
})().catch(e => { console.error(e); process.exitCode = 1; });
