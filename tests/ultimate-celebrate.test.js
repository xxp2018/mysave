/* 终极6 命中特效回归：短暂震动 + 3 秒满强度 + 3 秒后逐渐消失
 *  1) 时长常量与原生/浏览器震动调用
 *  2) 文字在 3 秒保持期不消失、3 秒后渐隐、5 秒后收尾隐藏
 *  3) CSS 不再用 1.8s 动画覆盖 JS 渐隐
 */
const { chromium } = require('playwright');
const fs = require('fs');
const http = require('http');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const PORT = 8956;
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
  const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
  await ctx.addInitScript(() => {
    window.__vibes = [];
    navigator.vibrate = function (v) { window.__vibes.push(v); return true; };
  });
  const p = await ctx.newPage();
  const errs = [];
  p.on('pageerror', e => errs.push(e.message));
  p.on('console', m => { if (m.type() === 'error') errs.push(m.text()); });

  try {
    await p.goto(`http://127.0.0.1:${PORT}/index.html`, { waitUntil: 'load' });
    await p.waitForTimeout(400);

    const cfg = await p.evaluate(() => ({
      hold: window.Celebrate && window.Celebrate.HOLD_MS,
      fade: window.Celebrate && window.Celebrate.FADE_MS,
      vibe: window.Celebrate && window.Celebrate.VIBRATE_MS,
      nativeVibrate: !!(window.NativeCapture && window.NativeCapture.vibrate)
    }));
    check('保持 3 秒', cfg.hold === 3000, String(cfg.hold));
    check('渐隐 2 秒', cfg.fade === 2000, String(cfg.fade));
    check('短震 180ms', cfg.vibe === 180, String(cfg.vibe));
    check('NativeCapture.vibrate 已暴露', cfg.nativeVibrate);

    await p.evaluate(() => window.Celebrate.fire());
    await p.waitForTimeout(120);
    const t0 = await p.evaluate(() => ({
      vibes: window.__vibes.slice(),
      canvas: getComputedStyle(document.getElementById('fxCanvas')).display,
      textAnim: getComputedStyle(document.getElementById('fxText')).animationName
    }));
    check('触发一次短暂震动', t0.vibes.length === 1 && t0.vibes[0] === 180, JSON.stringify(t0.vibes));
    check('特效画布已显示', t0.canvas === 'block', t0.canvas);
    check('文字不再被 CSS 动画覆盖', t0.textAnim === 'none', t0.textAnim);

    await p.waitForTimeout(1100); // 约 1.2s：保持期
    const t1 = await p.evaluate(() => ({
      opacity: parseFloat(document.getElementById('fxText').style.opacity),
      canvas: getComputedStyle(document.getElementById('fxCanvas')).display
    }));
    check('3 秒保持期内文字不消失', t1.opacity > 0.95 && t1.canvas === 'block', String(t1.opacity));

    await p.waitForTimeout(2400); // 约 3.6s：渐隐中
    const t2 = await p.evaluate(() => ({
      opacity: parseFloat(document.getElementById('fxText').style.opacity),
      canvas: getComputedStyle(document.getElementById('fxCanvas')).display
    }));
    check('3 秒后文字开始逐渐消失', t2.opacity > 0.05 && t2.opacity < 0.95, String(t2.opacity));
    check('渐隐期画布仍在绘制', t2.canvas === 'block', t2.canvas);

    await p.waitForTimeout(1900); // 约 5.5s：收尾
    const t3 = await p.evaluate(() => ({
      opacity: parseFloat(document.getElementById('fxText').style.opacity),
      canvas: getComputedStyle(document.getElementById('fxCanvas')).display
    }));
    check('5 秒后特效完全消失', t3.opacity === 0 && t3.canvas === 'none', t3.opacity + '/' + t3.canvas);

    /* ---- 静态检查 ---- */
    const pluginSrc = fs.readFileSync(path.join(ROOT, 'android/app/src/main/java/com/example/datamonitor/ScreenCapturePlugin.java'), 'utf8');
    check('原生 vibrate 插件方法存在', /@PluginMethod\s+public void vibrate\(PluginCall call\)/.test(pluginSrc));
    check('原生适配 Android 12+ VibratorManager', pluginSrc.includes('VibratorManager'));
    const cssSrc = fs.readFileSync(path.join(ROOT, 'css/style.css'), 'utf8');
    check('已移除 1.8s fxPop 动画', !cssSrc.includes('fxPop 1.8s'));
    const nativeSrc = fs.readFileSync(path.join(ROOT, 'js/native.js'), 'utf8');
    check('native.js 有原生震动与回退', nativeSrc.includes("call('vibrate'") && nativeSrc.includes('navigator.vibrate'));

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
