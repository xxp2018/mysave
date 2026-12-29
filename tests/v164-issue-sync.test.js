/* v1.64 四个问题回归：
 *  1) 终极6 概率过半时屏幕四边淡淡红光闪动（.u6-edge-glow.on）
 *  2) 抓帧实拍期号格直接显示识别数字（采集前「等待抓帧」，采集中显示具体数字）
 *  3) 抓帧识别期号与「期号判定」数字同步，且不会把待写入新期误判成重复
 *  4) 原生 IssueGate 连续两帧一致补写机制存在（Java 静态断言见 v164-issue-gate-java.test.js）
 */
const { chromium } = require('playwright');
const fs = require('fs');
const http = require('http');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const PORT = 8974;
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
  results.push({ name, ok: !!ok, detail });
  console.log((ok ? '  PASS  ' : '  FAIL  ') + name + (detail ? '  — ' + detail : ''));
}

function fakeCapacitorScript() {
  window.__listeners = {};
  window.Capacitor = {
    isNativePlatform: () => true,
    addListener(plugin, event, cb) {
      (window.__listeners[event] = window.__listeners[event] || []).push(cb);
      return { remove() {} };
    },
    nativePromise(plugin, method) {
      if (method === 'getStatus') return Promise.resolve({ ready: true, running: true, region: '' });
      if (method === 'requestPermission') return Promise.resolve({ granted: true, reason: '' });
      if (method === 'getOverlayStatus') return Promise.resolve({ granted: true });
      if (method === 'getDesktopStatus') return Promise.resolve({ overlayGranted: false, overlayEnabled: false, overlayShowing: false, widgetPinned: false });
      return Promise.resolve({});
    }
  };
  window.__fire = function (event, data) {
    (window.__listeners[event] || []).forEach(cb => cb(data));
  };
}

(async () => {
  const server = await serve();
  const b = await chromium.launch({ headless: true });
  const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
  await ctx.addInitScript(fakeCapacitorScript);
  const p = await ctx.newPage();
  const errs = [];
  p.on('pageerror', e => errs.push(e.message));
  p.on('console', m => { if (m.type() === 'error') errs.push(m.text()); });
  await p.route('**/mysoft/latest.json*', r => r.fulfill({
    status: 200, contentType: 'application/json',
    body: JSON.stringify({ version: '1.0', versionCode: 100 })
  }));

  try {
    await p.goto(`http://127.0.0.1:${PORT}/index.html`, { waitUntil: 'load' });

    /* ---- 问题 1：终极6 左右全高淡红光（v1.71 起去掉上下两边，避免压导航栏） ---- */
    const glow = await p.evaluate(() => {
      const el = document.getElementById('u6EdgeGlow');
      if (!el) return null;
      const cs = getComputedStyle(el);
      return {
        on: el.classList.contains('on'),
        pos: cs.position, pe: cs.pointerEvents, z: cs.zIndex,
        bg: cs.backgroundImage
      };
    });
    check('存在终极6红光叠层且初始未点亮', glow && glow.pos === 'fixed' && glow.pe === 'none' && !glow.on, JSON.stringify(glow && { pos: glow.pos, pe: glow.pe, on: glow.on }));
    check('红光只保留左右两条全高线性渐变（上下两条已去掉）', glow && (glow.bg.match(/linear-gradient/g) || []).length === 2 && glow.bg.includes('rgba(229, 72, 77') && !/to bottom|to top/.test(glow.bg), (glow.bg.match(/linear-gradient/g) || []).length + ' 条');
    check('u.hot 时点亮 .u6-edge-glow.on', /glow\.classList\.toggle\('on',\s*!!u\.hot\)/.test(fs.readFileSync(path.join(ROOT, 'js/app.js'), 'utf8')));
    check('尊重 prefers-reduced-motion', /\.u6-edge-glow\.on\s*\{\s*animation:\s*none/.test(fs.readFileSync(path.join(ROOT, 'css/style.css'), 'utf8')));

    /* ---- 问题 2：期号格直接显示识别数字 ---- */
    const init = await p.evaluate(() => ({
      cellHidden: document.getElementById('frameIssueCell').hidden,
      num: document.getElementById('frameIssueNum').textContent,
      waiting: document.getElementById('frameIssueNum').classList.contains('waiting'),
      note: document.getElementById('frameIssueNote').textContent
    }));
    check('采集前期号格隐藏且文案为「等待抓帧」', init.cellHidden && init.num === '等待抓帧' && init.waiting, JSON.stringify(init));

    // 模拟原生开启期号选区
    await p.evaluate(() => window.__fire('capturePreviewPair', {
      blue: 'data:image/jpeg;base64,/9j/', red: 'data:image/jpeg;base64,/9j/',
      blueCaption: '蓝：新数字', redCaption: '红：新数字',
      issue: 'data:image/jpeg;base64,/9j/', issueCaption: '期号 1208 · 多路一致',
      issueNumber: 1208, savedIssue: -1
    }));
    const recog = await p.evaluate(() => ({
      cellHidden: document.getElementById('frameIssueCell').hidden,
      num: document.getElementById('frameIssueNum').textContent,
      waiting: document.getElementById('frameIssueNum').classList.contains('waiting'),
      note: document.getElementById('frameIssueNote').textContent,
      capIssue: document.getElementById('capIssue').textContent,
      rows: document.querySelectorAll('.frame-pair .frame-cell:not([hidden])').length
    }));
    check('采集中期号格直接显示识别数字 1208', !recog.cellHidden && recog.num === '1208' && !recog.waiting, JSON.stringify(recog));
    check('期号/蓝/红三格同一行三列', recog.rows === 3, recog.rows + ' 格');

    /* ---- 问题 3：期号判定与抓帧识别同步 ---- */
    check('「期号判定」与抓帧期号一致（1208）', /期\s*1208/.test(recog.capIssue), recog.capIssue);
    check('未写入时标注「判定中」', recog.capIssue.indexOf('判定中') >= 0, recog.capIssue);
    check('期号格标注「识别中」', recog.note === '识别中', recog.note);

    // 原生写入事件随后到达：不应被误判为重复，且状态切到「已写入」
    await p.evaluate(() => window.__fire('captureData', { red: 6, blue: 3, time: Date.now(), issue: '期 1208' }));
    const afterSave = await p.evaluate(() => ({
      capIssue: document.getElementById('capIssue').textContent,
      note: document.getElementById('frameIssueNote').textContent,
      cntOk: document.getElementById('cntIssueSaves').textContent,
      notDeduped: !document.getElementById('cntIssueDup') && !document.getElementById('cntIssueFallback') && !document.getElementById('cntIssueMissed')
    }));
    check('onData 到达后按期号写入计数加一，重复跳过 / 回退 / 漏采计数已移除',
      afterSave.cntOk === '1' && afterSave.notDeduped, JSON.stringify(afterSave));
    check('写入后判定显示「已写入」且数字一致', /期\s*1208/.test(afterSave.capIssue) && afterSave.capIssue.indexOf('已写入') >= 0 && afterSave.note === '已写入', JSON.stringify(afterSave));

    // 下一期识别先于写入：抓帧数字与判定立即一起变为 1209
    await p.evaluate(() => window.__fire('capturePreviewPair', {
      blue: '', red: '', blueCaption: '蓝：新数字', redCaption: '红：新数字',
      issue: '', issueCaption: '期号 1209 · 多路一致',
      issueNumber: 1209, savedIssue: 1208
    }));
    const next = await p.evaluate(() => ({
      num: document.getElementById('frameIssueNum').textContent,
      capIssue: document.getElementById('capIssue').textContent,
      note: document.getElementById('frameIssueNote').textContent
    }));
    check('下一期抓帧识别 1209 时「期号判定」同步为 1209', next.num === '1209' && /期\s*1209/.test(next.capIssue), JSON.stringify(next));
    check('新期未写入时标注「判定中」', next.capIssue.indexOf('判定中') >= 0 && next.note === '识别中', JSON.stringify(next));

    // 期号未读出时（v1.68 起）不再切回「等待抓帧」占位：期号格与判定行都保留
    // 上一帧识别出的期号数字（1209 尚未写入 → 仍标「判定中」），布局不塌缩变形
    await p.evaluate(() => window.__fire('capturePreviewPair', {
      blue: '', red: '', blueCaption: '蓝：无变化', redCaption: '红：无变化',
      issue: '', issueCaption: '期号：未读出',
      issueNumber: -1, savedIssue: 1208
    }));
    const unread = await p.evaluate(() => ({
      num: document.getElementById('frameIssueNum').textContent,
      waiting: document.getElementById('frameIssueNum').classList.contains('waiting'),
      capIssue: document.getElementById('capIssue').textContent
    }));
    check('期号未读出时保留上一帧识别数字 1209（不占位）', unread.num === '1209' && !unread.waiting, JSON.stringify(unread));
    check('未读出时判定行与抓帧格一致（期 1209 · 判定中）', /期\s*1209/.test(unread.capIssue) && unread.capIssue.indexOf('判定中') >= 0, unread.capIssue);

    /* ---- 问题 4：原生侧补写机制静态检查 ---- */
    const mgr = fs.readFileSync(path.join(ROOT, 'android/app/src/main/java/com/example/datamonitor/ScreenCaptureManager.java'), 'utf8');
    check('屏幕采集回调携带识别期号与已写入期号', mgr.includes('issueNumber, issueGate.lastSavedNumber()'));
    check('已移除同号重复 / 无变化跳过短路', !mgr.includes('同号重复') && !mgr.includes('跳过重复保存') && !mgr.includes('isNewOrUnknown'));
    check('保存时用判定器期号回传 JS', mgr.includes('IssueGate.label(d.issueNumber)'));
    const gate = fs.readFileSync(path.join(ROOT, 'android/app/src/main/java/com/example/datamonitor/IssueGate.java'), 'utf8');
    check('IssueGate 具备连续两帧一致补写', gate.includes('confirmPending') && gate.includes('samePending') && gate.includes('save-confirmed'));

    check('页面无 JS 错误', errs.length === 0, errs.join(' | '));
    const pass = results.filter(r => r.ok).length;
    console.log(`\n${pass}/${results.length} 项通过`);
    if (pass !== results.length) process.exitCode = 1;
  } finally {
    await b.close();
    server.close();
  }
})().catch(e => { console.error(e); process.exit(1); });
