/* 期号优先采集：浏览器端到端回归
 *
 * 覆盖：
 *  1. 页面加载 js/issue-tracker.js，IssueTrack 可用且无运行时报错
 *  2. 采集面板出现「期号判定」行与期号计数（默认隐藏，启用后显示）
 *  3. 期号抓帧格存在，首页不含录制样本核对模块
 *  4. 浏览器模拟采集：模拟帧源带可见期号，每帧识别成功即写入（不再同号跳过 / 回退 / 漏采统计）
 *  5. 「采集中」按钮使用可爱小猫图标
 */
const { chromium } = require('playwright');
const fs = require('fs');
const http = require('http');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const PORT = 8936;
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

(async () => {
  const server = await serve();
  const b = await chromium.launch({ headless: true });
  const p = await b.newPage({ viewport: { width: 390, height: 900 } });
  const errs = [];
  p.on('pageerror', e => errs.push(e.message));
  p.on('console', m => { if (m.type() === 'error') errs.push('console: ' + m.text()); });

  try {
    await p.goto(`http://127.0.0.1:${PORT}/index.html`, { waitUntil: 'load' });
    await p.waitForTimeout(2500);

    const mod = await p.evaluate(() => !!(window.IssueTrack && window.IssueTrack.createGuard && window.IssueTrack.parseIssue && !window.IssueTrack.replay));
    check('issue-tracker.js 已加载且只导出期号判定接口', mod);

    const dom = await p.evaluate(() => {
      // 先把本地记录清空、回到无期号状态，再看初始展示
      localStorage.removeItem('datamonitor.v1');
      return {
        capIssue: !!document.getElementById('capIssue'),
        counters: !!document.getElementById('capIssueCounters'),
        countersHidden: document.getElementById('capIssueCounters') ? document.getElementById('capIssueCounters').hidden : null,
        issueCell: !!document.getElementById('frameIssueCell'),
        noReplayPanel: !document.getElementById('replayPanel'),
        noReplayCode: !document.querySelector('.replay-result, .replay-actions, [id^=btnReplay]'),
        catIcon: !!document.querySelector('#btnStart .ico-running .cat-face')
      };
    });
    check('采集面板含期号判定行与期号计数', dom.capIssue && dom.counters);
    check('期号计数初始隐藏（未启用期号选区时）', dom.countersHidden === true);
    check('期号抓帧格存在、录制样本核对模块已移除', dom.issueCell && dom.noReplayPanel && dom.noReplayCode);
    check('采集中按钮图标为可爱小猫脸', dom.catIcon);

    // 浏览器模拟采集：清空记录后走 Capture 链路（模拟帧源带可见期号）
    await p.evaluate(() => {
      localStorage.removeItem('datamonitor.v1');
    });
    await p.reload({ waitUntil: 'load' });
    await p.waitForTimeout(2000);
    const capRes = await p.evaluate(async () => {
      const s = window.Store.state.settings;
      window.Store.clearRecords();
      s.region = { x: 0.1, y: 0.3, w: 0.8, h: 0.2 };
      s.captureInterval = '2';
      s.ocrMode = 'mock';
      window.Store.save();
      window.Capture.setRegion(s.region);
      window.Capture.setIntervalMs(2000);
      window.Capture.start();
      await new Promise(r => setTimeout(r, 9000));
      const diag = window.Capture.getDiagnostics();
      const recs = window.Store.state.records.map(r => ({ issue: r.issue, blue: r.blue, red: r.red }));
      window.Capture.stop();
      return {
        frames: diag.frames, recognized: diag.recognized, lastIssue: diag.lastIssue,
        issueSaves: diag.issueSaves,
        removed: typeof diag.issueDuplicates === 'undefined' && typeof diag.fallbackSaves === 'undefined'
          && typeof diag.missedIssues === 'undefined' && typeof diag.skipped === 'undefined',
        recs: recs
      };
    });
    const issues = capRes.recs.map(r => r.issue).filter(Boolean);
    check('浏览器模拟采集：记录带可见期号', issues.length > 0,
      JSON.stringify(capRes.recs.slice(0, 6)) + ' / frames=' + capRes.frames);
    check('同号重复跳过 / 期号未读出回退 / 推断漏采统计已移除', capRes.removed);
    check('浏览器模拟采集：至少写入 2 帧且识别保存数与记录数一致',
      capRes.recs.length >= 2 && capRes.recognized === capRes.recs.length,
      'recs=' + capRes.recs.length + ' recognized=' + capRes.recognized);

    check('页面无运行时报错', errs.length === 0, errs.slice(0, 3).join(' | '));
  } catch (e) {
    check('测试执行未抛异常', false, e.message);
  } finally {
    await b.close();
    server.close();
  }

  const pass = results.filter(x => x.ok).length;
  console.log(`\n===== ${pass}/${results.length} PASS =====`);
  process.exitCode = pass === results.length ? 0 : 1;
})();
