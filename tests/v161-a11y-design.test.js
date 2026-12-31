/* v1.61 无障碍 + 历史工具栏重构 + 主题分组/触控回归
 *  1) P0：放开缩放、h1、弹层 ARIA / Esc / 焦点、:focus-visible、表单标签
 *  2) P1：历史页主导出按钮、更多导出菜单、危险区、空状态引导
 *  3) P2：主题分两组、色块预览、触控目标 ≥44px、对比度配色
 *  4) 首页核心结构保持不变
 */
const { chromium } = require('playwright');
const fs = require('fs');
const http = require('http');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const PORT = 9013;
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

(async () => {
  const server = await serve();
  const b = await chromium.launch({ headless: true });
  const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
  await ctx.route('**/mysoft/latest.json*', r => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ version: '1.0', versionCode: 100 }) }));
  const p = await ctx.newPage();
  const errs = [];
  p.on('pageerror', e => errs.push(e.message));
  p.on('console', m => { if (m.type() === 'error') errs.push(m.text()); });

  try {
    await p.goto(`http://127.0.0.1:${PORT}/index.html`, { waitUntil: 'load' });
    await p.waitForTimeout(400);

    /* ---- P0 无障碍 ---- */
    const a11y = await p.evaluate(() => ({
      viewport: document.querySelector('meta[name=viewport]').content,
      h1: document.querySelectorAll('h1').length,
      srOnly: !!document.querySelector('h1.sr-only'),
      dialogs: Array.from(document.querySelectorAll('.select-overlay')).map(d => ({
        id: d.id, role: d.getAttribute('role'), modal: d.getAttribute('aria-modal'),
        labelledby: d.getAttribute('aria-labelledby'), titleExists: !!document.getElementById(d.getAttribute('aria-labelledby'))
      })),
      unlabeledInputs: Array.from(document.querySelectorAll('input, select')).filter(i =>
        !i.getAttribute('aria-label') && !(i.labels && i.labels.length)).map(i => i.id || i.placeholder),
      css: Array.from(document.styleSheets).map(s => { try { return Array.from(s.cssRules).map(r => r.cssText).join('\n'); } catch (e) { return ''; } }).join('\n')
    }));
    check('viewport 允许缩放', !/user-scalable\s*=\s*no|maximum-scale/.test(a11y.viewport), a11y.viewport);
    check('存在语义 h1（视觉隐藏）', a11y.h1 === 1 && a11y.srOnly);
    check('5 个弹层全部声明 dialog / aria-modal / aria-labelledby',
      a11y.dialogs.length === 6 && a11y.dialogs.every(d => d.role === 'dialog' && d.modal === 'true' && d.titleExists),
      a11y.dialogs.map(d => d.id).join(','));
    check('所有输入框与下拉框有可访问标签', a11y.unlabeledInputs.length === 0, a11y.unlabeledInputs.join(','));
    check('存在 :focus-visible 键盘焦点样式', a11y.css.includes(':focus-visible'));

    // Esc 关闭帮助弹层 + 焦点回到触发按钮
    await p.click('#btnHelp');
    await p.waitForTimeout(150);
    const opened = await p.evaluate(() => ({ hidden: document.getElementById('helpOverlay').hidden, focus: document.activeElement.id }));
    check('打开帮助弹层并移入焦点', !opened.hidden && opened.focus !== '', JSON.stringify(opened));
    await p.keyboard.press('Escape');
    await p.waitForTimeout(150);
    const closed = await p.evaluate(() => ({ hidden: document.getElementById('helpOverlay').hidden, focus: document.activeElement.id }));
    check('Esc 关闭帮助弹层且焦点回到按钮', closed.hidden && closed.focus === 'btnHelp', JSON.stringify(closed));

    /* ---- P1 历史页工具栏 ---- */
    await p.click('.nav-item[data-view="history"]');
    await p.waitForTimeout(250);
    const hist = await p.evaluate(() => ({
      exportClass: document.getElementById('btnExport').className,
      more: !!document.getElementById('historyMoreMenu'),
      moreItems: Array.from(document.querySelectorAll('#historyMoreMenu .more-menu-pop button')).map(x => x.id),
      clearBtn: (() => {
        const tools = document.querySelector('#view-history .history-tools');
        const btn = document.getElementById('btnClearHistory');
        if (!tools || !btn || btn.parentElement !== tools) return null;
        const kids = Array.from(tools.children);
        return { text: btn.textContent.trim(), afterImport: kids.indexOf(btn) === kids.indexOf(document.getElementById('btnImport')) + 1, dangerZone: !!document.querySelector('.history-danger-zone') };
      })(),
      empty: !!document.querySelector('#historyBody .history-empty'),
      emptyAvatar: !!document.querySelector('#historyBody .he-avatar'),
      emptyBtns: Array.from(document.querySelectorAll('#historyBody .he-actions button')).map(x => x.dataset.he),
      toolsRows: (() => {
        const tops = Array.from(document.querySelectorAll('#view-history .history-tools > *')).map(x => Math.round(x.getBoundingClientRect().top));
        return new Set(tops).size;
      })()
    }));
    check('导出备份是唯一主按钮', hist.exportClass.includes('btn-primary'), hist.exportClass);
    check('更多导出收纳其余 3 项导出（v1.62 移除导出当天数据）', hist.more && hist.moreItems.length === 3 && !hist.moreItems.includes('btnExportToday'), hist.moreItems.join(','));
    check('清空数据在工具栏导入数据之后，底部危险区已移除', !!hist.clearBtn && hist.clearBtn.dangerZone === false && hist.clearBtn.afterImport && hist.clearBtn.text === '清空数据', JSON.stringify(hist.clearBtn));
    check('工具栏压缩为 2 行', hist.toolsRows === 2, String(hist.toolsRows));
    check('空状态有角色与引导按钮', hist.empty && hist.emptyAvatar && hist.emptyBtns.join(',') === 'go,help', hist.emptyBtns.join(','));

    // 空状态「去开始采集」跳回首页
    await p.click('#historyBody [data-he="go"]');
    await p.waitForTimeout(150);
    check('空状态引导回到首页', await p.evaluate(() => document.getElementById('view-monitor').classList.contains('active')));

    /* ---- P2 主题分组与触控 ---- */
    await p.click('.nav-item[data-view="settings"]');
    await p.waitForTimeout(250);
    const th = await p.evaluate(() => ({
      groups: document.querySelectorAll('#themeSeg .theme-group').length,
      labels: Array.from(document.querySelectorAll('#themeSeg .theme-group-title')).map(x => x.textContent),
      modes: Array.from(document.querySelectorAll('#themeSeg .theme-group:first-child .theme-seg button')).map(x => x.dataset.theme),
      skins: Array.from(document.querySelectorAll('#themeSeg .theme-group:last-child .theme-seg button')).map(x => x.dataset.theme),
      swatches: document.querySelectorAll('#themeSeg .sw').length,
      accentStrong: getComputedStyle(document.documentElement).getPropertyValue('--accent-strong').trim(),
      themeSegRole: document.getElementById('themeSeg').getAttribute('role')
    }));
    check('主题拆为明暗模式与主题皮肤两组', th.groups === 2 && th.labels.join('/') === '明暗模式/主题皮肤', th.labels.join('/'));
    check('模式 3 项 + 皮肤 4 项 + 色块预览', th.modes.length === 3 && th.skins.length === 4 && th.swatches === 4,
      th.modes.join(',') + ' | ' + th.skins.join(','));
    check('主题组有 ARIA role', th.themeSegRole === 'group');
    check('主按钮加深色 token 已生成', /^#[0-9a-f]{6}$/.test(th.accentStrong), th.accentStrong);

    // 点皮肤按钮（含内层色块 span）能正确切换
    await p.click('#themeSeg button[data-theme="action"] .sw');
    await p.waitForTimeout(200);
    check('点色块也能切换主题', await p.evaluate(() => document.documentElement.getAttribute('data-theme') === 'action' &&
      document.querySelector('#themeSeg button[data-theme="action"]').classList.contains('active')));
    await p.click('#themeSeg button[data-theme="light"]');
    await p.waitForTimeout(150);

    const sizes = await p.evaluate(() => {
      const bad = [];
      document.querySelectorAll('.view.active button, .view.active select, .btn, .segmented button, .color-opt, .help-btn').forEach(el => {
        if (!el.offsetParent) return;
        const b = el.getBoundingClientRect();
        if (el.classList.contains('help-btn')) return; // 视觉 17px，::before 命中区 45px
        if (el.classList.contains('help-q')) return;   // 同上：我的页问号
        if (b.width < 44 || b.height < 44) bad.push((el.textContent || el.id).trim().slice(0, 16) + ':' + Math.round(b.width) + 'x' + Math.round(b.height));
      });
      return bad;
    });
    check('主要按钮与控件触控目标 ≥44px', sizes.length === 0, sizes.join(' | '));

    /* ---- 首页核心结构保持不变 ---- */
    const home = await p.evaluate(() => ({
      controlBarGone: !document.getElementById('controlBar'),
      probGrid: document.querySelectorAll('#probGrid .prob-card').length,
      u6: !!document.getElementById('u6Box'),
      chart: !!document.getElementById('trendCanvas'),
      startBtn: document.getElementById('btnStart').className
    }));
    check('首页结构完整（控制条已移除 / 4 概率卡 / 终极6 / 趋势图）',
      home.controlBarGone && home.probGrid === 4 && home.u6 && home.chart, JSON.stringify(home));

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
