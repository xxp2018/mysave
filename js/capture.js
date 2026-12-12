/* ============ capture.js — 选区采集 / 变化检测 / OCR 识别 ============
 *
 * 分层设计（浏览器原型）：
 *   1) 帧源 FrameSource：浏览器无法直接截取另一个 App 的屏幕，原型用「模拟屏幕帧」
 *      作为帧源。真实部署时把 grabFrame() 替换为原生截屏插件返回的画面即可，
 *      后续裁剪/变化检测/OCR 链路完全复用。
 *   2) 变化检测：dHash（感知哈希）/ 像素差值，均为纯 JS + Canvas 的真实算法，
 *      与 OpenCV 的 pHash/dHash/absdiff 等价。无变化直接跳过，不调 OCR、不占内存。
 *   3) OCR 适配器：原型用 mock 识别；设置可切换到「本地服务」模式，
 *      POST 帧图到本机 OpenCV + PaddleOCR PP-OCRv8 服务，永久免费、无云端付费。
 *
 * 时序：每 intervalMs（默认 10000）抓一帧 → 裁剪选区 → 变化检测
 *       → 无变化跳过 / 有变化 OCR → 成功则更新基准图并带时间戳保存 / 失败保留基准图。
 */
(function (global) {
  'use strict';

  var Store = global.Store;
  var FRAME_W = 720, FRAME_H = 1280;       // 模拟屏幕帧尺寸（竖屏）
  var DHASH_SIZE = 8;                       // 8x8 → 64bit
  var PIXEL_SIZE = 32;                      // 像素差值缩放尺寸
  var PIXEL_THRESHOLD = 10;                 // 平均像素差阈值

  var running = false;
  var timer = null;
  var intervalMs = 10000;

  // 内存基准图（不落盘）：hash 与像素指纹二者按算法选用
  var baselineHash = null;        // dHash 字符串
  var baselinePixels = null;      // 灰度数组（像素差值用）
  var lastRegionImage = null;     // 最近一次选区缩略图 dataURL

  var diagnostics = {
    frames: 0, skipped: 0, recognized: 0, failed: 0, timeline: []
  };

  var onEvent = null;             // 回调：诊断面板刷新
  // 演示用：mock 帧源状态与调试开关
  var mock = {
    tick: 0,
    blue: 6, red: 3,
    changeEvery: 3,               // 每 3 帧变一次号（模拟新一期），制造「跳过/触发」交替
    failNext: false,              // 调试：下一次 OCR 强制失败
    failRate: 0.08                // 模拟识别失败概率
  };

  function now() { return Date.now(); }
  function fmtTime(ts) {
    var d = new Date(ts);
    return ('0' + d.getHours()).slice(-2) + ':' + ('0' + d.getMinutes()).slice(-2) + ':' + ('0' + d.getSeconds()).slice(-2);
  }

  /* ---------------- 选区管理 ---------------- */
  function hasRegion() {
    var r = Store.state.settings.region;
    return !!(r && r.w > 0.01 && r.h > 0.01);
  }
  function getRegion() { return Store.state.settings.region || null; }
  function setRegion(r) {
    Store.state.settings.region = {
      x: +r.x.toFixed(4), y: +r.y.toFixed(4),
      w: +r.w.toFixed(4), h: +r.h.toFixed(4)
    };
    Store.save();
    resetBaseline();
  }
  function clearRegion() {
    Store.state.settings.region = null;
    Store.save();
    resetBaseline();
  }
  function resetBaseline() {
    baselineHash = null; baselinePixels = null; lastRegionImage = null;
    diagnostics.frames = 0; diagnostics.skipped = 0;
    diagnostics.recognized = 0; diagnostics.failed = 0; diagnostics.timeline = [];
    emitEvent();
  }

  /* ---------------- 模拟屏幕帧源 ---------------- */
  /** 在一张 canvas 上绘制模拟的目标软件界面（分辨率无关，按画布尺寸比例绘制） */
  function paintMockScreen(canvas, blue, red) {
    var ctx = canvas.getContext('2d');
    var w = canvas.width, h = canvas.height;
    var s = h / 1280;              // 以 1280 高为基准的缩放因子，保证预览帧与采集帧一致
    ctx.save();
    // 背景
    var g = ctx.createLinearGradient(0, 0, 0, h);
    g.addColorStop(0, '#182032'); g.addColorStop(1, '#0d1422');
    ctx.fillStyle = g; ctx.fillRect(0, 0, w, h);
    ctx.textAlign = 'center'; ctx.textBaseline = 'alphabetic';
    // 顶栏
    ctx.fillStyle = '#232d44'; ctx.fillRect(0, 0, w, 92 * s);
    ctx.fillStyle = '#8fa0bf'; ctx.font = '600 ' + (26 * s) + 'px sans-serif';
    ctx.fillText('我的游戏 · 开奖记录', w / 2, 58 * s);
    // 标题
    ctx.fillStyle = '#c7d2e6'; ctx.font = '600 ' + (30 * s) + 'px sans-serif';
    ctx.fillText('本 期 开 奖', w / 2, 220 * s);
    // 蓝区（数字中心在 y≈0.40h）
    roundRect(ctx, 56 * s, 300 * s, w - 112 * s, 250 * s, 22 * s); ctx.fillStyle = '#16233c'; ctx.fill();
    ctx.strokeStyle = '#2f7ef7'; ctx.lineWidth = 4 * s; ctx.stroke();
    ctx.fillStyle = '#7fa6e8'; ctx.font = '500 ' + (26 * s) + 'px sans-serif'; ctx.fillText('蓝 色', w / 2, 360 * s);
    ctx.fillStyle = '#5aa0ff'; ctx.font = '800 ' + (150 * s) + 'px sans-serif'; ctx.fillText(String(blue), w / 2, 510 * s);
    // 红区（数字中心在 y≈0.625h）
    roundRect(ctx, 56 * s, 590 * s, w - 112 * s, 250 * s, 22 * s); ctx.fillStyle = '#3a1c22'; ctx.fill();
    ctx.strokeStyle = '#e5484d'; ctx.lineWidth = 4 * s; ctx.stroke();
    ctx.fillStyle = '#e89aa0'; ctx.font = '500 ' + (26 * s) + 'px sans-serif'; ctx.fillText('红 色', w / 2, 650 * s);
    ctx.fillStyle = '#ff6b70'; ctx.font = '800 ' + (150 * s) + 'px sans-serif'; ctx.fillText(String(red), w / 2, 800 * s);
    // 底部装饰条
    ctx.fillStyle = '#232d44'; ctx.fillRect(0, 900 * s, w, 4 * s);
    ctx.fillStyle = '#5b6880'; ctx.font = '400 ' + (22 * s) + 'px sans-serif';
    ctx.fillText('— 历 史 记 录 —', w / 2, 980 * s);
    ctx.restore();
  }
  function roundRect(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y); ctx.lineTo(x + w - r, y); ctx.quadraticCurveTo(x + w, y, x + w, y + r);
    ctx.lineTo(x + w, y + h - r); ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
    ctx.lineTo(x + r, y + h); ctx.quadraticCurveTo(x, y + h, x, y + h - r);
    ctx.lineTo(x, y + r); ctx.quadraticCurveTo(x, y, x + r, y); ctx.closePath();
  }
  var frameCanvas = null;
  function ensureFrameCanvas() {
    if (!frameCanvas) {
      frameCanvas = document.createElement('canvas');
      frameCanvas.width = FRAME_W; frameCanvas.height = FRAME_H;
    }
    return frameCanvas;
  }
  /** 抓一帧（演示帧源）：每帧推进 mock 节奏，返回 canvas */
  function grabFrame() {
    var c = ensureFrameCanvas();
    mock.tick++;
    // 模拟目标软件刷新：每隔 changeEvery 帧换一组数字
    if (mock.tick % mock.changeEvery === 0) {
      mock.blue = Math.floor(Math.random() * 10);
      mock.red = Math.floor(Math.random() * 10);
    }
    paintMockScreen(c, mock.blue, mock.red);
    return c;
  }
  /** 手动制造一次帧变化（验证/演示用） */
  function simulateFrameChange() {
    mock.blue = Math.floor(Math.random() * 10);
    mock.red = Math.floor(Math.random() * 10);
    paintMockScreen(ensureFrameCanvas(), mock.blue, mock.red);
  }
  /** 供选区界面绘制静态预览帧 */
  function paintPreview(canvas) {
    paintMockScreen(canvas, mock.blue, mock.red);
  }

  /* ---------------- 裁剪 + 变化检测 ---------------- */
  var workCanvas = document.createElement('canvas');
  function cropRegion(frame, region) {
    var sx = Math.round(region.x * frame.width);
    var sy = Math.round(region.y * frame.height);
    var sw = Math.max(1, Math.round(region.w * frame.width));
    var sh = Math.max(1, Math.round(region.h * frame.height));
    workCanvas.width = sw; workCanvas.height = sh;
    var ctx = workCanvas.getContext('2d');
    ctx.drawImage(frame, sx, sy, sw, sh, 0, 0, sw, sh);
    return ctx.getImageData(0, 0, sw, sh);
  }
  /** 把 ImageData 缩放采样为灰度数组（w*h） */
  function grayscale(imageData, w, h) {
    var c = document.createElement('canvas'); c.width = w; c.height = h;
    var ctx = c.getContext('2d');
    // ImageData →临时canvas→缩放
    var tmp = document.createElement('canvas'); tmp.width = imageData.width; tmp.height = imageData.height;
    tmp.getContext('2d').putImageData(imageData, 0, 0);
    ctx.drawImage(tmp, 0, 0, w, h);
    var d = ctx.getImageData(0, 0, w, h).data;
    var out = new Uint8Array(w * h);
    for (var i = 0; i < out.length; i++) {
      var p = i * 4;
      out[i] = (d[p] * 299 + d[p + 1] * 587 + d[p + 2] * 114) / 1000;
    }
    return out;
  }
  function dHash(imageData) {
    var g = grayscale(imageData, DHASH_SIZE + 1, DHASH_SIZE);
    var bits = '';
    for (var y = 0; y < DHASH_SIZE; y++) {
      for (var x = 0; x < DHASH_SIZE; x++) {
        bits += g[y * (DHASH_SIZE + 1) + x] > g[y * (DHASH_SIZE + 1) + x + 1] ? '1' : '0';
      }
    }
    return bits;
  }
  function hamming(a, b) {
    var n = 0;
    for (var i = 0; i < a.length; i++) if (a[i] !== b[i]) n++;
    return n;
  }
  function pixelFingerprint(imageData) {
    return grayscale(imageData, PIXEL_SIZE, PIXEL_SIZE);
  }
  function meanAbsDiff(a, b) {
    var sum = 0;
    for (var i = 0; i < a.length; i++) sum += Math.abs(a[i] - b[i]);
    return sum / a.length;
  }
  /**
   * 与基准比较：返回 {changed, algo, detail}（只读，绝不修改基准）
   * 基准图仅在 OCR 识别成功后由 updateBaseline() 更新；首帧无基准视为变化。
   */
  function detectChange(imageData) {
    var algo = Store.state.settings.hashAlgo || 'dhash';
    var noBaseline = algo === 'pixel' ? !baselinePixels : !baselineHash;
    if (noBaseline) {
      return { changed: true, algo: algo, detail: '首帧无基准', first: true };
    }
    if (algo === 'pixel') {
      var fp = pixelFingerprint(imageData);
      var diff = meanAbsDiff(baselinePixels, fp);
      return { changed: diff > PIXEL_THRESHOLD, algo: algo, detail: '平均像素差 ' + diff.toFixed(1) };
    }
    var h = dHash(imageData);
    var dist = hamming(baselineHash, h);
    return { changed: dist > 2, algo: algo, detail: '汉明距离 ' + dist };
  }
  function updateBaseline(imageData) {
    var algo = Store.state.settings.hashAlgo || 'dhash';
    if (algo === 'pixel') baselinePixels = pixelFingerprint(imageData);
    else baselineHash = dHash(imageData);
  }

  /* ---------------- OCR 适配器 ---------------- */
  /** 把 ImageData 编码为 PNG dataURL（供本地服务/mock 存档） */
  function toDataURL(imageData) {
    var c = document.createElement('canvas');
    c.width = imageData.width; c.height = imageData.height;
    c.getContext('2d').putImageData(imageData, 0, 0);
    return c.toDataURL('image/png');
  }
  /**
   * 识别数字，返回 Promise<{blue, red} | null>
   * 模式：
   *   'mock'    —— 演示识别（从模拟帧源读取数字，可模拟失败）
   *   'service' —— POST 到本地 OpenCV + PP-OCRv8 服务
   */
  function recognize(imageData, regionImage) {
    var s = Store.state.settings;
    if (s.ocrMode === 'service' && s.ocrEndpoint) {
      return recognizeByService(imageData);
    }
    return recognizeMock();
  }
  function recognizeMock() {
    return new Promise(function (resolve) {
      setTimeout(function () {
        var fail = mock.failNext || Math.random() < mock.failRate;
        if (fail) { mock.failNext = false; resolve(null); return; }
        resolve({ blue: mock.blue, red: mock.red });
      }, 260);
    });
  }
  function recognizeByService(imageData) {
    var s = Store.state.settings;
    try {
      var dataURL = toDataURL(imageData);
      return fetch(s.ocrEndpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ image: dataURL })
      }).then(function (r) {
        if (!r.ok) throw new Error('HTTP ' + r.status);
        return r.json();
      }).then(function (d) {
        var blue = Number(d.blue), red = Number(d.red);
        if (isNaN(blue) || isNaN(red) || blue < 0 || blue > 9 || red < 0 || red > 9) {
          throw new Error('识别结果不合法');
        }
        return { blue: blue, red: red };
      }).catch(function () { return null; });
    } catch (e) { return Promise.resolve(null); }
  }

  /* ---------------- 诊断事件 ---------------- */
  function emitEvent() {
    if (onEvent) onEvent(getDiagnostics());
  }
  function pushTimeline(type, text, detail) {
    diagnostics.timeline.unshift({ type: type, text: text, detail: detail || '', time: now() });
    if (diagnostics.timeline.length > 12) diagnostics.timeline.length = 12;
  }
  function getDiagnostics() {
    return {
      running: running,
      intervalMs: intervalMs,
      hasRegion: hasRegion(),
      region: getRegion(),
      baselineReady: !!(baselineHash || baselinePixels),
      baselineHash: baselineHash ? baselineHash.slice(0, 12) + '…' : (baselinePixels ? '像素指纹已建立' : '未建立'),
      regionImage: lastRegionImage,
      frames: diagnostics.frames,
      skipped: diagnostics.skipped,
      recognized: diagnostics.recognized,
      failed: diagnostics.failed,
      timeline: diagnostics.timeline.slice()
    };
  }

  /* ---------------- 单个轮询周期 ---------------- */
  function tick() {
    if (!running || !hasRegion()) return;
    var region = getRegion();
    var frame = grabFrame();
    var img = cropRegion(frame, region);
    lastRegionImage = toDataURL(img);
    diagnostics.frames++;

    var det = detectChange(img);
    if (!det.changed) {
      // 画面无变化：跳过，不调 OCR、不更新基准、不存数据
      diagnostics.skipped++;
      pushTimeline('skip', '画面无变化 · 跳过', det.detail);
      emitEvent();
      log('画面无变化（' + det.detail + '），跳过识别');
      return;
    }

    // 画面变化：触发 OCR
    recognize(img, lastRegionImage).then(function (res) {
      if (!running) return;
      if (!res) {
        // 识别失败：保留原基准图，流程不阻塞，等待下次变化重试
        diagnostics.failed++;
        pushTimeline('fail', '识别失败 · 保留基准图', '等待下次变化重试');
        emitEvent();
        log('OCR 识别失败，保留原基准图，等待下一次画面变化重试');
        return;
      }
      // 识别成功：更新基准图 + 带时间戳保存
      updateBaseline(img);
      diagnostics.recognized++;
      pushTimeline('ok', '识别成功 · 已保存', '蓝 ' + res.blue + ' / 红 ' + res.red);
      emitEvent();
      var Engine = global.Engine;
      if (Engine && Engine.pushRecord) {
        Engine.pushRecord({
          red: res.red, blue: res.blue,
          issue: null, time: now(),
          source: 'screen',
          note: '选区OCR · ' + (Store.state.settings.ocrMode === 'service' ? 'PP-OCRv8' : '演示识别')
        });
      }
      log('识别到数字：蓝 ' + res.blue + ' / 红 ' + res.red + '，已带时间戳保存');
    });
  }

  function log(text) {
    if (Store && Store.log) Store.log(text);
    if (onLog) onLog();
  }
  var onLog = null;

  /* ---------------- 启停 ---------------- */
  function start() {
    if (running) return;
    if (!hasRegion()) return;
    running = true;
    baselineHash = null; baselinePixels = null;
    emitLogSafe('开始选区采集（每 ' + (intervalMs / 1000) + ' 秒一帧 · 变化检测 + OCR）');
    // 立即抓首帧建立基准，之后按间隔轮询
    setTimeout(function () { if (running) tick(); }, 400);
    timer = setInterval(tick, intervalMs);
  }
  function stop() {
    if (!running) return;
    running = false;
    if (timer) { clearInterval(timer); timer = null; }
    emitLogSafe('停止选区采集');
    emitEvent();
  }
  function emitLogSafe(text) { log(text); }

  function setIntervalMs(ms) { intervalMs = ms; }
  function forceNextFail() { mock.failNext = true; }
  function setChangeEvery(n) { mock.changeEvery = n; }

  global.Capture = {
    init: function (opts) {
      opts = opts || {};
      onEvent = opts.onEvent || null;
      onLog = opts.onLog || null;
    },
    hasRegion: hasRegion,
    getRegion: getRegion,
    setRegion: setRegion,
    clearRegion: clearRegion,
    resetBaseline: resetBaseline,
    paintPreview: paintPreview,
    grabFrame: grabFrame,
    simulateFrameChange: simulateFrameChange,
    detectChange: detectChange,
    start: start,
    stop: stop,
    isRunning: function () { return running; },
    getDiagnostics: getDiagnostics,
    setIntervalMs: setIntervalMs,
    forceNextFail: forceNextFail,
    setChangeEvery: setChangeEvery
  };
})(window);
