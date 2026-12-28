/* v1.71 回归：
 *  1) 终极6 红光只保留左右两条全高光带（去掉上下两边，不压顶栏/底栏导航）
 *  2) 首页长字段收进问号气泡：口径声明 / 实测判定 / 六路明细脚注 / 序列模式剔除提示
 *     —— 页面只留一行短摘要 + 问号按钮，点问号弹出完整说明
 *  3) 新备份数据（715 条）合并重训 4 个 AI 模型并打包进 App
 */
const { chromium } = require('playwright');
const fs = require('fs');
const http = require('http');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const PORT = 8991;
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

(async () => {
  const appjs = fs.readFileSync(path.join(ROOT, 'js/app.js'), 'utf8');
  const css = fs.readFileSync(path.join(ROOT, 'css/style.css'), 'utf8');
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  const meta = JSON.parse(fs.readFileSync(path.join(ROOT, 'ai-models/meta.json'), 'utf8'));

  console.log('\n---- 1. 红光只留左右两条全高 ----');
  const glowRule = (css.match(/\.u6-edge-glow\s*\{[^}]*\}/) || [''])[0];
  check('红光层只声明左右两条渐变（不含 top/bottom）',
    (glowRule.match(/linear-gradient/g) || []).length === 2 && !/to bottom|to top/.test(glowRule),
    (glowRule.match(/linear-gradient/g) || []).length + ' 条');
  check('左右光带为全高（/ 34px 100%）', /left \/ 34px 100%/.test(glowRule) && /right \/ 34px 100%/.test(glowRule));
  check('红光层 z-index 仍低于 topbar/bottom-nav（< 40）', (() => {
    const m = glowRule.match(/z-index:\s*(\d+)/);
    return m && parseInt(m[1], 10) < 40;
  })());
  check('红光层仍 fixed 全屏、不拦截点击', /position:\s*fixed;\s*inset:\s*0;[^}]*pointer-events:\s*none/.test(glowRule));

  console.log('\n---- 2. 首页长字段收进问号气泡（静态） ----');
  check('口径声明容器后跟 qForecastCaveat 气泡正文节点', /id="forecastCaveat"[\s\S]{0,120}id="qForecastCaveat"/.test(html));
  check('实测判定 / 六路脚注 / 剔除提示 的气泡正文节点存在',
    /id="qAccVerdict"/.test(html) && /id="qLaneFoot"/.test(html) && /id="qPatternAudit"/.test(html));
  check('renderForecastCaveat 写入气泡正文并渲染问号按钮',
    /qForecastCaveat/.test(appjs) && /data-q-for="qForecastCaveat"/.test(appjs));
  check('renderAccVerdict 写入气泡正文并渲染问号按钮',
    /qAccVerdict/.test(appjs) && /data-q-for="qAccVerdict"/.test(appjs));
  check('renderLaneTable 脚注改为短句 + 问号，完整说明进 qLaneFoot',
    /qLaneFoot/.test(appjs) && /data-q-for="qLaneFoot"/.test(appjs) && !/条长表示偏离 50% 的幅度（±6pp 充满半侧）.*lane-foot/.test(appjs));
  check('序列模式剔除提示改为短句 + 问号，完整说明进 qPatternAudit',
    /qPatternAudit/.test(appjs) && /data-q-for="qPatternAudit"/.test(appjs));
  check('口径声明短摘要不再含免责长句（「不构成任何投注建议」只在气泡正文里）', (() => {
    const fn = (appjs.match(/function renderForecastCaveat\(source, laneData\) \{[\s\S]*?\n  \}/) || [''])[0];
    const shortAssigns = fn.match(/short\s*=\s*'[^']*'/g) || [];
    return shortAssigns.length >= 2 && shortAssigns.every(s => !/投注建议|概率只表示/.test(s));
  })());
  check('首页问号按钮沿用 help-q 样式且尺寸缩小', /\.forecast-caveat \.help-q[\s\S]{0,80}width:\s*15px/.test(css));
  check('首页问号与文字垂直居中（vertical-align:0，不再用 -3px 下沉）', (() => {
    const rule = (css.match(/\.forecast-caveat \.help-q,[\s\S]{0,200}?\{[^}]*\}/) || [''])[0];
    return /vertical-align:\s*0/.test(rule) && !/vertical-align:\s*-3px/.test(css);
  })());
  check('「我的 → 关于预测系统」行已去掉问号按钮与 qDisclaimer 节点',
    !/class="about-row"/.test(html) && !/qDisclaimer/.test(html) && /id="btnAbout"/.test(html) && !/\.about-row/.test(css));

  console.log('\n---- 3. 新模型（2026-12-28 数据重训） ----');
  check('meta.trainedAt 为 2026-12-28', /^2026-12-28T/.test(meta.trainedAt || ''), meta.trainedAt);
  check('meta.dataFile 为 2026-12-28 合计数据', meta.dataFile === '预测系统合计_2026-12-28.json', meta.dataFile);
  check('训练记录数为 2190（1475 + 715 合并）', meta.dataRecords === 2190, String(meta.dataRecords));
  check('四个模型齐全且都有滚动回测指标', ['size', 'blueodd', 'redodd', 'u6'].every(k => {
    const m = meta.models[k];
    return m && m.eval_method === 'walk-forward' && m.val_forward_n === 1539 && typeof m.val_acc === 'number';
  }));
  check('模型样本 1839 / 39 折（过滤序列 1840）', ['size', 'blueodd', 'redodd', 'u6'].every(k => meta.models[k].samples === 1839 && meta.models[k].val_forward_folds === 39));
  const oldMeta = JSON.parse(fs.readFileSync(path.join(ROOT, 'build-temp/backup-ai-models-v170/meta.json'), 'utf8'));
  check('新模型确实不同于旧模型（trainedAt / dataRecords 变化）',
    oldMeta.trainedAt !== meta.trainedAt && oldMeta.dataRecords !== meta.dataRecords);
  check('四个 slim 模型文件均为 500 棵树', ['size', 'blueodd', 'redodd', 'u6'].every(k => {
    const m = JSON.parse(fs.readFileSync(path.join(ROOT, 'ai-models', 'slim_' + k + '.json'), 'utf8'));
    return m && Array.isArray(m.trees) && m.trees.length === 500;
  }));

  /* ---- 前端行为 ---- */
  const server = await serve();
  const b = await chromium.launch({ headless: true });
  const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
  const p = await ctx.newPage();
  const errs = [];
  p.on('pageerror', e => errs.push('PAGEERROR: ' + e.message));
  p.on('console', m => { if (m.type() === 'error' && !/favicon|404/.test(m.text())) errs.push('CONSOLE: ' + m.text()); });
  await p.route('**/mysoft/latest.json*', r => r.fulfill({
    status: 200, contentType: 'application/json',
    body: JSON.stringify({ version: '1.0', versionCode: 100 })
  }));
  await p.addInitScript(() => {
    const recs = [];
    for (let i = 1; i <= 400; i++) {
      const red = (i * 7) % 10, blue = (i * 3 + 1) % 10;
      const res = red === 6 && red > blue ? 'ultimate6' : (red > blue ? 'redBig' : (blue > red ? 'blueBig' : 'tie'));
      recs.push({ id: 'r' + i, issue: '期 ' + i, time: Date.now() - (400 - i) * 60000, red, blue, result: res, source: 'screen', abnormal: false, note: '' });
    }
    localStorage.setItem('datamonitor.v1', JSON.stringify({ settings: { theme: 'action', color: 'red', forecastTab: 'calc', nextIssue: 401 }, records: recs }));
  });

  try {
    await p.goto(`http://127.0.0.1:${PORT}/index.html`, { waitUntil: 'load' });
    await p.waitForTimeout(1300);

    console.log('\n---- 前端：长字段问号 ----');
    const layout = await p.evaluate(() => {
      const q = s => document.querySelector(s);
      const r = s => { const el = q(s); if (!el) return null; const b = el.getBoundingClientRect(); return { h: Math.round(b.height), txt: (el.innerText || '').replace(/\s+/g, ' ').trim() }; };
      return {
        caveat: r('#forecastCaveat'),
        verdict: r('#accVerdict'),
        laneFoot: r('.lane-foot'),
        qbtns: [...document.querySelectorAll('#forecastBox .help-q')].map(b => b.dataset.qFor),
        qTexts: {
          caveat: (q('#qForecastCaveat') || {}).textContent || '',
          verdict: (q('#qAccVerdict') || {}).textContent || '',
          lane: (q('#qLaneFoot') || {}).textContent || '',
          audit: (q('#qPatternAudit') || {}).textContent || ''
        }
      };
    });
    check('口径声明压到单行（高 ≤ 40px）', layout.caveat && layout.caveat.h <= 40, layout.caveat && (layout.caveat.h + 'px / ' + layout.caveat.txt.slice(0, 50)));
    check('实测判定压到单行（高 ≤ 30px）', layout.verdict && layout.verdict.h <= 30, layout.verdict && (layout.verdict.h + 'px / ' + layout.verdict.txt.slice(0, 50)));
    check('六路脚注为短句（高 ≤ 20px）', layout.laneFoot && layout.laneFoot.h <= 20, layout.laneFoot && (layout.laneFoot.h + 'px / ' + layout.laneFoot.txt.slice(0, 40)));
    check('首页预测区出现 4 个问号按钮（口径 / 判定 / 剔除 / 脚注）',
      ['qForecastCaveat', 'qAccVerdict', 'qPatternAudit', 'qLaneFoot'].every(k => layout.qbtns.includes(k)), layout.qbtns.join(','));
    check('气泡正文含完整说明（口径含「不构成任何投注建议」）',
      /不构成任何投注建议/.test(layout.qTexts.caveat) && layout.qTexts.caveat.length > 60, String(layout.qTexts.caveat.length));
    check('气泡正文：判定含 p 值与 pp 解释', /p=/.test(layout.qTexts.verdict) && /百分点差/.test(layout.qTexts.verdict));
    check('气泡正文：六路脚注含 ±6pp 说明', /±6pp/.test(layout.qTexts.lane));
    check('气泡正文：序列模式剔除含样本外命中与基线', /样本外命中/.test(layout.qTexts.audit), layout.qTexts.audit.slice(0, 40));

    // 问号按钮要和前面的文字垂直居中（中线对齐，误差 ≤ 1px）
    const aligns = await p.evaluate(() => {
      const prevTextRect = (el) => {
        let n = el.previousSibling;
        while (n && n.nodeType !== 3) n = n.previousSibling;
        let target = n;
        if (!target || !target.textContent.trim()) {
          const par = el.parentElement;
          const tw = document.createTreeWalker(par, NodeFilter.SHOW_TEXT);
          let last = null, cur;
          while ((cur = tw.nextNode())) { if (el.contains(cur)) continue; if (cur.textContent.trim()) last = cur; }
          target = last;
        }
        if (!target) return null;
        const rng = document.createRange();
        rng.selectNodeContents(target);
        return rng.getBoundingClientRect();
      };
      const res = {};
      ['#forecastCaveat', '#accVerdict', '#forecastMethods', '.lane-foot'].forEach(sel => {
        const box = document.querySelector(sel);
        const btn = box && box.querySelector('.help-q');
        if (!btn) { res[sel] = null; return; }
        const tr = prevTextRect(btn), br = btn.getBoundingClientRect();
        if (!tr) { res[sel] = null; return; }
        res[sel] = +(((br.top + br.bottom) / 2) - ((tr.top + tr.bottom) / 2)).toFixed(2);
      });
      return res;
    });
    check('问号按钮与前面文字垂直居中（四处偏差均 ≤ 1px）',
      Object.values(aligns).every(v => v !== null && Math.abs(v) <= 1), JSON.stringify(aligns));

    // 「我的 → 关于预测系统」行不再有问号
    const aboutRow = await p.evaluate(() => {
      const row = document.getElementById('btnAbout');
      return row ? { qCount: row.parentElement.querySelectorAll('.help-q').length, hasRow: !!document.querySelector('.about-row') } : null;
    });
    check('我的页「关于预测系统」行没有问号按钮', aboutRow && aboutRow.qCount === 0 && !aboutRow.hasRow, JSON.stringify(aboutRow));

    // 点问号弹出气泡
    await p.click('#forecastCaveat .help-q');
    await p.waitForTimeout(250);
    const tip = await p.evaluate(() => {
      const t = document.querySelector('.badge-tip');
      return t ? { show: t.classList.contains('show'), len: (t.textContent || '').length, txt: t.textContent || '' } : null;
    });
    check('点口径问号：弹出气泡且正文为完整说明', tip && tip.show && tip.len > 60 && /不构成任何投注建议/.test(tip.txt), tip && (tip.len + ' 字'));
    await p.click('body');
    await p.waitForTimeout(200);
    const hidden = await p.evaluate(() => {
      const t = document.querySelector('.badge-tip');
      return !t || !t.classList.contains('show');
    });
    check('点空白处：气泡收起', hidden);

    console.log('\n---- 前端：红光左右两条全高 ----');
    const glowInfo = await p.evaluate(() => {
      const el = document.getElementById('u6EdgeGlow');
      const cs = getComputedStyle(el);
      el.classList.add('on');
      const r = el.getBoundingClientRect();
      return {
        bgCount: (cs.backgroundImage.match(/linear-gradient/g) || []).length,
        hasTB: /to bottom|to top/.test(cs.backgroundImage),
        w: Math.round(r.width), h: Math.round(r.height),
        vw: window.innerWidth, vh: window.innerHeight
      };
    });
    check('红光层只渲染左右两条渐变', glowInfo.bgCount === 2 && !glowInfo.hasTB, glowInfo.bgCount + ' 条');
    check('红光层覆盖整屏（左右全高）', glowInfo.w === glowInfo.vw && glowInfo.h === glowInfo.vh,
      glowInfo.w + 'x' + glowInfo.h + ' / ' + glowInfo.vw + 'x' + glowInfo.vh);

    // 顶栏/底栏像素：红光开/关一致
    const shotTop = async () => (await p.screenshot({ clip: { x: 190, y: 20, width: 8, height: 8 } })).toString('base64');
    const shotBottom = async () => (await p.screenshot({ clip: { x: 190, y: 800, width: 8, height: 8 } })).toString('base64');
    const onTop = await shotTop(), onBot = await shotBottom();
    await p.evaluate(() => { document.getElementById('u6EdgeGlow').classList.remove('on'); });
    await p.waitForTimeout(600);
    const offTop = await shotTop(), offBot = await shotBottom();
    check('红光开启不影响顶栏像素', onTop === offTop);
    check('红光开启不影响底栏像素', onBot === offBot);

    // 左右边缘应有红光（开时与关时不同）
    const shotLeft = async () => (await p.screenshot({ clip: { x: 4, y: 400, width: 6, height: 6 } })).toString('base64');
    const leftOff = await shotLeft();
    await p.evaluate(() => { document.getElementById('u6EdgeGlow').classList.add('on'); });
    await p.waitForTimeout(600);
    const leftOn = await shotLeft();
    check('左右边缘确实显示红光（开/关像素不同）', leftOff !== leftOn);

    console.log('\n---- 前端：新模型加载与 AI 页签 ----');
    const ai = await p.evaluate(async () => {
      const A = window.AIPredict;
      await A.init();
      const st = window.Store.state;
      const f = A.forecast(st);
      const mi = A.modelInfo();
      return {
        ready: mi.ready,
        items: mi.items.map(x => ({ key: x.key, loaded: x.loaded, samples: x.samples, acc: x.acc })),
        pick: f && f.pick,
        sideProb: f && f.sideProb,
        err: mi.error
      };
    });
    check('新模型加载就绪（4 个都 loaded）', ai.ready && ai.items.length === 4 && ai.items.every(x => x.loaded), ai.items.map(x => x.key + ':' + x.loaded).join(','));
    check('模型元数据样本数为 1839（新数据）', ai.items.every(x => x.samples === 1839), ai.items.map(x => x.samples).join(','));
    check('新模型可推理出预测方向', ai.pick === 'red' || ai.pick === 'blue', ai.pick + ' ' + JSON.stringify(ai.sideProb));

    await p.click('#forecastTabs .ftab[data-ftab="ai"]');
    await p.waitForTimeout(500);
    const aiTab = await p.evaluate(() => ({
      active: [...document.querySelectorAll('#forecastTabs .ftab')].map(b => b.dataset.ftab + ':' + b.classList.contains('active')),
      badge: (document.getElementById('forecastBadge') || {}).textContent,
      caveat: (document.getElementById('forecastCaveat') || {}).innerText || ''
    }));
    check('AI 页签可切换且徽章为 XGBoost', aiTab.active.join(',') === 'calc:false,ai:true' && aiTab.badge === 'XGBoost', aiTab.active.join(','));
    check('AI 页签口径声明为单行摘要 + 问号', /XGBoost/.test(aiTab.caveat) && aiTab.caveat.includes('?') && aiTab.caveat.length < 60, aiTab.caveat.slice(0, 50));

    check('页面无 JS 错误（全程）', errs.length === 0, errs.join(' | '));

    const pass = results.filter(r => r.ok).length;
    console.log(`\n${pass}/${results.length} 项通过`);
    if (pass !== results.length) process.exitCode = 1;
  } finally {
    await b.close();
    server.close();
  }
})();
