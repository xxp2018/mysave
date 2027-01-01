/* v2.04 回归：复盘卡片改为「金银满堂」白底皮肤，明确标注算力预测 / AI 预测，突出实测命中率。
 *
 * 覆盖：
 *  1. 源码：双引擎面板、各自标签、实测命中率标题、算力样本外回放 / AI walkforward 与回退口径；
 *     已移除「实时比分（期号 / 蓝红 / 结果）」与「下一期统计推测」区块；
 *  2. 导出：720×1080 PNG 正常下载，文件名以「复盘卡片_」开头，整体为白底；
 *  3. 视觉：算力面板金色系高亮、AI 面板蓝银系高亮，环心大号百分数清晰可见；背景含金色金币/元宝像素；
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
  check('已移除实时比分（期号/蓝红/结果）与下一期统计推测区块', () => {
    const cardStart = src.indexOf('function _cardGoldCoin(');
    const cardEnd = src.indexOf('var shareCardBusy');
    assert.ok(cardStart > 0 && cardEnd > cardStart, '未定位到复盘卡片代码区块');
    const cardSrc = src.slice(cardStart, cardEnd);
    assert.ok(!cardSrc.includes('下一期统计推测'), '下一期统计推测未移除');
    assert.ok(!cardSrc.includes("'蓝方 '"), '实时比分（蓝方/红方）未移除');
    assert.ok(!cardSrc.includes('String(rec.blue)') && !cardSrc.includes('String(rec.red)'), '实时比分大数字未移除');
    assert.ok(!cardSrc.includes('currentForecast') && !cardSrc.includes('sideProb'), '下一期推测仍被读取');
    assert.ok(!cardSrc.includes('第 ' + "' + rec.issue + '" + ' 期'), '期号区块未移除');
  });
  check('复盘卡片改用白底金银满堂皮肤（金币 + 金元宝，无银锭/银币）', () => {
    assert.ok(src.includes('function _cardGoldCoin('), '缺少金币绘制');
    assert.ok(src.includes('function _cardGoldIngot('), '缺少金元宝绘制');
    assert.ok(src.includes('function _cardWhitePanel('), '缺少白底金/银描边卡片');
    assert.ok(!src.includes('drawSilverCoin') && !src.includes('drawIngot'), '旧银锭/银币实现未清除');
    // 背景改为「金币元宝」皮肤后的暖白宣纸底（不再硬编码旧色值，按渐变档位校验）
    assert.ok(/ctx\.fillStyle = _cardLin\(ctx, 0, 0, 0, H, \[\[0, '#fff/i.test(src), '卡片背景不是暖白金色');
    assert.ok(src.includes('_cardCoinWatermark') && src.includes('_cardFrame'), '缺少方孔钱暗纹 / 金框收边');
    assert.ok(src.includes('var calcGold = !lead || calcRate > aiRate'), '缺少金色跟随高准确率逻辑');
    assert.ok(src.includes('silver: !calcGold') && src.includes('silver: calcGold'), '面板 silver 标志未联动');
  });

  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const base = 'http://127.0.0.1:' + server.address().port + '/index.html';
  const chromePath = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
  const browser = await chromium.launch(Object.assign({ headless: true },
    fs.existsSync(chromePath) ? { executablePath: chromePath } : {}));
  const errs = [];

  async function runCard(label, calc, ai, stub) {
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
    if (stub) await page.evaluate(stub);
    await page.evaluate(() => {
      // 捕获即将导出的 canvas 内容（toDataURL 返回值）
      window.__cardDataUrl = null;
      const orig = HTMLCanvasElement.prototype.toDataURL;
      HTMLCanvasElement.prototype.toDataURL = function () {
        const u = orig.apply(this, arguments);
        if (this.width === 720 && this.height === 1080) window.__cardDataUrl = u;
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
      const gold = count(40, 158, 352, 658, (r, g, b) => r > 190 && g > 110 && g < 235 && b < 150);
      const blue = count(368, 158, 680, 658, (r, g, b) => b > 190 && b - r > 55);
      const goldAi = count(368, 158, 680, 658, (r, g, b) => r > 190 && g > 110 && g < 235 && b < 150);
      const blueCalc = count(40, 158, 352, 658, (r, g, b) => b > 190 && b - r > 55);
      const darkCalc = count(150, 300, 245, 425, (r, g, b) => r < 170 && g < 120 && b < 90);
      const darkAi = count(475, 300, 575, 425, (r, g, b) => r < 130 && g < 140 && b < 165);
      let white = 0, total = 0;
      for (let y = 0; y < img.height; y += 8) for (let x = 0; x < img.width; x += 8) {
        const i = (y * img.width + x) * 4;
        total++;
        if (d[i] > 244 && d[i + 1] > 236 && d[i + 2] > 215) white++;
      }
      return { w: img.width, h: img.height, gold, blue, goldAi, blueCalc, darkCalc, darkAi, whiteRatio: white / total };
    });
    await ctx.close();
    return { out, sample };
  }

  const both = await runCard('both', { hit: 34, n: 48 }, { hit: 11, n: 20 });
  check('复盘卡片导出 720×1080 PNG', () => {
    assert.ok(both.out.download, '未触发下载');
    assert.ok(/^复盘卡片_/.test(both.out.download.name), '文件名异常：' + both.out.download.name);
    assert.ok(both.out.download.size > 50000, '文件过小：' + both.out.download.size);
    const buf = fs.readFileSync(both.out.download.file);
    assert.strictEqual(buf.readUInt32BE(16), 720, '宽度不是 720');
    assert.strictEqual(buf.readUInt32BE(20), 1080, '高度不是 1080');
  });
  check('卡片为白底金色皮肤（亮色底占比高）', () => {
    assert.ok(both.sample, '未捕获到 canvas');
    assert.ok(both.sample.whiteRatio > 0.38, '白底占比过低：' + both.sample.whiteRatio);
  });
  check('两块引擎面板高亮正常（算力金色 / AI 蓝银）', () => {
    assert.ok(both.sample.gold > 800, '算力面板金币色像素过少：' + both.sample.gold);
    assert.ok(both.sample.blue > 300, 'AI 面板蓝银高亮像素过少：' + both.sample.blue);
  });
  check('环心超大百分数足够醒目（两面板中心均有大片深色数字像素）', () => {
    assert.ok(both.sample.darkCalc > 120, '算力大数字像素过少：' + both.sample.darkCalc);
    assert.ok(both.sample.darkAi > 120, 'AI 大数字像素过少：' + both.sample.darkAi);
  });

  const aiEmpty = await runCard('aiempty', { hit: 1, n: 1 }, { hit: 0, n: 0 });
  check('AI 无样本时仍能正常导出卡片', () => {
    assert.ok(aiEmpty.out.download, 'AI 无样本时未导出');
    assert.ok(aiEmpty.sample && aiEmpty.sample.w === 720 && aiEmpty.sample.h === 1080, '尺寸异常');
    assert.ok(aiEmpty.sample.gold > 600, '算力面板仍应有高亮');
  });

  const aiLead = await runCard('ailead', { hit: 20, n: 40 }, { hit: 40, n: 50 }, function () {
    // 强制样本外回放结果：算力 55% < AI 90%，验证金色跟随准确率高的一侧
    window.Lanes = { compute: function (_recs, cb) { var res = { combo: { n: 40, hit: 22, rate: 0.55 } }; if (cb) cb(res); return res; } };
    if (window.AIPredict) window.AIPredict.walkforward = function () { return { n: 50, hit: 45, rate: 0.9 }; };
  });
  check('AI 准确率更高时：AI 面板金色、算力面板银色', () => {
    assert.ok(aiLead.out.download, 'AI 领先场景未导出');
    assert.ok(aiLead.sample, '未捕获到 canvas');
    assert.ok(aiLead.sample.goldAi > 300, 'AI 面板金色像素过少：' + aiLead.sample.goldAi);
    assert.ok(aiLead.sample.blueCalc > 200, '算力面板银/蓝像素过少：' + aiLead.sample.blueCalc);
    assert.ok(aiLead.sample.darkAi > 60, 'AI 环心大数字像素过少：' + aiLead.sample.darkAi);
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
