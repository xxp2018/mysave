/* ============ backtop.js — 滑到底部出现的小火箭（点击直达顶部 + 尾部粒子喷火） ============
 * 仅「首页 / 历史 / 规律」三页生效：
 *  - 监听 window 滚动，当前视图滚动到底部附近（距底 ≤ 60px）时淡入显示；
 *  - 火箭尺寸刻意做小（44×44 点击热区，火箭本体约 26px 宽），不挡正文；
 *  - 点击后平滑回到顶部，并在火箭尾部用 canvas 粒子特效喷火（火焰 + 火星 + 烟）；
 *  - 回到顶部后火箭淡出；切换视图时自动复位隐藏。
 * 与项目现有特效保持同一套习惯：
 *  - 系统「减弱动态效果」时不做粒子动画，仅瞬时跳顶；
 *  - 低端设备（核心数 ≤4 / 内存 ≤3GB）降低粒子数与帧率；
 *  - 原生 WebView 里同样可用（纯 DOM + canvas，无第三方依赖）。
 */
(function (global) {
  'use strict';

  var TRIGGER_GAP = 60;      // 距底部多少像素内视为「滑到最底部」
  var VIEWS = { monitor: 1, history: 1, rules: 1 };
  var MIN_PARTICLES = 26, MAX_PARTICLES = 64;
  var FPS_CAP = 60, LOW = false;

  var btn = null, canvas = null, ctx = null;
  var parts = [], raf = 0, lastT = 0;
  var sprites = null;
  var burning = false;       // 喷火中（粒子发射开关）
  var visible = false;
  var scrollTicking = false;
  var vw = 0, vh = 0, dpr = 1;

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

  function rand(a, b) { return a + Math.random() * (b - a); }

  /** 预渲染径向发光精灵：additive 叠加时只 drawImage，比逐帧建渐变省很多 */
  function makeSprite(rgb) {
    var d = 48, c = document.createElement('canvas');
    c.width = c.height = d;
    var g = c.getContext('2d');
    var grd = g.createRadialGradient(d / 2, d / 2, 0, d / 2, d / 2, d / 2);
    grd.addColorStop(0, 'rgba(' + rgb + ',1)');
    grd.addColorStop(0.3, 'rgba(' + rgb + ',0.7)');
    grd.addColorStop(0.65, 'rgba(' + rgb + ',0.22)');
    grd.addColorStop(1, 'rgba(' + rgb + ',0)');
    g.fillStyle = grd;
    g.fillRect(0, 0, d, d);
    return c;
  }

  function initSprites() {
    if (sprites) return;
    sprites = {
      core: makeSprite('255,250,220'),   // 火心：近白偏黄
      hot: makeSprite('255,150,42'),     // 火舌：橙
      ember: makeSprite('230,60,30'),    // 火星：红
      smoke: makeSprite('160,170,185')   // 烟：灰蓝
    };
  }

  /* ---------------- 火箭按钮 ---------------- */
  function ensureRocket() {
    if (btn) return btn;
    var b = document.createElement('button');
    b.id = 'rocketTop';
    b.type = 'button';
    b.setAttribute('aria-label', '回到顶部');
    b.setAttribute('title', '回到顶部');
    b.hidden = true;
    b.innerHTML =
      '<svg viewBox="0 0 24 24" aria-hidden="true">' +
        '<path class="rkt-flame" d="M12 22.7C10.5 20.6 9.9 18.4 10.1 16.5h3.8c.2 1.9-.4 4.1-1.9 6.2z"/>' +
        '<path class="rkt-flame2" d="M12 20.9C11.3 19.8 11 18.7 11.1 17.4h1.8c.1 1.3-.2 2.4-.9 3.5z"/>' +
        '<path class="rkt-body" d="M12 1.8c2.9 1.8 4.4 4.6 4.4 8.4v5H7.6v-5c0-3.8 1.5-6.6 4.4-8.4z"/>' +
        '<path class="rkt-fin" d="M7.6 12.6 5.1 15.7c.8.1 1.5.4 2.2.8M16.4 12.6l2.5 3.1c-.8.1-1.5.4-2.2.8"/>' +
        '<circle class="rkt-win" cx="12" cy="9.4" r="1.85"/>' +
      '</svg>';
    document.body.appendChild(b);
    b.addEventListener('click', onRocketClick);

    canvas = document.createElement('canvas');
    canvas.id = 'rocketFire';
    canvas.setAttribute('aria-hidden', 'true');
    document.body.appendChild(canvas);
    ctx = canvas.getContext('2d');
    if (!ctx) { canvas = null; }   // 无 canvas 能力时退化为无粒子
    initSprites();
    LOW = isLowEnd();
    if (LOW) FPS_CAP = 30;
    resize();
    global.addEventListener('resize', resize);
    btn = b;
    return btn;
  }

  function resize() {
    if (!canvas) return;
    dpr = Math.min(global.devicePixelRatio || 1, 2);
    vw = global.innerWidth || 0;
    vh = global.innerHeight || 0;
    canvas.width = Math.round(vw * dpr);
    canvas.height = Math.round(vh * dpr);
    canvas.style.width = vw + 'px';
    canvas.style.height = vh + 'px';
    if (ctx) {
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.scale(dpr, dpr);
    }
  }

  /* ---------------- 视图 / 滚动判定 ---------------- */
  function activeView() {
    var el = document.querySelector('.view.active');
    return el ? (el.id || '').replace('view-', '') : '';
  }

  function viewEnabled() {
    return !!VIEWS[activeView()];
  }

  function nearBottom() {
    var de = document.documentElement;
    var docH = Math.max(de.scrollHeight, document.body ? document.body.scrollHeight : 0);
    var y = global.pageYOffset || de.scrollTop || 0;
    var viewH = global.innerHeight || de.clientHeight || 0;
    if (docH <= viewH + 40) return false;        // 页面本身没有滚动空间（内容很短）不显示
    return (docH - (y + viewH)) <= TRIGGER_GAP;
  }

  function show() {
    if (!btn || visible) return;
    visible = true;
    btn.hidden = false;
    // 先强制一次重排，再挂 .on，否则 display:none → block 同帧加类会跳过淡入过渡
    void btn.offsetWidth;
    btn.classList.add('on');
  }

  function hide() {
    if (!btn || !visible) return;
    visible = false;
    btn.classList.remove('on');
    // 等淡出过渡结束再真正隐藏，避免过渡被 display 打断
    setTimeout(function () {
      if (!visible) btn.hidden = true;
    }, 220);
  }

  function onScroll() {
    if (scrollTicking) return;
    scrollTicking = true;
    global.requestAnimationFrame(function () {
      scrollTicking = false;
      if (!viewEnabled()) { hide(); return; }
      if (nearBottom()) show(); else hide();
    });
  }

  /* ---------------- 粒子系统 ---------------- */
  function spawnParticle(x, y, power) {
    // power: 0~1，决定初速度与尺寸（起跳瞬间大、回程渐小）
    var ang = Math.PI / 2 + rand(-0.42, 0.42);   // 向下喷（+y）
    var spd = rand(0.9, 2.6) * (0.55 + power * 0.7);
    var type = Math.random();
    var kind = type < 0.18 ? 'smoke' : (type < 0.6 ? 'hot' : (type < 0.9 ? 'ember' : 'core'));
    var r = (kind === 'smoke' ? rand(3.2, 6.4) : rand(1.4, 3.4)) * (0.7 + power * 0.5);
    return {
      x: x + rand(-2.6, 2.6),
      y: y + rand(-1.2, 1.2),
      vx: Math.cos(ang) * spd * rand(0.55, 1.1),
      vy: Math.sin(ang) * spd * rand(0.9, 1.5),
      r: r,
      life: 1,
      decay: kind === 'smoke' ? rand(0.016, 0.028) : rand(0.032, 0.062),
      kind: kind,
      wob: rand(0, Math.PI * 2),
      wobSpd: rand(0.08, 0.22)
    };
  }

  function emit(power) {
    if (!sprites) return;
    var n = LOW ? 2 : 3;
    if (parts.length > (LOW ? MIN_PARTICLES : MAX_PARTICLES)) n = 1;
    // 喷口位置：火箭按钮下沿中心
    var rect = btn ? btn.getBoundingClientRect() : null;
    if (!rect) return;
    var cx = rect.left + rect.width / 2;
    var cy = rect.bottom - rect.height * 0.18;
    for (var i = 0; i < n; i++) parts.push(spawnParticle(cx, cy, power));
  }

  function drawParticles(dt) {
    if (!ctx || !canvas) return;
    ctx.clearRect(0, 0, vw, vh);
    if (!parts.length) return;
    ctx.globalCompositeOperation = 'lighter';
    for (var i = parts.length - 1; i >= 0; i--) {
      var p = parts[i];
      p.life -= p.decay * dt;
      if (p.life <= 0) { parts.splice(i, 1); continue; }
      p.wob += p.wobSpd * dt;
      p.vx += Math.sin(p.wob) * 0.06 * dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.vy += (p.kind === 'smoke' ? -0.016 : 0.03) * dt;   // 烟上浮，火星受重力下坠
      p.vx *= 0.985;
      var s = p.r * (p.kind === 'smoke' ? (1.4 - p.life * 0.5) : (0.55 + p.life * 0.7));
      var spr = sprites[p.kind] || sprites.hot;
      var a = p.kind === 'smoke' ? p.life * 0.22 : p.life;
      ctx.globalAlpha = Math.max(0, Math.min(1, a));
      ctx.drawImage(spr, p.x - s, p.y - s, s * 2, s * 2);
    }
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
  }

  function frame(t) {
    raf = 0;
    if (!lastT) lastT = t;
    var dt = Math.min(3, (t - lastT) / 16.667);   // 归一化到 60fps 步长
    lastT = t;
    if (burning) emit(1);
    drawParticles(dt);
    if (parts.length || burning) {
      if (FPS_CAP < 60) {
        // 低端设备限帧
        setTimeout(function () { raf = global.requestAnimationFrame(frame); }, 1000 / FPS_CAP);
      } else {
        raf = global.requestAnimationFrame(frame);
      }
    } else {
      lastT = 0;
      if (ctx) ctx.clearRect(0, 0, vw, vh);
    }
  }

  function startFire() {
    if (!ctx) return;
    if (prefersReduced()) return;
    burning = true;
    if (!raf) { lastT = 0; raf = global.requestAnimationFrame(frame); }
  }

  function stopFire() {
    burning = false;   // 让已有粒子自然烧完
  }

  /* ---------------- 点击：回到顶部 ---------------- */
  function smoothScrollTop() {
    var startY = global.pageYOffset || document.documentElement.scrollTop || 0;
    if (startY <= 0) { hide(); return; }
    if (prefersReduced()) {
      global.scrollTo(0, 0);
      hide();
      return;
    }
    var dur = Math.min(520, 240 + startY * 0.35);
    var t0 = 0;
    function step(ts) {
      if (!t0) t0 = ts;
      var k = Math.min(1, (ts - t0) / dur);
      var e = 1 - Math.pow(1 - k, 3);       // easeOutCubic
      global.scrollTo(0, Math.round(startY * (1 - e)));
      if (k < 1) {
        global.requestAnimationFrame(step);
      } else {
        stopFire();
        hide();
      }
    }
    global.requestAnimationFrame(step);
  }

  function onRocketClick(e) {
    if (e) { e.preventDefault(); e.stopPropagation(); }
    startFire();
    smoothScrollTop();
  }

  /* ---------------- 初始化 ---------------- */
  function attach() {
    ensureRocket();
    onScroll();
  }

  global.addEventListener('scroll', function () {
    ensureRocket();
    onScroll();
  }, { passive: true });

  // 视图切换（底部导航 / 返回）后重新判定：新页是否已滚到底
  global.addEventListener('dm-view-change', function () {
    ensureRocket();
    onScroll();
  });

  // 点击按钮后焦点留在按钮上会显示 outline，这里在失去焦点时收起
  document.addEventListener('click', function (e) {
    if (btn && e.target !== btn && !btn.contains(e.target)) {
      // 不强制隐藏，交给滚动逻辑
    }
  });

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', attach);
  } else {
    attach();
  }
})(window);
