/* v1.82 回归：倒计时读秒阶段抓帧实拍表头直接显示识别出的数字 + 隐藏「基准图」行
 *
 * 1) 抓帧实拍三格表头（期号 / 蓝 / 红）在倒计时阶段不再出现「倒计时中」：
 *    - 蓝/红表头直接显示识别出的数字（本帧 caption「蓝 6 · …」或 onData 写入的蓝/红值）；
 *    - 期号表头保留上一期识别/已写入状态（「已写入」/「上一期 N」/「识别中」），不写「倒计时中」；
 *    - 尚无数字时用「—」占位，不出现过程文案。
 * 2) 采集引擎面板不再有「基准图」行（#capBaseline 已移除，.meta-line 只剩 3 行）。
 * 3) 320 / 360 / 390 三档宽度无横向溢出、表头数字不裁切、0 JS 报错。
 */
const { chromium } = require('playwright');
const fs = require('fs');
const http = require('http');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const PORT = 9081;
const MIME = {
  '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css',
  '.json': 'application/json', '.png': 'image/png', '.webmanifest': 'application/manifest+json'
};
const results = [];
function check(name, ok, detail) {
  results.push({ name, ok: !!ok, detail });
  console.log((ok ? '  PASS  ' : '  FAIL  ') + name + (detail ? '  — ' + detail : ''));
}

function fakeCapacitorScript() {
  window.__listeners = {};
  window.__nativeCalls = [];
  window.Capacitor = {
    isNativePlatform: () => true,
    addListener(plugin, event, cb) {
      (window.__listeners[event] = window.__listeners[event] || []).push(cb);
      return { remove() {} };
    },
    nativePromise(plugin, method) {
      window.__nativeCalls.push({ plugin, method });
      if (method === 'getStatus') return Promise.resolve({ ready: true, running: true, region: '' });
      if (method === 'requestPermission') return Promise.resolve({ granted: true, reason: '' });
      if (method === 'getOverlayStatus') return Promise.resolve({ granted: true });
      if (method === 'getDesktopStatus') return Promise.resolve({ overlayGranted: true, overlayEnabled: false, overlayShowing: false });
      return Promise.resolve({ ok: true });
    }
  };
  window.__fire = function (event, data) {
    (window.__listeners[event] || []).forEach(cb => cb(data));
  };
}

const REGIONS = {
  blue: { x: 0.1, y: 0.3, w: 0.2, h: 0.15 },
  red: { x: 0.7, y: 0.3, w: 0.2, h: 0.15 },
  issue: { x: 0.4, y: 0.1, w: 0.2, h: 0.08 },
  countdown: { x: 0.8, y: 0.08, w: 0.12, h: 0.06 }
};
const IMG = 'data:image/jpeg;base64,/9j/4AAQSkZJRg==';

const server = http.createServer((rq, rp) => {
  let u = decodeURIComponent(rq.url.split('?')[0]);
  if (u === '/') u = '/index.html';
  const f = path.join(ROOT, u);
  if (!f.startsWith(ROOT) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { rp.writeHead(404); rp.end(); return; }
  rp.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' });
  fs.createReadStream(f).pipe(rp);
});

server.listen(PORT, '127.0.0.1', async () => {
  const b = await chromium.launch({ headless: true });
  let pass = 0, total = 0;
  try {
    /* ---------- 静态断言 ---------- */
    console.log('\n---- 静态：界面结构 ----');
    const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
    const appjs = fs.readFileSync(path.join(ROOT, 'js/app.js'), 'utf8');
    const css = fs.readFileSync(path.join(ROOT, 'css/style.css'), 'utf8');
    check('index.html 已移除「基准图」行（无 #capBaseline / 无「基准图」meta-line）',
      !html.includes('capBaseline') && !/<span>基准图<\/span>/.test(html));
    check('renderCapture 对 capBaseline 判空保护（节点不存在不报错）',
      /if \(\$\('capBaseline'\)\) \$?\('capBaseline'\)\.textContent/.test(appjs) || /if \(\$\('capBaseline'\)\)/.test(appjs));
    check('蓝/红表头数字样式 .side-num 已定义（加粗、不裁切）',
      /\.frame-cell-head span\.side-num\s*\{[^}]*font-weight:\s*800/.test(css));
    check('renderFramePreview 不再把「倒计时中」写进表头（无该字符串赋值）',
      !/textContent\s*=\s*['"]倒计时中['"]/.test(appjs));
    check('parseSideDigit 从 caption 提取蓝/红数字', /function parseSideDigit\(text\)/.test(appjs));
    check('onData 缓存蓝/红数字 lastBlue / lastRed', /nativeDiag\.lastBlue\s*=\s*bv/.test(appjs) && /nativeDiag\.lastRed\s*=\s*rv/.test(appjs));

    /* ---------- 行为断言：390 宽 ---------- */
    console.log('\n---- 前端：倒计时阶段表头直接显示数字 ----');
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
    await p.addInitScript((regions) => {
      try {
        const st = JSON.parse(localStorage.getItem('datamonitor.v1') || '{}');
        st.settings = Object.assign({}, st.settings, { regions });
        localStorage.setItem('datamonitor.v1', JSON.stringify(st));
      } catch (e) {}
    }, REGIONS);

    await p.goto(`http://127.0.0.1:${PORT}/index.html`, { waitUntil: 'load' });
    await p.waitForTimeout(500);

    const init = await p.evaluate(() => ({
      hasBaseline: !!document.getElementById('capBaseline'),
      metaRows: document.querySelectorAll('#capturePanel .capture-meta .meta-line').length,
      metaLabels: Array.from(document.querySelectorAll('#capturePanel .capture-meta .meta-line span')).map(x => x.textContent)
    }));
    check('采集引擎面板「基准图」行已隐藏（无 #capBaseline 节点）', !init.hasBaseline, JSON.stringify(init));
    check('.meta-line 只剩 3 行（轮询周期 / 期号判定 / 倒计时选区）',
      init.metaRows === 3 && init.metaLabels.join('|') === '轮询周期|期号判定|倒计时选区', JSON.stringify(init));

    await p.click('#btnStart');
    await p.waitForTimeout(400);

    // 识别阶段：蓝 6 / 红 9 / 期号 1208 识别成功（原生 caption 形如「蓝 6 · 多路一致」）
    await p.evaluate((img) => window.__fire('capturePreviewPair', {
      blue: img, red: img,
      blueCaption: '蓝 6 · 单字直读+字形一致 三次结果 6/6/6',
      redCaption: '红 9 · 单字直读+字形一致 三次结果 9/9/9',
      issue: '', issueCaption: '期号 1208 · 多路一致',
      issueNumber: 1208, savedIssue: -1
    }), IMG);
    await p.evaluate(() => window.__fire('captureData', { red: 9, blue: 6, time: Date.now(), issue: '期 1208' }));
    const rec = await p.evaluate(() => ({
      blue: document.getElementById('frameBlueNote').textContent,
      red: document.getElementById('frameRedNote').textContent,
      issue: document.getElementById('frameIssueNote').textContent,
      num: document.getElementById('frameIssueNum').textContent
    }));
    check('识别阶段蓝/红表头直接显示数字 6 / 9', rec.blue === '6' && rec.red === '9', JSON.stringify(rec));
    check('识别阶段期号格 1208 且表头「已写入」', rec.num === '1208' && rec.issue === '已写入', JSON.stringify(rec));

    // 倒计时读秒阶段：原生只回「倒计时中」「等待新一期」+ 新实拍
    await p.evaluate((img) => window.__fire('capturePreviewPair', {
      blue: img, red: img,
      blueCaption: '蓝：倒计时中', redCaption: '红：倒计时中',
      issue: '', issueCaption: '期号：等待新一期',
      issueNumber: -1, savedIssue: 1208
    }), IMG);
    const cd = await p.evaluate(() => {
      const ids = ['frameBlueNote', 'frameRedNote', 'frameIssueNote'];
      return {
        notes: ids.map(id => document.getElementById(id).textContent),
        num: document.getElementById('frameIssueNum').textContent,
        sideNum: ids.slice(0, 2).map(id => document.getElementById(id).classList.contains('side-num')),
        allText: document.getElementById('capturePanel').textContent
      };
    });
    check('倒计时阶段蓝/红表头直接显示识别出的数字 6 / 9（不是「倒计时中」）',
      cd.notes[0] === '6' && cd.notes[1] === '9' && cd.sideNum[0] && cd.sideNum[1], JSON.stringify(cd.notes));
    check('倒计时阶段期号表头不再显示「倒计时中」', cd.notes[2] !== '倒计时中' && cd.notes[2] === '已写入', cd.notes[2]);
    check('倒计时阶段抓帧实拍三格表头都不含「倒计时中」', cd.notes.every(t => t.indexOf('倒计时中') < 0), JSON.stringify(cd.notes));
    check('倒计时阶段期号格仍保留 1208', cd.num === '1208', cd.num);

    // 倒计时阶段 onData 新值更新表头（下一期识别写入的蓝 3 / 红 0）
    await p.evaluate(() => window.__fire('captureData', { red: 0, blue: 3, time: Date.now(), issue: '期 1209' }));
    const afterData = await p.evaluate(() => ({
      blue: document.getElementById('frameBlueNote').textContent,
      red: document.getElementById('frameRedNote').textContent
    }));
    check('onData 回传蓝 3 / 红 0 时表头同步为 3 / 0', afterData.blue === '3' && afterData.red === '0', JSON.stringify(afterData));

    // 下一期识别阶段：caption 带新数字时以本帧为准
    await p.evaluate((img) => window.__fire('capturePreviewPair', {
      blue: img, red: img,
      blueCaption: '蓝 8 · 多路一致', redCaption: '红 2 · 多路一致',
      issue: '', issueCaption: '期号 1210 · 多路一致',
      issueNumber: 1210, savedIssue: 1209
    }), IMG);
    const next = await p.evaluate(() => ({
      blue: document.getElementById('frameBlueNote').textContent,
      red: document.getElementById('frameRedNote').textContent,
      num: document.getElementById('frameIssueNum').textContent
    }));
    check('下一期识别时蓝/红表头切到 8 / 2、期号 1210', next.blue === '8' && next.red === '2' && next.num === '1210', JSON.stringify(next));

    // 全新一轮（从未识别出蓝/红）：倒计时阶段表头用「—」占位，不出现「倒计时中」
    await p.click('#btnStop');
    await p.waitForTimeout(350);
    await p.click('#btnStart');
    await p.waitForTimeout(400);
    await p.evaluate((img) => window.__fire('capturePreviewPair', {
      blue: img, red: img,
      blueCaption: '蓝：倒计时中', redCaption: '红：倒计时中',
      issue: '', issueCaption: '期号：等待新一期',
      issueNumber: -1, savedIssue: -1
    }), IMG);
    const fresh = await p.evaluate(() => ({
      blue: document.getElementById('frameBlueNote').textContent,
      red: document.getElementById('frameRedNote').textContent,
      issue: document.getElementById('frameIssueNote').textContent
    }));
    check('无历史数字时倒计时阶段表头为「—」占位（不显示「倒计时中」）',
      fresh.blue === '—' && fresh.red === '—' && fresh.issue !== '倒计时中', JSON.stringify(fresh));
    check('390 宽无 JS 报错', errs.length === 0, errs.join(' | '));
    await ctx.close();

    /* ---------- 320 / 360 / 390 布局：表头数字不裁切、无横向溢出 ---------- */
    console.log('\n---- 布局：320 / 360 / 390 ----');
    for (const w of [320, 360, 390]) {
      const c2 = await b.newContext({ viewport: { width: w, height: 844 }, serviceWorkers: 'block' });
      await c2.addInitScript(fakeCapacitorScript);
      const q = await c2.newPage();
      const e2 = [];
      q.on('pageerror', e => e2.push(e.message));
      await q.route('**/mysoft/latest.json*', r => r.fulfill({
        status: 200, contentType: 'application/json',
        body: JSON.stringify({ version: '1.0', versionCode: 100 })
      }));
      await q.addInitScript((regions) => {
        try {
          const st = JSON.parse(localStorage.getItem('datamonitor.v1') || '{}');
          st.settings = Object.assign({}, st.settings, { regions });
          localStorage.setItem('datamonitor.v1', JSON.stringify(st));
        } catch (e) {}
      }, REGIONS);
      await q.goto(`http://127.0.0.1:${PORT}/index.html`, { waitUntil: 'load' });
      await q.waitForTimeout(450);
      await q.click('#btnStart');
      await q.waitForTimeout(350);
      await q.evaluate((img) => {
        window.__fire('capturePreviewPair', {
          blue: img, red: img,
          blueCaption: '蓝 6 · 多路一致', redCaption: '红 9 · 多路一致',
          issue: '', issueCaption: '期号 1208 · 多路一致',
          issueNumber: 1208, savedIssue: -1
        });
        window.__fire('capturePreviewPair', {
          blue: img, red: img,
          blueCaption: '蓝：倒计时中', redCaption: '红：倒计时中',
          issue: '', issueCaption: '期号：等待新一期',
          issueNumber: -1, savedIssue: 1208
        });
      }, IMG);
      await q.waitForTimeout(150);
      const m = await q.evaluate(() => {
        const over = document.documentElement.scrollWidth > window.innerWidth + 1;
        const ids = ['frameBlueNote', 'frameRedNote', 'frameIssueNote'];
        const notes = ids.map(id => {
          const el = document.getElementById(id);
          return { t: el.textContent, clip: el.scrollWidth > el.clientWidth + 1, w: Math.round(el.getBoundingClientRect().width), h: Math.round(el.getBoundingClientRect().height) };
        });
        const heads = Array.from(document.querySelectorAll('#frameLive .frame-cell-head')).map(h => Math.round(h.getBoundingClientRect().height));
        return { over, notes, heads, sw: document.documentElement.scrollWidth, vw: window.innerWidth };
      });
      check(w + ' 宽无横向溢出', !m.over, JSON.stringify({ sw: m.sw, vw: m.vw }));
      check(w + ' 宽蓝/红表头数字 6 / 9 不裁切',
        m.notes[0].t === '6' && m.notes[1].t === '9' && !m.notes[0].clip && !m.notes[1].clip, JSON.stringify(m.notes));
      check(w + ' 宽三格表头高度一致（虚线对齐）', m.heads.length === 3 && m.heads.every(h => h === m.heads[0]), JSON.stringify(m.heads));
      check(w + ' 宽无 JS 报错', e2.length === 0, e2.join(' | '));
      await c2.close();
    }
  } finally {
    await b.close();
    server.close();
  }
  pass = results.filter(r => r.ok).length;
  total = results.length;
  console.log(`\n${pass}/${total} 项通过`);
  if (pass !== total) process.exitCode = 1;
});
