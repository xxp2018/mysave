/* ============ native.js — Capacitor 原生桥接（系统级屏幕选区/采集） ============
 *
 * 只在 Capacitor Android WebView 内生效；浏览器预览时 isNative=false，
 * 上层 app.js 会走原有的演示帧源降级路径。
 *
 * 原生插件 ScreenCapture 暴露：
 *   requestPermission()          {granted}
 *   selectRegion()               {blue:{x,y,w,h}, red:{x,y,w,h}} —— 一次框两个区
 *   startCapture({blueRegion, redRegion, intervalMs, algo})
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
  var onPreview = null;       // function(dataUrl,caption)
  var onPreviewPair = null;   // function(blueUrl,redUrl,blueCaption,redCaption)

  // Capacitor 6 原生桥只注入 window.Capacitor.isNativePlatform/nativePromise/addListener 等底层方法，
  // registerPlugin() 由 @capacitor/core 这个 JS 包提供，本项目是纯 <script> 标签未加载该包，
  // 因此不能直接 registerPlugin，改用原生注入的 nativePromise / addListener 直接按插件名调用。
  var PLUGIN = 'ScreenCapture';

  function call(method, options) {
    if (!isNative || !C || typeof C.nativePromise !== 'function') {
      return Promise.reject(new Error('原生桥不可用'));
    }
    return C.nativePromise(PLUGIN, method, options || {});
  }

  function getPlugin() {
    if (!isNative || !C || typeof C.nativePromise !== 'function') return null;
    if (!plugin) {
      plugin = {
        requestPermission: function () { return call('requestPermission', {}); },
        selectRegion: function () { return call('selectRegion', {}); },
        startCapture: function (o) { return call('startCapture', o || {}); },
        stopCapture: function () { return call('stopCapture', {}); },
        getStatus: function () { return call('getStatus', {}); },
        addListener: function (eventName, cb) {
          if (!C || typeof C.addListener !== 'function') return null;
          return C.addListener(PLUGIN, eventName, cb);
        }
      };
    }
    return plugin;
  }

  function init(opts) {
    opts = opts || {};
    onEvent = opts.onEvent || null;
    onData = opts.onData || null;
    onPreview = opts.onPreview || null;
    onPreviewPair = opts.onPreviewPair || null;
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
      p.addListener('capturePreview', function (d) {
        if (onPreview) onPreview(d.image, d.caption);
      });
      p.addListener('capturePreviewPair', function (d) {
        if (onPreviewPair) onPreviewPair(d.blue, d.red, d.blueCaption, d.redCaption);
      });
    } catch (e) {}
  }

  var lastPermissionReason = '';

  function requestPermission() {
    var p = getPlugin();
    if (!p) { lastPermissionReason = '原生插件不可用'; return Promise.resolve(false); }
    return p.requestPermission().then(function (r) {
      ready = !!(r && r.granted);
      lastPermissionReason = (r && r.reason) || '';
      return ready;
    }).catch(function (e) {
      lastPermissionReason = (e && e.message) || String(e);
      return false;
    });
  }

  /** 解析 "x,y,w,h"；原生返回 "x,y,w,h;x,y,w,h"（蓝;红） */
  function parseRect(s) {
    var a = String(s || '').split(',');
    if (a.length < 4) return null;
    var r = { x: +a[0], y: +a[1], w: +a[2], h: +a[3] };
    if (!isFinite(r.x) || !isFinite(r.y) || !isFinite(r.w) || !isFinite(r.h)) return null;
    return r;
  }

  /** 抓取真实屏幕并打开系统级双选区界面，返回 {blue, red} 两个归一化矩形。
   *  delayMs：延迟抓帧毫秒数，给用户时间切到目标软件显示数字（原生侧计时，后台有效）。 */
  function selectRegion(opts) {
    var p = getPlugin();
    if (!p) return Promise.reject(new Error('原生插件不可用'));
    opts = opts || {};
    return p.selectRegion({ delayMs: opts.delayMs || 0 }).then(function (r) {
      var s = r && r.region;
      if (!s) throw new Error('选区返回为空');
      var parts = String(s).split(';');
      if (parts.length < 2) throw new Error('需要蓝、红两个选区');
      var blue = parseRect(parts[0]), red = parseRect(parts[1]);
      if (!blue || !red) throw new Error('选区格式错误');
      return { blue: blue, red: red };
    });
  }

  /** 启动原生轮询采集 */
  function startCapture(opts) {
    var p = getPlugin();
    if (!p) return Promise.reject(new Error('原生插件不可用'));
    opts = opts || {};
    function fmt(r) {
      r = r || {};
      return [r.x || 0, r.y || 0, r.w || 0, r.h || 0].join(',');
    }
    return p.startCapture({
      blueRegion: fmt(opts.blueRegion),
      redRegion: fmt(opts.redRegion),
      intervalMs: opts.intervalMs || 10000,
      algo: opts.algo || 'dhash'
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

  // ---- 历史数据文件导出/导入（原生 SAF 文件选择器；浏览器降级 download/file input） ----
  var DATA_PLUGIN = 'DataFile';
  function dataCall(method, options) {
    if (!isNative || !C || typeof C.nativePromise !== 'function') {
      return Promise.reject(new Error('原生桥不可用'));
    }
    return C.nativePromise(DATA_PLUGIN, method, options || {});
  }

  /** 导出文本文件到用户选择的位置；content=文本内容, fileName=建议文件名, mimeType=MIME */
  function exportFile(content, fileName, mimeType) {
    if (!isNative) {
      // 浏览器降级：Blob + a.download
      return new Promise(function (resolve, reject) {
        try {
          var blob = new Blob([content], { type: (mimeType || 'text/plain') + ';charset=utf-8' });
          var url = URL.createObjectURL(blob);
          var a = document.createElement('a');
          a.href = url; a.download = fileName || 'backup.txt';
          document.body.appendChild(a); a.click(); document.body.removeChild(a);
          setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
          resolve({ ok: true, name: fileName });
        } catch (e) { reject(e); }
      });
    }
    return dataCall('exportFile', {
      content: content, fileName: fileName || 'backup.txt', mimeType: mimeType || 'text/plain'
    });
  }

  /** 导入：打开系统文件选择器，读取选中文件文本；返回 {content, name} */
  function importFile() {
    if (!isNative) {
      return new Promise(function (resolve, reject) {
        var input = document.createElement('input');
        input.type = 'file';
        input.accept = '.json,.csv,.txt,application/json,text/csv,text/plain';
        input.onchange = function () {
          var file = input.files && input.files[0];
          if (!file) { reject(new Error('未选择文件')); return; }
          var reader = new FileReader();
          reader.onload = function () { resolve({ content: String(reader.result || ''), name: file.name }); };
          reader.onerror = function () { reject(new Error('读取文件失败')); };
          reader.readAsText(file, 'UTF-8');
        };
        input.click();
      });
    }
    return dataCall('importFile', {});
  }

  global.NativeCapture = {
    isNative: isNative,
    exportFile: exportFile,
    importFile: importFile,
    init: init,
    isReady: function () { return ready; },
    isCapturing: function () { return capturing; },
    setCapturing: function (v) { capturing = !!v; },
    requestPermission: requestPermission,
    getPermissionReason: function () { return lastPermissionReason; },
    selectRegion: selectRegion,
    startCapture: startCapture,
    stopCapture: stopCapture,
    getStatus: getStatus
  };
})(window);
