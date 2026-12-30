/* ============ backtop.js — 滑到底部出现的小火箭（点击向上起飞 + 尾部粒子喷火 + 直达顶部） ============
 * 生效页面：首页 / 历史 / 规律 / 我的（含「我的」下的关于、功能介绍、版本记录子页）：
 *  - 监听 window 滚动，当前视图滚动到底部附近（距底 ≤ 60px）时淡入显示；
 *  - 火箭本身很小（无圆形底座，直接浮在页面上），不挡正文；
 *  - 点击后火箭尾部喷出 canvas 粒子火焰，并整体向上起飞（边飞边淡出），同时页面平滑回到顶部；
 *  - 粒子始终从「火箭当前喷口位置」发出（起飞时喷口随火箭上移），不会跑到左上角；
 *  - 回到顶部后火箭淡出；切换视图时自动复位隐藏。
 * 粒子表现（尽量接近真实火焰）：
 *  - 每粒火焰随年龄连续降温：白热 → 淡黄 → 橙黄 → 橙 → 红橙 → 暗红，并逐渐变大、变淡；
 *  - 火焰与火星用加色混合（lighter）叠加光晕，冷烟用普通混合（source-over）；
 *  - 粒子按速度方向做拉伸（运动模糊），横向湍流扰动，越老越卷；
 *  - 火星受重力下坠、带闪烁与拖尾；火焰尾端被上升气流卷起；烟先下落后上浮；
 *  - 点火瞬间有一次喷口闪光 + 一圈高速火星/火焰爆发；
 *  - 起飞途中持续喷射，火箭飞走后余焰在原地烧完。
 * 与项目现有特效保持同一套习惯：
 *  - 系统「减弱动态效果」时不做粒子动画与起飞，仅瞬时跳顶；
 *  - 低端设备（核心数 ≤4 / 内存 ≤3GB）降低粒子数与帧率；
 *  - 原生 WebView 里同样可用（纯 DOM + canvas，无第三方依赖）。
 */
(function (global) {
  'use strict';

  var TRIGGER_GAP = 60;      // 距底部多少像素内视为「滑到最底部」
  var VIEWS = { monitor: 1, history: 1, rules: 1, settings: 1, about: 1, 'about-features': 1, 'about-changelog': 1 };
  var MAX_PARTS = 260;       // 同时在场的粒子上限（低端设备减半）
  var FPS_CAP = 60, LOW = false;
  var FLY_MS = 640;          // 起飞时长

  var btn = null, canvas = null, ctx = null;
  var parts = [], raf = 0, lastT = 0;
  var flameSprites = null, smokeSprite = null, flashSprite = null;
  var burning = false;       // 喷火中（粒子发射开关）
  var visible = false;
  var flying = false;        // 起飞中（此时滚动逻辑不介入）
  var flyT0 = 0, flyDrift = 0;
  var scrollTicking = false;
  var emitAcc = 0;
  var flash = null;          // 点火瞬间的喷口闪光 { x, y, age }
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
    var d = 64, c = document.createElement('canvas');
    c.width = c.height = d;
    var g = c.getContext('2d');
    var grd = g.createRadialGradient(d / 2, d / 2, 0, d / 2, d / 2, d / 2);
    grd.addColorStop(0, 'rgba(' + rgb + ',1)');
    grd.addColorStop(0.22, 'rgba(' + rgb + ',0.82)');
    grd.addColorStop(0.5, 'rgba(' + rgb + ',0.34)');
    grd.addColorStop(0.78, 'rgba(' + rgb + ',0.08)');
    grd.addColorStop(1, 'rgba(' + rgb + ',0)');
    g.fillStyle = grd;
    g.fillRect(0, 0, d, d);
    return c;
  }

  // 火焰颜色梯度：白热 → 淡黄 → 橙黄 → 橙 → 红橙 → 暗红
  var FLAME_RGB = [
    '255,252,232',
    '255,238,168',
    '255,208,96',
    '255,162,54',
    '246,108,30',
    '196,50,16',
    '104,22,10'
  ];

  function initSprites() {
    if (flameSprites) return;
    flameSprites = [];
    for (var i = 0; i < FLAME_RGB.length; i++) flameSprites.push(makeSprite(FLAME_RGB[i]));
    smokeSprite = makeSprite('74,80,92');
    flashSprite = makeSprite('255,240,196');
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
    if (LOW) { FPS_CAP = 30; MAX_PARTS = 130; }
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
      if (!visible && !flying) btn.hidden = true;
    }, 220);
  }

  /** 复位火箭：清掉起飞内联样式并收起（起飞结束 / 切换视图时调用） */
  function resetRocket() {
    if (!btn) return;
    btn.style.transform = '';
    btn.style.opacity = '';
    btn.style.pointerEvents = '';
    btn.classList.remove('flying');
    btn.classList.remove('on');
    btn.hidden = true;
    visible = false;
    flying = false;
  }

  function onScroll() {
    if (scrollTicking) return;
    scrollTicking = true;
    global.requestAnimationFrame(function () {
      scrollTicking = false;
      if (flying) return;              // 起飞过程中滚动位置在变，由起飞流程收尾
      if (!viewEnabled()) { hide(); return; }
      if (nearBottom()) show(); else hide();
    });
  }

  /* ---------------- 粒子系统 ---------------- */
  /** 当前火箭喷口在视口坐标中的位置；未显示 / 未定位时返回 null（绝不返回 0,0） */
  function nozzlePos() {
    if (!btn || btn.hidden || !visible) return null;
    var rect = btn.getBoundingClientRect();
    if (!rect.width || !rect.height) return null;
    return { x: rect.left + rect.width / 2, y: rect.bottom - rect.height * 0.18 };
  }

  function addParticle(p) {
    if (parts.length >= MAX_PARTS) return;
    parts.push(p);
  }

  // kind: 0=火焰  1=火星  2=烟
  function spawnFlame(x, y, power) {
    var ang = Math.PI / 2 + rand(-0.36, 0.36);       // 向下（+y）的窄锥
    var spd = rand(70, 250) * (0.7 + power * 0.5);
    addParticle({
      kind: 0,
      x: x + rand(-1.6, 1.6),
      y: y + rand(-1.2, 2.2),
      vx: Math.cos(ang) * spd * rand(0.4, 1.0),
      vy: Math.sin(ang) * spd,
      size: rand(2.4, 4.8) * (0.8 + power * 0.35),
      age: 0,
      life: rand(0.42, 0.82),
      drag: rand(1.8, 2.8),
      turb: rand(40, 130),
      seed: rand(0, 6.283),
      alpha: rand(0.65, 1)
    });
  }

  function spawnSpark(x, y, power) {
    var ang = Math.PI / 2 + rand(-0.62, 0.62);
    var spd = rand(150, 430) * (0.7 + power * 0.5);
    addParticle({
      kind: 1,
      x: x + rand(-1.5, 1.5),
      y: y + rand(-1, 1),
      vx: Math.cos(ang) * spd,
      vy: Math.sin(ang) * spd,
      size: rand(0.9, 2.2),
      age: 0,
      life: rand(0.28, 0.62),
      drag: rand(0.8, 1.6),
      turb: rand(120, 260),
      seed: rand(0, 6.283),
      alpha: 1
    });
  }

  function spawnSmoke(x, y, power) {
    addParticle({
      kind: 2,
      x: x + rand(-2.5, 2.5),
      y: y + rand(0, 4),
      vx: rand(-26, 26),
      vy: rand(10, 70),
      size: rand(4, 8) * (0.8 + power * 0.3),
      age: 0,
      life: rand(1.1, 1.9),
      drag: rand(1.4, 2.2),
      turb: rand(18, 46),
      seed: rand(0, 6.283),
      alpha: rand(0.55, 0.9)
    });
  }

  /** 点火：喷口闪光 + 一圈高速火星/火焰爆发 */
  function ignite(p) {
    var i, nS = LOW ? 10 : 18, nF = LOW ? 8 : 14;
    for (i = 0; i < nS; i++) spawnSpark(p.x, p.y, 1.4);
    for (i = 0; i < nF; i++) spawnFlame(p.x, p.y, 1.3);
    flash = { x: p.x, y: p.y, age: 0 };
  }

  function emit(dt, power) {
    if (!flameSprites) return;
    var p = nozzlePos();
    if (!p) return;
    emitAcc += (LOW ? 34 : 78) * dt;
    if (emitAcc > 6) emitAcc = 6;                // 帧卡顿时别一次喷太多
    var n = Math.floor(emitAcc);
    emitAcc -= n;
    for (var i = 0; i < n; i++) {
      var r = Math.random();
      if (r < 0.74) spawnFlame(p.x, p.y, power);
      else if (r < 0.92) spawnSpark(p.x, p.y, power);
      else spawnSmoke(p.x, p.y, power);
    }
  }

  function updateParticles(dt) {
    for (var i = parts.length - 1; i >= 0; i--) {
      var p = parts[i];
      p.age += dt / p.life;
      if (p.age >= 1) { parts.splice(i, 1); continue; }
      // 横向湍流，越老摆得越明显
      p.vx += Math.sin(p.seed + p.age * 11) * p.turb * dt * (0.35 + p.age);
      if (p.kind === 1) {
        p.vy += 420 * dt;                        // 火星受重力下坠
      } else if (p.kind === 2) {
        p.vy -= 120 * dt * p.age;                // 烟冷却后上浮
      } else {
        p.vy -= 34 * dt * p.age;                 // 火焰尾端被上升气流卷起
      }
      var d = Math.max(0, 1 - p.drag * dt);
      p.vx *= d;
      p.vy *= d;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
    }
    if (flash) {
      flash.age += dt / 0.16;
      if (flash.age >= 1) flash = null;
    }
  }

  function drawParticles() {
    if (!ctx || !canvas) return;
    ctx.clearRect(0, 0, vw, vh);
    if (!parts.length && !flash) return;
    var i, p, r, a, spr;

    // 第 1 遍：火焰 + 火星 + 点火闪光（加色混合叠出光晕）
    ctx.globalCompositeOperation = 'lighter';
    if (flash) {
      var fr = 16 + flash.age * 28;
      ctx.globalAlpha = Math.max(0, 1 - flash.age) * 0.9;
      ctx.drawImage(flashSprite, flash.x - fr, flash.y - fr, fr * 2, fr * 2);
    }
    for (i = 0; i < parts.length; i++) {
      p = parts[i];
      if (p.kind === 2) continue;
      if (p.kind === 1) {
        spr = flameSprites[Math.min(2, (p.age * 3.2) | 0)];          // 火星：亮黄 → 橙
        r = p.size * (1 - 0.55 * p.age);
        a = Math.pow(1 - p.age, 0.85) * (0.72 + 0.28 * Math.sin(p.seed + p.age * 42));
      } else {
        // 火焰随年龄沿颜色梯度连续降温，同时变大、变淡
        spr = flameSprites[Math.min(flameSprites.length - 1, (p.age * flameSprites.length) | 0)];
        r = p.size * (0.62 + p.age * 1.5);
        a = Math.pow(1 - p.age, 1.45) * p.alpha;
      }
      if (a <= 0) continue;
      ctx.globalAlpha = Math.min(1, a);
      var sp = Math.sqrt(p.vx * p.vx + p.vy * p.vy);
      if (sp > 24) {
        // 沿速度方向拉伸：形成运动模糊的流星/火舌感
        var ang = Math.atan2(p.vy, p.vx);
        var stretch = 1 + Math.min(p.kind === 1 ? 2.8 : 1.8, sp * (p.kind === 1 ? 0.0075 : 0.0045));
        ctx.save();
        ctx.translate(p.x, p.y);
        ctx.rotate(ang);
        ctx.scale(stretch, 1);
        ctx.drawImage(spr, -r, -r, r * 2, r * 2);
        ctx.restore();
      } else {
        ctx.drawImage(spr, p.x - r, p.y - r, r * 2, r * 2);
      }
    }

    // 第 2 遍：烟（普通混合，加色会把烟画成亮的）
    var hasSmoke = false;
    for (i = 0; i < parts.length; i++) { if (parts[i].kind === 2) { hasSmoke = true; break; } }
    if (hasSmoke) {
      ctx.globalCompositeOperation = 'source-over';
      for (i = 0; i < parts.length; i++) {
        p = parts[i];
        if (p.kind !== 2) continue;
        r = p.size * (0.7 + p.age * 2.3);
        a = Math.pow(1 - p.age, 1.2) * p.alpha * 0.26;
        if (a <= 0) continue;
        ctx.globalAlpha = Math.min(1, a);
        ctx.drawImage(smokeSprite, p.x - r, p.y - r, r * 2, r * 2);
      }
    }
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
  }

  /* ---------------- 主循环：粒子 + 火箭起飞 ---------------- */
  function easeOutCubic(t) { return 1 - Math.pow(1 - t, 3); }

  function tickFly(ts) {
    if (!flying || !btn) return;
    if (!flyT0) flyT0 = ts;
    var k = Math.min(1, (ts - flyT0) / FLY_MS);
    var e = easeOutCubic(k);
    var dy = -150 * e;                         // 向上飞 150px
    var dx = flyDrift * e;
    var scale = 1 - 0.12 * e;
    btn.style.transform = 'translate(' + dx.toFixed(1) + 'px,' + dy.toFixed(1) + 'px) scale(' + scale.toFixed(3) + ')';
    btn.style.opacity = String(Math.max(0, 1 - k * k));
    if (k < 1) {
      global.requestAnimationFrame(tickFly);
    } else {
      // 起飞完成：火箭收起（粒子继续把余焰烧完）
      stopFire();
      resetRocket();
    }
  }

  function frame(t) {
    raf = 0;
    if (!lastT) lastT = t;
    var dt = Math.min(0.05, (t - lastT) / 1000);   // 秒
    lastT = t;
    if (burning) emit(dt, 1);
    updateParticles(dt);
    drawParticles();
    if (parts.length || burning || flash) {
      if (FPS_CAP < 60) {
        // 低端设备限帧
        setTimeout(function () { raf = global.requestAnimationFrame(frame); }, 1000 / FPS_CAP);
      } else {
        raf = global.requestAnimationFrame(frame);
      }
    } else {
      lastT = 0;
      emitAcc = 0;
      if (ctx) ctx.clearRect(0, 0, vw, vh);
    }
  }

  function startFire() {
    if (!ctx) return;
    if (prefersReduced()) return;
    burning = true;
    var p = nozzlePos();
    if (p) ignite(p);
    if (!raf) { lastT = 0; raf = global.requestAnimationFrame(frame); }
  }

  function stopFire() {
    burning = false;   // 让已有粒子自然烧完
    emitAcc = 0;
  }

  /* ---------------- 点击：火箭起飞 + 回到顶部 ---------------- */
  function flyUp() {
    if (!btn || flying || !visible) return;
    var rect = btn.getBoundingClientRect();
    if (!rect.width && !rect.height) return;
    flying = true;
    flyT0 = 0;
    flyDrift = rand(-10, 10);
    btn.style.pointerEvents = 'none';
    btn.classList.add('flying');
    startFire();
    global.requestAnimationFrame(tickFly);
  }

  function smoothScrollTop() {
    var startY = global.pageYOffset || document.documentElement.scrollTop || 0;
    if (startY <= 0) { stopFire(); return; }
    if (prefersReduced()) {
      global.scrollTo(0, 0);
      stopFire();
      return;
    }
    var dur = Math.min(520, 240 + startY * 0.35);
    var t0 = 0;
    function step(ts) {
      if (!t0) t0 = ts;
      var k = Math.min(1, (ts - t0) / dur);
      var e = easeOutCubic(k);
      global.scrollTo(0, Math.round(startY * (1 - e)));
      if (k < 1) global.requestAnimationFrame(step);
    }
    global.requestAnimationFrame(step);
  }

  function onRocketClick(e) {
    if (e) { e.preventDefault(); e.stopPropagation(); }
    if (flying) return;             // 避免连点重复起飞
    if (prefersReduced()) {
      // 减弱动态效果：只瞬时回到顶部，不做起飞与粒子
      global.scrollTo(0, 0);
      hide();
      return;
    }
    flyUp();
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
    if (flying) return;
    onScroll();
  });

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', attach);
  } else {
    attach();
  }
})(window);
