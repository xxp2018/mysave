/* ============ backtop.js — 滑到底部出现的小火箭（点击向上起飞 + 尾部星尘喷焰 + 直达顶部） ============
 * 生效页面：首页 / 历史 / 规律 / 我的（含「我的」下的关于、功能介绍、版本记录子页）：
 *  - 监听 window 滚动，当前视图滚动到底部附近（距底 ≤ 60px）时淡入显示；
 *  - 火箭本身很小（无圆形底座，直接浮在页面上），不挡正文；
 *  - 点击后火箭尾部喷出 canvas 粒子「星尘银河」，并整体向上起飞（边飞边淡出），同时页面平滑回到顶部；
 *  - 粒子始终从「火箭当前喷口位置」发出（起飞时喷口随火箭上移），不会跑到左上角；
 *  - 回到顶部后火箭淡出；切换视图时自动复位隐藏。
 * 粒子表现（星尘银河）：
 *  - 金粉星屑从喷口散开、减速后轻柔上浮，带横向漂移；
 *  - 约 1/3 粒子是大号「十字星芒」（两片细长菱形交叉），随自旋旋转、闪烁；
 *  - 用 destination-out 每帧擦淡上一帧形成柔和拖尾残影；
 *  - 点火瞬间喷口有一团暖色柔光；
 *  - 深色皮肤下用加色混合（lighter）发光；浅色皮肤下自动改用普通混合 + 饱和色，避免被浅底吃掉；
 *  - 起飞途中持续喷射，火箭飞走后余焰在原地飘散烧完。
 * 与项目现有特效保持同一套习惯：
 *  - 系统「减弱动态效果」时不做粒子动画与起飞，仅瞬时跳顶；
 *  - 低端设备（核心数 ≤4 / 内存 ≤3GB）降低粒子数与帧率；
 *  - 原生 WebView 里同样可用（纯 DOM + canvas，无第三方依赖）。
 */
(function (global) {
  'use strict';

  var TRIGGER_GAP = 60;      // 距底部多少像素内视为「滑到最底部」
  var VIEWS = { monitor: 1, history: 1, rules: 1, settings: 1, about: 1, 'about-features': 1, 'about-changelog': 1 };
  var MAX_PARTS = 200;       // 同时在场的粒子上限（低端设备减半）
  var FPS_CAP = 60, LOW = false;
  var FLY_MS = 640;          // 起飞时长

  // 星尘配色：深色底用发亮色（lighter 叠加出光晕）；浅色底用饱和色（source-over，避免被浅底吃掉）
  var COLORS_DARK = ['#ffe9a8', '#ffb8d9', '#fff4d6', '#cdb8ff', '#a9e8ff', '#ffc98a'];
  var COLORS_LIGHT = ['#efa21f', '#e0578f', '#d9912a', '#8465e0', '#2f8fe0', '#e2703c'];
  var DARK_BG = true;

  var btn = null, canvas = null, ctx = null;
  var parts = [], raf = 0, lastT = 0;
  var burning = false;       // 喷焰中（粒子发射开关）
  var visible = false;
  var flying = false;        // 起飞中（此时滚动逻辑不介入）
  var flyT0 = 0, flyDrift = 0;
  var scrollTicking = false;
  var emitAcc = 0;
  var flash = null;          // 点火瞬间的喷口柔光 { x, y, age }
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

  /** 当前页面背景是否是深色（决定星尘用发光叠加还是普通实色） */
  function pageIsDark() {
    try {
      var re = /rgba?\(([\d.]+),\s*([\d.]+),\s*([\d.]+)(?:,\s*([\d.]+))?\)/;
      var c = document.body ? getComputedStyle(document.body).backgroundColor : '';
      var m = re.exec(c || '');
      if (!m || (m[4] !== undefined && parseFloat(m[4]) < 0.3)) {
        c = getComputedStyle(document.documentElement).backgroundColor;
        m = re.exec(c || '');
      }
      if (!m) return true;
      var lum = (0.299 * parseFloat(m[1]) + 0.587 * parseFloat(m[2]) + 0.114 * parseFloat(m[3])) / 255;
      return lum < 0.5;
    } catch (e) { return true; }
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
    LOW = isLowEnd();
    if (LOW) { FPS_CAP = 30; MAX_PARTS = 110; }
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

  /* ---------------- 粒子系统：星尘银河 ---------------- */
  /** 当前火箭喷口在视口坐标中的位置；未显示 / 未定位时返回 null（绝不返回 0,0） */
  function nozzlePos() {
    if (!btn || btn.hidden || !visible) return null;
    var rect = btn.getBoundingClientRect();
    if (!rect.width || !rect.height) return null;
    return { x: rect.left + rect.width / 2, y: rect.bottom - rect.height * 0.18 };
  }

  /** 撒一粒星屑：约 1/3 是大号十字星芒，其余是柔和光点 */
  function spawnStar(x, y, power) {
    if (parts.length >= MAX_PARTS) return;
    var pal = DARK_BG ? COLORS_DARK : COLORS_LIGHT;
    var ang = Math.PI / 2 + rand(-1.0, 1.0);
    var spd = rand(150, 380) * (0.6 + power * 0.4);
    var isStar = Math.random() < 0.36;
    parts.push({
      x: x + rand(-6, 6),
      y: y + rand(-4, 4),
      vx: Math.cos(ang) * spd,
      vy: Math.sin(ang) * spd,
      size: isStar ? rand(3.0, 6.2) : rand(1.3, 2.8),
      star: isStar,
      rot: rand(0, 6.283),
      spin: rand(-3, 3),
      color: pal[(Math.random() * pal.length) | 0],
      age: 0,
      life: rand(1.0, 2.0),
      seed: rand(0, 6.283),
      drag: rand(2.3, 3.4),
      rise: rand(18, 48)
    });
  }

  /** 点火：喷口柔光 + 一小簇星屑同时撒出 */
  function ignite(p) {
    var i, n = LOW ? 10 : 18;
    for (i = 0; i < n; i++) spawnStar(p.x, p.y, 0.9);
    flash = { x: p.x, y: p.y, age: 0 };
  }

  function emit(dt, power) {
    if (!ctx) return;
    var p = nozzlePos();
    if (!p) return;
    emitAcc += (LOW ? 18 : 34) * dt;
    if (emitAcc > 4) emitAcc = 4;                // 帧卡顿时别一次喷太多
    var n = Math.floor(emitAcc);
    emitAcc -= n;
    for (var i = 0; i < n; i++) spawnStar(p.x, p.y, power);
  }

  function updateParticles(dt) {
    for (var i = parts.length - 1; i >= 0; i--) {
      var p = parts[i];
      p.age += dt / p.life;
      if (p.age >= 1) { parts.splice(i, 1); continue; }
      // 先按初速散开，减速后转为轻柔上浮 + 横向漂移
      p.vy -= p.rise * dt * (0.35 + p.age * 1.4);
      p.vx += Math.sin(p.seed + p.age * 9) * p.rise * dt * 1.2;
      var d = Math.max(0, 1 - p.drag * dt);
      p.vx *= d;
      p.vy *= d;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.rot += p.spin * dt;
      if (p.x < -30 || p.x > vw + 30 || p.y < -30 || p.y > vh + 30) parts.splice(i, 1);
    }
    if (flash) {
      flash.age += dt / 0.22;
      if (flash.age >= 1) flash = null;
    }
  }

  /** 四角星芒：两片细长菱形交叉 */
  function drawSparkle(x, y, r, rot, alpha, color) {
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(rot);
    ctx.globalAlpha = alpha;
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.moveTo(0, -r * 2.4);
    ctx.quadraticCurveTo(r * 0.42, 0, 0, r * 2.4);
    ctx.quadraticCurveTo(-r * 0.42, 0, 0, -r * 2.4);
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(-r * 2.4, 0);
    ctx.quadraticCurveTo(0, r * 0.42, r * 2.4, 0);
    ctx.quadraticCurveTo(0, -r * 0.42, -r * 2.4, 0);
    ctx.fill();
    ctx.restore();
  }

  function drawParticles() {
    if (!ctx || !canvas) return;

    // 残影：用 destination-out 把上一帧逐步擦掉，形成柔和拖尾
    ctx.globalCompositeOperation = 'destination-out';
    ctx.fillStyle = 'rgba(0,0,0,0.22)';
    ctx.fillRect(0, 0, vw, vh);

    // 深色底加色发光；浅色底改普通混合（否则浅底上几乎看不见）
    ctx.globalCompositeOperation = DARK_BG ? 'lighter' : 'source-over';

    // 点火瞬间的喷口柔光
    if (flash) {
      var a0 = 1 - flash.age;
      var rr = 18 + flash.age * 36;
      var g = ctx.createRadialGradient(flash.x, flash.y, 0, flash.x, flash.y, rr);
      if (DARK_BG) {
        g.addColorStop(0, 'rgba(255,246,214,' + (0.9 * a0).toFixed(3) + ')');
        g.addColorStop(0.5, 'rgba(255,208,160,' + (0.35 * a0).toFixed(3) + ')');
        g.addColorStop(1, 'rgba(255,180,220,0)');
      } else {
        g.addColorStop(0, 'rgba(255,214,140,' + (0.7 * a0).toFixed(3) + ')');
        g.addColorStop(0.5, 'rgba(255,180,120,' + (0.26 * a0).toFixed(3) + ')');
        g.addColorStop(1, 'rgba(255,150,190,0)');
      }
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(flash.x, flash.y, rr, 0, 6.283);
      ctx.fill();
    }

    for (var i = 0; i < parts.length; i++) {
      var p = parts[i];
      var fade = Math.pow(1 - p.age, 0.85);
      var tw = 0.55 + 0.45 * Math.sin(p.seed + p.age * 26);   // 闪烁
      var al = fade * (p.star ? 0.8 : 0.62) * tw * (DARK_BG ? 1 : 1.25);
      if (al <= 0.01) continue;
      if (al > 1) al = 1;
      if (p.star) {
        // 柔光垫底 + 星芒
        ctx.globalAlpha = al * 0.2;
        ctx.fillStyle = p.color;
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.size * 1.9, 0, 6.283);
        ctx.fill();
        drawSparkle(p.x, p.y, p.size, p.rot, al, p.color);
      } else {
        ctx.globalAlpha = al;
        ctx.fillStyle = p.color;
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.size * (1 - 0.35 * p.age), 0, 6.283);
        ctx.fill();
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
      // 起飞完成：火箭收起（粒子继续把余焰飘散完）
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
    DARK_BG = pageIsDark();
    burning = true;
    var p = nozzlePos();
    if (p) ignite(p);
    if (!raf) { lastT = 0; raf = global.requestAnimationFrame(frame); }
  }

  function stopFire() {
    burning = false;   // 让已有粒子自然飘散完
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
