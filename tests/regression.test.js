/* 功能回归：确认各轮改动没有改变计算结论、没有引入运行时报错
 * 自包含 HTTP 服务，不依赖外部端口。
 */
const { chromium } = require('playwright');
const fs = require('fs');
const http = require('http');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const PORT = 8932;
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

const raw = JSON.parse(fs.readFileSync(path.join(ROOT, 'tools/data/预测系统合计_2026-12-28.json'), 'utf8'));
const recsAll = raw.records;
const results = [];
function check(name, ok, detail) {
  results.push({ name, ok: !!ok, detail });
  console.log((ok ? '  PASS  ' : '  FAIL  ') + name + (detail ? '  — ' + detail : ''));
}

(async () => {
  const server = await serve();
  const b = await chromium.launch({ headless: true });
  const p = await b.newPage({ viewport: { width: 390, height: 900 } });
  const errs = [];
  p.on('pageerror', e => errs.push(e.message));
  p.on('console', m => { if (m.type() === 'error') errs.push('console: ' + m.text()); });

  try {
    await p.goto(`http://127.0.0.1:${PORT}/index.html`, { waitUntil: 'load' });
    // 等初始页的异步初始化（AI 模型就绪后写日志会 Store.save）落定再写 localStorage，
    // 否则页面内存里的空记录会把刚写入的数据覆盖掉。
    await p.waitForTimeout(800);
    await p.evaluate((r) => {
      const st = JSON.parse(localStorage.getItem('datamonitor.v1') || '{}');
      st.records = r;
      ['datamonitor.laneSnap.v1', 'datamonitor.verifySnap.v1',
       'datamonitor.lstm.predict.v1', 'datamonitor.lstm.parity.v1',
       'datamonitor.lstm.ultimate.v1'].forEach(k => localStorage.removeItem(k));
      localStorage.setItem('datamonitor.v1', JSON.stringify(st));
    }, recsAll);
    await p.reload({ waitUntil: 'load' });
    await p.waitForTimeout(6000);

    const dom = await p.evaluate(() => {
      const txt = id => { const e = document.getElementById(id); return e ? (e.textContent || '').trim() : ''; };
      return {
        probTotal: txt('probTotal'), probRedBig: txt('probRedBig'), probBlueBig: txt('probBlueBig'),
        probTie: txt('probTie'), probUltimate6: txt('probUltimate6'),
        methodsCount: document.querySelectorAll('#forecastMethods .forecast-method').length
      };
    });
    check('首页概率卡有内容', /样本\s*\d+\s*期/.test(dom.probTotal) && /%/.test(dom.probRedBig), dom.probTotal);
    check('预测方法列表非空', dom.methodsCount > 0, 'methods=' + dom.methodsCount);

    const calc = await p.evaluate(() => {
      const st = JSON.parse(localStorage.getItem('datamonitor.v1'));
      const state = { records: st.records, prediction: null, customRules: [] };
      const f = window.Predict.forecast(state);
      const v = window.Patterns.verify(st.records);
      const l = window.Lanes.compute(st.records);
      return {
        pick: f.pick, samples: f.samples,
        blueP: +(f.sideProb.blue * 1e4).toFixed(2),
        comboN: l.combo.n, comboHit: l.combo.hit,
        verifyN: v.samples
      };
    });
    const abnormalCount = recsAll.filter(r => r.abnormal).length;
    check('预测样本数排除异常期', calc.samples === recsAll.length - abnormalCount,
      `samples=${calc.samples}/${recsAll.length}，异常 ${abnormalCount}`);
    check('组合统计结论稳定', calc.comboN === 1889 && calc.comboHit === 960,
      `comboN=${calc.comboN}, comboHit=${calc.comboHit}`);

    const incr = await p.evaluate(() => {
      const st = JSON.parse(localStorage.getItem('datamonitor.v1'));
      const before = window.Predict.forecast({ records: st.records, prediction: null, customRules: [] });
      st.records.push({ id: 'probe1', issue: '期X', time: Date.now(),
        red: 9, blue: 0, result: 'redBig', source: 'manual', abnormal: false, note: '' });
      localStorage.setItem('datamonitor.v1', JSON.stringify(st));
      const after = window.Predict.forecast({ records: st.records, prediction: null, customRules: [] });
      return { samplesBefore: before.samples, samplesAfter: after.samples,
        blueBefore: +before.sideProb.blue.toFixed(6), blueAfter: +after.sideProb.blue.toFixed(6) };
    });
    check('新增一期后样本数 +1', incr.samplesAfter === incr.samplesBefore + 1, JSON.stringify(incr));
    check('新增一期后概率重算', incr.blueBefore !== incr.blueAfter,
      `${incr.blueBefore} → ${incr.blueAfter}`);

    check('0 运行时报错', errs.length === 0, errs.slice(0, 3).join(' | '));

    const pass = results.filter(x => x.ok).length;
    console.log(`\n===== ${pass}/${results.length} PASS =====`);
    process.exitCode = pass === results.length ? 0 : 1;
  } finally {
    await b.close();
    server.close();
  }
})().catch(e => { console.error(e); process.exit(1); });
