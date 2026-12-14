/* ============ celebrate.js — 终极6 命中：全屏撒花 + 礼炮 + 震动 ============ */
(function (global) {
  'use strict';

  var canvas, ctx, textEl, running = false, raf = 0;
  var confetti = [], sparks = [];
  var COLORS = ['#e5484d', '#d4a017', '#2f7ef7', '#2fae6a', '#f06bb0', '#ff8a3d', '#ffffff'];

  function pick() { return COLORS[Math.floor(Math.random() * COLORS.length)]; }

  function init() {
    if (canvas) return;
    var body = document.body || document.documentElement;
    canvas = document.createElement('canvas');
    canvas.id = 'fxCanvas';
    body.appendChild(canvas);
    ctx = canvas.getContext('2d');

    textEl = document.createElement('div');
    textEl.id = 'fxText';
    textEl.textContent = '终极6!';
    body.appendChild(textEl);

    resize();
    window.addEventListener('resize', resize);
  }

  function resize() {
    if (!canvas) return;
    var dpr = Math.min(2, window.devicePixelRatio || 1);
    var w = window.innerWidth, h = window.innerHeight;
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    canvas.style.width = w + 'px';
    canvas.style.height = h + 'px';
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  function addConfetti(w, h) {
    for (var i = 0; i < 160; i++) {
      confetti.push({
        x: Math.random() * w,
        y: -20 - Math.random() * h * 0.5,
        vx: (Math.random() - 0.5) * 1.8,
        vy: 1.5 + Math.random() * 2.8,
        w: 4 + Math.random() * 7,
        h: 7 + Math.random() * 9,
        rot: Math.random() * Math.PI * 2,
        vr: (Math.random() - 0.5) * 0.28,
        color: pick()
      });
    }
  }

  /** 礼炮：up=true 时从底部向斜上方喷射 */
  function burst(x, y, count, up) {
    for (var i = 0; i < count; i++) {
      var a = up ? (-Math.PI / 2 + (Math.random() - 0.5) * 1.5) : (Math.random() * Math.PI * 2);
      var sp = up ? (3.2 + Math.random() * 5.5) : (1.6 + Math.random() * 4.2);
      sparks.push({
        x: x, y: y,
        vx: Math.cos(a) * sp, vy: Math.sin(a) * sp,
        life: 1, decay: 0.012 + Math.random() * 0.012,
        size: 1.5 + Math.random() * 2.6, color: pick()
      });
    }
  }

  function fire() {
    init();
    if (running) return;
    running = true;
    resize();
    canvas.style.display = 'block';
    textEl.classList.remove('show');
    void textEl.offsetWidth;
    textEl.classList.add('show');

    confetti = [];
    sparks = [];
    var w = window.innerWidth, h = window.innerHeight;
    addConfetti(w, h);
    burst(w * 0.16, h * 0.84, 80, true);
    burst(w * 0.84, h * 0.84, 80, true);
    setTimeout(function () { if (running) burst(w * 0.5, h * 0.55, 100, false); }, 320);
    setTimeout(function () { if (running) { burst(w * 0.3, h * 0.7, 70, false); burst(w * 0.7, h * 0.7, 70, false); } }, 720);

    try { if (navigator.vibrate) navigator.vibrate([0, 130, 80, 130, 80, 280]); } catch (e) { /* 不支持震动则忽略 */ }

    var start = performance.now();
    function loop(t) {
      var dt = Math.min(2.2, (t - start) / 16.67);
      ctx.clearRect(0, 0, w, h);

      for (var i = confetti.length - 1; i >= 0; i--) {
        var c = confetti[i];
        c.x += c.vx * dt; c.y += c.vy * dt; c.vy += 0.02 * dt; c.rot += c.vr * dt;
        if (c.y > h + 30) { confetti.splice(i, 1); continue; }
        ctx.save();
        ctx.translate(c.x, c.y);
        ctx.rotate(c.rot);
        ctx.fillStyle = c.color;
        ctx.fillRect(-c.w / 2, -c.h / 2, c.w, c.h);
        ctx.restore();
      }

      for (var j = sparks.length - 1; j >= 0; j--) {
        var s = sparks[j];
        s.x += s.vx * dt; s.y += s.vy * dt;
        s.vy += 0.09 * dt; s.vx *= 0.992;
        s.life -= s.decay * dt;
        if (s.life <= 0) { sparks.splice(j, 1); continue; }
        ctx.globalAlpha = Math.max(0, s.life);
        ctx.fillStyle = s.color;
        ctx.beginPath();
        ctx.arc(s.x, s.y, s.size, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.globalAlpha = 1;

      if (t - start < 5200) {
        raf = requestAnimationFrame(loop);
      } else {
        running = false;
        canvas.style.display = 'none';
        textEl.classList.remove('show');
      }
    }
    raf = requestAnimationFrame(loop);
  }

  global.Celebrate = { fire: fire };
})(window);
