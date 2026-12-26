/* ============ celebrate.js — 终极6 命中：短暂震动 + 0.5s 后金币叮咚 + 3 秒后渐隐撒花礼炮 ============ */
(function (global) {
  'use strict';

  var HOLD_MS = 3000;       // 满强度保持 3 秒（此前文字 1.8 秒就没了、粒子 1~2 秒落光）
  var FADE_MS = 2000;       // 3 秒后开始逐渐消失，2 秒淡完
  var TOTAL_MS = HOLD_MS + FADE_MS;
  var VIBRATE_MS = 180;     // 短暂手机震动（一次短震，不反复）
  var SOUND_DELAY_MS = 500; // 短震后 0.5 秒响提示音（「金币叮咚」本地合成）

  var canvas, ctx, textEl, running = false, raf = 0;
  var confetti = [], sparks = [], timers = [];
  var audioCtx = null;
  var COLORS = ['#e5484d', '#d4a017', '#2f7ef7', '#2fae6a', '#f06bb0', '#ff8a3d', '#ffffff'];

  function pick() { return COLORS[Math.floor(Math.random() * COLORS.length)]; }

  function later(fn, ms) {
    var id = setTimeout(function () {
      timers = timers.filter(function (x) { return x !== id; });
      if (running) fn();
    }, ms);
    timers.push(id);
  }

  function clearTimers() {
    timers.forEach(clearTimeout);
    timers = [];
  }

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

  /** 慢落 + 左右摆动，保证 3 秒保持期内画面始终饱满 */
  function addConfetti(w, h) {
    for (var i = 0; i < 180; i++) {
      confetti.push({
        x: Math.random() * w,
        y: -10 - Math.random() * h * 0.35,
        vx: (Math.random() - 0.5) * 1.6,
        vy: 0.7 + Math.random() * 1.3,
        w: 4 + Math.random() * 7,
        h: 7 + Math.random() * 9,
        rot: Math.random() * Math.PI * 2,
        vr: (Math.random() - 0.5) * 0.22,
        sway: Math.random() * Math.PI * 2,
        swayV: 0.02 + Math.random() * 0.03,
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
        life: 1, decay: 0.005 + Math.random() * 0.005,
        size: 1.5 + Math.random() * 2.6, color: pick()
      });
    }
  }

  /** 短暂手机震动：安装版走原生 Vibrator，浏览器回退 Vibration API */
  function vibrate() {
    try {
      var nc = global.NativeCapture;
      if (nc && typeof nc.vibrate === 'function') { nc.vibrate(VIBRATE_MS); return; }
    } catch (e) { /* 原生桥不可用则回退 */ }
    try { if (navigator.vibrate) navigator.vibrate(VIBRATE_MS); } catch (e) { /* 不支持则忽略 */ }
  }

  /* ---------------- 提示音：金币叮咚（Web Audio 本地合成，零联网/零体积） ---------------- */
  /** 在用户手势（点「开始」/任意点击）时提前解锁音频，避免后台命中时 WebView 静音 */
  function unlockAudio() {
    try {
      var AC = global.AudioContext || global.webkitAudioContext;
      if (!AC) return;
      if (!audioCtx) audioCtx = new AC();
      if (audioCtx.state === 'suspended') {
        var p = audioCtx.resume();
        if (p && typeof p.catch === 'function') p.catch(function () {});
      }
    } catch (e) { /* 不支持音频则静默跳过 */ }
  }

  function tone(c, freq, t, dur, opt) {
    opt = opt || {};
    var osc = c.createOscillator(), g = c.createGain();
    osc.type = opt.type || 'sine';
    osc.frequency.setValueAtTime(freq, t);
    var vol = opt.vol || 0.22;
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(vol, t + (opt.atk || 0.008));
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    osc.connect(g);
    g.connect(c.destination);
    osc.start(t); osc.stop(t + dur + 0.03);
  }

  /** 1 号「金币叮咚」：三声上行清脆铃音 + 高音泛音，约 0.75s */
  function renderCoinChime(c, t) {
    tone(c, 1046.5, t, 0.28, { vol: 0.24 });
    tone(c, 1318.5, t + 0.12, 0.42, { vol: 0.22 });
    tone(c, 1568.0, t + 0.24, 0.52, { vol: 0.20 });
    tone(c, 3136.0, t + 0.24, 0.30, { type: 'triangle', vol: 0.04 });
  }

  function playSound() {
    unlockAudio();
    if (!audioCtx) return;
    var c = audioCtx, startAt = c.currentTime + 0.01;
    if (c.state === 'suspended') {
      var p = c.resume();
      if (p && typeof p.then === 'function') {
        p.then(function () { renderCoinChime(c, c.currentTime + 0.01); }).catch(function () {});
      }
      return;
    }
    renderCoinChime(c, startAt);
  }

  // 首次任意用户交互即解锁音频（后台采集命中时不会再受自动播放限制）
  ['pointerdown', 'touchstart', 'keydown', 'click'].forEach(function (ev) {
    try { document.addEventListener(ev, unlockAudio, { capture: true, passive: true, once: true }); }
    catch (e) { /* 老 WebView 忽略 */ }
  });

  function fire() {
    init();
    if (running) return;
    running = true;
    clearTimers();
    resize();
    canvas.style.display = 'block';
    textEl.classList.add('show');
    textEl.style.opacity = '0';

    confetti = [];
    sparks = [];
    var w = window.innerWidth, h = window.innerHeight;
    addConfetti(w, h);
    burst(w * 0.16, h * 0.84, 80, true);
    burst(w * 0.84, h * 0.84, 80, true);
    // 3 秒保持期内分批补礼炮，避免一闪而过
    later(function () { burst(w * 0.5, h * 0.55, 100, false); }, 350);
    later(function () { burst(w * 0.3, h * 0.7, 70, false); burst(w * 0.7, h * 0.7, 70, false); }, 900);
    later(function () { burst(w * 0.5, h * 0.5, 90, false); }, 1650);
    later(function () { burst(w * 0.2, h * 0.82, 60, true); burst(w * 0.8, h * 0.82, 60, true); }, 2350);

    vibrate();
    later(playSound, SOUND_DELAY_MS); // 0.5 秒后响「金币叮咚」

    var start = performance.now(), lastT = 0;
    function loop(t) {
      var elapsed = t - start;
      var dt = Math.min(2.2, (elapsed - lastT) / 16.67);
      lastT = elapsed;
      // 前 3 秒满强度，3 秒后 2 秒线性淡出
      var fade = elapsed <= HOLD_MS ? 1 : Math.max(0, 1 - (elapsed - HOLD_MS) / FADE_MS);

      ctx.clearRect(0, 0, w, h);

      var pop = Math.min(1, elapsed / 450);
      var scale = elapsed < 450 ? (0.4 + 0.75 * (1 - Math.pow(1 - pop, 3))) : 1.05;
      textEl.style.opacity = String(fade);
      textEl.style.transform = 'translate(-50%,-50%) scale(' + scale.toFixed(3) + ')';

      ctx.globalAlpha = fade;
      for (var i = confetti.length - 1; i >= 0; i--) {
        var c = confetti[i];
        c.sway += c.swayV * dt;
        c.x += (c.vx + Math.sin(c.sway) * 0.6) * dt;
        c.y += c.vy * dt;
        c.vy += 0.008 * dt;
        c.rot += c.vr * dt;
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
        s.vy += 0.055 * dt; s.vx *= 0.99;
        s.life -= s.decay * dt;
        if (s.life <= 0) { sparks.splice(j, 1); continue; }
        ctx.globalAlpha = Math.max(0, s.life) * fade;
        ctx.fillStyle = s.color;
        ctx.beginPath();
        ctx.arc(s.x, s.y, s.size, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.globalAlpha = 1;

      if (elapsed < TOTAL_MS) {
        raf = requestAnimationFrame(loop);
      } else {
        running = false;
        clearTimers();
        canvas.style.display = 'none';
        textEl.classList.remove('show');
        textEl.style.opacity = '0';
      }
    }
    raf = requestAnimationFrame(loop);
  }

  global.Celebrate = {
    fire: fire, unlockAudio: unlockAudio, playSound: playSound,
    HOLD_MS: HOLD_MS, FADE_MS: FADE_MS, VIBRATE_MS: VIBRATE_MS, SOUND_DELAY_MS: SOUND_DELAY_MS
  };
})(window);
