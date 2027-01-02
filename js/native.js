/* ============ native.js — Capacitor 原生桥接（系统级屏幕选区/采集） ============
 *
 * 只在 Capacitor Android WebView 内生效；浏览器预览时 isNative=false，
 * 上层 app.js 会走原有的演示帧源降级路径。
 *
 * 原生插件 ScreenCapture 暴露：
 *   requestPermission()          {granted}
 *   selectRegion({delayMs, initialRect})  —— 一次框多个区，initialRect 为上次选区默认框
 *   startCapture({blueRegion, redRegion, intervalMs, algo, issueRegion?, countdownRegion?})
 *   stopCapture()
 *   getStatus()                  {ready, running, region:"蓝;红[;期号][;倒计时]"}
 *   getOverlayStatus()           {granted}  —— 是否有「显示在其他应用上层」权限（倒计时浮层）
 *   openOverlaySettings()        —— 跳系统设置页开启该权限
 * 事件：
 *   captureEvent {type,text,detail}
 *   captureData  {red,blue,time,issue}   issue 为可见期号（"期 1203"），未读出时为空
 *   capturePreviewPair {blue,red,blueCaption,redCaption,issue,issueCaption,issueNumber,savedIssue}
 *                issueNumber 为本帧识别期号（-1=未读出），savedIssue 为已写入期号（-1=尚无）
 *   captureCountdown {seconds,phase,retryStreak}  倒计时选区读秒与阶段同步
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
  var onData = null;          // function(red,blue,time,issue)
  var onPreview = null;       // function(dataUrl,caption)
  var onPreviewPair = null;   // function(blueUrl,redUrl,blueCaption,redCaption,issueUrl,issueCaption,issueNumber,savedIssue)
  var onCountdown = null;     // function(seconds,phase,retryStreak)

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
        selectRegion: function (o) { return call('selectRegion', o || {}); },
        startCapture: function (o) { return call('startCapture', o || {}); },
        stopCapture: function () { return call('stopCapture', {}); },
        setCaptureInterval: function (o) { return call('setCaptureInterval', o || {}); },
        getStatus: function () { return call('getStatus', {}); },
        getOverlayStatus: function () { return call('getOverlayStatus', {}); },
        openOverlaySettings: function () { return call('openOverlaySettings', {}); },
        getDesktopStatus: function () { return call('getDesktopStatus', {}); },
        setOverlayEnabled: function (o) { return call('setOverlayEnabled', o || {}); },
        setOverlayOpacity: function (o) { return call('setOverlayOpacity', o || {}); },
        updateDesktopForecast: function (o) { return call('updateDesktopForecast', o || {}); },
        setUiBackground: function (o) { return call('setUiBackground', o || {}); },
        addListener: function (eventName, cb) {
          if (!C || typeof C.addListener !== 'function') return null;
          return C.addListener(PLUGIN, eventName, cb);
        }
      };
    }
    return plugin;
  }

  // v1.89：captureData 有两条投递通道——Capacitor 的 notifyListeners（WebMessageListener
  // 的 postMessage）与原生直接 bridge.eval 调 __dmOnCaptureData。实测真机（ColorOS）在后台
  // 时 postMessage 会排队延迟到回前台才一次性按旧顺序送达，而 evaluateJavascript 立即执行。
  // 两条都走，用「最近处理过的 time 集合」去重（不能只比上一个 time：排队的旧消息回前台后
  // 是按 82209→82215 的顺序补送的，只比最后一个会漏判，导致同一期重复入库）。
  var seenDataTimes = {};
  var seenDataOrder = [];

  function handleCaptureData(d) {
    if (!d || !onData) return;
    var t = d.time;
    if (t !== undefined && t !== null) {
      if (seenDataTimes[t]) return;
      seenDataTimes[t] = 1;
      seenDataOrder.push(t);
      if (seenDataOrder.length > 200) {
        var old = seenDataOrder.shift();
        delete seenDataTimes[old];
      }
    }
    // 兜一层：业务渲染出错（某个视图取不到节点等）不能把异常抛回原生回调链，
    // 否则后续每一帧的 captureData 都可能停在同一个异常上，表现为悬浮窗/界面不再更新
    try { onData(d.red, d.blue, d.time, d.issue || ''); }
    catch (e) { if (global.console) console.warn('captureData handler failed', e); }
  }

  function init(opts) {
    opts = opts || {};
    onEvent = opts.onEvent || null;
    onData = opts.onData || null;
    onPreview = opts.onPreview || null;
    onPreviewPair = opts.onPreviewPair || null;
    onCountdown = opts.onCountdown || null;
    if (!isNative) return;
    var p = getPlugin();
    if (!p) return;
    if (listenersBound) return;
    listenersBound = true;
    // 原生 bridge.eval 直投入口（后台也能立刻执行）
    global.__dmOnCaptureData = function (red, blue, time, issue) {
      handleCaptureData({ red: red, blue: blue, time: time, issue: issue });
    };
    try {
      p.addListener('captureEvent', function (e) {
        if (onEvent) onEvent(e.type, e.text, e.detail);
      });
      p.addListener('captureData', function (d) {
        handleCaptureData(d);
      });
      p.addListener('capturePreview', function (d) {
        if (onPreview) onPreview(d.image, d.caption);
      });
      p.addListener('capturePreviewPair', function (d) {
        if (onPreviewPair) onPreviewPair(d.blue, d.red, d.blueCaption, d.redCaption,
          d.issue || '', d.issueCaption || '',
          typeof d.issueNumber === 'number' ? d.issueNumber : -1,
          typeof d.savedIssue === 'number' ? d.savedIssue : -1);
      });
      p.addListener('captureCountdown', function (d) {
        if (onCountdown) onCountdown(
          typeof d.seconds === 'number' ? d.seconds : -1,
          d.phase || 'countdown',
          typeof d.retryStreak === 'number' ? d.retryStreak : 0);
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

  /**
   * 解析 "蓝;红[;期号][;倒计时]" 为 {blue, red[, issue][, countdown]}；
   * 第三/四段可选，空段表示未启用（如 "蓝;红;;倒计时"）；坐标不合法返回 null。
   */
  function parseRegionPair(s) {
    var parts = String(s || '').split(';');
    if (parts.length < 2) return null;
    var blue = parseRect(parts[0]), red = parseRect(parts[1]);
    if (!blue || !red || blue.w <= 0 || blue.h <= 0 || red.w <= 0 || red.h <= 0) return null;
    var out = { blue: blue, red: red };
    if (parts.length >= 3 && parts[2] && parts[2].trim()) {
      var issue = parseRect(parts[2]);
      if (issue && issue.w > 0 && issue.h > 0) out.issue = issue;
    }
    if (parts.length >= 4 && parts[3] && parts[3].trim()) {
      var cd = parseRect(parts[3]);
      if (cd && cd.w > 0 && cd.h > 0) out.countdown = cd;
    }
    return out;
  }

  /** 把选区对象拼回 "蓝;红[;期号][;倒计时]"（供 initialRect 回传） */
  function formatRegionPair(pair) {
    if (!pair || !pair.blue || !pair.red) return '';
    function f(r) { return [r.x, r.y, r.w, r.h].join(','); }
    var s = f(pair.blue) + ';' + f(pair.red);
    var issue = pair.issue && pair.issue.w > 0 && pair.issue.h > 0 ? f(pair.issue) : '';
    var cd = pair.countdown && pair.countdown.w > 0 && pair.countdown.h > 0 ? f(pair.countdown) : '';
    if (!issue && !cd) return s;
    if (!cd) return s + ';' + issue;
    return s + ';' + issue + ';' + cd;
  }

  /** 抓取真实屏幕并打开系统级双选区界面，返回 {blue, red} 两个归一化矩形。
   *  delayMs：延迟抓帧毫秒数，给用户时间切到目标软件显示数字（原生侧计时，后台有效）。
   *  initialRect：上次选区 "x,y,w,h;x,y,w,h"，传入后框选界面直接把两个框摆在旧位置。 */
  function selectRegion(opts) {
    var p = getPlugin();
    if (!p) return Promise.reject(new Error('原生插件不可用'));
    opts = opts || {};
    return p.selectRegion({
      delayMs: opts.delayMs || 0,
      initialRect: opts.initialRect || ''
    }).then(function (r) {
      var pair = parseRegionPair(r && r.region);
      if (!pair) throw new Error('选区返回为空或格式错误');
      return pair;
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
    var payload = {
      blueRegion: fmt(opts.blueRegion),
      redRegion: fmt(opts.redRegion),
      intervalMs: opts.intervalMs || 10000,
      algo: opts.algo || 'dhash'
    };
    // 期号选区可选：只有真正框了才传，旧版原生不认这个字段时也能照常工作
    if (opts.issueRegion && opts.issueRegion.w > 0 && opts.issueRegion.h > 0) {
      payload.issueRegion = fmt(opts.issueRegion);
    }
    // 倒计时选区可选：启用后先读秒，倒计时结束再抓期号/红蓝，识别出来后重新读秒
    if (opts.countdownRegion && opts.countdownRegion.w > 0 && opts.countdownRegion.h > 0) {
      payload.countdownRegion = fmt(opts.countdownRegion);
    }
    return p.startCapture(payload).then(function () {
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

  /** 采集中更新原生轮询间隔（毫秒）：服务不重启，下一帧立即按新周期抓帧 */
  function setCaptureInterval(ms) {
    var p = getPlugin();
    if (!p || !p.setCaptureInterval) return Promise.resolve(false);
    return p.setCaptureInterval({ intervalMs: ms })
      .then(function () { return true; })
      .catch(function () { return false; });
  }

  function getStatus() {
    var p = getPlugin();
    if (!p) return Promise.resolve({ ready: false, running: false });
    return p.getStatus().then(function (r) {
      ready = !!(r && r.ready);
      capturing = !!(r && r.running);
      // 原生 SharedPreferences 里存的上次选区，作为 localStorage 被清空时的兜底
      return { ready: ready, running: capturing, region: (r && r.region) || '' };
    }).catch(function () { return { ready: ready, running: capturing, region: '' }; });
  }

  // ---- 历史数据文件导出/导入（原生 SAF 文件选择器；浏览器降级 download/file input） ----
  var DATA_PLUGIN = 'DataFile';
  function dataCall(method, options) {
    if (!isNative || !C || typeof C.nativePromise !== 'function') {
      return Promise.reject(new Error('原生桥不可用'));
    }
    return C.nativePromise(DATA_PLUGIN, method, options || {});
  }

  /** 导出文件到用户选择的位置；content=文本内容（opts.base64=true 时为 base64 二进制）, fileName=建议文件名, mimeType=MIME */
  function exportFile(content, fileName, mimeType, opts) {
    var isB64 = !!(opts && opts.base64);
    if (!isNative) {
      // 浏览器降级：Blob + a.download
      return new Promise(function (resolve, reject) {
        try {
          var payload = content;
          if (isB64) {
            var bin = atob(content);
            var arr = new Uint8Array(bin.length);
            for (var i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
            payload = arr;
          }
          var blob = new Blob([payload], { type: (mimeType || 'text/plain') + (isB64 ? '' : ';charset=utf-8') });
          var url = URL.createObjectURL(blob);
          var a = document.createElement('a');
          a.href = url; a.download = fileName || 'backup.txt';
          document.body.appendChild(a); a.click(); document.body.removeChild(a);
          setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
          resolve({ ok: true, name: fileName });
        } catch (e) { reject(e); }
      });
    }
    var payload = {
      content: content, fileName: fileName || 'backup.txt', mimeType: mimeType || 'text/plain'
    };
    if (isB64) payload.encodingBase64 = true;
    return dataCall('exportFile', payload);
  }

  /** 转发文件：原生把 base64 写缓存并调起系统分享面板；浏览器用 Web Share API（不支持时 reject 提示改用下载） */
  function shareFile(content, fileName, mimeType, opts) {
    var isB64 = !!(opts && opts.base64);
    if (isNative) {
      var payload = {
        content: content,
        fileName: fileName || 'share.png',
        mimeType: mimeType || 'image/png',
        title: (opts && opts.title) || '分享'
      };
      if (opts && opts.text) payload.text = opts.text;
      return dataCall('shareFile', payload);
    }
    return new Promise(function (resolve, reject) {
      try {
        if (!navigator.share) {
          reject(new Error('当前浏览器不支持直接转发，请先下载图片'));
          return;
        }
        var file = null;
        if (isB64 && typeof File === 'function') {
          var bin = atob(content);
          var arr = new Uint8Array(bin.length);
          for (var i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
          file = new File([arr], fileName || 'share.png', { type: mimeType || 'image/png' });
        }
        var data = { title: (opts && opts.title) || fileName || '分享', text: (opts && opts.text) || '' };
        if (file) {
          if (navigator.canShare && !navigator.canShare({ files: [file] })) {
            reject(new Error('当前浏览器不支持分享文件，请先下载图片'));
            return;
          }
          data.files = [file];
        }
        navigator.share(data).then(function () {
          resolve({ ok: true, name: fileName });
        }).catch(function (e) {
          if (e && e.name === 'AbortError') reject(new Error('已取消分享'));
          else reject(new Error((e && e.message) || '分享失败'));
        });
      } catch (e) {
        reject(e);
      }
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
    return dataCall('importFile', {}).then(resolveImportResult);
  }

  /**
   * 取走外部 App「用其他应用打开 / 分享」过来的文件内容；没有待处理文件时 resolve(null)。
   * 走来源 App 的临时 URI 授权，能读取微信/QQ 放在 Android/data 受保护目录里的文件。
   */
  function acceptSharedFile() {
    if (!isNative) return Promise.resolve(null);
    return dataCall('acceptSharedFile', {}).then(function (r) {
      if (!r || r.none) return null;
      return resolveImportResult(r);
    });
  }

  /* ---------------- 大文件分块读取（避免 1MB 级模型包卡在 WebView 桥消息上） ---------------- */

  function b64ToBytes(b64) {
    var bin = atob(b64 || '');
    var len = bin.length;
    var out = new Uint8Array(len);
    for (var i = 0; i < len; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  function bytesToText(bytes) {
    if (typeof TextDecoder !== 'undefined') {
      return new TextDecoder('utf-8').decode(bytes);
    }
    // 极老 WebView 降级：逐段 percent 解码
    var s = '';
    for (var i = 0; i < bytes.length; i++) s += '%' + ('0' + bytes[i].toString(16)).slice(-2);
    try { return decodeURIComponent(s); } catch (e) { return s; }
  }

  /** 按 token 分块拉取原生缓存文件并还原为 UTF-8 文本 */
  function readImportToken(token) {
    return new Promise(function (resolve, reject) {
      var parts = [];
      var total = 0;
      var offset = 0;
      var CHUNK = 131072;
      var MAX_TOTAL = 40 * 1024 * 1024;   // 与原生上限一致，防异常死循环
      var MAX_ROUNDS = 400;
      var rounds = 0;
      function cleanup() { dataCall('releaseImport', { token: token }).catch(function () {}); }
      function fail(msg) { cleanup(); reject(new Error(msg)); }
      function step() {
        if (++rounds > MAX_ROUNDS || total > MAX_TOTAL) { fail('读取异常：数据超出预期大小'); return; }
        var askedOffset = offset;
        dataCall('readChunk', { token: token, offset: askedOffset, limit: CHUNK }).then(function (c) {
          var chunk = b64ToBytes(c && c.data ? c.data : '');
          var nextOffset = c && typeof c.offset === 'number' ? c.offset : askedOffset + chunk.length;
          if (!(c && c.eof) && nextOffset <= askedOffset) {
            // 原生没有前进：绝不能原地再请求，否则会无限循环、界面卡死不报错
            fail('读取中断：文件指针未前进（offset=' + askedOffset + '）');
            return;
          }
          if (chunk.length) {
            parts.push(chunk);
            total += chunk.length;
          }
          offset = nextOffset;
          if (c && c.eof) {
            var all = new Uint8Array(total);
            var pos = 0;
            for (var i = 0; i < parts.length; i++) { all.set(parts[i], pos); pos += parts[i].length; }
            cleanup();
            resolve(bytesToText(all));
          } else if (!chunk.length) {
            fail('读取中断：文件块为空');
          } else {
            step();
          }
        }).catch(function (err) {
          cleanup();
          reject(err);
        });
      }
      step();
    });
  }

  /** 原生返回 {token,name,size} 时拉全量文本；兼容旧版直接返回 {content} */
  function resolveImportResult(r) {
    if (!r || !r.token) return Promise.resolve(r);
    var name = r.name || '';
    var size = r.size || 0;
    return readImportToken(r.token).then(function (text) {
      return { content: text, name: name, size: size };
    });
  }

  /** 是否已获得「所有文件访问」权限（应用内文件列表导入用） */
  function hasAllFilesAccess() {
    if (!isNative) return Promise.resolve({ granted: false });
    return dataCall('hasAllFilesAccess', {}).catch(function () { return { granted: false }; });
  }

  /** 打开系统「所有文件访问」设置页 */
  function requestAllFilesAccess() {
    if (!isNative) return Promise.resolve();
    return dataCall('requestAllFilesAccess', {});
  }

  /** 列出本机公开目录里可导入的文件（默认 .json）；返回 {files:[{path,name,size,mtime,source}]} */
  function listStorageFiles(accept) {
    if (!isNative) return Promise.resolve({ files: [] });
    return dataCall('listStorageFiles', { accept: accept || '.json' });
  }

  /** 按绝对路径直接读取文本文件（需「所有文件访问」权限）；内部自动分块拉取完整文本 */
  function readStorageFile(path) {
    if (!isNative) return Promise.reject(new Error('原生桥不可用'));
    return dataCall('readStorageFile', { path: path }).then(resolveImportResult);
  }

  // ---- 应用私有目录备份（自动备份 / 恢复）----
  // 私有目录不需要存储权限，卸载重装才丢；文件名限字母数字汉字点横线。

  /** 写私有备份文件；name 限 1-80 位文件名字符 */
  function writePrivateFile(name, content) {
    if (!isNative) return Promise.reject(new Error('原生桥不可用'));
    return dataCall('writePrivateFile', { name: name, content: content });
  }

  /** 列私有备份文件；返回 {files:[{name,size,mtime}]}（新在前） */
  function listPrivateFiles() {
    if (!isNative) return Promise.resolve({ files: [] });
    return dataCall('listPrivateFiles', {});
  }

  /** 读私有备份文件全文；返回 {content,size} */
  function readPrivateFile(name) {
    if (!isNative) return Promise.reject(new Error('原生桥不可用'));
    return dataCall('readPrivateFile', { name: name });
  }

  /** 删私有备份文件（滚动清理旧快照用） */
  function deletePrivateFile(name) {
    if (!isNative) return Promise.resolve();
    return dataCall('deletePrivateFile', { name: name });
  }

  /** 采集诊断信息：{ready,running,lastError,lastGrabBlack,mlKitReady,ppOcrReady,ppOcrError,region}；浏览器降级全 false，原生桥异常如实抛出 */
  function getDiag() {
    if (!isNative) {
      return Promise.resolve({ ready: false, running: false, lastError: '', lastGrabBlack: false, mlKitReady: false, ppOcrReady: false, ppOcrError: '', region: '' });
    }
    return call('getDiag', {});
  }

  /** 短暂手机震动（终极6 命中）；安装版走原生 Vibrator，失败或非原生回退 Vibration API */
  function vibrate(ms) {
    var d = Math.max(1, Math.min(1000, Math.round(ms || 180)));
    function webFallback() {
      try { if (navigator.vibrate) navigator.vibrate(d); } catch (e) { /* 不支持则忽略 */ }
    }
    if (!isNative) { webFallback(); return Promise.resolve(); }
    return call('vibrate', { ms: d }).catch(webFallback);
  }

  // ---- 应用内更新：下载更新包（ZIP 内 APK 或直接 APK）、解压并调起系统安装 ----
  var UPDATER_PLUGIN = 'AppUpdater';

  /**
   * 下载并安装新版本。
   * url：更新包地址；fileName：保存的 APK 文件名；onProgress(percent, received, total) 可选；
   * sha256：更新包（ZIP/APK）的 SHA-256，原生侧下载完成后先校验再安装。
   * 原生环境走 AppUpdater 插件；浏览器预览环境下退化为新窗口打开下载链接。
   */
  function downloadAndInstall(url, fileName, onProgress, sha256, opts) {
    if (!isNative || !C || typeof C.nativePromise !== 'function') {
      try { if (typeof window.open === 'function') window.open(url, '_blank'); } catch (e) {}
      return Promise.resolve({ ok: false, fallback: true });
    }
    var handle = null;
    function cleanup() {
      if (!handle) return;
      try {
        if (typeof handle.remove === 'function') handle.remove();
        else if (typeof handle.then === 'function') handle.then(function (h) { if (h && h.remove) h.remove(); });
      } catch (e) {}
      handle = null;
    }
    if (typeof onProgress === 'function' && C && typeof C.addListener === 'function') {
      try {
        handle = C.addListener(UPDATER_PLUGIN, 'updateProgress', function (d) {
          onProgress(
            (d && d.percent) || 0,
            (d && d.received) || 0,
            (d && d.total) || 0
          );
        });
      } catch (e) { handle = null; }
    }
    var payload = {
      url: url,
      fileName: fileName || 'predict-update.apk',
      sha256: sha256 || ''
    };
    if (opts && opts.wifiOnly) payload.wifiOnly = true;
    return C.nativePromise(UPDATER_PLUGIN, 'downloadAndInstall', payload).then(function (r) {
      cleanup();
      return r;
    }, function (err) {
      cleanup();
      throw err;
    });
  }

  /** 获取设备主 ABI（如 arm64-v8a / armeabi-v7a）；非原生环境返回 native:false */
  function getAbi() {
    if (!isNative || !C || typeof C.nativePromise !== 'function') {
      return Promise.resolve({ abi: '', native: false });
    }
    return C.nativePromise(UPDATER_PLUGIN, 'getAbi', {}).then(function (r) {
      return { abi: (r && r.abi) || '', native: true };
    }).catch(function () {
      return { abi: '', native: true };
    });
  }

  // ---- 选区倒计时浮层（SYSTEM_ALERT_WINDOW）----

  /** 是否已获得「显示在其他应用上层」权限；非原生环境视为 false */
  function getOverlayStatus() {
    var p = getPlugin();
    if (!p) return Promise.resolve({ granted: false });
    return p.getOverlayStatus()
      .then(function (r) { return { granted: !!(r && r.granted) }; })
      .catch(function () { return { granted: false }; });
  }

  /** 跳到系统「显示在其他应用上层」设置页 */
  function openOverlaySettings() {
    var p = getPlugin();
    if (!p) return Promise.resolve(false);
    return p.openOverlaySettings().then(function () { return true; }).catch(function () { return false; });
  }

  // ---- 桌面能力：实时悬浮窗 ----

  var DESKTOP_DEFAULT = { overlayGranted: false, overlayEnabled: false, overlayShowing: false, overlayOpacity: 100 };

  /** 桌面显示状态；非原生环境返回全 false */
  function getDesktopStatus() {
    var p = getPlugin();
    if (!p) return Promise.resolve(DESKTOP_DEFAULT);
    return p.getDesktopStatus().then(function (r) {
      var op = Number(r && r.overlayOpacity);
      return {
        overlayGranted: !!(r && r.overlayGranted),
        overlayEnabled: !!(r && r.overlayEnabled),
        overlayShowing: !!(r && r.overlayShowing),
        overlayOpacity: (isFinite(op) && op >= 20 && op <= 100) ? op : 65
      };
    }).catch(function () { return DESKTOP_DEFAULT; });
  }

  /** 打开/关闭实时悬浮窗开关；无权限时返回 { ok:false, needPermission:true } */
  function setOverlayEnabled(enabled) {
    var p = getPlugin();
    if (!p) return Promise.resolve({ ok: false, needPermission: false });
    return p.setOverlayEnabled({ enabled: !!enabled }).catch(function (e) {
      return { ok: false, needPermission: false, error: (e && e.message) || String(e) };
    });
  }

  /** 设置悬浮窗整体视觉透明度（20–100）：持久化并实时生效，不影响热区与穿透 */
  function setOverlayOpacity(opacity) {
    var p = getPlugin();
    if (!p || !p.setOverlayOpacity) return Promise.resolve({ ok: false });
    var v = Number(opacity);
    v = (isFinite(v) && v >= 20 && v <= 100) ? Math.round(v) : 65;
    return p.setOverlayOpacity({ opacity: v }).catch(function () { return { ok: false }; });
  }

  /** 把最新倾向与概率推给原生（悬浮窗实时刷新） */
  function updateDesktopForecast(data) {
    var p = getPlugin();
    if (!p) return Promise.resolve({ ok: false });
    return p.updateDesktopForecast(data || {}).catch(function () { return { ok: false }; });
  }

  /** 把当前皮肤页面背景色同步给原生，供冷启动 / Activity 重建 / 切回时铺同色底，避免白屏闪烁 */
  function setUiBackground(color) {
    var p = getPlugin();
    if (!p || !p.setUiBackground) return Promise.resolve({ ok: false });
    return p.setUiBackground({ color: color || '' }).catch(function () { return { ok: false }; });
  }

  global.NativeCapture = {
    isNative: isNative,
    getDesktopStatus: getDesktopStatus,
    setOverlayEnabled: setOverlayEnabled,
    setOverlayOpacity: setOverlayOpacity,
    updateDesktopForecast: updateDesktopForecast,
    setUiBackground: setUiBackground,
    exportFile: exportFile,
    shareFile: shareFile,
    importFile: importFile,
    hasAllFilesAccess: hasAllFilesAccess,
    requestAllFilesAccess: requestAllFilesAccess,
    listStorageFiles: listStorageFiles,
    readStorageFile: readStorageFile,
    acceptSharedFile: acceptSharedFile,
    writePrivateFile: writePrivateFile,
    listPrivateFiles: listPrivateFiles,
    readPrivateFile: readPrivateFile,
    deletePrivateFile: deletePrivateFile,
    getDiag: getDiag,
    vibrate: vibrate,
    downloadAndInstall: downloadAndInstall,
    getAbi: getAbi,
    init: init,
    isReady: function () { return ready; },
    isCapturing: function () { return capturing; },
    setCapturing: function (v) { capturing = !!v; },
    requestPermission: requestPermission,
    getPermissionReason: function () { return lastPermissionReason; },
    selectRegion: selectRegion,
    parseRegionPair: parseRegionPair,
    formatRegionPair: formatRegionPair,
    startCapture: startCapture,
    stopCapture: stopCapture,
    setCaptureInterval: setCaptureInterval,
    getStatus: getStatus,
    getOverlayStatus: getOverlayStatus,
    openOverlaySettings: openOverlaySettings
  };
})(window);
