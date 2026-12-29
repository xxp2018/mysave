/* v1.80 回归：蜡笔小新(action) / 漫画波点(comic-pop) 两个皮肤下，
 * 「实测命中率 vs 基线」与其下的「命中记录」必须读作同一个模块（整组只有一层卡）。
 *
 * 背景：这两个皮肤此前把外层 #accGroup 的边框/阴影清掉、只留内层 .acc-card 有边框，
 * 结果命中率是一张卡、命中记录裸露在卡外，看着像两块无关内容。修复后：
 *  1. 外层 #accGroup 出边框 + 阴影 + 圆角（整组一张卡）
 *  2. 内层 .acc-card 透明无框无阴影（不再叠第二层卡）
 *  3. #forecastHistory 完整落在 #accGroup 的边框盒内（命中记录在卡里）
 *  4. 命中记录与判定之间保留虚线分隔；漫画波点用 2px 粗虚线
 *  5. 320/360/390 三档无横向溢出、0 JS 报错
 *  6. 回归：light/dark/cyber/glass 四个皮肤仍是「外层有卡、内层透明」，不被本次改动影响
 */
const { chromium } = require('playwright');
const fs = require('fs');
const http = require('http');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const PORT = 9058;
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
  window.Capacitor = {
    isNativePlatform: () => true,
    addListener() { return { remove() {} }; },
    nativePromise(plugin, method) {
      if (method === 'getStatus') return Promise.resolve({ ready: true, running: false, region: '' });
      if (method === 'getOverlayStatus') return Promise.resolve({ granted: true });
      if (method === 'getDesktopStatus') return Promise.resolve({ overlayGranted: false, overlayEnabled: false, overlayShowing: false, widgetPinned: false });
      return Promise.resolve({});
    }
  };
}

const server = http.createServer((rq, rp) => {
  let u = decodeURIComponent(rq.url.split('?')[0]);
  if (u === '/') u = '/index.html';
  const f = path.join(ROOT, u);
  if (!f.startsWith(ROOT) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { rp.writeHead(404); rp.end(); return; }
  rp.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' });
  fs.createReadStream(f).pipe(rp);
});

const SAMPLE_HIST = [0, 1, 2].map(i =>
  '<div class="fh-item"><span>期 12' + (8 - i) + '</span><span>预测 红大 62%</span>' +
  '<span>实际 红大<span class="fh-score">（<b class="hist-num-blue">3</b>·<b class="hist-num-red">9</b>）</span></span>' +
  '<span class="fh-hit">命中</span></div>').join('');

server.listen(PORT, '127.0.0.1', async () => {
  const b = await chromium.launch({ headless: true });
  try {
    // 1) 两个有问题的皮肤：整组一张卡
    for (const theme of ['action', 'comic-pop']) {
      for (const w of [320, 360, 390]) {
        const ctx = await b.newContext({ viewport: { width: w, height: 900 }, serviceWorkers: 'block' });
        await ctx.addInitScript(fakeCapacitorScript);
        const p = await ctx.newPage();
        const errs = [];
        p.on('pageerror', e => errs.push(e.message));
        p.on('console', m => { if (m.type() === 'error') errs.push(m.text()); });
        await p.route('**/mysoft/latest.json*', r => r.fulfill({
          status: 200, contentType: 'application/json',
          body: JSON.stringify({ version: '1.0', versionCode: 100 })
        }));
        await p.goto(`http://127.0.0.1:${PORT}/index.html`, { waitUntil: 'load' });
        await p.waitForTimeout(700);
        await p.evaluate(t => document.documentElement.setAttribute('data-theme', t), theme);
        // 填三条命中记录，保证 #forecastHistory 是列表态
        await p.evaluate(html => { document.getElementById('forecastHistory').innerHTML = html; }, SAMPLE_HIST);
        await p.waitForTimeout(150);

        const m = await p.evaluate(() => {
          const grp = document.getElementById('accGroup');
          const card = grp.querySelector('.acc-card');
          const hist = document.getElementById('forecastHistory');
          const verdict = grp.querySelector('.acc-verdict');
          const gc = getComputedStyle(grp), cc = getComputedStyle(card), hc = getComputedStyle(hist);
          const gr = grp.getBoundingClientRect(), hr = hist.getBoundingClientRect();
          const num = v => parseFloat(v) || 0;
          return {
            gBorder: num(gc.borderTopWidth), gShadow: gc.boxShadow !== 'none', gRadius: num(gc.borderTopLeftRadius),
            cBorder: num(cc.borderTopWidth), cShadow: cc.boxShadow !== 'none',
            cBg: cc.backgroundColor, cRadius: num(cc.borderTopLeftRadius),
            histInGroup: hist.closest('#accGroup') === grp && !!verdict,
            histInside: hr.left >= gr.left - 0.5 && hr.right <= gr.right + 0.5 &&
                        hr.top >= gr.top - 0.5 && hr.bottom <= gr.bottom + 0.5,
            histBorderStyle: hc.borderTopStyle, histBorderW: num(hc.borderTopWidth),
            histGap: Math.round(hr.left - gr.left),
            histRightGap: Math.round(gr.right - hr.right),
            overflow: document.documentElement.scrollWidth > window.innerWidth + 1,
            sw: document.documentElement.scrollWidth, vw: window.innerWidth
          };
        });

        check(`${theme} ${w}px 外卡：#accGroup 有边框/阴影/圆角`,
          m.gBorder >= 2 && m.gShadow && m.gRadius > 0,
          `border=${m.gBorder} shadow=${m.gShadow} radius=${m.gRadius}`);
        check(`${theme} ${w}px 内卡：.acc-card 透明无框无阴影`,
          m.cBorder === 0 && !m.cShadow && m.cBg === 'rgba(0, 0, 0, 0)' && m.cRadius === 0,
          `border=${m.cBorder} shadow=${m.cShadow} bg=${m.cBg} radius=${m.cRadius}`);
        check(`${theme} ${w}px 命中记录在卡内：.forecast-history ⊂ #accGroup`,
          m.histInGroup && m.histInside && m.histGap > 0 && m.histRightGap > 0,
          `inGroup=${m.histInGroup} inside=${m.histInside} gapL=${m.histGap} gapR=${m.histRightGap}`);
        check(`${theme} ${w}px 命中记录与判定之间有虚线分隔`,
          m.histBorderStyle === 'dashed' && m.histBorderW >= (theme === 'comic-pop' ? 2 : 1),
          `style=${m.histBorderStyle} width=${m.histBorderW}`);
        check(`${theme} ${w}px 无横向溢出 / 0 报错`, !m.overflow && errs.length === 0,
          `sw=${m.sw} vw=${m.vw} errs=${errs.slice(0, 2).join(' | ')}`);
        await ctx.close();
      }
    }

    // 2) 其他皮肤回归：外层有卡、内层透明，不被本次改动带跑
    for (const theme of ['light', 'dark', 'cyber', 'glass']) {
      const ctx = await b.newContext({ viewport: { width: 360, height: 900 }, serviceWorkers: 'block' });
      await ctx.addInitScript(fakeCapacitorScript);
      const p = await ctx.newPage();
      await p.route('**/mysoft/latest.json*', r => r.fulfill({
        status: 200, contentType: 'application/json',
        body: JSON.stringify({ version: '1.0', versionCode: 100 })
      }));
      await p.goto(`http://127.0.0.1:${PORT}/index.html`, { waitUntil: 'load' });
      await p.waitForTimeout(700);
      await p.evaluate(t => document.documentElement.setAttribute('data-theme', t), theme);
      await p.waitForTimeout(150);
      const m = await p.evaluate(() => {
        const grp = document.getElementById('accGroup');
        const card = grp.querySelector('.acc-card');
        const hist = document.getElementById('forecastHistory');
        const gc = getComputedStyle(grp), cc = getComputedStyle(card);
        const gr = grp.getBoundingClientRect(), hr = hist.getBoundingClientRect();
        return {
          gBorder: parseFloat(gc.borderTopWidth) || 0,
          cBorder: parseFloat(cc.borderTopWidth) || 0,
          histInside: hr.left >= gr.left - 0.5 && hr.right <= gr.right + 0.5 && hr.bottom <= gr.bottom + 0.5
        };
      });
      check(`${theme} 360px 回归：外层有卡、内层无框、命中记录仍在卡内`,
        m.gBorder > 0 && m.cBorder === 0 && m.histInside,
        JSON.stringify(m));
      await ctx.close();
    }

    const pass = results.filter(x => x.ok).length;
    console.log(`\n===== ${pass}/${results.length} PASS =====`);
    process.exitCode = pass === results.length ? 0 : 1;
  } finally {
    await b.close();
    server.close();
  }
});
