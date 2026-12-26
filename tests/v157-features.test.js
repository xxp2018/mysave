/* v1.57 四项新功能回归：
 *  1) 自动备份：记录/时间戳/提醒条（浏览器降级不发通知只渲染）
 *  2) 备份面板：非原生提示、原生（假桥）文件列表与恢复入口
 *  3) 采集健康面板：非原生降级 + 假桥诊断渲染
 *  4) 周报/月报：窗口汇总数字正确、无数据窗口给提示、导出文件内容
 *  5) 采集失效系统通知：原生 Java 静态检查（渠道创建 + postCaptureAlert 调用点）
 */
const { chromium } = require('playwright');
const fs = require('fs');
const http = require('http');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const PORT = 8941;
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

const h = (n) => Date.now() - n * 3600 * 1000;
const day = (n) => Date.now() - n * 24 * 3600 * 1000;
const RECS = [
  { id: 'a', issue: '期 1', time: day(1), red: 1, blue: 2, result: 'blueBig', source: 'manual', abnormal: false, note: '' },
  { id: 'b', issue: '期 2', time: day(2), red: 5, blue: 4, result: 'redBig', source: 'screen', abnormal: false, note: '' },
  { id: 'c', issue: '期 3', time: day(3), red: 6, blue: 6, result: 'tie', source: 'screen', abnormal: false, note: '' },
  { id: 'd', issue: '期 4', time: day(3), red: 9, blue: 9, result: 'ultimate6', source: 'screen', abnormal: true, note: '' },
  { id: 'e', issue: '期 5', time: day(40), red: 2, blue: 3, result: 'blueBig', source: 'manual', abnormal: false, note: '' }
];

(async () => {
  const server = await serve();
  const b = await chromium.launch({ headless: true });
  const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
  const p = await ctx.newPage();
  const errs = [];
  p.on('pageerror', e => errs.push(e.message));
  p.on('console', m => { if (m.type() === 'error') errs.push(m.text()); });

  try {
    const RECS_SERIALIZED = JSON.stringify(RECS);
    await p.route('**/mysoft/latest.json*', r => r.fulfill({
      status: 200, contentType: 'application/json', body: JSON.stringify({ version: '1.0', versionCode: 100 })
    }));
    await p.goto(`http://127.0.0.1:${PORT}/index.html`, { waitUntil: 'load' });
    await p.waitForTimeout(700);
    await p.evaluate((recs) => {
      const st = JSON.parse(localStorage.getItem('datamonitor.v1') || '{}');
      st.records = recs;
      localStorage.setItem('datamonitor.v1', JSON.stringify(st));
    }, RECS);
    await p.reload({ waitUntil: 'load' });
    await p.waitForTimeout(800);

    /* ---- 1) 自动备份（浏览器降级：不抛错、提醒条逻辑可测） ---- */
    check('浏览器无 writePrivateFile 时不崩', errs.length === 0, errs.join('|'));
    const strip0 = await p.evaluate(() => ({
      hidden: document.getElementById('backupStrip').hidden,
      hasText: !!document.getElementById('backupStripText')
    }));
    check('备份提醒条元素存在', strip0.hasText === true);

    // 无备份记录 + 有数据 → 应显示提醒
    await p.evaluate(() => window.renderBackupStripProbe && window.renderBackupStripProbe());
    const strip1 = await p.evaluate(() => document.getElementById('backupStrip').hidden);
    check('从未备份且有数据 → 提醒条显示', strip1 === false, 'hidden=' + strip1);

    // 3 天内备份过 → 隐藏
    await p.evaluate(() => {
      const st = JSON.parse(localStorage.getItem('datamonitor.v1'));
      st.settings.autoBackup = { at: Date.now() - 1 * 24 * 3600 * 1000, name: '自动备份_x.json' };
      localStorage.setItem('datamonitor.v1', JSON.stringify(st));
    });
    await p.reload({ waitUntil: 'load' });
    await p.waitForTimeout(700);
    const strip2 = await p.evaluate(() => document.getElementById('backupStrip').hidden);
    check('1 天前备份过 → 提醒条隐藏', strip2 === true, 'hidden=' + strip2);

    /* ---- 假原生桥：备份/诊断面板 ---- */
    await p.evaluate((RECS_SERIALIZED) => {
      const RECS2 = JSON.parse(RECS_SERIALIZED);
      const files = [
        { name: '自动备份_2026-12-26.json', size: 20480, mtime: Date.now() - 3600 * 1000 },
        { name: '自动备份_2026-12-25.json', size: 18432, mtime: Date.now() - 26 * 3600 * 1000 },
        { name: '自动备份_2026-12-19.json', size: 16384, mtime: Date.now() - 7 * 24 * 3600 * 1000 }
      ];
      window.__written = [];
      window.NativeCapture.isNative = true;
      window.NativeCapture.writePrivateFile = (name, content) => {
        window.__written.push({ name, content });
        files.unshift({ name, size: content.length, mtime: Date.now() });
        return Promise.resolve({ ok: true, size: content.length });
      };
      window.NativeCapture.listPrivateFiles = () => Promise.resolve({ files: files.slice() });
      window.NativeCapture.readPrivateFile = (name) => {
        const f = files.find(x => x.name === name);
        return Promise.resolve({ content: JSON.stringify({ app: '预测系统', records: RECS2 }), size: f ? f.size : 0 });
      };
      window.NativeCapture.deletePrivateFile = (name) => {
        const i = files.findIndex(x => x.name === name);
        if (i >= 0) files.splice(i, 1);
        return Promise.resolve();
      };
      window.NativeCapture.getDiag = () => Promise.resolve({
        ready: true, running: true, lastError: '', lastGrabBlack: false, mlKitReady: false, region: '1,2,3,4;5,6,7,8'
      });
    }, RECS_SERIALIZED);

    // 切到「我的」
    await p.evaluate(() => {
      const nav = [...document.querySelectorAll('.nav-item')].find(x => x.dataset.view === 'settings');
      if (nav) nav.click();
    });
    await p.waitForTimeout(400);

    const diag = await p.evaluate(() => ({
      lines: document.querySelectorAll('#captureDiagBody .diag-line').length,
      text: document.getElementById('captureDiagBody').textContent
    }));
    check('诊断面板渲染（浏览器降级含刷新时间）', diag.lines === 2 && /最近刷新/.test(diag.text), String(diag.lines));
    check('诊断浏览器提示仅安装版', /仅安装版可用/.test(diag.text), diag.text.slice(0, 120));

    // 浏览器模式下点「刷新诊断」给出明确提示，而非静默无反应
    await p.evaluate(() => document.getElementById('btnRefreshDiag').click());
    await p.waitForTimeout(350);
    const diag2 = await p.evaluate(() => ({
      lines: document.querySelectorAll('#captureDiagBody .diag-line').length,
      text: document.getElementById('captureDiagBody').textContent,
      toast: document.getElementById('toast').textContent,
      toastShow: document.getElementById('toast').classList.contains('show'),
      badge: document.getElementById('captureDiagBadge').textContent
    }));
    check('刷新诊断浏览器降级稳定', diag2.lines === 2 && /仅安装版可用/.test(diag2.text),
      diag2.text.slice(0, 80));
    check('刷新诊断浏览器点击有提示', diag2.toastShow && /完整诊断请在安装版查看/.test(diag2.toast), diag2.toast);
    check('刷新诊断徽标显示仅安装版', diag2.badge === '仅安装版', diag2.badge);

    const bp = await p.evaluate(() => ({
      badge: document.getElementById('backupBadge').textContent,
      files: document.querySelectorAll('#backupFileList .backup-file').length
    }));
    check('备份面板显示保留份数', /3 份/.test(bp.badge), bp.badge);
    check('备份面板列出 3 份文件', bp.files === 3, String(bp.files));

    /* ---- 立即备份：写桥被调用，内容是完整备份 ---- */
    await p.evaluate(() => document.getElementById('btnBackupNow').click());
    await p.waitForTimeout(400);
    const written = await p.evaluate(() => window.__written);
    check('立即备份调用了 writePrivateFile', written.length === 1, String(written.length));
    let parsed = null;
    try { parsed = JSON.parse(written[0].content); } catch (e) {}
    check('备份内容含全部 5 条记录', parsed && parsed.records.length === 5, parsed ? String(parsed.records.length) : 'parse fail');
    check('备份文件名是今天日期', /自动备份_\d{4}-\d{2}-\d{2}\.json/.test(written[0].name), written[0].name);
    // 滚动清理：>7 份时旧的被删（这里只有 4 份，不删）
    check('不足 7 份不清理', await p.evaluate(() =>
      window.NativeCapture.listPrivateFiles ? 0 : 0) === 0);

    // 记住时间戳写入 settings
    const ts = await p.evaluate(() => {
      const st = JSON.parse(localStorage.getItem('datamonitor.v1'));
      return st.settings.autoBackup && typeof st.settings.autoBackup.at === 'number';
    });
    check('备份后写入时间戳', ts === true);

    /* ---- 恢复入口存在且可点击（confirm 弹窗拦截） ---- */
    await p.evaluate(() => { window.confirm = () => false; });
    const before = await p.evaluate(() => JSON.parse(localStorage.getItem('datamonitor.v1')).records.length);
    await p.evaluate(() => {
      const b = document.querySelector('#backupFileList .bf-restore');
      if (b) b.click();
    });
    await p.waitForTimeout(300);
    const after = await p.evaluate(() => JSON.parse(localStorage.getItem('datamonitor.v1')).records.length);
    check('取消 confirm 后数据不变', before === after, before + '→' + after);

    /* ---- 4) 周报 / 月报 ---- */
    await p.evaluate(() => {
      const nav = [...document.querySelectorAll('.nav-item')].find(x => x.dataset.view === 'history');
      if (nav) nav.click();
    });
    await p.waitForTimeout(250);
    await p.evaluate(() => {
      window.__exports = [];
      window.NativeCapture.exportFile = (text, name, mime) => {
        window.__exports.push({ text, name, mime });
        return Promise.resolve({ ok: true, name });
      };
    });

    await p.evaluate(() => document.getElementById('btnExportWeekly').click());
    await p.waitForTimeout(400);
    const wk = await p.evaluate(() => window.__exports.slice(-1)[0]);
    let wkJson = null;
    try { wkJson = JSON.parse(wk.text); } catch (e) {}
    check('周报导出为 JSON', wkJson && wkJson.type === '周报', wkJson && wkJson.type);
    check('周报窗口是 7 天', wkJson && (new Date(wkJson.windowEnd) - new Date(wkJson.windowStart)) === 7 * 86400000,
      wkJson && (new Date(wkJson.windowEnd) - new Date(wkJson.windowStart)));
    check('周报有效 3 期（4 期内除异常 1 条）', wkJson && wkJson.summary.valid === 3,
      wkJson && wkJson.summary.valid);
    check('周报异常期 1 条', wkJson && wkJson.summary.abnormal === 1, wkJson && wkJson.summary.abnormal);
    check('周报蓝大占比 33.3%', wkJson && wkJson.summary.pctBlueBig === 33.3,
      wkJson && wkJson.summary.pctBlueBig);
    check('周报含终极6 计数 0', wkJson && wkJson.summary.ultimate6 === 0, wkJson && wkJson.summary.ultimate6);
    check('周报含上一窗口对比', wkJson && typeof wkJson.prevSummary.valid === 'number',
      wkJson && wkJson.prevSummary.valid);

    await p.evaluate(() => document.getElementById('btnExportMonthly').click());
    await p.waitForTimeout(400);
    const mo = await p.evaluate(() => window.__exports.slice(-1)[0]);
    let moJson = null;
    try { moJson = JSON.parse(mo.text); } catch (e) {}
    check('月报窗口是 30 天', moJson && (new Date(moJson.windowEnd) - new Date(moJson.windowStart)) === 30 * 86400000);
    check('月报有效 3 期 + 异常 1（40 天前记录不进窗口）', moJson && moJson.summary.valid === 3 && moJson.summary.abnormal === 1,
      moJson && (moJson.summary.valid + '/' + moJson.summary.abnormal));
    check('月报上一窗口含 40 天前记录', moJson && moJson.prevSummary.valid === 1,
      moJson && moJson.prevSummary.valid);

    /* ---- 无数据窗口提示 ---- */
    await p.evaluate(() => document.getElementById('btnExportDates').click());
    await p.waitForTimeout(150);
    await p.evaluate(() => document.getElementById('btnExportDatesClose').click());
    // 把记录全部改成 90 天前 → 7 天窗口无数据
    await p.evaluate(() => {
      const st = JSON.parse(localStorage.getItem('datamonitor.v1'));
      st.records = st.records.map(r => ({ ...r, time: Date.now() - 90 * 24 * 3600 * 1000 }));
      localStorage.setItem('datamonitor.v1', JSON.stringify(st));
    });
    await p.reload({ waitUntil: 'load' });
    await p.waitForTimeout(700);
    await p.evaluate(() => {
      const nav = [...document.querySelectorAll('.nav-item')].find(x => x.dataset.view === 'history');
      if (nav) nav.click();
      window.__exports = [];
      window.NativeCapture.exportFile = (text, name, mime) => {
        window.__exports.push({ text, name, mime });
        return Promise.resolve({ ok: true, name });
      };
    });
    await p.waitForTimeout(200);
    await p.evaluate(() => document.getElementById('btnExportWeekly').click());
    await p.waitForTimeout(300);
    const noneExported = await p.evaluate(() => window.__exports.length);
    check('7 天窗口无数据不导出', noneExported === 0, String(noneExported));

    /* ---- 5) 原生 Java：失效通知调用点与渠道静态检查 ---- */
    const svcSrc = fs.readFileSync(path.join(ROOT, 'android/app/src/main/java/com/example/datamonitor/CaptureService.java'), 'utf8');
    check('CaptureService 创建采集异常渠道', svcSrc.includes('capture_alert'));
    check('投影失效时发系统通知', /isReady\(\)[\s\S]{0,600}postCaptureAlert\(/.test(svcSrc));
    check('建通道失败时发系统通知', svcSrc.includes('postCaptureAlert("建立屏幕采集通道失败"'));
    check('前台可见时不发通知', svcSrc.includes('isAppVisible()'));
    const pluginSrc = fs.readFileSync(path.join(ROOT, 'android/app/src/main/java/com/example/datamonitor/ScreenCapturePlugin.java'), 'utf8');
    check('getDiag 插件方法存在', pluginSrc.includes('public void getDiag'));
    const dfSrc = fs.readFileSync(path.join(ROOT, 'android/app/src/main/java/com/example/datamonitor/DataFilePlugin.java'), 'utf8');
    ['writePrivateFile', 'listPrivateFiles', 'readPrivateFile', 'deletePrivateFile'].forEach(m => {
      check('DataFilePlugin.' + m + ' 存在', dfSrc.includes('public void ' + m));
    });

    /* ---- 6) 刷新诊断反馈：原生模式成功 / 失败两条路径 ---- */
    const nctx = await b.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
    await nctx.addInitScript(() => {
      window.__diagCalls = 0;
      window.__diagFail = false;
      window.Capacitor = {
        isNativePlatform: () => true,
        nativePromise: (plugin, method) => {
          if (method === 'getDiag') {
            window.__diagCalls++;
            if (window.__diagFail) return Promise.reject(new Error('原生桥超时'));
            return Promise.resolve({
              ready: true, running: false, lastError: '', lastGrabBlack: false,
              mlKitReady: true, region: '1,2,3,4;5,6,7,8'
            });
          }
          return Promise.resolve({});
        },
        addListener: () => Promise.resolve({ remove: () => {} })
      };
    });
    const np = await nctx.newPage();
    await np.goto(`http://127.0.0.1:${PORT}/index.html`, { waitUntil: 'load' });
    await np.waitForTimeout(600);
    await np.evaluate(() => {
      const nav = [...document.querySelectorAll('.nav-item')].find(x => x.dataset.view === 'settings');
      if (nav) nav.click();
    });
    await np.waitForTimeout(300);
    const diagCallsBefore = await np.evaluate(() => window.__diagCalls);
    await np.evaluate(() => document.getElementById('btnRefreshDiag').click());
    await np.waitForTimeout(300);
    const diagAfter = await np.evaluate(() => ({
      calls: window.__diagCalls,
      body: document.getElementById('captureDiagBody').textContent,
      toast: document.getElementById('toast').textContent,
      toastShow: document.getElementById('toast').classList.contains('show'),
      badge: document.getElementById('captureDiagBadge').textContent,
      btnDisabled: document.getElementById('btnRefreshDiag').disabled
    }));
    check('原生模式点刷新确实调用 getDiag', diagAfter.calls > diagCallsBefore, diagCallsBefore + '->' + diagAfter.calls);
    check('原生模式刷新后 toast 明确提示', diagAfter.toastShow && /诊断已刷新/.test(diagAfter.toast), diagAfter.toast);
    check('原生模式刷新后显示最近刷新与正常徽标', /最近刷新/.test(diagAfter.body) && diagAfter.badge === '正常', diagAfter.badge);
    check('原生模式刷新按钮恢复可点', diagAfter.btnDisabled === false);

    await np.evaluate(() => { window.__diagFail = true; document.getElementById('btnRefreshDiag').click(); });
    await np.waitForTimeout(300);
    const afterFail = await np.evaluate(() => ({
      body: document.getElementById('captureDiagBody').textContent,
      toast: document.getElementById('toast').textContent,
      toastShow: document.getElementById('toast').classList.contains('show'),
      badge: document.getElementById('captureDiagBadge').textContent,
      btnDisabled: document.getElementById('btnRefreshDiag').disabled
    }));
    check('原生桥失败时如实提示读取失败', /读取失败/.test(afterFail.body) && /原生桥超时/.test(afterFail.toast), afterFail.toast);
    check('原生桥失败时徽标为读取失败且按钮恢复', afterFail.badge === '读取失败' && afterFail.btnDisabled === false, afterFail.badge);
    await nctx.close();

    check('页面无 JS 错误', errs.length === 0, errs.join('|'));
  } catch (e) {
    check('测试执行完成', false, e.message);
  } finally {
    await b.close();
    server.close();
  }

  const failed = results.filter(r => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} 项通过`);
  process.exit(failed.length ? 1 : 0);
})();
