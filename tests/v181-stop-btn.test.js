/* v1.81 回归：全部 6 个皮肤（浅色 / 深色 / 赛博 / 液态玻璃 / 蜡笔小新 / 漫画波点）下，
 * 顶栏「停止」按钮必须一眼可见——不再和旁边的「选区 / 开始」混成一片。
 *
 * 断言（每个皮肤 × 320/360/390）：
 *  1. 可用态为彩色实底（不是 --panel-2 灰底）：字/底对比 ≥ 4.5（WCAG AA）
 *  2. 与顶栏背景有区分：底/顶栏对比 ≥ 2.0，或按钮自带描边/投影（两个皮肤深底红按钮即靠描边+硬投影）
 *  3. 图标与文字同色（fill 用 currentColor 或显式同色），且按钮有描边或阴影（不是裸块）
 *  4. 与「开始」按钮（采集中态）不同色，避免两个按钮糊在一起
 *  5. 三档宽度无横向溢出、文字不裁切、0 JS 报错
 *  6. 禁用态仍保留 .45 透明度（不把禁用态做成和可用态一样醒目）
 */
const { chromium } = require('playwright');
const fs = require('fs');
const http = require('http');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const PORT = 9067;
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

server.listen(PORT, '127.0.0.1', async () => {
  const b = await chromium.launch({ headless: true });
  try {
    for (const theme of ['light', 'dark', 'cyber', 'glass', 'action', 'comic-pop']) {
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
        await p.waitForTimeout(600);
        await p.evaluate(t => document.documentElement.setAttribute('data-theme', t), theme);

        // 先量禁用态（默认未采集）：应仍压暗
        await p.waitForTimeout(250);
        const dis = await p.evaluate(() => {
          const s = document.getElementById('btnStop');
          return { disabled: s.disabled, op: parseFloat(getComputedStyle(s).opacity) };
        });

        // 采集中态：开始按钮 is-running、停止可用
        await p.evaluate(() => {
          document.getElementById('btnStart').classList.add('is-running');
          document.getElementById('btnStop').disabled = false;
        });
        await p.waitForTimeout(400);   // 等 opacity / color 过渡（.15s）走完

        const m = await p.evaluate(() => {
          const s = document.getElementById('btnStop');
          const st = document.getElementById('btnStart');
          const tb = document.getElementById('topbar');
          const cs = getComputedStyle(s), cst = getComputedStyle(st), ctb = getComputedStyle(tb);
          const icon = s.querySelector('svg');
          const ci = icon ? getComputedStyle(icon) : null;
          const lbl = s.querySelector('span');
          const rg = document.createRange();
          if (lbl) rg.selectNodeContents(lbl);
          const sr = s.getBoundingClientRect(), str = st.getBoundingClientRect();
          return {
            bg: cs.backgroundColor, bgImg: cs.backgroundImage, color: cs.color,
            borderW: parseFloat(cs.borderTopWidth) || 0, borderC: cs.borderTopColor,
            shadow: cs.boxShadow !== 'none', op: parseFloat(cs.opacity),
            iconFill: ci ? ci.fill : '', iconColor: ci ? ci.color : '',
            startBg: cst.backgroundColor, startBgImg: cst.backgroundImage,
            topBg: ctb.backgroundColor,
            overflow: document.documentElement.scrollWidth > window.innerWidth + 1,
            sw: document.documentElement.scrollWidth, vw: window.innerWidth,
            clip: lbl ? lbl.scrollWidth > lbl.clientWidth + 1 : true,
            w: Math.round(sr.width), h: Math.round(sr.height),
            sameH: Math.abs(sr.height - str.height) < 0.6
          };
        });

        // 颜色解析：rgba 叠加到父背景（顶栏）上
        const parse = s => {
          const mm = s.match(/rgba?\(([^)]+)\)/);
          if (!mm) return null;
          const v = mm[1].split(',').map(x => parseFloat(x));
          return [v[0], v[1], v[2], v.length > 3 ? v[3] : 1];
        };
        const over = (fg, bg) => [fg[0] * fg[3] + bg[0] * (1 - fg[3]), fg[1] * fg[3] + bg[1] * (1 - fg[3]), fg[2] * fg[3] + bg[2] * (1 - fg[3]), 1];
        const lum = c => { const f = v => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }; return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2]); };
        const contrast = (a, b) => { const x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
        const hex = c => '#' + c.slice(0, 3).map(v => Math.round(v).toString(16).padStart(2, '0')).join('');

        const top = parse(m.topBg);
        const pageBg = [255, 255, 255, 1];
        const topEff = top[3] < 1 ? over(top, pageBg) : top;
        const btnBg = parse(m.bg);
        const btnEff = btnBg[3] < 1 ? over(btnBg, topEff) : btnBg;
        const txt = parse(m.color);
        const txtOnBtn = txt[3] < 1 ? over(txt, btnEff) : txt;
        const cTxt = contrast(txtOnBtn, btnEff);
        const cBtnTop = contrast(btnEff, topEff);
        // 开始按钮底色（可能是渐变）：优先从 backgroundImage 里取第一个色标（#hex 或 rgb()），否则用 backgroundColor
        let startHex = '';
        if (m.startBgImg && m.startBgImg !== 'none') {
          const hm = m.startBgImg.match(/#[0-9a-fA-F]{6}/);
          const rm = m.startBgImg.match(/rgba?\([^)]+\)/);
          if (hm) startHex = hm[0].toLowerCase();
          else if (rm) startHex = hex(parse(rm[0]));
        } else if (parse(m.startBg)) {
          startHex = hex(parse(m.startBg));
        }

        check(`${theme} ${w}px 停止按钮为彩色实底（非灰底），白/深字对比 ≥ 4.5`,
          cTxt >= 4.5 && hex(btnEff) !== '#f8f9fc' && hex(btnEff) !== '#202532',
          `bg=${hex(btnEff)} color=${hex(txt)} 字/底=${cTxt.toFixed(2)}`);
        check(`${theme} ${w}px 与顶栏有区分：底/顶栏 ≥ 2.0 或自带描边+投影`,
          cBtnTop >= 2.0 || (m.borderW > 0 && m.shadow),
          `底/顶栏=${cBtnTop.toFixed(2)} border=${m.borderW} shadow=${m.shadow}`);
        check(`${theme} ${w}px 图标与文字同色、按钮有描边或阴影`,
          m.iconFill === m.color && (m.borderW > 0 || m.shadow),
          `iconFill=${m.iconFill} color=${m.color} border=${m.borderW} shadow=${m.shadow}`);
        check(`${theme} ${w}px 与「开始」按钮不同色`,
          hex(btnEff) !== startHex,
          `stop=${hex(btnEff)} start=${startHex}`);
        check(`${theme} ${w}px 无溢出 / 文字不裁切 / 与开始同高 / 0 报错`,
          !m.overflow && !m.clip && m.sameH && errs.length === 0,
          `sw=${m.sw} vw=${m.vw} clip=${m.clip} sameH=${m.sameH} errs=${errs.slice(0, 2).join(' | ')}`);
        check(`${theme} ${w}px 禁用态仍压暗（opacity ≈ .45）`,
          dis.disabled && Math.abs(dis.op - 0.45) < 0.02,
          `disabled=${dis.disabled} op=${dis.op}`);

        await ctx.close();
      }
    }
    const pass = results.filter(x => x.ok).length;
    console.log(`\n===== ${pass}/${results.length} PASS =====`);
    process.exitCode = pass === results.length ? 0 : 1;
  } finally {
    await b.close();
    server.close();
  }
});
