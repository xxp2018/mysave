/* v2.02 回归：复盘卡片明确标注算力预测 / AI 预测，并把「实测命中率」做成核心视觉。
 *
 * 覆盖：
 *  1. 源码：双引擎面板、各自标签、实测命中率标题、算力样本外回放 / AI walkforward 与回退口径；
 *  2. 导出：720×1440 PNG 正常下载，文件名以「复盘卡片_」开头；
 *  3. 视觉：算力面板（金色系）与 AI 面板（青蓝色系）均有发光高亮像素，环心大号百分数清晰可见；
 *  4. AI 无样本：仍能正常出图（显示等待校验），不报错；
 *  5. 全程 0 JS 报错。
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

function seed(calc, ai) {
  const t = Date.now();
  const recs = [];
  const vals = [[6, 2], [3, 5], [8, 3], [1, 7], [9, 1], [4, 6], [7, 4], [2, 8]];
  for (let i = 0; i < 8; i++) {
    recs.push({ id: 'r' + i, issue: '期 ' + (1000 + i), time: t - (8 - i) * 3600000, red: vals[i][0], blue: vals[i][1], result: 'redBig', source: 'manual', abnormal: false, note: '' });
  }
  const hist = (n, bits) => bits.slice(0, n).map((hit, i) => ({
    time: t - i * 3600000, pick: 'red', pickProb: 0.6, red: 6, blue: 2,
    actual: hit ? 'red' : 'blue', actualLabel: hit ? 'redBig' : 'blueBig', hit,
    strength: 55, issue: '期 ' + (2000 - i)
  }));
  const s = JSON.parse(localStorage.getItem('datamonitor.v1') || '{}');
  s.records = recs;
  s.prediction = {
    correct: calc.hit, total: calc.n, pending: null,
    history: calc.n ? hist(10, [1, 1, 0, 1, 0, 1, 1, 1, 0, 1]) : []
  };
  s.aiPrediction = {
    correct: ai.hit, total: ai.n, pending: null,
    history: ai.n ? hist(6, [1, 0, 1, 1, 0, 1]) : []
  };
  return s;
}

(async () => {
  // ---------- 源码静态检查 ----------
  const src = fs.readFileSync(path.join(ROOT, 'js/app.js'), 'utf8');
  check('双引擎准确率面板与明确标签（算力预测 / AI 预测）存在', () => {
    assert.ok(src.includes('function _cardEnginePanel('), '缺少 _cardEnginePanel');
    assert.ok(src.includes("name: '算力预测'"), '缺少算力预测标签');
    assert.ok(src.includes("name: 'AI 预测'"), '缺少 AI 预测标签');
    assert.ok(src.includes("'实测命中率'"), '缺少实测命中率标题');
    assert.ok(src.includes('领先'), '缺少领先标记');
  });
  check('准确率口径：算力样本外回放 / AI walkforward，均有本机校验回退', () => {
    assert.ok(src.includes('laneData.combo'), '算力未用样本外回放 combo');
    assert.ok(src.includes('AIPredict.walkforward(state)'), 'AI 未用 walkforward');
    assert.ok(src.includes("calcMode = '本机校验'") || src.includes('calcMode = \'本机校验\''), '缺少算力回退');
    assert.ok(src.includes("aiMode = '本机校验'") || src.includes('aiMode = \'本机校验\''), '缺少 AI 回退');
  });
  check('旧版小字无来源标注的实测命中率已移除', () => {
    assert.ok(!src.includes("'实测 ' + (acc.correct / acc.total * 100)"), '旧版小字仍在');
    assert.ok(!src.includes('· 基线 50%'), '旧版基线小字仍在');
  });

  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const base = 'http://127.0.0.1:' + server.address().port + '/index.html';
  const browser = await chromium.launch({ headless: true });
  const errs = [];

  async function runCard(label, calc, ai) {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, serviceWorkers: 'block', acceptDownloads: true });
    const page = await ctx.newPage();
    page.on('pageerror', e => errs.push(label + ': ' + e.message));
    await page.goto(base, { waitUntil: 'load' });
    await page.waitForTimeout(900);
    await page.evaluate(({ calc, ai }) => {
      const s = JSON.parse(localStorage.getItem('datamonitor.v1') || '{}');
      const t = Date.now();
      const vals = [[6, 2], [3, 5], [8, 3], [1, 7], [9, 1], [4, 6], [7, 4], [2, 8]];
      s.records = vals.map((v, i) => ({ id: 'r' + i, issue: '期 ' + (1000 + i), time: t - (8 - i) * 3600000, red: v[0], blue: v[1], result: 'redBig', source: 'manual', abnormal: false, note: '' }));
      const hist = (bits) => bits.map((hit, i) => ({ time: t - i * 3600000, pick: 'red', pickProb: 0.6, red: 6, blue: 2, actual: hit ? 'red' : 'blue', actualLabel: hit ? 'redBig' : 'blueBig', hit, strength: 55, issue: '期 ' + (2000 - i) }));
      s.prediction = { correct: calc.hit, total: calc.n, pending: null, history: calc.n ? hist([1, 1, 0, 1, 0, 1, 1, 1, 0, 1]) : [] };
      s.aiPrediction = { correct: ai.hit, total: ai.n, pending: null, history: ai.n ? hist([1, 0, 1, 1, 0, 1]) : [] };
      localStorage.setItem('datamonitor.v1', JSON.stringify(s));
    }, { calc, ai });
    await page.reload({ waitUntil: 'load' });
    await page.waitForTimeout(1200);
    await page.evaluate(() => {
      // 捕获即将导出的 canvas 内容（toDataURL 返回值）
      window.__cardDataUrl = null;
      const orig = HTMLCanvasElement.prototype.toDataURL;
      HTMLCanvasElement.prototype.toDataURL = function () {
        const u = orig.apply(this, arguments);
        if (this.width === 720 && this.height === 1440) window.__cardDataUrl = u;
        return u;
      };
    });
    await page.click('#btnShareCard');
    await page.waitForSelector('#cardPreviewOverlay:not([hidden])', { timeout: 15000 }).catch(() => null);
    await page.waitForTimeout(250);
    const [download] = await Promise.all([
      page.waitForEvent('download', { timeout: 15000 }).catch(() => null),
      page.click('#btnCardDownload')
    ]);
    let out = { download: null, dataUrl: null };
    if (download) {
      const p = path.join(ROOT, 'build-temp/v202-card-' + label + '.png');
      await download.saveAs(p);
      out.download = { name: download.suggestedFilename(), file: p, size: fs.statSync(p).size };
    }
    await page.waitForTimeout(400);
    const sample = await page.evaluate(async () => {
      const url = window.__cardDataUrl;
      if (!url) return null;
      const img = new Image();
      img.src = url;
      await img.decode();
      const c = document.createElement('canvas');
      c.width = img.width; c.height = img.height;
      const cx = c.getContext('2d');
      cx.drawImage(img, 0, 0);
      const d = cx.getImageData(0, 0, img.width, img.height).data;
      function count(x0, y0, x1, y1, fn) {
        let n = 0;
        for (let y = y0; y < y1; y += 2) for (let x = x0; x < x1; x += 2) {
          const i = (y * img.width + x) * 4;
          if (fn(d[i], d[i + 1], d[i + 2])) n++;
        }
        return n;
      }
      const gold = count(60, 540, 330, 800, (r, g, b) => r > 190 && g > 110 && g < 230 && b < 130);
      const cyan = count(390, 540, 660, 800, (r, g, b) => r < 150 && g > 150 && b > 200);
      const brightCalc = count(110, 590, 285, 715, (r, g, b) => r > 215 && g > 200 && b > 170);
      const brightAi = count(440, 590, 610, 715, (r, g, b) => r > 170 && g > 215 && b > 230);
      return { w: img.width, h: img.height, gold, cyan, brightCalc, brightAi };
    });
    await ctx.close();
    return { out, sample };
  }

  const both = await runCard('both', { hit: 34, n: 48 }, { hit: 11, n: 20 });
  check('复盘卡片导出 720×1440 PNG', () => {
    assert.ok(both.out.download, '未触发下载');
    assert.ok(/^复盘卡片_/.test(both.out.download.name), '文件名异常：' + both.out.download.name);
    assert.ok(both.out.download.size > 50000, '文件过小：' + both.out.download.size);
    const buf = fs.readFileSync(both.out.download.file);
    assert.strictEqual(buf.readUInt32BE(16), 720, '宽度不是 720');
    assert.strictEqual(buf.readUInt32BE(20), 1440, '高度不是 1440');
  });
  check('两块引擎面板均有发光高亮（算力金色 / AI 青蓝）', () => {
    assert.ok(both.sample, '未捕获到 canvas');
    assert.ok(both.sample.gold > 600, '算力面板金色高亮像素过少：' + both.sample.gold);
    assert.ok(both.sample.cyan > 600, 'AI 面板青蓝高亮像素过少：' + both.sample.cyan);
  });
  check('环心超大百分数足够醒目（两面板中心均有大片亮色像素）', () => {
    assert.ok(both.sample.brightCalc > 250, '算力大数字亮色像素过少：' + both.sample.brightCalc);
    assert.ok(both.sample.brightAi > 250, 'AI 大数字亮色像素过少：' + both.sample.brightAi);
  });

  const aiEmpty = await runCard('aiempty', { hit: 1, n: 1 }, { hit: 0, n: 0 });
  check('AI 无样本时仍能正常导出卡片', () => {
    assert.ok(aiEmpty.out.download, 'AI 无样本时未导出');
    assert.ok(aiEmpty.sample && aiEmpty.sample.w === 720 && aiEmpty.sample.h === 1440, '尺寸异常');
    assert.ok(aiEmpty.sample.gold > 400, '算力面板仍应有高亮');
  });
  check('全程 0 JS 报错', () => {
    assert.deepStrictEqual(errs, []);
  });

  await browser.close();
  server.close();
  const failed = results.filter(r => !r.ok);
  console.log('\n' + (results.length - failed.length) + '/' + results.length + ' passed');
  if (failed.length) process.exit(1);
})();
