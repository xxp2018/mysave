/* ============ fire.js — 「命中」文字火焰特效 ============
 * 特性：
 *  - 透明特效层（fixed 全屏 canvas，pointer-events:none），只画光，不遮挡、不拦点击；
 *  - 火焰贴着文字上沿与左右边缘生成，不带动文字位移/变形（文字是 DOM，Canvas 只叠加光效）；
 *  - 燃烧 3 秒后进入渐弱：点火量递减、火星继续上飘，最后整体淡出熄灭；
 *  - 低端设备（核心数 ≤4 / 内存 ≤3GB）自动降低粒子数并把帧率压到 30；
 *  - 系统开启「减弱动态效果」（prefers-reduced-motion）时直接不播动画。
 */
(function (global) {
  'use strict';

  var canvas = null, ctx = null, raf = 0, anchors = [];
  var sprites = null, lastT = 0, vw = 0, vh = 0;
  var MAX_PARTS = 150, FPS_CAP = 60, LOW = false;

  function prefersReduced() {
    try {
      return !!(global.matchMedia && global.matchMedia('(prefers-reduced-motion: reduce)').matches);
    } catch (e) { return false; }
  }

  function isLowEnd() {
    var cores = navigator.hardwareConcurrency || 0;
    var mem = navigator.deviceMemory || 0;
    if (cores && cores <= 4) return true;
    if (mem && mem <= 3) return true;
    return false;
  }

  /** 预渲染发光精灵：additive 叠加时只需 drawImage，比逐帧建渐变省很多 */
  function makeSprite(rgb) {
    var d = 64, c = document.createElement('canvas');
    c.width = c.height = d;
    var g = c.getContext('2d');
    var grd = g.createRadialGradient(d / 2, d / 2, 0, d / 2, d / 2, d / 2);
    grd.addColorStop(0, 'rgba(' + rgb + ',1)');
    grd.addColorStop(0.35, 'rgba(' + rgb + ',0.62)');
    grd.addColorStop(0.7, 'rgba(' + rgb + ',0.18)');
    grd.addColorStop(1, 'rgba(' + rgb + ',0)');
    g.fillStyle = grd;
    g.fillRect(0, 0, d, d);
    return c;
  }

  function init() {
    if (canvas) return true;
    var body = document.body || document.documentElement;
    canvas = document.createElement('canvas');
    canvas.id = 'fireCanvas';
    body.appendChild(canvas);
    ctx = canvas.getContext('2d');
    sprites = {
      core: makeSprite('255,248,206'),   // 火心：近白偏黄
      hot: makeSprite('255,150,42'),     // 火舌：橙红
      ember: makeSprite('212,38,24')     // 火尾/辉光：火红
    };
    LOW = isLowEnd();
    MAX_PARTS = LOW ? 70 : 150;
    FPS_CAP = LOW ? 30 : 60;
    resize();
    global.addEventListener('resize', resize);
    return true;
  }

  function resize() {
    if (!canvas) return;
    var dpr = LOW ? 1 : Math.min(2, global.devicePixelRatio || 1);
    var w = global.innerWidth, h = global.innerHeight;
    vw = w; vh = h;
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    canvas.style.width = w + 'px';
    canvas.style.height = h + 'px';
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  function rectOf(el, prev) {
    try {
      if (el && el.isConnected) {
        var r = el.getBoundingClientRect();
        if (r.width >= 2 && r.height >= 2) {
          return { l: r.left, t: r.top, r: r.right, b: r.bottom, w: r.width, h: r.height };
        }
      }
    } catch (e) { /* 元素已被重渲染替换 */ }
    return prev;
  }

  /**
   * 在某个元素上方点火。
   * opts.burn 燃烧时长(ms) 默认 3000；opts.fade 渐弱时长(ms) 默认 1400。
   * 返回 true 表示已开播，false 表示被降级关闭（减弱动效 / 元素不可用）。
   */
  function ignite(el, opts) {
    if (!el || prefersReduced()) return false;
    var r = rectOf(el, null);
    if (!r) return false;
    if (!init()) return false;

    var a = {
      el: el,
      rect: r,
      t0: (global.performance && performance.now) ? performance.now() : Date.now(),
      burn: (opts && opts.burn) || 3000,
      fade: (opts && opts.fade) || 1400,
      parts: [],
      acc: 0,
      seed: Math.random() * 100
    };
    anchors.push(a);
    while (anchors.length > 3) anchors.shift();   // 同时最多 3 处，防止叠加卡顿
    if (!raf) { lastT = 0; raf = global.requestAnimationFrame(loop); }
    return true;
  }

  function spawn(a, intensity, dt) {
    var rect = a.rect;
    if (!rect) return;
    var perSec = (LOW ? 170 : 340) * intensity;
    a.acc += perSec * dt / 1000;
    var n = Math.floor(a.acc);
    if (n <= 0) return;
    a.acc -= n;

    var unit = Math.max(8, rect.h) / 16;   // 字号越大，火苗越快越高
    for (var i = 0; i < n; i++) {
      var m = Math.random(), x, y;
      if (m < 0.62) {                       // 上沿：主力火焰
        x = rect.l + Math.random() * rect.w;
        y = rect.t - 2 + Math.random() * 2;          // 贴着文字上沿点火，不压字
      } else if (m < 0.81) {                // 左侧边缘
        x = rect.l - 1 + Math.random() * 2;
        y = rect.t + Math.random() * rect.h * 0.75;  // 沿左边缘向上舔
      } else {                              // 右侧边缘
        x = rect.r - 1 + Math.random() * 2;
        y = rect.t + Math.random() * rect.h * 0.75;
      }
      var spark = Math.random() < 0.12;     // 少量火星
      a.parts.push({
        x: x, y: y,
        vx: (Math.random() - 0.5) * 0.22 * unit,
        vy: -(0.34 + Math.random() * 0.56) * unit,
        life: 1,
        decay: spark ? (0.006 + Math.random() * 0.005) : (0.020 + Math.random() * 0.014),
        r: spark ? (0.8 + Math.random() * 1.0) : (1.5 + Math.random() * 2.3),
        spark: spark,
        seed: Math.random() * 100
      });
    }
    // 粒子总量封顶：超了就丢最早的
    if (a.parts.length > MAX_PARTS) a.parts.splice(0, a.parts.length - MAX_PARTS);
  }

  function drawAnchor(a, intensity, dt, now) {
    var rect = a.rect, step = dt / 16.7;
    var cx = rect.l + rect.w / 2, cy = rect.t + rect.h * 0.25;

    // 1) 柔和辉光：文字上方一层暖红，营造「在烧」的氛围
    ctx.globalAlpha = 0.16 * intensity;
    var gw = Math.max(rect.w * 1.7, 24);
    ctx.drawImage(sprites.ember, cx - gw, rect.t - gw * 0.85 + 2, gw * 2, gw * 2);

    // 2) 火心高光：贴着文字上沿的一团亮
    ctx.globalAlpha = 0.20 * intensity;
    var cw = Math.max(rect.w * 1.05, 14);
    ctx.drawImage(sprites.hot, cx - cw, rect.t - cw * 0.55, cw * 2, cw * 1.5);

    // 3) 火焰主体：3 团原地摇曳的大火舌（只晃光效，不带动文字）
    var ph0 = now * 0.006 + a.seed;
    for (var k = 0; k < 3; k++) {
      var ph = ph0 + k * 2.1;
      var lx = cx + Math.sin(ph) * rect.w * 0.20 + (k - 1) * rect.w * 0.17;
      var ly = rect.t - Math.max(4, rect.h * 0.22) + Math.cos(ph * 1.3) * 2;
      var lw = Math.max(10, rect.w * (0.92 - k * 0.14));
      var lh = lw * (1.24 + 0.26 * Math.sin(ph * 0.9));
      ctx.globalAlpha = (0.19 + 0.06 * Math.sin(ph * 1.7)) * intensity;
      ctx.drawImage(k === 1 ? sprites.core : sprites.hot, lx - lw / 2, ly - lh * 0.74, lw, lh);
    }

    // 4) 火苗粒子：普通混合更保色（叠加在浅色底上会被冲淡），透明度控制到不糊字
    ctx.globalCompositeOperation = 'source-over';
    for (var i = a.parts.length - 1; i >= 0; i--) {
      var p = a.parts[i];
      p.life -= p.decay * step * (intensity < 0.35 ? 1.5 : 1);   // 渐弱阶段熄灭更快
      p.vy -= 0.006 * step;                                       // 热浮力：越升越快
      p.vx += Math.sin(now * 0.0042 + p.seed) * 0.014 * step;     // 摇曳
      p.vx *= 0.992;
      p.x += p.vx * step;
      p.y += p.vy * step;
      if (p.life <= 0) { a.parts.splice(i, 1); continue; }

      var sp = p.spark ? sprites.core : (p.life > 0.70 ? sprites.core
        : (p.life > 0.36 ? sprites.hot : sprites.ember));
      var size = p.r * (p.spark ? 2.4 : 3.0) * (0.72 + 0.5 * (1 - p.life));
      var sw = p.spark ? size : size * 0.92;
      var sh = p.spark ? size : size * 2.05;   // 竖向拉长 = 火舌形状
      ctx.globalAlpha = Math.min(1, p.life * (p.spark ? 1.0 : 0.80)) * intensity;
      ctx.drawImage(sp, p.x - sw / 2, p.y - sh * 0.62, sw, sh);
    }
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'lighter';
  }

  function loop(now) {
    raf = 0;
    if (!anchors.length) { if (ctx) ctx.clearRect(0, 0, vw, vh); return; }
    now = now || ((global.performance && performance.now) ? performance.now() : Date.now());

    var minDelta = 1000 / FPS_CAP;
    if (lastT && now - lastT < minDelta * 0.9) { raf = global.requestAnimationFrame(loop); return; }
    var dt = lastT ? Math.min(50, now - lastT) : 16.7;
    lastT = now;

    ctx.clearRect(0, 0, vw, vh);
    ctx.globalCompositeOperation = 'lighter';

    for (var i = anchors.length - 1; i >= 0; i--) {
      var a = anchors[i];
      var age = now - a.t0;
      if (age >= a.burn + a.fade) { anchors.splice(i, 1); continue; }
      a.rect = rectOf(a.el, a.rect);

      // 燃烧期轻微抖动，渐弱期线性降到 0
      var intensity = age < a.burn
        ? (0.88 + 0.12 * Math.sin(age * 0.011 + a.seed) + 0.04 * Math.sin(age * 0.05 + a.seed))
        : Math.max(0, 1 - (age - a.burn) / a.fade);
      if (intensity > 1) intensity = 1;

      spawn(a, intensity, dt);
      drawAnchor(a, intensity, dt, now);
    }

    ctx.globalCompositeOperation = 'source-over';
    if (anchors.length) raf = global.requestAnimationFrame(loop);
    else { lastT = 0; ctx.clearRect(0, 0, vw, vh); }
  }

  /** 立刻熄灭全部火焰（切换页面/重载时用） */
  function stop() {
    anchors = [];
    if (raf) { global.cancelAnimationFrame(raf); raf = 0; }
    lastT = 0;
    if (ctx) ctx.clearRect(0, 0, vw, vh);
  }

  global.Fire = { ignite: ignite, stop: stop };
})(window);
