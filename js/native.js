/* ============ native.js — Capacitor 原生桥接（系统级屏幕选区/采集） ============
 *
 * 只在 Capacitor Android WebView 内生效；浏览器预览时 isNative=false，
 * 上层 app.js 会走原有的演示帧源降级路径。
 *
 * 原生插件 ScreenCapture 暴露：
 *   requestPermission()          {granted}
 *   selectRegion()               {region:"x,y,w,h"}   —— 抓真实屏幕 + 系统级选区
 *   startCapture({region, intervalMs, algo, ocrEndpoint})
 *   stopCapture()
 *   getStatus()                  {ready, running}
 * 事件：
 *   captureEvent {type,text,detail}
 *   captureData  {red,blue,time}
 */
(function (global) {
  'use strict';

  var C = global.Capacitor;
  var plugin = null;
  var isNative = !!(C && typeof C.isNativePlatform === 'function' && C.isNativePlatform());
  var ready = false;          // MediaProjection 是否已授权
  var capturing = false;      // 原生轮询是否运行中
  var listenersBound = false;

  var onEvent = null;         // function(type,text,detail)
  var onData = null;          // function(red,blue,time)

  function getPlugin() {
    if (!isNative || !C) return null;
    if (!plugin) {
      try { plugin = C.registerPlugin('ScreenCapture'); } catch (e) { plugin = null; }
    }
    return plugin;
  }

  function init(opts) {
    opts = opts || {};
    onEvent = opts.onEvent || null;
    onData = opts.onData || null;
    if (!isNative) return;
    var p = getPlugin();
    if (!p) return;
    if (listenersBound) return;
    listenersBound = true;
    try {
      p.addListener('captureEvent', function (e) {
        if (onEvent) onEvent(e.type, e.text, e.detail);
      });
      p.addListener('captureData', function (d) {
        if (onData) onData(d.red, d.blue, d.time);
      });
    } catch (e) {}
  }

  function requestPermission() {
    var p = getPlugin();
    if (!p) return Promise.resolve(false);
    return p.requestPermission().then(function (r) {
      ready = !!(r && r.granted);
      return ready;
    }).catch(function () { return false; });
  }

  /** 抓取当前真实屏幕并打开系统级选区界面，返回归一化 region 对象 */
  function selectRegion() {
    var p = getPlugin();
    if (!p) return Promise.reject(new Error('原生插件不可用'));
    return p.selectRegion().then(function (r) {
      var s = r && r.region;
      if (!s) throw new Error('选区返回为空');
      var a = String(s).split(',');
      if (a.length < 4) throw new Error('选区格式错误');
      return { x: +a[0], y: +a[1], w: +a[2], h: +a[3] };
    });
  }

  /** 启动原生轮询采集 */
  function startCapture(opts) {
    var p = getPlugin();
    if (!p) return Promise.reject(new Error('原生插件不可用'));
    opts = opts || {};
    var region = opts.region || {};
    return p.startCapture({
      region: [region.x, region.y, region.w, region.h].join(','),
      intervalMs: opts.intervalMs || 10000,
      algo: opts.algo || 'dhash',
      ocrEndpoint: opts.ocrEndpoint || ''
    }).then(function () {
      capturing = true;
      return true;
    });
  }

  function stopCapture() {
    capturing = false;
    var p = getPlugin();
    if (!p) return Promise.resolve(false);
    return p.stopCapture().then(function () { return true; }).catch(function () { return false; });
  }

  function getStatus() {
    var p = getPlugin();
    if (!p) return Promise.resolve({ ready: false, running: false });
    return p.getStatus().then(function (r) {
      ready = !!(r && r.ready);
      capturing = !!(r && r.running);
      return { ready: ready, running: capturing };
    }).catch(function () { return { ready: ready, running: capturing }; });
  }

  global.NativeCapture = {
    isNative: isNative,
    init: init,
    isReady: function () { return ready; },
    isCapturing: function () { return capturing; },
    setCapturing: function (v) { capturing = !!v; },
    requestPermission: requestPermission,
    selectRegion: selectRegion,
    startCapture: startCapture,
    stopCapture: stopCapture,
    getStatus: getStatus
  };
})(window);
