/* 应用主逻辑：页面渲染、自动刷新、价格到达提醒、统计展示 */
(function () {
  'use strict';

  var APP_VERSION = '1.16.2';
  /* 更新清单（火山引擎 TOS softprogram/mysoft/version.json）：
     {version, versionCode, date, url, notes, force, sha256, integrity:{alg:'RS256',payload,signature}}
     integrity 为发布端对清单正文的 RS256 签名（私钥仅存发布机，不入库不入包）。
     App 与浏览器先验签并比对正文字段，下载完成后再核对 APK 的 SHA-256 指纹，任一不符拒绝安装（v1.12.29 可信更新） */
  var UPDATE_MANIFEST_URL = 'https://softprogram.tos-cn-beijing.volces.com/mysoft/version.json';
  var UPDATE_AUTO_KEY = 'sdtool.updateAutoCheckDate';
  /* 复盘提醒：记录「上一个交易日的预测已提醒过」，同一交易日只提醒一次 */
  var REVIEW_NOTIFY_KEY = 'sdtool.reviewNotifiedDate';
  var WATCH_PAGE_SIZE = 20;

  var S = {
    page: 'watch',
    watchSort: 'default',    /* v1.12.23：首页自选股排序键，持久化在 Store.settings.watchSort */
    watchQuery: '',          /* v1.12.40：自选搜索关键字 */
    watchGroup: '',          /* v1.12.40：自选分组过滤（''=全部） */
    batchMode: false,        /* v1.16.0：首页批量管理模式 */
    batchSel: {},            /* v1.16.0：批量勾选的 secid 集合 */
    sectorNotifyBusy: false, /* v1.16.0：订阅板块收盘速览防重入 */
    dailyBriefBusy: false,   /* v1.16.0：收盘一句播报防重入 */
    dailyBriefDone: false,   /* v1.16.0：本次会话已播报 */
    watchLimit: 20,          /* 首页自选每次展示的条数，点击「显示更多」每次加 20 */
    /* 页面历史栈：栈底恒为首页 watch，记录 tab 页导航顺序，供系统返回键/全面屏手势逐页回退 */
    pageStack: ['watch'],
    quotes: {},
    klineCache: {},
    selected: null,
    timer: null,
    timerMs: 0,
    refreshing: false,
    lastUpdate: 0,
    searchTimer: null,
    charts: {},
    modalCleanup: [],
    historyDate: null,
    reviewBusy: false,       /* 每日预测保存进行中 */
    reviewDate: null,        /* 复盘页当前查看的日期（null = 汇总） */
    reviewNotified: false,
    heatTab: 'sector',
    heatKind: 'industry',
    heatSector: null,
    heatCache: {},
    detailSecid: null,
    detailOpen: false,
    detailFrom: 'watch',
    detailTitle: '',
    updateInfo: null,
    updateDownloading: false,
    updateChecking: false,
    updateListener: null,
    klineView: { count: 20, offset: 0, sub: 'vol', cross: null, boll: false, period: 'day' },
    klineFull: false,
    klineFullPrevCount: null,
    klineFullRedraw: null,
    klineCleanup: null,
    klineEventCache: null,
    weekCache: {},
    autoScanTried: false,
    m60Cache: {},
    scanResults: null,
    scanTs: 0,
    scanBusy: false,
    scanFilter: 'all',
    backtestResult: null,
    backtestId: 'weighted',
    strategyRows: null,
    strategyAll: null,
    newsCache: {},
    newsLoading: false,
    newsFilter: 'all',
    newsStock: 'all',
    newsCat: 'all',
    newsMark: 'all',
    newsQuery: '',
    newsLimit: 10,
    newsMap: {},
    newsToken: 0,
    newsUpdated: 0,
    aiSecid: null,
    aiHorizons: [1, 2, 3, 4, 5],
    aiResult: null,
    aiBusy: false,
    aiError: '',
    aiToken: 0,
    aiRank: null,        /* 自选股相对强弱排序状态：{busy, res, err} */
    aiRankToken: 0,
    /* v1.11.0 选股：筛选条件持久化在 Store.pickCfg，这里只放运行时状态 */
    pickCfg: null,
    pickPhase: 'idle',   /* idle | listing | scanning | done | error */
    /* v1.12.51 选股策略：strong=强势三连筛（默认，置前）low=相对低位入场 */
    pickStrategy: 'strong',
    strongPhase: 'idle', strongError: '', strongProgress: null, strongRes: null, strongToken: 0,
    pickSource: '',
    pickDelayed: false,
    pickTruncated: false,
    pickTotal: 0,
    pickError: '',
    pickCoarse: null,    /* 粗筛结果 { picked, total, capped, dropped } */
    pickItems: null,     /* 精筛后的原始结果（未过滤状态） */
    pickSummary: null,
    pickProgress: null,  /* { scanned, total, found, name } */
    pickToken: 0,
    pickAbort: false,
    pickTs: 0,
    detailAiToken: 0,
    detailLlmToken: 0,
    /* v1.12.32 复盘明细：一次最多展示的天数、展开中的交易日、跳转目标 */
    reviewDayLimit: 14,
    reviewOpen: {},
    reviewScrollTo: '',
    llmState: null,      /* 详情页 AI 综合预测卡片状态：{secid, tab, phase, key, ...} */
    llmListenersReady: false,
    webOverlayOpen: false,
    docOverlayOpen: false,
    docFont: 16,
    sigCheckBusy: false,
    lzCheckBusy: false,
    btStart: '',
    btEnd: '',
    btFee: 0.03,
    /* v1.8.9 相对低位：判定结果按 secid 缓存，图上标注按 rows 引用缓存（重载K线自动失效） */
    lowZoneResult: {},
    lzMarkCache: null,
    btSlip: 0.02
  };

  function $(sel, root) { return (root || document).querySelector(sel); }
  function $$(sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); }
  function esc(v) {
    return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function dirClass(pct) { return pct > 0 ? 'up' : (pct < 0 ? 'down' : 'flat'); }
  function signNum(n, digits) { var d = digits == null ? 2 : digits; return (n > 0 ? '+' : '') + Number(n).toFixed(d); }
  function fmtPrice(q) { return q && typeof q.price === 'number' ? q.price.toFixed(2) : '--'; }
  function fmtVol(v) {
    v = Number(v) || 0;
    if (v >= 1e8) return (v / 1e8).toFixed(2) + '亿手';
    if (v >= 1e4) return (v / 1e4).toFixed(2) + '万手';
    return Math.round(v).toLocaleString('zh-CN') + '手';
  }
  function fmtAmount(v) {
    v = Number(v) || 0;
    if (v >= 1e8) return (v / 1e8).toFixed(2) + '亿元';
    if (v >= 1e4) return (v / 1e4).toFixed(2) + '万元';
    return Math.round(v).toLocaleString('zh-CN') + '元';
  }
  function fmtTime(ts) {
    if (!ts) return '--:--:--';
    var d = new Date(ts), p = function (n) { return n < 10 ? '0' + n : '' + n; };
    return p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds());
  }
  /* v1.12.42：单条 toast 替换旧提示并置底，避免连续操作堆叠遮挡标题/筛选栏 */
  var _toastFadeTimer = null, _toastRemoveTimer = null;
  function toast(title, body, warn) {
    var host = $('#toastHost');
    if (!host) return;
    clearTimeout(_toastFadeTimer);
    clearTimeout(_toastRemoveTimer);
    host.innerHTML = '';
    var div = document.createElement('div');
    div.className = 'toast' + (warn ? ' warn' : '');
    div.setAttribute('role', 'status');
    div.setAttribute('aria-atomic', 'true');
    div.innerHTML = '<div class="toast-title">' + esc(title) + '</div>' + (body ? '<div class="toast-body">' + esc(body) + '</div>' : '');
    host.appendChild(div);
    _toastFadeTimer = setTimeout(function () { div.style.opacity = '0'; div.style.transition = 'opacity .25s'; }, 3200);
    _toastRemoveTimer = setTimeout(function () { div.remove(); }, 3500);
  }

  /* v1.12.42：无障碍语义补齐——表单 label 与控件关联、切换类按钮 aria-pressed */
  var _fieldSeq = 0;
  function linkFieldLabels(root) {
    var scope = root || document;
    var fields = scope.querySelectorAll ? scope.querySelectorAll('.field, .lz-cfg-field') : [];
    for (var i = 0; i < fields.length; i++) {
      var field = fields[i];
      var lbl = field.querySelector(':scope > label');
      var ctrl = field.querySelector(':scope > input, :scope > select, :scope > textarea');
      if (!lbl || !ctrl || lbl.getAttribute('for')) continue;
      if (!ctrl.id) ctrl.id = 'fld_' + (++_fieldSeq);
      lbl.setAttribute('for', ctrl.id);
    }
  }
  function syncToggleAria(root) {
    var scope = root || document;
    var btns = scope.querySelectorAll ? scope.querySelectorAll('.selector-chip, .chip-btn, .skin-chip[data-action="set-theme"]') : [];
    for (var i = 0; i < btns.length; i++) {
      if (btns[i].tagName === 'BUTTON') btns[i].setAttribute('aria-pressed', btns[i].classList.contains('active') ? 'true' : 'false');
    }
  }

  /* v1.12.22：交易时段与「今天」一律按北京时间（东八区）判定，不再依赖设备本地时区 */
  function bjNow() {
    if (window.TradeCal && TradeCal.bjNow) return TradeCal.bjNow();
    var n = new Date();
    return new Date(n.getTime() + (n.getTimezoneOffset() + 480) * 60000);
  }
  function bjTodayStr() {
    if (window.TradeCal && TradeCal.bjDateStr) return TradeCal.bjDateStr();
    var d = bjNow(), m = d.getMonth() + 1, dd = d.getDate();
    return d.getFullYear() + '-' + (m < 10 ? '0' + m : m) + '-' + (dd < 10 ? '0' + dd : dd);
  }
  function marketState() {
    var d = bjNow(), day = d.getDay(), t = d.getHours() * 60 + d.getMinutes();
    /* v1.12.22：法定节假日休市按交易日历判定（ai/trade_calendar.json，覆盖期内有效）；
       日历未就绪或超出覆盖期时回退到「周末休市、工作日开市」的兜底口径 */
    var strict = (window.TradeCal && TradeCal.isTradingDayStrict) ? TradeCal.isTradingDayStrict(bjTodayStr()) : null;
    var tradingDay = (strict == null) ? (day !== 0 && day !== 6) : strict;
    if (!tradingDay) return { text: '非交易日', cls: 'closed' };
    if (t >= 570 && t <= 690) return { text: '交易时段', cls: 'live' };
    if (t >= 780 && t <= 900) return { text: '交易时段', cls: 'live' };
    /* 9:15~9:30 集合竞价（含 9:25 撮合后待开盘）：当日尚无连续成交，选股走昨收降级口径 */
    if (t >= 555 && t < 570) return { text: t < 565 ? '集合竞价' : '待开盘', cls: 'closed', auction: true };
    if (t < 570) return { text: '待开盘', cls: 'closed' };
    if (t > 690 && t < 780) return { text: '午间休市', cls: 'closed' };
    return { text: '已收盘', cls: 'closed' };
  }
  function updateStatus() {
    var m = marketState();
    var chip = $('#marketStatus');
    chip.textContent = m.text;
    chip.className = 'status-chip ' + m.cls;
    $('#lastUpdate').textContent = S.lastUpdate ? '更新于 ' + fmtTime(S.lastUpdate) : '尚未更新';
  }

  var _sysThemeMql = null, _sysThemeHandler = null;
  function systemTheme() {
    try {
      if (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches) return 'dark';
    } catch (e) {}
    return 'red';
  }
  function applyTheme(theme) {
    var pref = ['red', 'dark', 'glass', 'manga', 'sakura', 'system'].indexOf(theme) >= 0 ? theme : 'red';
    var t = pref === 'system' ? systemTheme() : pref;
    document.documentElement.setAttribute('data-theme', t);
    document.documentElement.setAttribute('data-theme-pref', pref);
    /* 玻璃皮肤需要一层背景光晕做「折射源」；其他皮肤下该层 display:none。
       同时同步浏览器地址栏/状态栏颜色，避免玻璃皮肤配红顶栏。 */
    try {
      var meta = document.querySelector('meta[name="theme-color"]');
      if (meta) meta.setAttribute('content', t === 'glass' ? '#e6ecf7' : (t === 'dark' ? '#0f172a' : (t === 'sakura' ? '#f178a6' : (t === 'manga' ? '#e52424' : '#c62828'))));
    } catch (e) {}
    /* 液态玻璃皮肤：通知原生把顶部状态栏图标/系统时间改成黑色（浅色背景）；
       其他皮肤恢复白字红底（含赤潮少年漫的正红顶栏）。仅 APK 原生环境生效，浏览器/PWA 无此插件则静默跳过。 */
    try {
      if (window.Capacitor && typeof window.Capacitor.nativePromise === 'function' &&
          (!window.Capacitor.isNativePlatform || window.Capacitor.isNativePlatform())) {
        window.Capacitor.nativePromise('StatusBar', 'setLight', { light: t === 'glass' }).catch(function () {});
      }
    } catch (e) {}
    /* 跟随系统：系统浅/深色切换时同步刷新生效主题 */
    try {
      if (window.matchMedia) {
        if (!_sysThemeMql) _sysThemeMql = window.matchMedia('(prefers-color-scheme: dark)');
        if (!_sysThemeHandler) {
          _sysThemeHandler = function () {
            if ((document.documentElement.getAttribute('data-theme-pref') || '') === 'system') {
              document.documentElement.setAttribute('data-theme', systemTheme());
            }
          };
          if (_sysThemeMql.addEventListener) _sysThemeMql.addEventListener('change', _sysThemeHandler);
          else if (_sysThemeMql.addListener) _sysThemeMql.addListener(_sysThemeHandler);
        }
      }
    } catch (e) {}
  }

  /* ---------- 全屏 K 线：横屏 ----------
     APK 内用原生插件真旋转（configChanges 已含 orientation，不重建 Activity，页面状态不丢）；
     浏览器/PWA 用 Screen Orientation API（需全屏才生效）；都不支持时退化 CSS 全屏铺满，
     只把画布撑到屏幕尺寸，不改方向，用户自己转手机也能看。 */
  var _orientPlugin = null;
  function orientNative() {
    if (!capBridge()) return null;
    if (!_orientPlugin) {
      var proxy = {};
      ['lockLandscape', 'unlock'].forEach(function (m) {
        proxy[m] = function () { return window.Capacitor.nativePromise('ScreenOrientation', m, {}); };
      });
      _orientPlugin = proxy;
    }
    return _orientPlugin;
  }
  function isPortrait() {
    try { return window.innerHeight >= window.innerWidth; } catch (e) { return true; }
  }
  /* 进入横屏：先试原生，再试浏览器全屏+方向锁，都失败就保持竖屏但铺满 */
  function enterFullLandscape() {
    var op = orientNative();
    if (op) { op.lockLandscape().catch(function () {}); return Promise.resolve('native'); }
    var el = document.documentElement;
    var so = window.screen && screen.orientation;
    var enter = (el.requestFullscreen && !document.fullscreenElement)
      ? el.requestFullscreen().catch(function () { return null; })
      : Promise.resolve(null);
    return enter.then(function () {
      if (so && so.lock) return so.lock('landscape').then(function () { return 'web'; }).catch(function () { return 'css'; });
      return 'css';
    }).catch(function () { return 'css'; });
  }
  function exitFullLandscape() {
    var op = orientNative();
    if (op) { op.unlock().catch(function () {}); return; }
    try {
      var so = window.screen && screen.orientation;
      if (so && so.unlock) so.unlock();
    } catch (e) {}
    try {
      if (document.fullscreenElement && document.exitFullscreen) document.exitFullscreen().catch(function () {});
    } catch (e) {}
  }

  /* ---------- 通用弹窗 ---------- */
  var _vvHandler = null;
  /* 软键盘弹出时 visualViewport 会变小，把遮罩收缩到键盘上方的可视区域，
     这样顶部展示的弹窗始终完整可见、内部可滚动，输入框不会被键盘盖住。 */
  function applyModalViewport() {
    var bd = $('.modal-backdrop');
    if (!bd) return;
    var vv = window.visualViewport;
    if (vv) {
      bd.style.top = vv.offsetTop + 'px';
      bd.style.left = vv.offsetLeft + 'px';
      bd.style.width = vv.width + 'px';
      bd.style.height = vv.height + 'px';
      bd.style.bottom = 'auto';
      bd.style.right = 'auto';
    }
  }
  function openModal(html, onClose, opts) {
    closeModal();
    var root = $('#modalRoot');
    /* 检查更新等无输入框弹窗走屏幕居中；K线横屏全屏走铺满；其余弹窗仍顶部对齐以避让软键盘 */
    var bdCls = 'modal-backdrop' + (opts && opts.centered ? ' modal-center' : '') + (opts && opts.full ? ' modal-fs' : '');
    root.innerHTML = '<div class="' + bdCls + '"><div class="modal" role="dialog" aria-modal="true">' + html + '</div></div>';
    S.modalCleanup = [];
    if (typeof onClose === 'function') S.modalCleanup.push(onClose);
    $('.modal-backdrop', root).addEventListener('click', function (e) {
      /* 铺满模式下点空白不关闭：横屏看 K 线时容易误触，必须点关闭按钮或按返回 */
      if (e.target === $('.modal-backdrop', root) && !(opts && opts.full)) closeModal();
    });
    /* 键盘/视口变化：动态贴合可视区域；输入框聚焦时滚动到可见处 */
    applyModalViewport();
    var vv = window.visualViewport;
    if (vv && !_vvHandler) {
      _vvHandler = function () { applyModalViewport(); };
      vv.addEventListener('resize', _vvHandler);
      vv.addEventListener('scroll', _vvHandler);
    }
    $('.modal', root).addEventListener('focusin', function (e) {
      var t = e.target;
      if (t && /^(INPUT|SELECT|TEXTAREA)$/.test(t.tagName)) {
        setTimeout(function () {
          try { t.scrollIntoView({ block: 'center', behavior: 'smooth' }); } catch (err) {}
        }, 220);
      }
    });
  }
  function closeModal() {
    S.modalCleanup.forEach(function (fn) { try { fn(); } catch (e) {} });
    S.modalCleanup = [];
    var vv = window.visualViewport;
    if (vv && _vvHandler) {
      vv.removeEventListener('resize', _vvHandler);
      vv.removeEventListener('scroll', _vvHandler);
      _vvHandler = null;
    }
    $('#modalRoot').innerHTML = '';
  }
  function showDisclaimer() {
    openModal(
      '<div class="modal-head"><h3>使用前必读</h3></div>' +
      '<div class="disclaimer-text">' +
      '<p><strong>本软件为个人金融数据学习、复盘与统计分析工具。</strong></p>' +
      '<p>不构成任何股票投资建议，不指导买卖，不承诺收益，不荐股，不具备证券咨询资质。</p>' +
      '<p>指标组合预测由技术指标计算与历史同信号频率得出，仅供学习参考，不保证准确；所有投资决策与风险由用户自行承担。</p>' +
      '<p>价格到达提醒仅提示"价格已到指定数值"，不含任何交易建议。所有投资决策与风险由用户自行承担。</p>' +
      '</div>' +
      '<div class="modal-foot"><button class="primary-btn" data-action="ack-disclaimer">我已阅读并理解，仅用于学习统计</button></div>'
    );
  }

  /* ---------- 图表 ---------- */
  function baseChartOptions() {
    return {
      responsive: true, maintainAspectRatio: false,
      plugins: {
        legend: { labels: { color: '#64748b', boxWidth: 11, font: { size: 10 } } },
        tooltip: { bodyFont: { size: 11 }, titleFont: { size: 11 } }
      },
      scales: {
        x: { ticks: { color: '#64748b', font: { size: 10 } }, grid: { display: false } },
        y: { ticks: { color: '#64748b', font: { size: 10 } }, grid: { color: '#eef1f6' } }
      }
    };
  }
  function makeChart(id, type, data, options) {
    var canvas = document.getElementById(id);
    if (!canvas || !window.Chart) return;
    if (S.charts[id]) { try { S.charts[id].destroy(); } catch (e) {} delete S.charts[id]; }
    var opt = Object.assign(baseChartOptions(), options || {});
    S.charts[id] = new Chart(canvas.getContext('2d'), { type: type, data: data, options: opt });
  }
  function destroyCharts() {
    Object.keys(S.charts).forEach(function (id) {
      try { S.charts[id].destroy(); } catch (e) {}
      delete S.charts[id];
    });
  }

  /* ---------- 刷新 ---------- */
  function cachedQuotes() {
    var day = Store.getDay(Store.dateStr());
    return Object.keys(day.quotes || {}).map(function (secid) {
      var last = day.quotes[secid].last || {};
      return Object.assign({ secid: secid }, last);
    }).filter(function (q) { return typeof q.price === 'number'; });
  }
  function loadQuotesFromCache() {
    cachedQuotes().forEach(function (q) { S.quotes[q.secid] = q; });
  }

  function scheduleTimer() {
    if (S.timer) clearInterval(S.timer);
    var sec = Store.getSettings().intervalSec || 10;
    var ms = marketState().cls === 'live' ? sec * 1000 : 60000;
    S.timerMs = ms;
    S.timer = setInterval(function () { refreshAll(false); }, ms);
  }
  function ensureTimer() {
    var sec = Store.getSettings().intervalSec || 10;
    var want = marketState().cls === 'live' ? sec * 1000 : 60000;
    if (want !== S.timerMs) scheduleTimer();
  }

  function localNotificationsPlugin() {
    var plugins = window.Capacitor && window.Capacitor.Plugins;
    return plugins && plugins.LocalNotifications;
  }

  /* 原生系统通知插件（Android APK）：后台闹钟拉行情 → 系统通知栏推送，App 关闭也生效
     Capacitor 7 纯静态页没有 registerPlugin 生成的 Plugins.PriceAlert 对象，
     统一改用 bridge 的 nativePromise('PriceAlert', method, args) 直连原生。 */
  function capBridge() {
    return (window.Capacitor && window.Capacitor.nativePromise && window.Capacitor.isNativePlatform &&
      window.Capacitor.isNativePlatform()) ? window.Capacitor : null;
  }
  var _nativeMethods = ['syncConfig', 'requestPermission', 'testNotify', 'fireNow', 'checkNow', 'takeLogs', 'clearLogs', 'getStatus', 'openExternal', 'openInApp', 'consumeRoute'];
  function priceAlertPlugin() {
    if (!capBridge()) return null;
    var proxy = {};
    _nativeMethods.forEach(function (m) {
      proxy[m] = function (args) { return window.Capacitor.nativePromise('PriceAlert', m, args || {}); };
    });
    return proxy;
  }
  function hasNativeNotify() { return !!capBridge(); }

  /* AI 综合预测原生后台插件（APK 内）：后台线程请求大模型接口（内置方舟密钥），完成后系统通知 + llmDone 事件 */
  function llmNative() { return !!capBridge(); }
  function llmNativeCall(method, args) {
    if (!llmNative()) return Promise.reject(new Error('非原生环境'));
    return window.Capacitor.nativePromise('LlmJudge', method, args || {});
  }
  function ensureLlmNativeListener() {
    if (S.llmListenersReady || !llmNative()) return;
    S.llmListenersReady = true;
    var cap = capBridge();
    if (cap && cap.addListener) {
      try {
        cap.addListener('LlmJudge', 'llmDone', function (ev) {
          try { onLlmNativeDone(ev || {}); } catch (e) {}
        });
      } catch (e) {}
    }
  }

  /* 把提醒规则/开关/阈值同步给原生层，供后台定时检查使用 */
  function syncNativeAlerts() {
    var PA = priceAlertPlugin();
    if (!PA || !PA.syncConfig) return;
    var s = Store.getSettings();
    try {
      PA.syncConfig({
        enabled: !!s.notify,
        settings: JSON.stringify(s),
        alerts: JSON.stringify(Store.getAlerts()),
        watch: JSON.stringify(Store.getWatch()),
        intervalSec: s.intervalSec || 10
      }).catch(function () {});
    } catch (e) {}
  }

  /* 取回原生后台推送产生的记录，合并进本地历史 */
  function pullNativeLogs() {
    var PA = priceAlertPlugin();
    if (!PA || !PA.takeLogs) return;
    try {
      PA.takeLogs().then(function (res) {
        var logs = (res && res.logs) || [];
        if (!logs.length) return;
        var exist = {};
        Store.getAlertLogs().forEach(function (l) { exist[l.id] = true; });
        var added = false;
        logs.forEach(function (l) {
          if (!l || !l.id || exist[l.id]) return;
          Store.addAlertLog({
            id: l.id, secid: l.secid, code: l.code, name: l.name, type: l.type,
            price: l.price, target: l.target, text: l.text, ts: l.ts, date: l.date,
            source: l.source || 'system-notification'
          });
          added = true;
        });
        if (added) {
          if (S.page === 'history') renderHistory();
          if (S.page === 'alerts') renderAlerts();
        }
      }).catch(function () {});
    } catch (e) {}
  }

  /* 勿扰时段（v1.12.41）：设置里可开；该时段内不弹页面提示与系统通知，仍记录预警日志。 */
  function inQuietHours() {
    var s = Store.getSettings();
    if (!s.quietEnabled) return false;
    function mins(v) {
      var p = String(v || '').split(':');
      var h = parseInt(p[0], 10), m = parseInt(p[1] || '0', 10);
      if (!isFinite(h) || !isFinite(m)) return -1;
      return h * 60 + m;
    }
    var a = mins(s.quietStart || '22:00'), b = mins(s.quietEnd || '07:00');
    if (a < 0 || b < 0 || a === b) return false;
    var now = new Date(), cur = now.getHours() * 60 + now.getMinutes();
    return a < b ? (cur >= a && cur < b) : (cur >= a || cur < b);
  }

  function notify(title, body, log) {
    if (inQuietHours()) { if (log) Store.addAlertLog(log); return; }
    toast(title, body, true);
    if (log) Store.addAlertLog(log);
    var settings = Store.getSettings();
    if (!settings.notify) return;

    // 优先：原生系统通知（状态栏），由系统展示，App 后台/关闭同样可见
    var PA = priceAlertPlugin();
    if (PA && PA.fireNow) {
      var key = 'js-' + Date.now() + '-' + Math.floor(Math.random() * 1000);
      var logObj = log ? Object.assign({}, log, { source: 'system-notification', title: title, body: body }) : null;
      PA.fireNow({
        key: key, title: title, body: body,
        log: logObj ? JSON.stringify(logObj) : '{}',
        secid: (log && log.secid) ? log.secid : '',
        tab: (log && (log.type === 'sig' || log.type === 'long' || log.type === 'short' || log.type === 'lz')) ? 'kline' : 'trend'
      }).catch(function () {});
      return;
    }

    // 本地通知插件（无自研原生插件时的 APK 降级路径）
    var LN = localNotificationsPlugin();
    if (LN && LN.schedule) {
      LN.schedule({
        notifications: [{ id: Math.floor(Date.now() % 100000), title: title, body: body }]
      }).catch(function () {});
      return;
    }
    if ('Notification' in window && Notification.permission === 'granted') {
      try { new Notification(title, { body: body }); } catch (e) {}
    }
  }

  function checkAbnormal(quotes) {
    var settings = Store.getSettings();
    var day = Store.getDay(Store.dateStr());
    var logs = Store.getAlertLogs();
    quotes.forEach(function (q) {
      var prevRec = day.quotes && day.quotes[q.secid];
      var prev = prevRec && prevRec.last;
      var todayKey = Store.dateStr();

      if (Math.abs(q.pct) >= (Number(settings.ampThreshold) || 3)) {
        var hasAmp = logs.some(function (l) { return l.secid === q.secid && l.date === todayKey && l.type === 'amp'; });
        if (!hasAmp) {
          notify('日内波动数据提醒', q.name + ' 当前涨跌幅 ' + signNum(q.pct) + '%，达到设定的 ' + settings.ampThreshold + '% 观察阈值。仅为数据提醒。', {
            secid: q.secid, code: q.code, name: q.name, type: 'amp', price: q.price,
            target: settings.ampThreshold, text: '日内波动达到观察阈值'
          });
        }
      }
      if (prev && typeof prev.price === 'number' && prev.price > 0) {
        var delta = (q.price - prev.price) / prev.price * 100;
        if (Math.abs(delta) >= (Number(settings.quickThreshold) || 1.2)) {
          var recent = logs.some(function (l) {
            return l.secid === q.secid && l.type === 'quick' && Date.now() - l.ts < 15 * 60 * 1000;
          });
          if (!recent) {
            notify('短时波动数据提醒', q.name + ' 相邻快照间变动 ' + signNum(delta) + '%，达到设定的 ' + settings.quickThreshold + '% 观察阈值。', {
              secid: q.secid, code: q.code, name: q.name, type: 'quick', price: q.price,
              target: settings.quickThreshold, text: '短时波动达到观察阈值'
            });
          }
        }
      }
    });
  }

  /* v1.16.0 规则有效期：到期自动暂停并记日志，避免长期失效的旧规则一直占位 */
  function expireAlerts(alerts) {
    var now = Date.now(), changed = false;
    alerts.forEach(function (a) {
      if (!a || a.enabled === false || a.expired) return;
      var days = Number(a.expireDays) || 0;
      var created = Number(a.createdAt) || 0;
      if (days <= 0 || created <= 0) return;
      if (now - created < days * 86400000) return;
      a.enabled = false; a.expired = true; changed = true;
      Store.addAlertLog({
        secid: a.secid || '', code: a.code || '', name: a.name || '',
        type: 'expire', title: '预警规则过期',
        text: '「' + (a.name || a.code || '') + '」的提醒规则已满 ' + days + ' 天有效期，已自动暂停；可在预警中心重新启用'
      });
    });
    if (changed) Store.setAlerts(alerts);
  }

  /* 价位 / 涨跌幅 / 量比 等实时阈值检查（信号评分条件由 checkAlertSignals 单独异步检查） */
  function checkPriceAlerts(quotes) {
    var alerts = Store.getAlerts();
    expireAlerts(alerts);
    var today = Store.dateStr();
    alerts.forEach(function (a) {
      if (a.enabled === false || !a.secid) return;
      var q = quotes.filter(function (x) { return x.secid === a.secid; })[0];
      if (!q || typeof q.price !== 'number') return;
      var trig = a.triggered || {};
      var changed = false;
      function fireOnce(field, cond, title, body, log, target, text) {
        if (!cond || trig[field + 'Date'] === today) return;
        trig[field + 'Date'] = today; trig[field + 'Price'] = q.price; changed = true;
        notify(title, body, Object.assign({
          secid: q.secid, code: q.code, name: q.name, type: field, price: q.price, target: target, text: text
        }, log || {}));
      }
      if (a.upper) fireOnce('upper', q.price >= Number(a.upper), '价位到达提醒 · 上限',
        q.name + ' 当前价 ' + q.price.toFixed(2) + '，已达到你设置的上限数值 ' + Number(a.upper).toFixed(2) + '。仅为价格到达提醒。',
        null, Number(a.upper), '达到上限设定价');
      if (a.lower) fireOnce('lower', q.price <= Number(a.lower), '价位到达提醒 · 下限',
        q.name + ' 当前价 ' + q.price.toFixed(2) + '，已达到你设置的下限数值 ' + Number(a.lower).toFixed(2) + '。仅为价格到达提醒。',
        null, Number(a.lower), '达到下限设定价');
      if (a.pctUp > 0) fireOnce('pctUp', q.pct >= Number(a.pctUp), '涨跌幅阈值提醒 · 上涨',
        q.name + ' 当前涨跌幅 ' + signNum(q.pct) + '%，达到你设置的 +' + Number(a.pctUp).toFixed(2) + '% 阈值。仅为行情数据提醒。',
        null, Number(a.pctUp), '达到涨幅阈值');
      if (a.pctDown > 0) fireOnce('pctDown', q.pct <= -Number(a.pctDown), '涨跌幅阈值提醒 · 下跌',
        q.name + ' 当前涨跌幅 ' + signNum(q.pct) + '%，达到你设置的 -' + Number(a.pctDown).toFixed(2) + '% 阈值。仅为行情数据提醒。',
        null, Number(a.pctDown), '达到跌幅阈值');
      if (a.volRatio > 0 && typeof q.volRatio === 'number' && q.volRatio > 0) {
        fireOnce('vol', q.volRatio >= Number(a.volRatio), '成交量异动提醒',
          q.name + ' 当前量比 ' + Number(q.volRatio).toFixed(2) + ' 倍，达到你设置的 ' + Number(a.volRatio).toFixed(2) + ' 倍观察阈值。仅为成交量数据提醒。',
          null, Number(a.volRatio), '量比达到观察阈值');
      }
      if (changed) Store.updateAlert(a.id, { triggered: trig });
    });
  }

  /* 信号评分条件提醒：需要日线指标计算，在刷新行情 / 批量扫描 / 启动后异步检查 */
  function checkAlertSignals() {
    var alerts = Store.getAlerts().filter(function (a) {
      return a.enabled !== false && a.secid && (a.sigLong != null || a.sigShort != null || !!a.sigStrong);
    });
    if (!alerts.length || S.sigCheckBusy || !window.Stats || !Stats.evaluateAll) return;
    S.sigCheckBusy = true;
    var bySecid = {};
    alerts.forEach(function (a) { bySecid[a.secid] = true; });
    Promise.all(Object.keys(bySecid).map(function (sid) {
      var cached = S.scanResults && S.scanResults[sid];
      if (cached) return Promise.resolve({ secid: sid, r: cached });
      return ensureKline(sid).then(function (rows) {
        if (!rows || rows.length < 70) return null;
        var all = Stats.evaluateAll(rows, evalOptionsFor(sid));
        var w = all && all.byId && all.byId.weighted;
        if (!w) return null;
        var stock = Store.getWatch().filter(function (s) { return s.secid === sid; })[0] || {};
        return { secid: sid, r: { secid: sid, code: stock.code || '', name: stock.name || '', state: w.state, strength: w.strength, score: w.score, divergence: w.divergence || '', price: all.price, pct: all.pct } };
      }).catch(function () { return null; });
    })).then(function (list) {
      var resMap = {};
      list.forEach(function (x) { if (x) resMap[x.secid] = x.r; });
      var today = Store.dateStr();
      alerts.forEach(function (a) {
        var r = resMap[a.secid];
        if (!r || r.state === '观望') return;
        var strongOk = !a.sigStrong || r.strength === '强';
        if (!strongOk) return;
        var trig = a.triggered || {};
        var hit = false, field = '';
        if (r.state === '看涨' && a.sigLong != null && r.score >= Number(a.sigLong)) { field = 'sigLong'; hit = true; }
        if (r.state === '看跌' && a.sigShort != null && r.score <= Number(a.sigShort)) { field = 'sigShort'; hit = true; }
        /* 只勾选「仅强信号」而未填评分时：任意方向的强信号都提示 */
        if (!hit && a.sigStrong && a.sigLong == null && a.sigShort == null && r.strength === '强') {
          field = r.state === '看涨' ? 'sigLong' : 'sigShort'; hit = true;
        }
        if (!hit || trig[field + 'Date'] === today) return;
        trig[field + 'Date'] = today; trig[field + 'Score'] = r.score;
        Store.updateAlert(a.id, { triggered: trig });
        var dirTxt = r.state === '看涨' ? '看涨' : '看跌';
        var title = '信号条件提醒 · ' + dirTxt + '信号';
        var body = (r.name || a.name || '') + ' ' + (r.code || a.code || '') + '：综合评分 ' + (r.score > 0 ? '+' : '') + r.score +
          '，信号强度 ' + (r.strength === '强' ? '强' : (r.strength === '—' ? '观望' : r.strength)) +
          (r.divergence ? '，' + r.divergence : '') + '。仅为技术指标统计提醒，不构成投资建议。';
        notify(title, body, {
          secid: r.secid, code: r.code || a.code, name: r.name || a.name, type: field,
          price: r.price, target: r.score, text: dirTxt + '评分达到设定条件'
        });
      });
      S.sigCheckBusy = false;
    }).catch(function () { S.sigCheckBusy = false; });
  }

  /* 低位信号提醒（v1.8.9）：只对勾选了「低位信号」条件的自选股检查。
     判定用日K收盘数据，盘中不出提醒；风控否决的股票不会触发。
     同一只股票同一个结论等级每自然日只提醒一次，避免反复打扰。 */
  function checkLowZoneAlerts() {
    if (!window.LowZone || !LowZone.evaluate) return;
    var alerts = Store.getAlerts().filter(function (a) {
      return a.enabled !== false && a.secid && !!a.lzLevel;
    });
    if (!alerts.length) return;
    if (S.lzCheckBusy) return;
    S.lzCheckBusy = true;
    var bySecid = {};
    alerts.forEach(function (a) { bySecid[a.secid] = true; });
    /* 盘中不推：只跳过「最后一根是今天、且今天还没收盘」的股票，用昨收数据算出的结论照常可用 */
    var todayStr = Store.dateStr();
    var live = marketState().cls === 'live';
    Promise.all(Object.keys(bySecid).map(function (sid) {
      return ensureKline(sid).then(function (rows) {
        if (!rows || rows.length < 120) return null;
        var lastDate = String(rows[rows.length - 1].date || '');
        if (live && lastDate === todayStr) return null;
        var res = null;
        try { res = LowZone.evaluate(rows, {}); } catch (e) { return null; }
        return res ? { secid: sid, res: res } : null;
      }).catch(function () { return null; });
    })).then(function (list) {
      var map = {};
      list.forEach(function (x) { if (x) map[x.secid] = x.res; });
      var today = Store.dateStr();
      var rank = { none: 0, watch: 1, candidate: 2, confirm: 3 };
      alerts.forEach(function (a) {
        var res = map[a.secid];
        if (!res || res.veto && res.veto.vetoed) return;
        var st = res.state || 'none';
        var need = a.lzLevel === 'confirm' ? 3 : 2;
        if ((rank[st] || 0) < need) return;
        var trig = a.triggered || {};
        /* 同日同等级只推一次；等级升级（候选→确认）允许再推一次 */
        var lastRank = typeof trig.lzRank === 'number' ? trig.lzRank : 0;
        if (trig.lzDate === today && lastRank >= (rank[st] || 0)) return;
        trig.lzDate = today; trig.lzRank = rank[st] || 0;
        Store.updateAlert(a.id, { triggered: trig });
        var low = res.low || {};
        var lvl = st === 'confirm' ? '条件成立' : '候选';
        var name = a.name || '', code = a.code || '';
        notify('低位信号提醒 · ' + lvl, name + ' ' + code + '：' + (res.reason || '') +
          '（低位分 ' + (low.score == null ? '--' : low.score) + '）' +
          '。仅为技术指标统计结果，不预测最低价、不构成投资建议。', {
          secid: a.secid, code: code, name: name, type: 'lz',
          target: low.score, text: '相对低位信号达到' + lvl
        });
      });
      S.lzCheckBusy = false;
    }).catch(function () { S.lzCheckBusy = false; });
  }

  /* 技术形态提醒（v1.12.41）：均线站上/跌破、N 日新高/新低。
     需要日K数据，在刷新行情 / 批量扫描 / 启动后异步检查；同一条件每自然日提醒一次。 */
  function checkTechAlerts() {
    var alerts = Store.getAlerts().filter(function (a) {
      return a.enabled !== false && a.secid &&
        (a.maDir || a.newHigh > 0 || a.newLow > 0 || a.maCross || a.drawdownPct > 0);
    });
    if (!alerts.length || S.techCheckBusy) return;
    S.techCheckBusy = true;
    var bySecid = {};
    alerts.forEach(function (a) { bySecid[a.secid] = true; });
    Promise.all(Object.keys(bySecid).map(function (sid) {
      return ensureKline(sid).then(function (rows) {
        return rows && rows.length >= 10 ? { secid: sid, rows: rows } : null;
      }).catch(function () { return null; });
    })).then(function (list) {
      var map = {};
      list.forEach(function (x) { if (x) map[x.secid] = x.rows; });
      var today = Store.dateStr();
      alerts.forEach(function (a) {
        var rows = map[a.secid];
        if (!rows || !rows.length) return;
        var last = rows[rows.length - 1];
        var close = Number(last.close);
        if (!(close > 0)) return;
        var trig = a.triggered || {};
        var changed = false;
        function fire(field, cond, title, body, target, text) {
          if (!cond || trig[field + 'Date'] === today) return;
          trig[field + 'Date'] = today; trig[field + 'Price'] = close; changed = true;
          notify(title, body, { secid: a.secid, code: a.code, name: a.name, type: field, price: close, target: target, text: text });
        }
        if (a.maDir && a.maPeriod) {
          var p = Number(a.maPeriod) || 20;
          if (rows.length >= p) {
            var sum = 0, ok = true;
            for (var k = rows.length - p; k < rows.length; k++) {
              var cv = Number(rows[k].close);
              if (!isFinite(cv)) { ok = false; break; }
              sum += cv;
            }
            if (ok) {
              var ma = sum / p;
              var above = close >= ma;
              var wantAbove = a.maDir !== 'below';
              fire('ma', wantAbove ? above : !above,
                '均线形态提醒 · ' + (wantAbove ? '站上 MA' : '跌破 MA') + p,
                (a.name || '') + ' 最新收盘 ' + close.toFixed(2) + '，' + (above ? '站上' : '跌破') + ' MA' + p + '（' + ma.toFixed(2) + '）。仅为均线数据提醒，不构成投资建议。',
                ma, (wantAbove ? '站上 ' : '跌破 ') + 'MA' + p);
            }
          }
        }
        function nHighLow(field, n, isHigh) {
          n = Math.floor(Number(n) || 0);
          if (!(n > 0) || rows.length < n + 1) return;
          var ref = isHigh ? -Infinity : Infinity;
          for (var k = rows.length - 1 - n; k < rows.length - 1; k++) {
            var v = Number(isHigh ? rows[k].high : rows[k].low);
            if (!isFinite(v)) continue;
            if (isHigh ? v > ref : v < ref) ref = v;
          }
          var now = Number(isHigh ? last.high : last.low);
          if (!isFinite(ref) || !isFinite(now)) return;
          var cond = isHigh ? now >= ref : now <= ref;
          var lab = n + ' 日新' + (isHigh ? '高' : '低');
          fire(field, cond, lab + '提醒',
            (a.name || '') + ' 最新' + (isHigh ? '最高 ' : '最低 ') + now.toFixed(2) + '，' + (cond ? '已创 ' : '未创 ') + lab + '（参考 ' + ref.toFixed(2) + '）。仅为价格区间数据提醒，不构成投资建议。',
            ref, lab);
        }
        if (a.newHigh > 0) nHighLow('newHigh', a.newHigh, true);
        if (a.newLow > 0) nHighLow('newLow', a.newLow, false);
        /* v1.16.0 均线金叉/死叉：用最后两根日K的 MA(fast)、MA(slow) 相对位置翻转判定 */
        function maAt(endIdx, p) {
          if (endIdx + 1 < p) return null;
          var sum = 0;
          for (var i = endIdx + 1 - p; i <= endIdx; i++) {
            var v = Number(rows[i].close);
            if (!isFinite(v)) return null;
            sum += v;
          }
          return sum / p;
        }
        if (a.maCross) {
          var fast = Number(a.maCrossFast) || 5, slow = Number(a.maCrossSlow) || 10;
          if (fast < slow && rows.length >= slow + 1) {
            var pf = maAt(rows.length - 2, fast), ps = maAt(rows.length - 2, slow);
            var cf = maAt(rows.length - 1, fast), cs = maAt(rows.length - 1, slow);
            if (pf != null && ps != null && cf != null && cs != null) {
              var wantGolden = a.maCross !== 'dead';
              var cross = wantGolden ? (pf <= ps && cf > cs) : (pf >= ps && cf < cs);
              fire('maCross', cross, '均线交叉提醒 · ' + (wantGolden ? '金叉' : '死叉'),
                (a.name || '') + ' 最新收盘 ' + close.toFixed(2) + '，MA' + fast + ' ' +
                (wantGolden ? '上穿' : '下穿') + ' MA' + slow + '。仅为均线数据提醒，不构成投资建议。',
                slow, (wantGolden ? 'MA' + fast + '上穿MA' + slow : 'MA' + fast + '下穿MA' + slow));
            }
          }
        }
        /* v1.16.0 距 N 日高点回撤：近 N 根日K最高价与当前收盘价的跌幅百分比 */
        if (a.drawdownDays > 0 && a.drawdownPct > 0) {
          var dn = Math.floor(Number(a.drawdownDays) || 0), wantPct = Number(a.drawdownPct);
          if (dn > 0 && rows.length >= dn) {
            var ref = -Infinity;
            for (var k = rows.length - dn; k < rows.length; k++) {
              var hv = Number(rows[k].high);
              if (isFinite(hv) && hv > ref) ref = hv;
            }
            if (isFinite(ref) && ref > 0) {
              var dd = (ref - close) / ref * 100;
              fire('drawdown', dd >= wantPct, '高点回撤提醒',
                (a.name || '') + ' 最新收盘 ' + close.toFixed(2) + '，距近 ' + dn + ' 日高点 ' + ref.toFixed(2) +
                ' 回撤 ' + dd.toFixed(2) + '%，达到设定的 ' + wantPct + '% 观察阈值。仅为价格区间数据提醒，不构成投资建议。',
                ref, '距' + dn + '日高点回撤≥' + wantPct + '%');
            }
          }
        }
        if (changed) Store.updateAlert(a.id, { triggered: trig });
      });
      S.techCheckBusy = false;
    }).catch(function () { S.techCheckBusy = false; });
  }

  function refreshAll(manual) {
    if (S.refreshing) return Promise.resolve();
    S.refreshing = true;
    var btn = $('[data-action="refresh"]');
    if (btn) btn.classList.add('spinning');
    var net = $('#netStatus');
    net.textContent = '请求中';
    net.className = 'status-chip status-soft';

    var watch = Store.sortWatch(Store.getWatch());
    var secids = watch.map(function (s) { return s.secid; });
    if (!secids.length) {
      S.refreshing = false;
      renderWatch();
      if (btn) btn.classList.remove('spinning');
      return Promise.resolve();
    }

    return API.getQuotes(secids).then(function (quotes) {
      checkAbnormal(quotes);
      checkPriceAlerts(quotes);
      checkAlertSignals();
      checkLowZoneAlerts();
      checkTechAlerts();
      quotes.forEach(function (q) { S.quotes[q.secid] = q; });
      Store.saveQuotes(quotes);
      S.lastUpdate = Date.now();
      var src = (window.API && API.getSource) ? API.getSource() : '在线';
      net.textContent = src;
      net.className = 'status-chip status-soft live-src';
      net.title = '当前行情数据来源：' + src + '（公开行情接口，仅用于数据记录）';
      renderWatch();
      if (S.page === 'alerts') renderAlerts();
      updateStatus();
      ensureTimer();
      generateDailyReport();
      reviewSaveDaily();
      reviewCheckNotify();
      checkSectorSubs();
      dailyBriefCheck();
      if (manual) toast('数据已刷新', '共更新 ' + quotes.length + ' 只自选股行情 · 数据源 ' + src);
    }).catch(function (err) {
      loadQuotesFromCache();
      net.textContent = '离线';
      net.className = 'status-chip status-soft offline';
      net.title = '数据源暂不可用，正展示本地快照';
      renderWatch();
      if (manual) toast('实时数据暂不可用', '主源与备源均未响应，正在展示本地已保存的行情快照：' + (err.message || '网络异常'), true);
    }).then(function () {
      S.refreshing = false;
      if (btn) btn.classList.remove('spinning');
    });
  }

  /* ---------- 页面切换 ---------- */
  /* 切换 tab 页。mode:
     - 默认/'push'：新导航压栈（连续点到同一页不重复压栈）
     - 'back'：返回到已记录的上一页，调用方已出栈；这里只做兜底对齐，不再压栈
     - 'reset'：重置历史（通知直达、hash 初始化等入口），栈底恒为首页 watch */
  /* 各页面的滚动位置记忆：用户滚动时实时记录，返回该页时恢复（全新进入仍回顶部）。
     不能在 switchPage 时才读 scrollY —— 点击菜单按钮时浏览器会先把按钮滚入视野，
     那一刻读到的并非用户真正停留的位置。 */
  var pageScrollPos = {};
  var ROCKET_PAGES = { watch: 1, heat: 1, review: 1, news: 1 };
  /* 选股页只有出结果后才亮火箭：结果列表很长，回顶需求才成立；
     未出结果时页面很短，强塞一个按钮反而碍事。 */
  function rocketPageAllows() {
    if (ROCKET_PAGES[S.page]) return true;
    if (S.page === 'pick') {
      if (S.pickStrategy === 'strong') return !!(S.strongRes && S.strongRes.final && S.strongRes.final.length);
      return !!(S.pickItems && S.pickItems.length);
    }
    return false;
  }
  var rocketFire = { running: false, raf: 0, last: 0, spawn: 0, particles: [], canvas: null, ctx: null, dpr: 0 };
  function rocketFireCtx() {
    var cv = document.getElementById('rocketFire');
    if (!cv) return null;
    var dpr = Math.min(2, window.devicePixelRatio || 1);
    if (rocketFire.canvas !== cv || rocketFire.dpr !== dpr) {
      rocketFire.canvas = cv;
      rocketFire.dpr = dpr;
      cv.width = Math.round(64 * dpr);
      cv.height = Math.round(96 * dpr);
      rocketFire.ctx = cv.getContext('2d');
    }
    return rocketFire.ctx;
  }
  function startRocketFire() {
    if (rocketFire.running) return;
    if (!rocketFireCtx()) return;
    rocketFire.running = true;
    rocketFire.last = 0;
    rocketFire.spawn = 0;
    rocketFire.particles = [];
    rocketFire.raf = window.requestAnimationFrame(drawRocketFire);
  }
  function stopRocketFire() {
    rocketFire.running = false;
    if (rocketFire.raf) window.cancelAnimationFrame(rocketFire.raf);
    rocketFire.raf = 0;
    rocketFire.particles = [];
    var cv = rocketFire.canvas;
    if (cv && rocketFire.ctx) {
      rocketFire.ctx.setTransform(1, 0, 0, 1, 0, 0);
      rocketFire.ctx.clearRect(0, 0, cv.width, cv.height);
    }
  }
  function drawRocketFire(ts) {
    if (!rocketFire.running) return;
    var ctx = rocketFireCtx();
    if (!ctx) { rocketFire.running = false; return; }
    var cv = rocketFire.canvas;
    var dpr = rocketFire.dpr;
    if (!rocketFire.last) rocketFire.last = ts;
    var dt = Math.min(0.05, (ts - rocketFire.last) / 1000);
    rocketFire.last = ts;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, cv.width, cv.height);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.globalCompositeOperation = 'lighter';
    rocketFire.spawn += dt * (118 + Math.random() * 32);
    while (rocketFire.spawn >= 1) {
      rocketFire.spawn -= 1;
      var spread = (Math.random() - 0.5) * 0.34;
      var speed = 62 + Math.random() * 58;
      rocketFire.particles.push({
        x: 32 + (Math.random() - 0.5) * 4.6,
        y: 2,
        vx: Math.sin(spread) * speed,
        vy: Math.cos(spread) * speed,
        r: 2.3 + Math.random() * 3.0,
        age: 0,
        life: 0.32 + Math.random() * 0.34
      });
    }
    var parts = rocketFire.particles;
    if (parts.length > 96) parts.splice(0, parts.length - 96);
    for (var i = parts.length - 1; i >= 0; i--) {
      var p = parts[i];
      p.age += dt;
      if (p.age >= p.life) { parts.splice(i, 1); continue; }
      p.vy += 12 * dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
    }
    var flick = 0.9 + Math.random() * 0.2;
    var len = 46 * flick;
    var g = ctx.createLinearGradient(0, 0, 0, len);
    g.addColorStop(0, 'rgba(255,255,245,1)');
    g.addColorStop(0.16, 'rgba(255,246,170,0.96)');
    g.addColorStop(0.42, 'rgba(255,205,50,0.86)');
    g.addColorStop(0.68, 'rgba(255,105,0,0.56)');
    g.addColorStop(1, 'rgba(255,30,0,0)');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.moveTo(27.4, 0);
    ctx.bezierCurveTo(20 + Math.random() * 1.5, 20, 28 + Math.random() * 3, 40, 32, len);
    ctx.bezierCurveTo(36 + Math.random() * 3, 40, 44 - Math.random() * 1.5, 20, 36.6, 0);
    ctx.closePath();
    ctx.fill();
    var clen = len * 0.55;
    var g2 = ctx.createLinearGradient(0, 0, 0, clen);
    g2.addColorStop(0, 'rgba(255,255,255,0.96)');
    g2.addColorStop(0.35, 'rgba(255,250,200,0.86)');
    g2.addColorStop(1, 'rgba(255,190,20,0)');
    ctx.fillStyle = g2;
    ctx.beginPath();
    ctx.moveTo(29.4, 0);
    ctx.bezierCurveTo(27, 12, 30 + Math.random() * 1.8, 24, 32, clen);
    ctx.bezierCurveTo(34 + Math.random() * 1.8, 24, 37, 12, 34.6, 0);
    ctx.closePath();
    ctx.fill();
    var glow = ctx.createRadialGradient(32, 3, 0, 32, 3, 19);
    glow.addColorStop(0, 'rgba(255,220,120,.55)');
    glow.addColorStop(0.45, 'rgba(255,110,0,.22)');
    glow.addColorStop(1, 'rgba(255,60,0,0)');
    ctx.fillStyle = glow;
    ctx.beginPath();
    ctx.arc(32, 3, 19, 0, Math.PI * 2);
    ctx.fill();
    for (var j = 0; j < parts.length; j++) {
      var q = parts[j];
      var k = q.age / q.life;
      var a = Math.max(0, 1 - k) * (0.85 + Math.random() * 0.15);
      var rad = q.r * (0.65 + k * 1.1);
      var rg = ctx.createRadialGradient(q.x, q.y, 0, q.x, q.y, rad);
      var rgb = k < 0.22 ? '255,252,225' : (k < 0.52 ? '255,214,80' : '255,105,12');
      rg.addColorStop(0, 'rgba(' + rgb + ',' + (0.94 * a) + ')');
      rg.addColorStop(0.5, 'rgba(' + rgb + ',' + (0.5 * a) + ')');
      rg.addColorStop(1, 'rgba(255,42,0,0)');
      ctx.fillStyle = rg;
      ctx.beginPath();
      ctx.arc(q.x, q.y, rad, 0, Math.PI * 2);
      ctx.fill();
    }
    rocketFire.raf = window.requestAnimationFrame(drawRocketFire);
  }
  function updateRocketTop() {
    var btn = $('#rocketTop');
    if (!btn || btn.classList.contains('launching')) return;
    var doc = document.documentElement;
    var scrollY = window.scrollY || window.pageYOffset || 0;
    var atBottom = scrollY > 80 && (window.innerHeight + scrollY) >= (doc.scrollHeight - 120);
    var show = rocketPageAllows() && !S.detailOpen && atBottom;
    btn.classList.toggle('show', show);
    btn.setAttribute('aria-hidden', show ? 'false' : 'true');
    btn.tabIndex = show ? 0 : -1;
    if (show) startRocketFire(); else stopRocketFire();
  }
  function trackPageScroll() {
    try {
      if (S.page) pageScrollPos[S.page] = Math.max(0, window.scrollY || window.pageYOffset || 0);
    } catch (e) {}
  }
  function switchPage(page, mode) {
    if (S.detailOpen) closeDetail(true);
    destroyCharts();
    if (mode === 'reset') {
      S.pageStack = ['watch'];
      if (page !== 'watch') S.pageStack.push(page);
    } else if (mode === 'back') {
      if (S.pageStack[S.pageStack.length - 1] !== page) {
        var idx = S.pageStack.lastIndexOf(page);
        S.pageStack = idx >= 0 ? S.pageStack.slice(0, idx + 1) : ['watch', page];
      }
    } else if (S.pageStack[S.pageStack.length - 1] !== page) {
      S.pageStack.push(page);
    }
    S.page = page;
    $$('.page').forEach(function (p) { p.classList.toggle('active', p.id === 'page-' + page); });
    $$('.nav-item').forEach(function (n) {
      var on = n.getAttribute('data-page') === page;
      n.classList.toggle('active', on);
      if (on) n.setAttribute('aria-current', 'page'); else n.removeAttribute('aria-current');
    });
    window.scrollTo(0, 0);
    updateRocketTop();
    renderPage(page);
    var pageEl = document.getElementById('page-' + page);
    linkFieldLabels(pageEl);
    syncToggleAria(pageEl);
    /* 返回到之前离开的页面：恢复到离开时的位置；其余情况保持顶部 */
    var restoreY = (mode === 'back') ? pageScrollPos[page] : null;
    if (restoreY) {
      delete pageScrollPos[page];
      requestAnimationFrame(function () {
        requestAnimationFrame(function () { try { window.scrollTo(0, restoreY); } catch (e) {} updateRocketTop(); });
      });
    }
  }
  function renderPage(page) {
    if (page === 'watch') renderWatch();
    if (page === 'alerts') { renderSignalSubs(); renderAlertForm(); renderAlerts(); }
    if (page === 'strategy') renderStrategy();
    if (page === 'news') renderNews();
    if (page === 'heat') renderHeat();
    if (page === 'pick') renderPick();
    if (page === 'review') renderReview();
    if (page === 'entry') renderEntry();
    if (page === 'quant' && window.Quant) Quant.render();
    if (page === 'me') renderMe();
  }
  function ensureSelected() {
    var watch = Store.sortWatch(Store.getWatch());
    if (!watch.length) { S.selected = null; return null; }
    if (!S.selected || !watch.some(function (s) { return s.secid === S.selected; })) S.selected = watch[0].secid;
    return S.selected;
  }
  function selectorHtml() {
    var watch = Store.sortWatch(Store.getWatch());
    ensureSelected();
    return watch.map(function (s) {
      return '<button class="selector-chip' + (s.secid === S.selected ? ' active' : '') +
        '" data-action="select-stock" data-secid="' + esc(s.secid) + '">' + esc(s.name) + ' ' + esc(s.code) + '</button>';
    }).join('');
  }
  function ensureKline(secid, force) {
    var c = S.klineCache[secid];
    if (!force && c && Date.now() - c.ts < 10 * 60 * 1000) return Promise.resolve(c.data);
    return API.getKline(secid, 1500).then(function (data) {
      S.klineCache[secid] = { ts: Date.now(), data: data };
      return data;
    });
  }
  /* 60 分钟 K 线缓存：用于多周期共振（日线 + 周线 + 60 分钟） */
  function ensureM60(secid) {
    var c = S.m60Cache[secid];
    if (c && Date.now() - c.ts < 30 * 60 * 1000) return Promise.resolve(c.data);
    if (!API.getKline60) return Promise.resolve(null);
    return API.getKline60(secid, 300).then(function (data) {
      S.m60Cache[secid] = { ts: Date.now(), data: data && data.length ? data : null };
      return S.m60Cache[secid].data;
    }).catch(function () {
      S.m60Cache[secid] = { ts: Date.now(), data: null };
      return null;
    });
  }
  /* 历史持久化数据可能仍是旧文案（看多/看空），统一归一为看涨/看跌 */
  function normState(s) { return s === '看多' ? '看涨' : (s === '看空' ? '看跌' : s); }
  function normText(s) { return s == null ? s : String(s).replace(/看多/g, '看涨').replace(/看空/g, '看跌'); }
  function signalStateClass(state) {
    state = normState(state);
    if (state === '看涨' || state === '偏多') return 'bull';
    if (state === '看跌' || state === '偏空') return 'bear';
    return 'flat';
  }
  function signalStrengthClass(strength) { return strength === '强' ? 'st-strong' : (strength === '中' ? 'st-mid' : 'st-weak'); }
  function signalTimeLabel(lastDate) {
    return (marketState().cls === 'live' && lastDate === Store.dateStr()) ? '盘中参考' : '收盘数据';
  }
  function evalOptionsFor(secid) {
    var cfg = Store.getStrategyCfg();
    var mc = secid ? S.m60Cache[secid] : null;
    var opts = { m60: mc && mc.data ? mc.data : null, longThreshold: cfg.longThreshold, shortThreshold: cfg.shortThreshold };
    if (cfg.weights) opts.weights = cfg.weights;
    return opts;
  }
  function weightedConfigFromStore() {
    var cfg = Store.getStrategyCfg();
    var base = (window.Stats && Stats.STRATEGY_BY_ID) ? Stats.STRATEGY_BY_ID.weighted : {};
    return {
      id: 'weighted', name: base.name || '综合加权评分', short: base.short || '多指标打分排序', type: 'weighted',
      weights: cfg.weights || (window.Stats ? Stats.DEFAULT_WEIGHTS : null),
      longThreshold: cfg.longThreshold, shortThreshold: cfg.shortThreshold,
      compose: base.compose || '', cond: base.cond || null, scene: base.scene || '', cycle: base.cycle || '全周期'
    };
  }

  /* ---------- 自选盯盘 ---------- */
  function sparkline(points, up) {
    if (!points || points.length < 2) {
      return '<svg class="spark" viewBox="0 0 82 34"><path d="M2 24 L22 20 L42 23 L62 14 L80 17" fill="none" stroke="#cbd5e1" stroke-width="1.8" stroke-linecap="round"/></svg>';
    }
    var arr = points.slice(-60).map(function (p) { return p[1]; });
    var min = Math.min.apply(null, arr), max = Math.max.apply(null, arr);
    var range = max - min || 1;
    var d = arr.map(function (v, i) {
      var x = 2 + i * 78 / (arr.length - 1);
      var y = 30 - (v - min) / range * 26;
      return (i ? 'L' : 'M') + x.toFixed(1) + ' ' + y.toFixed(1);
    }).join(' ');
    var color = up ? '#e03131' : (arr[arr.length - 1] < arr[0] ? '#0f9960' : '#6b7280');
    return '<svg class="spark" viewBox="0 0 82 34"><path d="' + d + '" fill="none" stroke="' + color + '" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  }
  function watchSignalTag(secid) {
    var r = S.scanResults && S.scanResults[secid];
    if (!r) return '';
    var c = signalStateClass(r.state);
    var srcTag = r.fuseSrc && r.fuseSrc !== 'trad' && r.fuseSrc !== 'none'
      ? '<em class="wt-fuse ' + esc(r.fuseSrc) + '">' + esc(fuseSourceLabel(r.fuseSrc)) + '</em>' : '';
    var aiTag = r.aiDir
      ? '<em class="wt-ai">AI ' + (r.aiDir === '涨' ? '看涨' : (r.aiDir === '跌' ? '看跌' : '震荡')) +
        (r.aiRes ? '·' + esc(r.aiRes) : '') + (r.aiConf ? '·' + esc(r.aiConf) : '') + '</em>' : '';
    return '<div class="wt-sig"><span class="sp-state sm ' + c + '">' + esc(r.state) + '</span>' +
      '<span class="st-badge ' + signalStrengthClass(r.strength) + '">' + esc(r.strength === '—' ? '观望' : r.strength) + '</span>' +
      '<em class="wt-score ' + (r.score > 0 ? 'up' : (r.score < 0 ? 'down' : 'flat')) + '">评分 ' + (r.score > 0 ? '+' : '') + r.score + '</em>' +
      srcTag + aiTag +
      (r.divergence ? '<em class="wt-div">' + esc(r.divergence) + '</em>' : '') + '</div>';
  }
  /* v1.12.23：首页自选股排序。
     一个类型一个按钮：默认 / 涨幅 / 价格 / 换手率 / 成交量；首次点该类型按降序，再点同一类型切换升序，
     按钮文字与箭头同步显示当前方向。排序键持久化在 Store.settings.watchSort，兼容旧版 desc/asc 键。
     置顶股始终优先，组内按所选字段升序/降序；无行情的股票排在组内最后，避免把 -- 当成 0 排到榜首。 */
  var WATCH_SORTS = [
    { key: 'default', label: '默认' },
    { key: 'pct', label: '涨幅' },
    { key: 'price', label: '价格' },
    { key: 'turnover', label: '换手率' },
    { key: 'volume', label: '成交量' }
  ];
  function watchQuoteOf(s, day) {
    var q = S.quotes[s.secid];
    if (!q) {
      var l = day.quotes && day.quotes[s.secid] && day.quotes[s.secid].last;
      q = l ? Object.assign({ secid: s.secid }, l) : null;
    }
    return q;
  }
  function sortWatchRows(watch, day, sortKey) {
    var list = Store.sortWatch(watch);
    if (!sortKey || sortKey === 'default') return list;
    var field = sortKey.indexOf('pct_') === 0 ? 'pct' : (sortKey.indexOf('price_') === 0 ? 'price' : (sortKey.indexOf('volume_') === 0 ? 'volume' : 'turnover'));
    var desc = sortKey.slice(-4) === 'desc';
    var vals = {};
    list.forEach(function (s) {
      var q = watchQuoteOf(s, day);
      var v = q ? Number(q[field]) : NaN;
      vals[s.secid] = (q && isFinite(v)) ? v : null;
    });
    return list.map(function (s, idx) { return { s: s, idx: idx, pin: s.pinned ? 1 : 0, v: vals[s.secid] }; })
      .sort(function (a, b) {
        if (a.pin !== b.pin) return b.pin - a.pin;
        if (a.v == null && b.v == null) return a.idx - b.idx;
        if (a.v == null) return 1;
        if (b.v == null) return -1;
        if (a.v !== b.v) return desc ? b.v - a.v : a.v - b.v;
        return a.idx - b.idx;
      }).map(function (x) { return x.s; });
  }
  function renderWatchSortBar() {
    var bar = $('#watchSortBar');
    if (!bar) return;
    if (!bar.getAttribute('data-ready')) {
      bar.innerHTML = WATCH_SORTS.map(function (x) {
        return '<button class="selector-chip" data-action="watch-sort" data-sort="' + x.key + '"></button>';
      }).join('');
      bar.setAttribute('data-ready', '1');
    }
    var cur = S.watchSort || 'default';
    var curType = cur.split('_')[0];
    var curDesc = cur.slice(-4) !== '_asc';
    /* 只更新按钮文字与 active 类，保留横向滚动位置 */
    WATCH_SORTS.forEach(function (x) {
      var b = bar.querySelector('[data-sort="' + x.key + '"]');
      if (!b) return;
      var active = x.key === curType;
      b.classList.toggle('active', active);
      b.textContent = x.label + (active && x.key !== 'default' ? (curDesc ? ' ↓' : ' ↑') : '');
    });
  }
  /* v1.16.1：自选搜索匹配（名称 / 代码 / secid / 拼音首字母），首页列表与批量全选共用 */
  function watchMatchQuery(s, kw) {
    kw = String(kw || '').trim().toLowerCase();
    if (!kw) return true;
    var hay = String(s.name || '').toLowerCase() + ' ' + String(s.code || '') + ' ' + String(s.secid || '');
    if (hay.indexOf(kw) >= 0) return true;
    if (/[a-z]/.test(kw) && window.Pinyin) {
      var py = window.Pinyin.initials(s.name || '');
      if (py.indexOf(kw) >= 0) return true;
    }
    return false;
  }
  /* v1.12.40 自选分组：从自选列表里取出去重后的分组名（未分组不计入）
     v1.16.0：按 groupCfg.order 排序，让「管理分组」里调整的顺序在分组栏生效 */
  function watchGroupNames(list) {
    var seen = {}, out = [];
    (list || []).forEach(function (s) {
      var g = s && s.group ? String(s.group) : '';
      if (g && !seen[g]) { seen[g] = 1; out.push(g); }
    });
    var order = Store.getGroupCfg().order || [];
    var rank = {};
    order.forEach(function (g, i) { rank[g] = i; });
    return out.sort(function (a, b) {
      var ra = rank[a] == null ? 9999 : rank[a], rb = rank[b] == null ? 9999 : rank[b];
      return ra !== rb ? ra - rb : a.localeCompare(b, 'zh-CN');
    });
  }
  function renderWatchGroupBar(groups) {
    var bar = $('#watchGroupBar');
    if (!bar) return;
    if (!groups.length && !S.watchGroup) { bar.innerHTML = ''; bar.style.display = 'none'; return; }
    bar.style.display = '';
    var cur = S.watchGroup || '';
    bar.innerHTML = '<button class="selector-chip' + (cur === '' ? ' active' : '') + '" data-action="watch-group-filter" data-group="">全部</button>' +
      groups.map(function (g) {
        /* 删除分组：分组 chip 右侧附带 × 按钮，点开后可选择只删分组或连同股票一起删 */
        return '<span class="wg-chip-wrap"><button class="selector-chip' + (cur === g ? ' active' : '') + '" data-action="watch-group-filter" data-group="' + esc(g) + '">' + esc(g) + '</button>' +
          '<button class="wg-del" data-action="delete-watch-group" data-group="' + esc(g) + '" title="删除分组「' + esc(g) + '」" aria-label="删除分组' + esc(g) + '">×</button></span>';
      }).join('') +
      (groups.length ? '<button class="selector-chip wg-manage" data-action="open-group-manage" title="重命名 / 排序分组">管理分组</button>' : '');
  }
  /* v1.16.0 分组管理弹窗：重命名（含合并）+ 上移下移排序 + 删除 */
  function openGroupManageModal() {
    var groups = watchGroupNames(Store.getWatch());
    if (!groups.length) { toast('暂无分组', '先给自选股设置分组后再管理'); return; }
    var rows = groups.map(function (g, i) {
      return '<div class="group-manage-row" data-group="' + esc(g) + '">' +
        '<input class="gm-name" type="text" maxlength="12" value="' + esc(g) + '" aria-label="分组名称">' +
        '<button class="mini-btn" data-action="group-move" data-group="' + esc(g) + '" data-dir="-1"' + (i === 0 ? ' disabled' : '') + '>↑</button>' +
        '<button class="mini-btn" data-action="group-move" data-group="' + esc(g) + '" data-dir="1"' + (i === groups.length - 1 ? ' disabled' : '') + '>↓</button>' +
        '<button class="mini-btn primary" data-action="group-rename" data-group="' + esc(g) + '">重命名</button>' +
        '<button class="mini-btn danger" data-action="delete-watch-group" data-group="' + esc(g) + '">删除</button></div>';
    }).join('');
    openModal(
      '<div class="modal-head"><h3>管理自选分组</h3><button class="close-btn" data-action="close-modal">×</button></div>' +
      '<p class="hint">重命名会把组内股票一并迁移到新名称，若目标分组已存在则合并；↑↓ 调整分组栏顺序；删除可选择保留股票。</p>' +
      '<div class="group-manage-list">' + rows + '</div>' +
      '<div class="modal-foot"><button class="primary-btn" data-action="close-modal">完成</button></div>',
      null, { centered: true }
    );
  }
  function openWatchGroupModal(secid) {
    var s = Store.getWatch().filter(function (x) { return x.secid === secid; })[0];
    if (!s) return;
    var groups = watchGroupNames(Store.getWatch());
    openModal(
      '<div class="modal-head"><h3>设置分组</h3><button class="close-btn" data-action="close-modal">×</button></div>' +
      '<div class="field"><label>分组名称（留空表示不分组）</label>' +
      '<input id="wgName" type="text" maxlength="12" placeholder="例如：白酒 / 科技 / 观察" value="' + esc(s.group || '') + '" autocomplete="off"></div>' +
      (groups.length ? '<div class="sub-title">已有分组（点击填入）</div><div class="skin-row wg-chips">' + groups.map(function (g) {
        return '<button class="skin-chip" data-action="pick-watch-group" data-group="' + esc(g) + '">' + esc(g) + '</button>';
      }).join('') + '</div>' : '') +
      '<div class="modal-foot"><button class="primary-btn" data-action="save-watch-group" data-secid="' + esc(secid) + '">保存</button>' +
      '<button class="ghost-btn" data-action="clear-watch-group" data-secid="' + esc(secid) + '">不分组</button></div>',
      null, { centered: true }
    );
    setTimeout(function () { var el = $('#wgName'); if (el) el.focus(); }, 80);
  }

  function renderWatch() {
    var box = $('#watchList');
    if (!S.watchSort) S.watchSort = Store.getSettings().watchSort || 'default';
    var allWatch = Store.getWatch();
    var day = Store.getDay(Store.dateStr());
    renderWatchSortBar();
    var groups = watchGroupNames(allWatch);
    if (S.watchGroup && groups.indexOf(S.watchGroup) < 0) S.watchGroup = '';
    renderWatchGroupBar(groups);
    var wc = $('#watchCount');
    var ws = $('#watchStats');
    if (!allWatch.length) {
      if (wc) wc.textContent = '共 0 只';
      if (ws) { ws.innerHTML = ''; ws.hidden = true; }
      box.innerHTML = '<div class="empty">自选列表为空。<br>点击右上角"添加股票"开始建立学习清单。</div>';
      return;
    }
    var kw = String(S.watchQuery || '').trim().toLowerCase();
    var watch = allWatch.filter(function (s) {
      if (S.watchGroup && String(s.group || '') !== S.watchGroup) return false;
      return watchMatchQuery(s, kw);
    });
    if (wc) wc.textContent = watch.length === allWatch.length
      ? '共 ' + allWatch.length + ' 只'
      : '共 ' + allWatch.length + ' 只 · 当前 ' + watch.length + ' 只';
    /* 首页涨跌统计：按当前筛选后的自选股统计上涨/下跌/平盘数量（红涨绿跌），无行情的不计入 */
    if (ws) {
      if (!watch.length) { ws.innerHTML = ''; ws.hidden = true; }
      else {
        var upN = 0, downN = 0, flatN = 0;
        watch.forEach(function (s) {
          var q = watchQuoteOf(s, day);
          if (!q) return;
          var p = Number(q.pct) || 0;
          if (p > 0) upN++; else if (p < 0) downN++; else flatN++;
        });
        ws.hidden = false;
        ws.innerHTML = '<span class="ws-item">上涨 <b class="up">' + upN + '</b></span>' +
          '<span class="ws-item">下跌 <b class="down">' + downN + '</b></span>' +
          '<span class="ws-item">平盘 <b class="flat">' + flatN + '</b></span>';
      }
    }
    if (!watch.length) {
      box.innerHTML = '<div class="empty">没有匹配的自选股。<br>支持名称、代码或拼音首字母（如 gzmt），也可切回「全部」分组试试。</div>';
      return;
    }
    /* v1.16.0 批量管理：勾选后批量改分组 / 批量移出自选 */
    if (!S.batchSel) S.batchSel = {};
    var batchBar = '';
    if (S.batchMode) {
      var selN = Object.keys(S.batchSel).filter(function (k) { return S.batchSel[k]; }).length;
      batchBar = '<div class="panel batch-bar"><span class="batch-count">已选 ' + selN + ' 只</span>' +
        '<button class="mini-btn" data-action="batch-select-all">全选当前</button>' +
        '<button class="mini-btn primary" data-action="batch-set-group">批量改分组</button>' +
        '<button class="mini-btn danger" data-action="batch-remove">批量移出</button>' +
        '<button class="mini-btn" data-action="toggle-batch-mode">退出</button></div>';
      var bbtn = $('#batchModeBtn'); if (bbtn) bbtn.textContent = '退出批量';
    } else {
      var bbtn2 = $('#batchModeBtn'); if (bbtn2) bbtn2.textContent = '批量管理';
    }
    watch = sortWatchRows(watch, day, S.watchSort);
    var totalWatch = watch.length;
    if (S.watchLimit < WATCH_PAGE_SIZE) S.watchLimit = WATCH_PAGE_SIZE;
    var visibleWatch = watch.slice(0, S.watchLimit);
    box.innerHTML = batchBar + visibleWatch.map(function (s) {
      var q = watchQuoteOf(s, day);
      var gtag = s.group ? ' <span class="wg-tag">' + esc(s.group) + '</span>' : '';
      var chk = S.batchMode
        ? '<label class="batch-check"><input type="checkbox" data-action="batch-check" data-secid="' + esc(s.secid) + '"' +
          (S.batchSel[s.secid] ? ' checked' : '') + ' aria-label="选择' + esc(s.name) + '"></label>'
        : '';
      if (!q) {
        return '<div class="stock-card" data-action="detail" data-secid="' + esc(s.secid) + '" role="button">' + chk + '<div class="stock-top"><div class="stock-tap"><div class="stock-name">' + esc(s.name) +
          (s.pinned ? ' <span class="pin-mark">置顶</span>' : '') + gtag + '</div><div class="stock-code">' + esc(s.code) + ' · 点击查看详情</div></div>' +
          '<div class="stock-price"><div class="price flat">--</div><div class="pct flat">等待行情</div></div></div>' +
          '<div class="card-actions">' +
          '<button class="mini-btn" data-action="watch-group" data-secid="' + esc(s.secid) + '">分组</button>' +
          '<button class="mini-btn" data-action="pin" data-secid="' + esc(s.secid) + '">' + (s.pinned ? '取消置顶' : '置顶') + '</button>' +
          '<button class="mini-btn" data-action="del-watch" data-secid="' + esc(s.secid) + '">删除</button></div></div>';
      }
      var cls = dirClass(q.pct);
      var pts = (day.quotes && day.quotes[s.secid] && day.quotes[s.secid].points) || [];
      return '<div class="stock-card' + (s.pinned ? ' pinned' : '') + '" data-action="detail" data-secid="' + esc(s.secid) + '" role="button" aria-label="查看' + esc(q.name || s.name) + '详情">' + chk +
        '<div class="stock-top"><div class="stock-tap"><div class="stock-name">' + esc(q.name || s.name) + (s.pinned ? ' <span class="pin-mark">置顶</span>' : '') + gtag + '</div>' +
        '<div class="stock-code">' + esc(q.code || s.code) + ' · 分时快照 ' + pts.length + ' 点 · 点击查看详情</div>' + watchSignalTag(s.secid) + '</div>' +
        '<div class="stock-price"><div class="price ' + cls + '">' + fmtPrice(q) + '</div>' +
        '<div class="pct ' + cls + '">' + signNum(q.pct || 0) + '% · ' + signNum(q.change || 0) + '</div></div></div>' +
        '<div class="metric-row"><div class="metric"><div class="metric-label">最高 / 最低</div><div class="metric-value">' + (q.high || 0).toFixed(2) + ' / ' + (q.low || 0).toFixed(2) + '</div></div>' +
        '<div class="metric"><div class="metric-label">成交量</div><div class="metric-value">' + fmtVol(q.volume) + '</div></div>' +
        sparkline(pts, q.pct > 0) + '</div>' +
        '<div class="metric-row"><div class="metric"><div class="metric-label">成交额</div><div class="metric-value">' + fmtAmount(q.amount) + '</div></div>' +
        '<div class="metric"><div class="metric-label">换手率</div><div class="metric-value">' + (q.turnover || 0).toFixed(2) + '%</div></div>' +
        '<span class="spark-gap" aria-hidden="true"></span></div>' +
        '<div class="card-actions">' +
        '<button class="mini-btn" data-action="set-alert" data-secid="' + esc(s.secid) + '">设置提醒</button>' +
        '<button class="mini-btn" data-action="watch-group" data-secid="' + esc(s.secid) + '">分组</button>' +
        '<button class="mini-btn" data-action="pin" data-secid="' + esc(s.secid) + '">' + (s.pinned ? '取消置顶' : '置顶') + '</button>' +
        '<button class="mini-btn" data-action="del-watch" data-secid="' + esc(s.secid) + '">删除</button>' +
        '</div></div>';
    }).join('') + (visibleWatch.length < totalWatch
      ? '<button class="ghost-btn watch-more-btn" data-action="watch-more">显示更多（还有 ' + (totalWatch - visibleWatch.length) + ' 只）</button>'
      : '');
    /* 首页自选股信号标签：进入首页时后台静默扫描一次（每会话一次），完成后自动补上信号标签 */
    if (!S.scanResults && !S.scanBusy && watch.length && !S.autoScanTried) {
      S.autoScanTried = true;
      setTimeout(function () {
        if (!S.scanResults && !S.scanBusy) runBatchScan(true);
      }, 1500);
    }
  }

  function openAddModal() {
    openModal(
      '<div class="modal-head"><h3>添加自选股</h3><button class="close-btn" data-action="close-modal">×</button></div>' +
      '<div class="field"><label>输入股票名称、拼音或 6 位代码</label>' +
      '<input id="stockSearch" type="text" placeholder="例如：600519 或 贵州茅台" autocomplete="off"></div>' +
      '<div class="form-row"><button class="ghost-btn" data-action="add-by-code">按代码直接添加</button></div>' +
      '<div class="sub-title">搜索结果</div><div id="searchResults"><div class="loading">输入关键词后自动搜索沪深 A 股</div></div>' +
      '<p class="hint">首次预置了 3 只示例股票，可自行添加或删除。本工具不支持荐股与股票推荐。</p>'
    );
    var input = $('#stockSearch');
    input.addEventListener('input', function () {
      clearTimeout(S.searchTimer);
      var key = input.value.trim();
      if (!key) { $('#searchResults').innerHTML = '<div class="loading">输入关键词后自动搜索沪深 A 股</div>'; return; }
      $('#searchResults').innerHTML = '<div class="loading">正在搜索…</div>';
      S.searchTimer = setTimeout(function () {
        API.search(key).then(function (list) {
          if (!document.getElementById('searchResults')) return;
          $('#searchResults').innerHTML = list.length ? list.map(function (d) {
            return '<div class="search-result"><span>' + esc(d.name) + '</span><span class="code">' + esc(d.code) +
              ' <button class="mini-btn" data-action="confirm-add" data-secid="' + esc(d.secid) + '" data-code="' + esc(d.code) + '" data-name="' + esc(d.name) + '">添加</button></span></div>';
          }).join('') : '<div class="empty">未找到匹配的沪深 A 股</div>';
        }).catch(function () {
          if (document.getElementById('searchResults')) $('#searchResults').innerHTML = '<div class="empty">搜索暂不可用，可使用"按代码直接添加"</div>';
        });
      }, 280);
    });
    setTimeout(function () { input.focus(); }, 100);
  }

  function addStock(stock) {
    if (S.watchGroup && !stock.group) stock.group = S.watchGroup;
    var already = Store.getWatch().some(function (s) { return s.secid === stock.secid; });
    if (Store.addWatch(stock)) {
      toast('已加入自选', stock.name + ' ' + stock.code);
      closeModal();
      refreshAll(false);
      renderAlertForm();
      syncNativeAlerts();
      /* 热度/选股页可能正显示这只股票的「加自选」按钮，一并翻成「删自选」 */
      syncWatchButtons(stock.secid);
      /* 新增自选股后立即静默扫描这一只，完成后自动补上首页信号标签 */
      scanNewStock(stock.secid);
    } else {
      toast(already ? '已在自选列表中' : '写入失败',
        already ? stock.code : '本机存储空间不足，请到「我的 → 数据备份与恢复」清理旧快照', true);
    }
  }

  /* ---------- 自选开关：板块热度 / 龙虎榜 / 选股结果共用 ----------
     按钮文案必须跟着自选状态走：不在自选里显示「加自选」，已在自选里显示「删自选」。
     两处按钮统一用 data-action="watch-toggle" + data-watch="in|out"，
     data-watch 既供 CSS 上色，也让点击后就地改文案时不必再查一次存储。 */
  function inWatchlist(secid) {
    if (!secid) return false;
    return Store.getWatch().some(function (s) { return s.secid === secid; });
  }
  function watchToggleBtn(secid, code, name) {
    var isIn = inWatchlist(secid);
    return '<button class="mini-btn' + (isIn ? ' watch-del' : '') + '" data-action="watch-toggle"' +
      ' data-watch="' + (isIn ? 'in' : 'out') + '" data-secid="' + esc(secid) + '"' +
      ' data-code="' + esc(code || '') + '" data-name="' + esc(name || '') + '">' +
      (isIn ? '删自选' : '加自选') + '</button>';
  }
  /* 只改按钮自身，不重绘整页：热度列表有 30 行、选股结果上百行，
     整体重绘会闪一下、丢掉滚动位置，选股页还会把筛选表单的输入焦点冲掉。 */
  function syncWatchButtons(secid) {
    if (!secid) return;
    var isIn = inWatchlist(secid);
    $$('[data-action="watch-toggle"]').forEach(function (b) {
      if (b.getAttribute('data-secid') !== secid) return;
      b.setAttribute('data-watch', isIn ? 'in' : 'out');
      b.classList.toggle('watch-del', isIn);
      b.textContent = isIn ? '删自选' : '加自选';
    });
  }
  /* 自选变动后需要连带更新的视图（提醒依附于自选股，删自选会一并删提醒）。
     只更新当前真正在看的页面，避免无谓重绘。 */
  function refreshWatchDependents() {
    renderWatch();
    renderAlertForm();
    if (S.page === 'alerts') { renderSignalSubs(); renderAlerts(); }
    syncNativeAlerts();
  }
  function watchToggle(secid, code, name) {
    if (!secid) return;
    var st = null;
    Store.getWatch().forEach(function (s) { if (s.secid === secid) st = s; });
    if (!st) {
      if (Store.addWatch({
        secid: secid,
        code: code || (String(secid).split('.')[1] || ''),
        name: name || code || secid
      })) {
        syncWatchButtons(secid);
        toast('已加入自选', (name || code) + ' ' + (code || ''));
        refreshWatchDependents();
        /* 与首页「添加股票」保持一致：新加入的这只立即静默扫描，补上信号标签 */
        scanNewStock(secid);
      } else {
        toast('写入失败', '本机存储空间不足，请到「我的 → 数据备份与恢复」清理旧快照', true);
      }
      return;
    }
    /* 删自选会连带删掉该股的价格/信号提醒（Store.removeWatch 的既有行为），
       属不可恢复操作，沿用首页删除的二次确认，避免误触丢配置。 */
    openModal(
      '<div class="modal-head"><h3>删除自选股</h3><button class="close-btn" data-action="close-modal">×</button></div>' +
      '<div class="update-box"><div class="update-ok">确定删除「' + esc(st.name || code || secid) + '」？</div>' +
      '<div class="update-cur">相关价格提醒也会一并删除，此操作不可恢复。</div></div>' +
      '<div class="modal-foot">' +
        '<button class="ghost-btn" data-action="close-modal">取消</button>' +
        '<button class="primary-btn" data-action="confirm-del-watch" data-secid="' + esc(secid) + '">确认删除</button>' +
      '</div>'
    , null, { centered: true });
  }

  /* ---------- 个股详情：分时 / 日K 双视图 ---------- */
  /* 原生 Canvas 手绘日K蜡烛图：红涨绿跌（A股习惯）、可缩放/平移、副图指标切换、十字光标。
     不依赖蜡烛图插件，离线可用；数据来自已具备多源降级的 getKline。
     opts: { count 可视根数, offset 右侧偏移根数, sub 副图(vol/macd/kdj/rsi), cross 光标可视下标 } */
  /* 周K：由日线按自然周（周一起算）重采样，避免额外接口 */
  function weekRowsFromDaily(rows) {
    if (!rows || !rows.length) return null;
    var out = [], cur = null, key = '';
    rows.forEach(function (d) {
      var dt = new Date(String(d.date).replace(/-/g, '/'));
      if (isNaN(dt.getTime())) return;
      var wd = dt.getDay() || 7;
      var mon = new Date(dt.getTime() - (wd - 1) * 86400000);
      var k = mon.getFullYear() + '-' + (mon.getMonth() + 1) + '-' + mon.getDate();
      if (!cur || k !== key) {
        cur = { date: d.date, open: d.open, high: d.high, low: d.low, close: d.close, volume: d.volume || 0, pct: 0 };
        key = k; out.push(cur);
      } else {
        cur.date = d.date;
        if (d.high > cur.high) cur.high = d.high;
        if (d.low < cur.low) cur.low = d.low;
        cur.close = d.close;
        cur.volume += (d.volume || 0);
      }
    });
    for (var i = 0; i < out.length; i++) {
      out[i].pct = i > 0 && out[i - 1].close ? (out[i].close - out[i - 1].close) / out[i - 1].close * 100 : 0;
    }
    return out.length ? out : null;
  }
  /* 取当前视图周期对应的 K 线序列：day / week / m60 */
  function periodKlineRows(secid, period) {
    period = period || 'day';
    var daily = S.klineCache[secid] && S.klineCache[secid].data;
    if (period === 'm60') {
      var mc = S.m60Cache[secid];
      return (mc && mc.data && mc.data.length) ? mc.data : null;
    }
    if (period === 'week') {
      if (!daily || !daily.length) return null;
      var wc = S.weekCache[secid];
      if (!wc || wc.src !== daily) { wc = { src: daily, data: weekRowsFromDaily(daily) }; S.weekCache[secid] = wc; }
      return wc.data;
    }
    return daily || null;
  }
  function periodName(p) { return p === 'trend' ? '分时走势' : (p === 'week' ? '周K线' : (p === 'm60' ? '60分钟K线' : '日K线')); }
  function klineIndicators(rows) {
    if (!window.Stats || !Stats.calcIndicators) return null;
    return Stats.calcIndicators(rows);
  }
  /* K 线绘图区左右边距（v1.12.21）：价格刻度改到左侧并「浮」在绘图区上方、不再占用宽度，
     所以右侧不再扣 46px；左右各 2px 只防止最外侧蜡烛被画布边缘裁掉。交互换算与绘制共用这两个常量。 */
  var KLINE_PAD_L = 2, KLINE_PAD_R = 0;
  function drawKlineCanvas(canvas, rows, opts) {
    opts = opts || {};
    if (!canvas || !rows || !rows.length) return;
    var total = rows.length;
    var count = Math.max(8, Math.min(opts.count || 60, total));
    var offset = Math.max(0, Math.min(opts.offset || 0, total - count));
    var end = total - offset, start = end - count;
    var data = rows.slice(start, end);
    var n = data.length;
    var sub = opts.sub || 'vol';
    var cross = (opts.cross == null || opts.cross < 0 || opts.cross >= n) ? null : opts.cross;
    var allInd = klineIndicators(rows);
    var ind = allInd ? allInd.slice(start, end) : null;
    /* 信号事件（金叉/死叉/突破/背离）：按 rows 引用缓存，供 K 线标记 */
    var events = opts.events || null;
    if (!events && window.Stats && Stats.signalEvents) {
      var cache = S.klineEventCache;
      if (!cache || cache.rows !== rows) { cache = { rows: rows, events: Stats.signalEvents(rows) }; S.klineEventCache = cache; }
      events = cache.events;
    }

    var dpr = window.devicePixelRatio || 1;
    var W = canvas.clientWidth || (canvas.parentNode && canvas.parentNode.clientWidth) || 320;
    var H = canvas.clientHeight || 260;
    canvas.width = Math.round(W * dpr);
    canvas.height = Math.round(H * dpr);
    var ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);

    var dark = document.documentElement.getAttribute('data-theme') === 'dark';
    var UP = '#e03131', DOWN = '#0f9960';
    var GRID = dark ? '#334155' : '#eef1f6';
    var TXT = dark ? '#8291a8' : '#9aa1ad';
    var MA5 = '#e8a13a', MA10 = '#4c8bf5', MA20 = '#a855f7';

    /* v1.12.21：价格刻度在左侧以底衬胶囊浮在绘图区上方、不占宽度。
       绘图区因此铺满整宽（右侧不再扣 46px 价格轴），详情页与全屏横屏共用本函数、表现一致。 */
    var padL = KLINE_PAD_L, padR = KLINE_PAD_R, padT = 8, padB = 18;
    var plotW = W - padL - padR;
    var totalH = H - padT - padB;
    var subRatio = sub === 'vol' ? 0.22 : 0.26;
    var priceH = totalH * (1 - subRatio) - 10;
    var subTop = padT + priceH + 12;
    var subH = totalH - priceH - 12;

    var hi = -Infinity, lo = Infinity, maxVol = 0, i, j;
    data.forEach(function (d) {
      if (d.high > hi) hi = d.high;
      if (d.low < lo) lo = d.low;
      if (d.volume > maxVol) maxVol = d.volume;
    });
    if (ind) ind.forEach(function (x) {
      [x.ma5, x.ma10, x.ma20].forEach(function (v) {
        if (v != null && isFinite(v)) { if (v > hi) hi = v; if (v < lo) lo = v; }
      });
      if (opts.boll) {
        [x.bollUp, x.bollLo].forEach(function (v) {
          if (v != null && isFinite(v)) { if (v > hi) hi = v; if (v < lo) lo = v; }
        });
      }
    });
    if (!(hi > lo)) hi = lo + 1;
    var padv = (hi - lo) * 0.06; hi += padv; lo -= padv;
    var yP = function (v) { return padT + (hi - v) / (hi - lo) * priceH; };
    var step = plotW / n;
    var bw = Math.max(1, Math.min(step * 0.64, 16));

    /* 网格线：铺满整个绘图区宽度（右侧原 46px 价格轴已去掉） */
    ctx.font = '10px -apple-system, BlinkMacSystemFont, sans-serif';
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';
    var axisLabels = [];
    for (var g = 0; g <= 4; g++) {
      var gy = padT + priceH * g / 4;
      ctx.strokeStyle = GRID; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(padL, gy + 0.5); ctx.lineTo(padL + plotW, gy + 0.5); ctx.stroke();
      axisLabels.push({ y: gy, txt: (hi - (hi - lo) * g / 4).toFixed(2) });
    }

    /* 蜡烛 */
    for (i = 0; i < n; i++) {
      var d = data[i], cx = padL + step * (i + 0.5);
      var isUp = d.close >= d.open, col = isUp ? UP : DOWN;
      ctx.strokeStyle = col; ctx.fillStyle = col; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(cx + 0.5, yP(d.high)); ctx.lineTo(cx + 0.5, yP(d.low)); ctx.stroke();
      var yo = yP(d.open), yc = yP(d.close);
      ctx.fillRect(cx - bw / 2, Math.min(yo, yc), bw, Math.max(1, Math.abs(yo - yc)));
    }

    /* 均线（基于完整序列计算，窗口左边缘也有正确值） */
    function maLine(field, color) {
      if (!ind) return;
      ctx.strokeStyle = color; ctx.lineWidth = 1.2; ctx.beginPath();
      var started = false;
      for (j = 0; j < n; j++) {
        var v = ind[j][field];
        if (v == null || !isFinite(v)) continue;
        var xx = padL + step * (j + 0.5), yy = yP(v);
        if (!started) { ctx.moveTo(xx, yy); started = true; } else ctx.lineTo(xx, yy);
      }
      ctx.stroke();
    }
    maLine('ma5', MA5); maLine('ma10', MA10); maLine('ma20', MA20);

    /* BOLL 布林带叠加（上/中/下轨虚线） */
    if (opts.boll && ind) {
      var bollLine = function (field, color, dash) {
        ctx.strokeStyle = color; ctx.lineWidth = 1; ctx.setLineDash(dash || [4, 3]); ctx.beginPath();
        var started = false;
        for (j = 0; j < n; j++) {
          var v = ind[j][field];
          if (v == null || !isFinite(v)) continue;
          var xx = padL + step * (j + 0.5), yy = yP(v);
          if (!started) { ctx.moveTo(xx, yy); started = true; } else ctx.lineTo(xx, yy);
        }
        ctx.stroke(); ctx.setLineDash([]);
      };
      bollLine('bollUp', '#0284c7', [4, 3]);
      bollLine('bollMid', '#7c3aed', [2, 3]);
      bollLine('bollLo', '#0284c7', [4, 3]);
    }

    /* v1.12.41：提醒位价位线（仅当前详情股票的生效提醒，上限红 / 下限绿） */
    var kSecid = opts.secid || S.detailSecid || S.selected || '';
    if (kSecid) {
      var kAlerts = Store.getAlerts().filter(function (a) {
        return a && a.secid === kSecid && a.enabled !== false && (a.upper != null || a.lower != null);
      });
      kAlerts.forEach(function (a) {
        [['upper', Number(a.upper), UP, '上限'], ['lower', Number(a.lower), DOWN, '下限']].forEach(function (it) {
          var v = it[1];
          if (!(v > 0) || !isFinite(v) || v < lo || v > hi) return;
          var yy = yP(v);
          ctx.save();
          ctx.strokeStyle = it[2]; ctx.lineWidth = 1; ctx.setLineDash([5, 4]); ctx.globalAlpha = .85;
          ctx.beginPath(); ctx.moveTo(padL, yy); ctx.lineTo(padL + plotW, yy); ctx.stroke();
          ctx.setLineDash([]);
          ctx.font = '9px -apple-system, BlinkMacSystemFont, sans-serif';
          ctx.textAlign = 'right'; ctx.textBaseline = 'bottom';
          var label = it[3] + ' ' + v.toFixed(2);
          var tw2 = ctx.measureText(label).width;
          ctx.fillStyle = dark ? 'rgba(13,23,40,.86)' : 'rgba(255,255,255,.88)';
          ctx.fillRect(padL + plotW - tw2 - 6, yy - 12, tw2 + 8, 12);
          ctx.fillStyle = it[2];
          ctx.fillText(label, padL + plotW - 2, yy - 1);
          ctx.restore();
        });
      });
    }

    /* K 线信号标记：金叉 / 死叉 / 突破 / 背离（每日只标一个最优先事件） */
    if (events && events.length) {
      var prio = { divergence: 3, breakout: 2, golden: 1, death: 1 };
      var evByDay = {};
      events.forEach(function (ev) {
        var rel = ev.i - start;
        if (rel < 0 || rel >= n) return;
        if (!evByDay[rel] || prio[ev.type] > prio[evByDay[rel].type]) evByDay[rel] = ev;
      });
      ctx.font = '9px -apple-system, BlinkMacSystemFont, sans-serif';
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      Object.keys(evByDay).forEach(function (k) {
        var rel = +k, ev = evByDay[k], d = data[rel];
        var cx = padL + step * (rel + 0.5), isBull = ev.dir === 'bull';
        var y = isBull ? yP(d.low) + 9 : yP(d.high) - 9;
        var col = ev.type === 'divergence' ? '#f59e0b' : (isBull ? UP : DOWN);
        ctx.fillStyle = col;
        ctx.beginPath();
        if (isBull) { ctx.moveTo(cx, y - 5); ctx.lineTo(cx - 4, y + 2); ctx.lineTo(cx + 4, y + 2); }
        else { ctx.moveTo(cx, y + 5); ctx.lineTo(cx - 4, y - 2); ctx.lineTo(cx + 4, y - 2); }
        ctx.closePath(); ctx.fill();
        if (n <= 90) ctx.fillText(ev.label, cx, isBull ? y + 10 : y - 10);
      });
    }

    /* 相对低位信号标记（v1.8.9）：◇ 观察 / ◆ 候选 / ▲ 条件成立 / ▼ 否决。
       用独立图标 + 画在 K 线外侧，不抢占上面金叉死叉的优先级，两套标记可同时出现。 */
    var lzMarks = opts.lowZone || null;
    if (!lzMarks && window.LowZone && window.LowZone.markers) {
      var lzCache = S.lzMarkCache;
      if (!lzCache || lzCache.rows !== rows) {
        try { lzCache = { rows: rows, marks: LowZone.markers(rows) }; } catch (e) { lzCache = { rows: rows, marks: [] }; }
        S.lzMarkCache = lzCache;
      }
      lzMarks = lzCache.marks;
    }
    if (lzMarks && lzMarks.length) {
      ctx.save();
      ctx.font = '9px -apple-system, BlinkMacSystemFont, sans-serif';
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      lzMarks.forEach(function (mk) {
        var rel = mk.i - start;
        if (rel < 0 || rel >= n) return;
        var d = data[rel];
        var cx = padL + step * (rel + 0.5);
        var isUp = mk.state === 'confirm';
        var isVeto = mk.state === 'veto';
        var col = isVeto ? DOWN : (isUp ? UP : (mk.state === 'candidate' ? '#2563eb' : '#b45309'));
        /* 放在 K 线外侧更远处，避免和上方金叉标记重叠 */
        var y = isUp ? yP(d.low) + 22 : (isVeto ? yP(d.high) - 22 : yP(d.low) + 22);
        ctx.fillStyle = col;
        ctx.strokeStyle = col;
        ctx.lineWidth = 1.2;
        if (mk.state === 'watch' || mk.state === 'candidate') {
          /* 空心菱形 */
          ctx.beginPath();
          ctx.moveTo(cx, y - 5); ctx.lineTo(cx + 4, y); ctx.lineTo(cx, y + 5); ctx.lineTo(cx - 4, y);
          ctx.closePath(); ctx.stroke();
        } else if (isUp) {
          /* 实心三角向上 */
          ctx.beginPath();
          ctx.moveTo(cx, y - 5); ctx.lineTo(cx - 4, y + 3); ctx.lineTo(cx + 4, y + 3);
          ctx.closePath(); ctx.fill();
        } else {
          /* 实心三角向下（否决） */
          ctx.beginPath();
          ctx.moveTo(cx, y + 5); ctx.lineTo(cx - 4, y - 3); ctx.lineTo(cx + 4, y - 3);
          ctx.closePath(); ctx.fill();
        }
      });
      ctx.restore();
    }

    /* v1.12.41 复盘预测点：在对应交易日蜡烛上方/下方标记预测方向
       （融合优先，其次本地模型，再大模型；红▲=看涨、绿▼=看跌、橙点=震荡/中性） */
    if (kSecid) {
      var revAll = Store.getReviews ? Store.getReviews() : null;
      if (revAll) {
        var revPts = {};
        Object.keys(revAll).forEach(function (dt) {
          var it = revAll[dt] && revAll[dt].items && revAll[dt].items[kSecid];
          if (!it || it.provisional) return;
          var st = (it.fuse && it.fuse.state) || (it.local && it.local.dir) || (it.llm && it.llm.direction) || '';
          if (!st) return;
          revPts[String(dt).slice(0, 10)] = (st === '看涨' || st === '涨' || st === '偏涨') ? 'up'
            : ((st === '看跌' || st === '跌' || st === '偏跌') ? 'down' : 'flat');
        });
        ctx.save();
        for (j = 0; j < n; j++) {
          var kd = String(data[j].date || '').slice(0, 10);
          var kind2 = revPts[kd];
          if (!kind2) continue;
          var rcx = padL + step * (j + 0.5);
          var ry = kind2 === 'down' ? yP(data[j].high) - 11 : yP(data[j].low) + 11;
          ctx.fillStyle = kind2 === 'up' ? UP : (kind2 === 'down' ? DOWN : '#f59e0b');
          ctx.beginPath();
          if (kind2 === 'down') {
            ctx.moveTo(rcx, ry + 4); ctx.lineTo(rcx - 3.5, ry - 2.5); ctx.lineTo(rcx + 3.5, ry - 2.5); ctx.closePath(); ctx.fill();
          } else if (kind2 === 'up') {
            ctx.moveTo(rcx, ry - 4); ctx.lineTo(rcx - 3.5, ry + 2.5); ctx.lineTo(rcx + 3.5, ry + 2.5); ctx.closePath(); ctx.fill();
          } else {
            ctx.arc(rcx, ry, 2.6, 0, Math.PI * 2); ctx.fill();
          }
        }
        ctx.restore();
      }
    }

    /* 副图 */
    ctx.save();
    ctx.strokeStyle = GRID; ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(padL, subTop - 4); ctx.lineTo(padL + plotW, subTop - 4); ctx.stroke();
    if (sub === 'vol' || !ind) {
      ctx.fillStyle = TXT; ctx.textAlign = 'left'; ctx.textBaseline = 'top';
      ctx.fillText('成交量', padL, subTop);
      for (i = 0; i < n; i++) {
        if (maxVol <= 0) break;
        var vh = (data[i].volume / maxVol) * (subH - 12);
        ctx.globalAlpha = 0.55; ctx.fillStyle = data[i].close >= data[i].open ? UP : DOWN;
        ctx.fillRect(padL + step * (i + 0.5) - bw / 2, subTop + subH - vh, bw, vh);
      }
      ctx.globalAlpha = 1;
    } else {
      ctx.textBaseline = 'top'; ctx.textAlign = 'left';
      var lines = [], loV = Infinity, hiV = -Infinity, zeroLine = false;
      if (sub === 'macd') {
        lines = [['macd', MA5], ['dif', MA10], ['dea', MA20]]; zeroLine = true;
      } else if (sub === 'kdj') {
        lines = [['k', MA5], ['d', MA10], ['j', MA20]]; loV = 0; hiV = 100;
      } else if (sub === 'rsi') {
        lines = [['rsi6', MA5], ['rsi12', MA10], ['rsi12b', 'rgba(168,85,247,.5)']]; loV = 0; hiV = 100;
      } else if (sub === 'obv') {
        lines = [['obv', '#0284c7']];
        loV = Infinity; hiV = -Infinity;
        ind.forEach(function (x) { if (x.obv != null && isFinite(x.obv)) { if (x.obv < loV) loV = x.obv; if (x.obv > hiV) hiV = x.obv; } });
        if (!(hiV > loV)) { loV = 0; hiV = 1; }
      }
      if (sub === 'macd') {
        ind.forEach(function (x) { [x.dif, x.dea, x.macd].forEach(function (v) { if (v != null && isFinite(v)) { if (v < loV) loV = v; if (v > hiV) hiV = v; } }); });
        if (!(hiV > loV)) { loV = -1; hiV = 1; }
        var m = Math.max(Math.abs(loV), Math.abs(hiV)) * 1.1; loV = -m; hiV = m;
        var yM = function (v) { return subTop + (hiV - v) / (hiV - loV) * (subH - 12); };
        ctx.strokeStyle = GRID; ctx.beginPath(); ctx.moveTo(padL, yM(0)); ctx.lineTo(padL + plotW, yM(0)); ctx.stroke();
        for (i = 0; i < n; i++) {
          var mv = ind[i].macd; if (mv == null) continue;
          var base = yM(0);
          ctx.fillStyle = mv >= 0 ? UP : DOWN; ctx.globalAlpha = 0.7;
          ctx.fillRect(padL + step * (i + 0.5) - bw / 2, Math.min(base, yM(mv)), Math.max(1, bw), Math.max(1, Math.abs(yM(mv) - base)));
        }
        ctx.globalAlpha = 1;
      }
      var ySub = function (v) { return subTop + (hiV - v) / (hiV - loV) * (subH - 12); };
      lines.forEach(function (pair) {
        if (sub === 'rsi' && pair[0] === 'rsi12b') return;
        ctx.strokeStyle = pair[1]; ctx.lineWidth = 1.1; ctx.beginPath();
        var started = false;
        for (j = 0; j < n; j++) {
          var v = ind[j][pair[0]]; if (v == null || !isFinite(v)) continue;
          var xx = padL + step * (j + 0.5), yy = ySub(v);
          if (!started) { ctx.moveTo(xx, yy); started = true; } else ctx.lineTo(xx, yy);
        }
        ctx.stroke();
      });
      var label = sub === 'macd' ? 'MACD(12,26,9)' : (sub === 'kdj' ? 'KDJ(9,3,3)' : (sub === 'rsi' ? 'RSI(6/12)' : 'OBV 能量潮'));
      ctx.fillStyle = TXT; ctx.fillText(label, padL, subTop);
    }
    ctx.restore();

    /* 十字光标 */
    if (cross != null) {
      var ccx = padL + step * (cross + 0.5);
      ctx.strokeStyle = dark ? '#64748b' : '#94a3b8'; ctx.lineWidth = 1;
      ctx.setLineDash([3, 3]);
      ctx.beginPath(); ctx.moveTo(ccx + 0.5, padT); ctx.lineTo(ccx + 0.5, subTop + subH); ctx.stroke();
      ctx.setLineDash([]);
    }

    /* 左侧价格刻度（v1.12.21）：不占宽度——刻度文字装在小底衬胶囊里，浮在 K 线左侧上方，
       绘图区仍然是满宽。底衬用半透明底色，压在蜡烛/均线上也能看清。 */
    ctx.save();
    ctx.font = '10px -apple-system, BlinkMacSystemFont, sans-serif';
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';
    for (var ai = 0; ai < axisLabels.length; ai++) {
      var ay = axisLabels[ai].y, at = axisLabels[ai].txt;
      var tw = ctx.measureText(at).width;
      var bx = padL + 2, bh = 13, by = Math.max(0, Math.min(H - bh, ay - bh / 2));
      ctx.fillStyle = dark ? 'rgba(13,23,40,.82)' : 'rgba(255,255,255,.86)';
      ctx.beginPath();
      if (ctx.roundRect) ctx.roundRect(bx, by, tw + 8, bh, 3);
      else ctx.rect(bx, by, tw + 8, bh);
      ctx.fill();
      ctx.fillStyle = TXT;
      ctx.fillText(at, bx + 4, by + bh / 2 + 0.5);
    }
    ctx.restore();

    /* 日期刻度 */
    ctx.fillStyle = TXT; ctx.textBaseline = 'alphabetic';
    function shortDate(s) { s = String(s || ''); return s.length >= 10 ? s.slice(5, 10) : s; }
    ctx.textAlign = 'left'; ctx.fillText(shortDate(data[0].date), padL, H - 4);
    ctx.textAlign = 'center'; ctx.fillText(shortDate(data[Math.floor(n / 2)].date), padL + plotW / 2, H - 4);
    ctx.textAlign = 'right'; ctx.fillText(shortDate(data[n - 1].date), padL + plotW, H - 4);
  }

  /* K线交互：滚轮/按钮缩放、拖拽平移、触摸捏合、十字光标读数。返回清理函数。 */
  function bindKlineInteractions(canvas, rows, view, onChange, onCross) {
    if (!canvas) return function () {};
    var handlers = [], dragX = null, dragOffset = 0, pinchDist = 0, pinchCount = 0;
    function add(el, ev, fn, opt) { el.addEventListener(ev, fn, opt); handlers.push([el, ev, fn, opt]); }
    function clamp() {
      view.count = Math.max(8, Math.min(view.count, rows.length));
      view.offset = Math.max(0, Math.min(view.offset, rows.length - view.count));
      if (view.cross != null) view.cross = Math.max(0, Math.min(view.cross, view.count - 1));
    }
    function crossFromX(clientX) {
      var r = canvas.getBoundingClientRect();
      var padL = KLINE_PAD_L, padR = KLINE_PAD_R, plotW = r.width - padL - padR;
      var frac = (clientX - r.left - padL) / plotW;
      return Math.max(0, Math.min(view.count - 1, Math.floor(frac * view.count)));
    }
    add(canvas, 'wheel', function (e) {
      e.preventDefault();
      var old = view.count;
      view.count = Math.max(8, Math.min(rows.length, Math.round(view.count * (e.deltaY > 0 ? 1.15 : 0.87))));
      /* 以光标处为中心缩放：尽量保持该位置对应的K线不变 */
      var anchor = crossFromX(e.clientX);
      var ratio = anchor / Math.max(1, old - 1);
      view.offset = Math.round(view.offset + (old - view.count) * (1 - ratio));
      clamp(); onChange();
    }, { passive: false });
    add(canvas, 'mousedown', function (e) { dragX = e.clientX; dragOffset = view.offset; });
    add(window, 'mousemove', function (e) {
      if (dragX != null) {
        var r = canvas.getBoundingClientRect();
        var stepPx = (r.width - KLINE_PAD_L - KLINE_PAD_R) / view.count;
        view.offset = Math.round(dragOffset + (dragX - e.clientX) / stepPx);
        clamp(); onChange();
      } else if (e.target === canvas || (canvas.contains && canvas.contains(e.target))) {
        var idx = crossFromX(e.clientX);
        if (idx !== view.cross) { view.cross = idx; onChange(); if (onCross) onCross(idx); }
      }
    });
    add(window, 'mouseup', function () { dragX = null; });
    add(canvas, 'mouseleave', function () { if (dragX == null && view.cross != null) { view.cross = null; onChange(); if (onCross) onCross(null); } });
    add(canvas, 'touchstart', function (e) {
      if (e.touches.length === 2) {
        pinchDist = Math.hypot(e.touches[0].clientX - e.touches[1].clientX, e.touches[0].clientY - e.touches[1].clientY);
        pinchCount = view.count;
      } else if (e.touches.length === 1) {
        dragX = e.touches[0].clientX; dragOffset = view.offset;
      }
    }, { passive: true });
    add(canvas, 'touchmove', function (e) {
      if (e.touches.length === 2 && pinchDist) {
        e.preventDefault();
        var d = Math.hypot(e.touches[0].clientX - e.touches[1].clientX, e.touches[0].clientY - e.touches[1].clientY);
        view.count = Math.max(8, Math.min(rows.length, Math.round(pinchCount * pinchDist / Math.max(1, d))));
        clamp(); onChange();
      } else if (e.touches.length === 1 && dragX != null) {
        e.preventDefault();
        var r = canvas.getBoundingClientRect();
        var stepPx = (r.width - KLINE_PAD_L - KLINE_PAD_R) / view.count;
        view.offset = Math.round(dragOffset + (dragX - e.touches[0].clientX) / stepPx);
        clamp(); onChange();
        var idx = crossFromX(e.touches[0].clientX);
        if (idx !== view.cross) { view.cross = idx; if (onCross) onCross(idx); }
      }
    }, { passive: false });
    add(canvas, 'touchend', function (e) {
      if (e.touches.length < 2) pinchDist = 0;
      if (e.touches.length === 0) { dragX = null; if (view.cross != null) { view.cross = null; if (onCross) onCross(null); } }
    }, { passive: true });
    return function () {
      handlers.forEach(function (h) { try { h[0].removeEventListener(h[1], h[2], h[3]); } catch (e) {} });
      handlers = [];
    };
  }

  /* 缩放/平移/副图控件 HTML */
  function klineToolbarHtml(view, rowCount, full) {
    var periods = [['trend', '分时'], ['day', '日K'], ['week', '周K'], ['m60', '60分']];
    if (full) periods = periods.slice(1); /* 全屏放大只做 K 线，不含分时 */
    var curPeriod = (view.period === 'trend' && full) ? 'day' : (view.period || 'day');
    var isTrend = curPeriod === 'trend';
    var subs = [['vol', '成交量'], ['macd', 'MACD'], ['kdj', 'KDJ'], ['rsi', 'RSI'], ['obv', 'OBV']];
    var periodBar = '<div class="kline-periods">' + periods.map(function (p) {
      return '<button class="kline-period' + (curPeriod === p[0] ? ' active' : '') + '" data-action="kline-period" data-period="' + p[0] + '" data-full="' + (full ? '1' : '0') + '">' + p[1] + '</button>';
    }).join('') + '</div>';
    /* 分时周期不涉及副图/缩放，工具栏只保留周期切换 */
    if (isTrend) {
      return '<div class="kline-toolbar">' + periodBar + '</div>' +
        '<div class="kline-readout" id="klineReadout' + (full ? 'Full' : '') + '">当日每分钟价格与均价 · 仅为行情记录</div>';
    }
    return '<div class="kline-toolbar">' + periodBar +
      '<div class="kline-subtabs">' + subs.map(function (s) {
        return '<button class="kline-sub' + (view.sub === s[0] ? ' active' : '') + '" data-action="kline-sub" data-sub="' + s[0] + '" data-full="' + (full ? '1' : '0') + '">' + s[1] + '</button>';
      }).join('') +
      '<button class="kline-sub' + (view.boll ? ' active' : '') + '" data-action="kline-boll" data-full="' + (full ? '1' : '0') + '" title="显示/隐藏布林带叠加">BOLL</button></div>' +
      '<div class="kline-zoom">' +
      '<button data-action="kline-zoom" data-dir="out" data-full="' + (full ? '1' : '0') + '" title="缩小显示更多">−</button>' +
      '<span class="kline-count">' + view.count + '根</span>' +
      '<button data-action="kline-zoom" data-dir="in" data-full="' + (full ? '1' : '0') + '" title="放大查看细节">＋</button>' +
      '<button data-action="kline-pan" data-dir="left" data-full="' + (full ? '1' : '0') + '" title="向前查看">‹</button>' +
      '<button data-action="kline-pan" data-dir="right" data-full="' + (full ? '1' : '0') + '" title="回到最新">›</button>' +
      '<button data-action="kline-reset" data-full="' + (full ? '1' : '0') + '" title="复位">复位</button>' +
      '</div></div>' +
      '<div class="kline-readout" id="klineReadout' + (full ? 'Full' : '') + '">长按或拖动图表查看某日详情 · 双指捏合/滚轮缩放 · 拖动平移</div>';
  }

  function klineReadoutHtml(rows, view) {
    if (view.cross == null) return '长按或拖动图表查看某日详情 · 双指捏合/滚轮缩放 · 拖动平移';
    var idx = rows.length - view.offset - view.count + view.cross;
    if (idx < 0 || idx >= rows.length) return '';
    var d = rows[idx];
    var cls = d.close >= d.open ? 'up' : 'down';
    var chg = idx > 0 ? ((d.close - rows[idx - 1].close) / rows[idx - 1].close * 100) : 0;
    return '<b>' + esc(d.date) + '</b>　开 ' + d.open.toFixed(2) + '　高 ' + d.high.toFixed(2) +
      '　低 ' + d.low.toFixed(2) + '　收 <span class="' + cls + '">' + d.close.toFixed(2) + '</span>' +
      '　<span class="' + cls + '">' + signNum(chg) + '%</span>　量 ' + fmtVol(d.volume);
  }

  /* 个股详情：独立页面（覆盖层，非弹窗），可返回上一页并支持全面屏手势返回 */
  /* v1.15.10 详情页：所属行业（行业名映射随包内置在 ai/industry_map.json，代码 → 行业名称） */
  var _industryMap = null, _industryLoading = null;
  function loadIndustryMap() {
    if (_industryMap) return Promise.resolve(_industryMap);
    if (_industryLoading) return _industryLoading;
    _industryLoading = fetch('ai/industry_map.json').then(function (r) { return r.ok ? r.json() : {}; })
      .then(function (m) { _industryMap = m || {}; return _industryMap; })
      .catch(function () { _industryMap = {}; return _industryMap; });
    return _industryLoading;
  }
  function updateDetailIndustry(secid, code) {
    var el = $('#detailIndustry');
    if (!el) return;
    el.textContent = '';
    loadIndustryMap().then(function (m) {
      if (S.detailSecid !== secid) return;
      var name = m[String(code || '').slice(-6)] || '';
      if (name) el.textContent = name;
    });
  }

  function openDetail(secid, tab, nameHint) {
    if (!secid) return;
    var q = S.quotes[secid];
    var stock = Store.getWatch().filter(function (s) { return s.secid === secid; })[0] || {};
    /* 名称优先取行情/自选；热门板块等来源会传入 nameHint，避免标题退化成只剩代码 */
    var name = (q && q.name) || stock.name || String(nameHint || '').trim() || '';
    var code = (q && q.code) || stock.code || String(secid).split('.')[1] || '';
    updateDetailIndustry(secid, code);
    if (!S.detailOpen) S.detailFrom = S.page || 'watch';
    S.detailSecid = secid;
    /* 详情默认日K、最近10根；仅显式指定 trend 时才进入分时 */
    S.klineView.period = (tab === 'trend') ? 'trend' : 'day';
    S.klineView.count = 20;
    S.klineView.offset = 0;
    S.klineView.cross = null;
    S.detailOpen = true;
    var pageEl = $('#detailPage');
    if (pageEl) { pageEl.classList.add('open'); pageEl.setAttribute('aria-hidden', 'false'); }
    var titleEl = $('#detailTitle');
    if (titleEl) titleEl.textContent = detailTitleText(name, code);
    var fullBtn = $('#detailFullBtn');
    if (fullBtn) fullBtn.setAttribute('data-secid', secid);
    $('#detailBody').innerHTML = '<div class="loading">正在读取行情数据…</div>';
    if (pageEl) pageEl.scrollTop = 0;
    renderDetailTab();
    /* 名称未知（如热门板块里未加自选的股票）→ 异步取行情补全标题，避免只显示代码 */
    if (!name) fillDetailTitle(secid);
  }
  /* 详情标题：有名称则「名称 代码」，只有代码时仅显示代码（绝不把 secid 当名称） */
  function detailTitleText(name, code) {
    var n = String(name || '').trim(), c = String(code || '').trim();
    if (n && c && n !== c) return n + ' ' + c;
    return n || c || '行情详情';
  }
  var _detailNameToken = 0;
  function fillDetailTitle(secid) {
    if (!window.API || !API.getQuotes) return;
    var token = ++_detailNameToken;
    API.getQuotes([secid]).then(function (list) {
      if (token !== _detailNameToken || S.detailSecid !== secid) return;
      var q = (list && list[0]) || null;
      var nm = q && q.name ? String(q.name).trim() : '';
      if (!nm) return;
      if (!S.quotes[secid]) S.quotes[secid] = q;
      var titleEl = $('#detailTitle');
      if (titleEl) titleEl.textContent = detailTitleText(nm, (q && q.code) || String(secid).split('.')[1] || '');
      updateDetailIndustry(secid, (q && q.code) || String(secid).split('.')[1] || '');
    }).catch(function () {});
  }
  /* 关闭详情页：回到进入前的页面；silent 用于 switchPage 内部切换时跳过重复渲染 */
  function closeDetail(keepPage) {
    if (!S.detailOpen) return;
    destroyCharts();
    cleanupKlineInteractions();
    S.detailOpen = false;
    /* 详情页被强制关闭时，若横屏全屏还开着，必须先恢复屏幕方向，否则会卡在横屏 */
    if (S.klineFull) {
      S.klineFull = false;
      S.klineFullRedraw = null;
      exitFullLandscape();
      closeModal();
    }
    if (S.klineFullPrevCount != null) { S.klineView.count = S.klineFullPrevCount; S.klineFullPrevCount = null; }
    S.detailAiToken++;
    S.detailLlmToken++;
    S.llmState = null;
    var pageEl = $('#detailPage');
    if (pageEl) { pageEl.classList.remove('open'); pageEl.setAttribute('aria-hidden', 'true'); }
    var body = $('#detailBody');
    if (body) body.innerHTML = '';
    if (!keepPage && S.detailFrom && S.page !== S.detailFrom) switchPage(S.detailFrom, 'back');
  }

  function renderDetailTab() {
    var secid = S.detailSecid;
    if (S.charts.detailChart) { try { S.charts.detailChart.destroy(); } catch (e) {} delete S.charts.detailChart; }
    cleanupKlineInteractions();
    if (S.klineView.period === 'trend') renderDetailTrend(secid);
    else renderDetailKline(secid);
  }

  function cleanupKlineInteractions() {
    if (S.klineCleanup) { try { S.klineCleanup(); } catch (e) {} S.klineCleanup = null; }
  }
  /* 重绘日K图（缩放/平移/副图/光标共用），rows 来自缓存 */
  function redrawDetailKline(rows) {
    var cv = document.getElementById('klineCanvas');
    if (!cv) return;
    drawKlineCanvas(cv, rows, S.klineView);
    var ro = $('#klineReadout'); if (ro) ro.innerHTML = klineReadoutHtml(rows, S.klineView);
    $$('.kline-sub').forEach(function (b) { b.classList.toggle('active', b.getAttribute('data-sub') === S.klineView.sub); });
    var cEl = $('.kline-count'); if (cEl) cEl.textContent = S.klineView.count + '根';
  }

  function detailFoot(secid) {
    return '<div class="modal-foot"><button class="primary-btn" data-action="set-alert" data-secid="' + esc(secid) + '">设置价位提醒</button></div>';
  }

  function detailPeriodBar() { return klineToolbarHtml(S.klineView, 0, false); }
  function renderDetailTrend(secid) {
    var q = S.quotes[secid];
    $('#detailBody').innerHTML = '<div class="loading">正在读取分时数据…</div>';
    API.getTrends(secid).then(function (trends) {
      if (!document.getElementById('detailBody') || S.klineView.period !== 'trend' || S.detailSecid !== secid) return;
      var pts = trends.points || [];
      var cls = dirClass(q ? q.pct : 0);
      $('#detailBody').innerHTML =
        '<div class="metric-grid"><div class="stat-card"><div class="stat-label">当前价</div><div class="stat-value ' + cls + '">' + fmtPrice(q) + '</div></div>' +
        '<div class="stat-card"><div class="stat-label">涨跌幅</div><div class="stat-value ' + cls + '">' + signNum(q ? q.pct : 0) + '%</div></div>' +
        '<div class="stat-card"><div class="stat-label">今开</div><div class="stat-value">' + (q && typeof q.open === 'number' && q.open > 0 ? q.open.toFixed(2) : '--') + '</div></div>' +
        '<div class="stat-card"><div class="stat-label">日内最高</div><div class="stat-value">' + (q && typeof q.high === 'number' ? q.high.toFixed(2) : '--') + '</div></div>' +
        '<div class="stat-card"><div class="stat-label">日内最低</div><div class="stat-value">' + (q && typeof q.low === 'number' ? q.low.toFixed(2) : '--') + '</div></div></div>' +
        '<div class="chart-card"><div class="chart-title">分时走势 · 当日分时</div><div class="chart-note">可切换 分时 / 日K / 周K / 60分 周期；每分钟价格与均价，仅为行情记录</div>' +
        detailPeriodBar() +
        '<div class="chart-box tall"><canvas id="detailChart"></canvas></div><div class="chart-foot">历史行情数据 · 非投资建议</div></div>' +
        '<div id="detailLlmCard"></div>' +
        detailFoot(secid);
      initDetailLlm(secid, 'trend', null, q);
      if (!pts.length) return;
      makeChart('detailChart', 'line', {
        labels: pts.map(function (p) { return p.time; }),
        datasets: [
          { label: '价格', data: pts.map(function (p) { return p.price; }), borderColor: '#2563eb', backgroundColor: 'rgba(37,99,235,.08)', borderWidth: 1.8, pointRadius: 0, fill: true, tension: .15 },
          { label: '均价', data: pts.map(function (p) { return p.avg; }), borderColor: '#94a3b8', borderWidth: 1.2, borderDash: [4, 3], pointRadius: 0, fill: false }
        ]
      }, { interaction: { mode: 'index', intersect: false } });
    }).catch(function () {
      if (document.getElementById('detailBody') && S.klineView.period === 'trend' && S.detailSecid === secid) $('#detailBody').innerHTML = detailPeriodBar() + '<div class="empty">分时数据暂不可用，请稍后重试。</div>' + detailFoot(secid);
    });
  }

  function renderDetailKline(secid) {
    $('#detailBody').innerHTML = '<div class="loading">正在读取日K线数据…</div>';
    Promise.all([ensureKline(secid, false), ensureM60(secid)]).then(function (arr) {
      var daily = arr[0];
      if (!document.getElementById('detailBody') || S.klineView.period === 'trend' || S.detailSecid !== secid) return;
      if (!daily || !daily.length) {
        $('#detailBody').innerHTML = '<div class="empty">暂无可用的日K线数据，请稍后重试。</div>' + detailFoot(secid);
        return;
      }
      var period = S.klineView.period || 'day';
      if (period === 'trend') period = 'day';
      var rows = periodKlineRows(secid, period);
      if (!rows || !rows.length) { period = 'day'; S.klineView.period = 'day'; rows = daily; }
      S.klineView.count = Math.max(8, Math.min(S.klineView.count, rows.length));
      S.klineView.offset = Math.max(0, Math.min(S.klineView.offset, rows.length - S.klineView.count));
      var win = rows.slice(-60);
      var last = rows[rows.length - 1];
      var cls = dirClass(last.pct || 0);
      var wHi = Math.max.apply(null, win.map(function (d) { return d.high; }));
      var wLo = Math.min.apply(null, win.map(function (d) { return d.low; }));
      var all = (window.Stats && Stats.evaluateAll) ? Stats.evaluateAll(daily, evalOptionsFor(secid)) : null;
      var stock = Store.getWatch().filter(function (s) { return s.secid === secid; })[0] || {};
      var q = S.quotes[secid];
      if (q && q.name) stock = { name: q.name, code: q.code || stock.code };
      var sigHtml = all ? signalPanelHtml(all, stock, {}) : '';
      $('#detailBody').innerHTML =
        '<div class="metric-grid">' +
        '<div class="stat-card"><div class="stat-label">今开</div><div class="stat-value">' + (typeof last.open === 'number' && last.open > 0 ? last.open.toFixed(2) : '--') + '</div></div>' +
        '<div class="stat-card"><div class="stat-label">最高 / 最低</div><div class="stat-value">' + last.high.toFixed(2) + ' <span style="font-size:13px;color:var(--muted)">/</span> ' + last.low.toFixed(2) + '</div></div>' +
        '<div class="stat-card"><div class="stat-label">最新收盘</div><div class="stat-value ' + cls + '">' + last.close.toFixed(2) + '</div></div>' +
        '<div class="stat-card"><div class="stat-label">当日涨跌</div><div class="stat-value ' + cls + '">' + signNum(last.pct || 0) + '%</div></div></div>' +
        '<div class="chart-card">' +
        '<div class="chart-title">' + periodName(period) + ' · 蜡烛图 <button class="inline-expand" data-action="kline-full" data-secid="' + esc(secid) + '" title="全屏放大">⛶ 全屏放大</button></div>' +
        '<div class="chart-note">可切换 分时 / 日K / 周K / 60分 周期；红涨绿跌；主图叠加 MA5/10/20 与 BOLL 布林带，副图支持成交量 / MACD / KDJ / RSI / OBV，图上标注金叉、死叉、突破、背离信号点</div>' +
        '<div class="kline-legend"><span><i class="lg-up"></i>上涨</span><span><i class="lg-down"></i>下跌</span><span><i class="lg-ma5"></i>MA5</span><span><i class="lg-ma10"></i>MA10</span><span><i class="lg-ma20"></i>MA20</span><span class="lg-sig">▲▼ 金叉/死叉/突破/背离</span><span class="lg-lz">◇观察 ◆候选 ▲条件成立 ▼否决</span></div>' +
        klineToolbarHtml(S.klineView, rows.length, false) +
        '<div class="chart-box kline-box"><canvas id="klineCanvas"></canvas></div>' +
        '<div class="chart-foot">可缩放/平移查看 · 历史数据复盘 · 红涨绿跌 · 仅供学习参考</div></div>' +
        '<div id="detailLlmCard"></div>' + sigHtml + '<div id="detailLowZone"></div>' + '<div id="detailAiCard"></div>' + detailFoot(secid);
      /* 首次绘制 */
      redrawDetailKline(rows);
      initDetailLlm(secid, period, daily, q, all);
      initDetailLowZone(secid, period, daily);
      loadDetailAI(secid, daily, all);
      var cv = document.getElementById('klineCanvas');
      if (cv) S.klineCleanup = bindKlineInteractions(cv, rows, S.klineView, function () {
        redrawDetailKline(rows);
      }, function () { /* readout 已在 redraw 中更新 */ });
    }).catch(function () {
      if (document.getElementById('detailBody') && S.klineView.period !== 'trend' && S.detailSecid === secid) {
        $('#detailBody').innerHTML = '<div class="empty">日K线数据暂不可用，请稍后重试。<br><button class="mini-btn" data-action="retry-detail-kline" data-secid="' + esc(secid) + '">重试</button></div>' + detailFoot(secid);
      }
    });
  }

  function stateClass(state) { return state === '偏多' ? 'bull' : (state === '偏空' ? 'bear' : 'flat'); }
  function clampKlineView() {
    var rows = periodKlineRows(S.detailSecid || S.selected, S.klineView.period);
    var total = rows ? rows.length : 260;
    S.klineView.count = Math.max(8, Math.min(S.klineView.count, total));
    S.klineView.offset = Math.max(0, Math.min(S.klineView.offset, total - S.klineView.count));
    if (S.klineView.cross != null) S.klineView.cross = Math.max(0, Math.min(S.klineView.cross, S.klineView.count - 1));
  }
  function redrawKlineActive() {
    var rows = periodKlineRows(S.detailSecid || S.selected, S.klineView.period);
    if (!rows) return;
    var cv = document.getElementById('klineCanvasFull') || document.getElementById('klineCanvas');
    if (!cv) return;
    drawKlineCanvas(cv, rows, S.klineView);
    var ro = $('#klineReadoutFull') || $('#klineReadout'); if (ro) ro.innerHTML = klineReadoutHtml(rows, S.klineView);
    var cEl = $('.kline-count'); if (cEl) cEl.textContent = S.klineView.count + '根';
  }
  /* 全屏放大 K 线：切横屏 + 铺满全屏，共用同一视图状态。
     横屏后画布高度按「屏幕高 - 工具栏/读数高度」算，尽量把 K 线撑大。 */
  function openKlineFull(secid) {
    if (secid) S.detailSecid = secid;
    Promise.all([ensureKline(secid, false), ensureM60(secid).catch(function () { return null; })]).then(function (arr) {
      var daily = arr[0];
      if (!daily || !daily.length) { toast('日K线数据暂不可用', '', true); return; }
      var period = S.klineView.period || 'day';
      if (period === 'trend') period = 'day'; /* 全屏放大只做 K 线 */
      var rows = periodKlineRows(secid, period);
      if (!rows || !rows.length) { period = 'day'; S.klineView.period = 'day'; rows = daily; }
      S.klineView.count = Math.max(8, Math.min(S.klineView.count, rows.length));
      S.klineView.offset = Math.max(0, Math.min(S.klineView.offset, rows.length - S.klineView.count));
      /* 横屏很宽，按原根数会显得稀；临时放大根数，退出时还原，不影响详情页视图 */
      if (S.klineFullPrevCount == null) S.klineFullPrevCount = S.klineView.count;
      S.klineView.count = Math.max(S.klineView.count, Math.min(80, rows.length));
      S.klineFull = true;
      openModal(
        '<div class="modal-head kline-fs-head"><h3>' + esc(secid) + ' · ' + periodName(period) + ' · 横屏查看</h3>' +
        '<button class="close-btn" data-action="close-full" aria-label="退出横屏">×</button></div>' +
        '<div class="kline-full-wrap">' +
        klineToolbarHtml(S.klineView, rows.length, true) +
        '<div class="chart-box kline-full-box"><canvas id="klineCanvasFull"></canvas></div>' +
        '<div class="chart-foot">双指捏合/滚轮缩放 · 拖动平移 · 长按查看某日详情 · 退出后自动切回竖屏 · 非投资建议</div>' +
        '</div>',
        function () { cleanupKlineInteractions(); },
        { full: true }
      );
      enterFullLandscape();
      var cv = document.getElementById('klineCanvasFull');
      function redrawFull() {
        if (!document.getElementById('klineCanvasFull')) return;
        drawKlineCanvas(cv, rows, S.klineView);
        var ro = $('#klineReadoutFull'); if (ro) ro.innerHTML = klineReadoutHtml(rows, S.klineView);
        $$('.kline-sub').forEach(function (b) { b.classList.toggle('active', b.getAttribute('data-sub') === S.klineView.sub); });
        var cEl = $('.kline-count'); if (cEl) cEl.textContent = S.klineView.count + '根';
      }
      redrawFull();
      S.klineCleanup = bindKlineInteractions(cv, rows, S.klineView, redrawFull, function () {});
      /* 旋转/尺寸变化后画布 clientHeight 才确定，延迟重绘一次；再监听 resize 兜底 */
      setTimeout(redrawFull, 60);
      setTimeout(redrawFull, 320);
      S.klineFullRedraw = redrawFull;
    }).catch(function () { toast('日K线数据暂不可用', '', true); });
  }
  function closeKlineFull() {
    S.klineFull = false;
    S.klineFullRedraw = null;
    exitFullLandscape();
    /* 还原进全屏前的根数，避免详情页 K 线被撑得过密 */
    if (S.klineFullPrevCount != null) {
      S.klineView.count = S.klineFullPrevCount;
      S.klineFullPrevCount = null;
      clampKlineView();
    }
    closeModal();
    if (S.detailOpen) renderDetailTab();
  }

  /* ---------- 价格 / 涨跌幅 / 量比 / 信号提醒 ---------- */
  function alertCondList(a) {
    var out = [];
    if (a.upper != null && isFinite(a.upper)) out.push('上限 ' + Number(a.upper).toFixed(2));
    if (a.lower != null && isFinite(a.lower)) out.push('下限 ' + Number(a.lower).toFixed(2));
    if (a.pctUp > 0) out.push('涨幅≥' + Number(a.pctUp).toFixed(2) + '%');
    if (a.pctDown > 0) out.push('跌幅≥' + Number(a.pctDown).toFixed(2) + '%');
    if (a.volRatio > 0) out.push('量比≥' + Number(a.volRatio).toFixed(2));
    if (a.maDir && a.maPeriod) out.push((a.maDir === 'below' ? '跌破 MA' : '站上 MA') + a.maPeriod);
    if (a.maCross) out.push('MA' + (Number(a.maCrossFast) || 5) + '/' + (Number(a.maCrossSlow) || 10) + (a.maCross === 'dead' ? '死叉' : '金叉'));
    if (a.drawdownDays > 0 && a.drawdownPct > 0) out.push('距' + a.drawdownDays + '日高点回撤≥' + Number(a.drawdownPct).toFixed(1) + '%');
    if (a.newHigh > 0) out.push(a.newHigh + '日新高');
    if (a.newLow > 0) out.push(a.newLow + '日新低');
    if (a.sigLong != null) out.push('看涨评分≥' + a.sigLong);
    if (a.sigShort != null) out.push('看跌评分≤' + a.sigShort);
    if (a.sigStrong) out.push('仅强信号');
    if (a.lzLevel) out.push('低位信号≥' + (a.lzLevel === 'confirm' ? '条件成立' : '候选'));
    if (a.expireDays > 0) out.push('有效期 ' + a.expireDays + ' 天');
    if (a.expired) out.push('已过期');
    return out;
  }
  function alertCondText(a) {
    var l = alertCondList(a);
    return l.length ? l.join(' · ') : '未设置条件';
  }
  function renderAlertForm() {
    var watch = Store.sortWatch(Store.getWatch());
    var options = watch.map(function (s) {
      return '<option value="' + esc(s.secid) + '">' + esc(s.name) + ' ' + esc(s.code) + '</option>';
    }).join('');
    $('#alertForm').innerHTML =
      '<div class="panel-title">新增提醒（可按需填写任意一项或多项）</div>' +
      '<div class="field"><label>选择自选股</label><select id="alertStock">' + (options || '<option value="">请先添加自选股</option>') + '</select></div>' +
      '<div class="alert-sec-title">价位到达</div>' +
      '<div class="form-row"><div class="field"><label>上限数值（到达即提醒）</label><input id="alertUpper" type="number" step="0.01" inputmode="decimal" placeholder="选填"></div>' +
      '<div class="field"><label>下限数值（到达即提醒）</label><input id="alertLower" type="number" step="0.01" inputmode="decimal" placeholder="选填"></div></div>' +
      '<div class="alert-sec-title">涨跌幅阈值（%）</div>' +
      '<div class="form-row"><div class="field"><label>涨幅达到（%）</label><input id="alertPctUp" type="number" step="0.1" min="0" inputmode="decimal" placeholder="如 5"></div>' +
      '<div class="field"><label>跌幅达到（%）</label><input id="alertPctDown" type="number" step="0.1" min="0" inputmode="decimal" placeholder="如 5"></div></div>' +
      '<div class="alert-sec-title">成交量异动</div>' +
      '<div class="field"><label>量比达到（倍）</label><input id="alertVol" type="number" step="0.1" min="0" inputmode="decimal" placeholder="如 2（当日量比 ≥ 设置值提醒）"></div>' +
      '<div class="alert-sec-title">技术形态（刷新 / 扫描时检查）</div>' +
      '<div class="form-row"><div class="field"><label>均线周期</label><select id="alertMaPeriod">' +
      '<option value="">不启用</option><option value="5">MA5</option><option value="10">MA10</option><option value="20">MA20</option><option value="60">MA60</option>' +
      '</select></div>' +
      '<div class="field"><label>均线方向</label><select id="alertMaDir"><option value="above">站上均线</option><option value="below">跌破均线</option></select></div></div>' +
      '<div class="form-row"><div class="field"><label>创 N 日新高</label><input id="alertNewHigh" type="number" min="0" step="1" inputmode="numeric" placeholder="如 20"></div>' +
      '<div class="field"><label>创 N 日新低</label><input id="alertNewLow" type="number" min="0" step="1" inputmode="numeric" placeholder="如 20"></div></div>' +
      /* v1.12.42：低频条件与长说明折叠，降低一屏决策项；v1.16.0 追加金叉死叉 / 回撤 / 有效期 */
      '<details class="alert-fold"><summary>更多条件：金叉死叉 / 回撤 / 评分 / 低位 / 有效期</summary>' +
      '<div class="alert-sec-title">均线交叉与高点回撤（日K收盘检查）</div>' +
      '<div class="form-row"><div class="field"><label>均线交叉</label><select id="alertMaCross">' +
      '<option value="">不启用</option><option value="golden">金叉（短线上穿长线）</option><option value="dead">死叉（短线下穿长线）</option></select></div>' +
      '<div class="field"><label>快线 / 慢线周期</label><div class="form-row" style="gap:6px">' +
      '<select id="alertCrossFast"><option value="5" selected>MA5</option><option value="10">MA10</option><option value="20">MA20</option></select>' +
      '<select id="alertCrossSlow"><option value="10" selected>MA10</option><option value="20">MA20</option><option value="60">MA60</option></select></div></div></div>' +
      '<div class="form-row"><div class="field"><label>距 N 日高点回撤（天）</label><input id="alertDdDays" type="number" min="1" step="1" inputmode="numeric" placeholder="如 20"></div>' +
      '<div class="field"><label>回撤幅度 ≥（%）</label><input id="alertDdPct" type="number" min="0.1" max="100" step="0.1" inputmode="decimal" placeholder="如 10"></div></div>' +
      '<div class="alert-sec-title">信号评分条件（打开 / 刷新 / 扫描时检查）</div>' +
      '<div class="form-row"><div class="field"><label>看涨评分 ≥</label><input id="alertSigLong" type="number" step="1" inputmode="numeric" placeholder="如 40"></div>' +
      '<div class="field"><label>看跌评分 ≤（负数）</label><input id="alertSigShort" type="number" step="1" inputmode="numeric" placeholder="如 -40"></div></div>' +
      '<label class="check-pill"><input type="checkbox" id="alertSigStrong"><span>仅推送信号强度为「强」的条件</span></label>' +
      '<div class="alert-sec-title">相对低位与入场信号（v1.8.9 · 收盘后判定）</div>' +
      '<div class="field"><label>触发的低位信号等级</label><select id="alertLzLevel">' +
      '<option value="">不启用</option>' +
      '<option value="candidate">候选及以上（相对低位 + 止跌确认）</option>' +
      '<option value="confirm">仅「条件成立」（低位 + 止跌 + 入场）</option>' +
      '</select><p class="hint">低位信号按日K收盘计算，盘中只作暂定，收盘后才推送。风控否决（高位放量派发、放量破前低、单日破位等）会直接压制信号，不会推送。</p></div>' +
      '<div class="alert-sec-title">规则有效期（可选）</div>' +
      '<div class="field"><label>生效天数（留空 = 长期有效）</label><input id="alertExpireDays" type="number" min="1" step="1" inputmode="numeric" placeholder="如 30（到期自动暂停）"></div></details>' +
      '<button class="primary-btn" data-action="add-alert" style="width:100%">保存提醒设置</button>' +
      '<details class="alert-fold"><summary>提醒规则说明</summary>' +
      '<p class="hint">所有提醒仅提示数值或技术指标统计结果，不附带任何买入或卖出建议。价位、涨跌幅、量比条件在后台也会由系统定时检查；均线交叉、高点回撤、信号评分与低位信号在 App 打开、刷新或批量扫描时按日K收盘检查。同一条件每自然日提醒一次；填写生效天数后到期自动暂停，重新启用会重新计时。</p></details>';
  }
  function renderAlerts() {
    var alerts = Store.getAlerts();
    var box = $('#alertList');
    if (!alerts.length) {
      box.innerHTML = '<div class="empty">还没有设置提醒。<br>在上方选择股票并填写任意条件即可。</div>';
      return;
    }
    var today = Store.dateStr();
    box.innerHTML = alerts.map(function (a) {
      var q = S.quotes[a.secid];
      var trig = a.triggered || {};
      var hit = trig.upperDate === today || trig.lowerDate === today || trig.pctUpDate === today ||
        trig.pctDownDate === today || trig.volDate === today || trig.sigLongDate === today || trig.sigShortDate === today ||
        trig.lzDate === today || trig.maDate === today || trig.newHighDate === today || trig.newLowDate === today ||
        trig.maCrossDate === today || trig.drawdownDate === today;
      function val(v) { return v != null && isFinite(v) ? v : ''; }
      return '<div class="alert-card' + (hit ? ' triggered' : '') + '">' +
        '<div class="alert-top"><div><div class="alert-name">' + esc(a.name) + ' <span class="stock-code">' + esc(a.code) + '</span></div>' +
        '<div class="stock-code">当前价 ' + (q ? fmtPrice(q) : '--') + (q && q.volRatio ? ' · 量比 ' + Number(q.volRatio).toFixed(2) : '') + ' · 设置时间 ' + fmtTime(a.createdAt) + '</div>' +
        '<div class="alert-cond">' + esc(alertCondText(a)) + '</div></div>' +
        '<span class="alert-status' + (hit ? ' hit' : '') + '">' + (hit ? '今日已提醒' : (a.expired ? '已过期' : (a.enabled === false ? '已暂停' : '生效中'))) + '</span></div>' +
        '<div class="alert-edit alert-edit-grid">' +
        '<div class="field"><label>上限</label><input id="up-' + esc(a.id) + '" type="number" step="0.01" inputmode="decimal" value="' + val(a.upper) + '" placeholder="选填"></div>' +
        '<div class="field"><label>下限</label><input id="down-' + esc(a.id) + '" type="number" step="0.01" inputmode="decimal" value="' + val(a.lower) + '" placeholder="选填"></div>' +
        '<div class="field"><label>涨幅%（≥）</label><input id="pup-' + esc(a.id) + '" type="number" step="0.1" min="0" inputmode="decimal" value="' + val(a.pctUp) + '" placeholder="如 5"></div>' +
        '<div class="field"><label>跌幅%（≥）</label><input id="pdn-' + esc(a.id) + '" type="number" step="0.1" min="0" inputmode="decimal" value="' + val(a.pctDown) + '" placeholder="如 5"></div>' +
        '<div class="field"><label>量比（≥倍）</label><input id="vr-' + esc(a.id) + '" type="number" step="0.1" min="0" inputmode="decimal" value="' + val(a.volRatio) + '" placeholder="如 2"></div>' +
        '<div class="field"><label>均线周期</label><select id="ma-' + esc(a.id) + '">' +
        [['', '不启用'], ['5', 'MA5'], ['10', 'MA10'], ['20', 'MA20'], ['60', 'MA60']].map(function (o) {
          var cur = a.maDir && a.maPeriod ? String(a.maPeriod) : '';
          return '<option value="' + o[0] + '"' + (cur === o[0] ? ' selected' : '') + '>' + o[1] + '</option>';
        }).join('') + '</select></div>' +
        '<div class="field"><label>均线方向</label><select id="mad-' + esc(a.id) + '">' +
        '<option value="above"' + (a.maDir !== 'below' ? ' selected' : '') + '>站上均线</option>' +
        '<option value="below"' + (a.maDir === 'below' ? ' selected' : '') + '>跌破均线</option></select></div>' +
        '<div class="field"><label>N 日新高</label><input id="nh-' + esc(a.id) + '" type="number" min="0" step="1" inputmode="numeric" value="' + val(a.newHigh) + '" placeholder="如 20"></div>' +
        '<div class="field"><label>N 日新低</label><input id="nl-' + esc(a.id) + '" type="number" min="0" step="1" inputmode="numeric" value="' + val(a.newLow) + '" placeholder="如 20"></div>' +
        '<div class="field"><label>信号强度</label><label class="check-pill strong-pill"><input type="checkbox" id="strong-' + esc(a.id) + '"' + (a.sigStrong ? ' checked' : '') + '><span>仅强信号</span></label></div>' +
        '<div class="field"><label>看涨评分 ≥</label><input id="sgl-' + esc(a.id) + '" type="number" step="1" inputmode="numeric" value="' + val(a.sigLong) + '" placeholder="如 40"></div>' +
        '<div class="field"><label>看跌评分 ≤</label><input id="sgs-' + esc(a.id) + '" type="number" step="1" inputmode="numeric" value="' + val(a.sigShort) + '" placeholder="如 -40"></div>' +
        '<div class="field"><label>低位信号</label><select id="lzl-' + esc(a.id) + '">' +
        '<option value=""' + (!a.lzLevel ? ' selected' : '') + '>不启用</option>' +
        '<option value="candidate"' + (a.lzLevel === 'candidate' ? ' selected' : '') + '>候选及以上</option>' +
        '<option value="confirm"' + (a.lzLevel === 'confirm' ? ' selected' : '') + '>仅条件成立</option>' +
        '</select></div>' +
        '<div class="field"><label>均线交叉</label><select id="mc-' + esc(a.id) + '">' +
        '<option value=""' + (!a.maCross ? ' selected' : '') + '>不启用</option>' +
        '<option value="golden"' + (a.maCross === 'golden' ? ' selected' : '') + '>金叉</option>' +
        '<option value="dead"' + (a.maCross === 'dead' ? ' selected' : '') + '>死叉</option></select></div>' +
        '<div class="field"><label>快线 / 慢线</label><div class="form-row" style="gap:6px">' +
        '<select id="mcf-' + esc(a.id) + '">' + [5, 10, 20].map(function (v) {
          return '<option value="' + v + '"' + (Number(a.maCrossFast) === v ? ' selected' : '') + '>MA' + v + '</option>';
        }).join('') + '</select>' +
        '<select id="mcs-' + esc(a.id) + '">' + [10, 20, 60].map(function (v) {
          return '<option value="' + v + '"' + (Number(a.maCrossSlow) === v ? ' selected' : '') + '>MA' + v + '</option>';
        }).join('') + '</select></div></div>' +
        '<div class="field"><label>距 N 日高点回撤（天）</label><input id="ddn-' + esc(a.id) + '" type="number" min="1" step="1" inputmode="numeric" value="' + val(a.drawdownDays) + '" placeholder="如 20"></div>' +
        '<div class="field"><label>回撤幅度 ≥（%）</label><input id="ddp-' + esc(a.id) + '" type="number" min="0.1" max="100" step="0.1" inputmode="decimal" value="' + val(a.drawdownPct) + '" placeholder="如 10"></div>' +
        '<div class="field"><label>有效期（天）</label><input id="exp-' + esc(a.id) + '" type="number" min="1" step="1" inputmode="numeric" value="' + val(a.expireDays) + '" placeholder="留空长期有效"></div>' +
        '</div>' +
        '<div class="card-actions">' +
        '<button class="mini-btn primary" data-action="save-alert" data-id="' + esc(a.id) + '">保存条件</button>' +
        '<button class="mini-btn" data-action="toggle-alert" data-id="' + esc(a.id) + '">' + (a.enabled === false ? (a.expired ? '重新启用并重新计时' : '重新启用') : '暂停') + '</button>' +
        '<button class="mini-btn" data-action="remove-alert" data-id="' + esc(a.id) + '">删除</button></div></div>';
    }).join('');
  }
  function renderSettings() {
    var s = Store.getSettings();
    var nativeMode = hasNativeNotify();
    var notifyDesc = nativeMode
      ? '手机系统通知栏推送，App 退到后台或关闭也生效（后台定时检查，约每 3 分钟）'
      : '价格到达时推送浏览器通知，网页需保持打开；安装 App 可获得后台系统通知';
    $('#settingsPanel').innerHTML =
      '<div class="switch-row"><div><div class="switch-label">系统通知</div><div class="switch-desc">' + notifyDesc + '</div></div>' +
      '<button class="switch' + (s.notify ? ' on' : '') + '" data-action="toggle-notify" aria-label="系统通知"></button></div>' +
      (nativeMode ? '<p class="hint" style="margin-top:-2px">若收不到通知，请到系统设置中允许本应用的通知权限，并关闭省电限制 / 加入后台白名单，以保证后台定时提醒可靠。</p>' : '') +
      '<div class="switch-row ann-push-row"><div><div class="switch-label">重要公告推送</div><div class="switch-desc">后台定时检查自选股新公告，仅在业绩、分红、减持、股东大会、风险提示类公告出现时通知（需开启系统通知；首次检查只记录基准不打扰）</div></div>' +
      '<button class="switch' + (s.annPush !== false ? ' on' : '') + '" data-action="toggle-annpush" aria-label="重要公告推送"></button></div>' +
      '<div class="switch-row"><div><div class="switch-label">复盘提醒</div><div class="switch-desc">下一交易日收盘后，提示上一交易日的自选股预测是否命中（需开启系统通知）</div></div>' +
      '<button class="switch' + (s.reviewNotify !== false ? ' on' : '') + '" data-action="toggle-review-notify" aria-label="复盘提醒"></button></div>' +
      '<div class="switch-row"><div><div class="switch-label">收盘一句播报</div><div class="switch-desc">交易日 15:00 后首次打开 App 时，汇总大盘状态、自选涨跌数与上一交易日预测命中率播报一次（Web 端触发，需开启系统通知才会推送到通知栏）</div></div>' +
      '<button class="switch' + (s.dailyBrief !== false ? ' on' : '') + '" data-action="toggle-daily-brief" aria-label="收盘一句播报"></button></div>' +
      '<div class="switch-row"><div><div class="switch-label">勿扰时段</div><div class="switch-desc">该时段内不弹页面提示与系统通知（预警仍记录到日志；时段内触发的提醒当天不补发）</div></div>' +
      '<button class="switch' + (s.quietEnabled ? ' on' : '') + '" data-action="toggle-quiet" aria-label="勿扰时段"></button></div>' +
      (s.quietEnabled ? '<div class="form-row"><div class="field"><label>开始时间</label><input id="quietStart" type="time" value="' + esc(s.quietStart || '22:00') + '"></div>' +
        '<div class="field"><label>结束时间</label><input id="quietEnd" type="time" value="' + esc(s.quietEnd || '07:00') + '"></div></div>' : '') +
      '<div class="field"><label>界面皮肤</label><div class="skin-scroll"><div class="skin-row" id="skinRow">' +
      [['red', '经典红'], ['sakura', '樱花粉'], ['dark', '暗色'], ['system', '跟随系统'], ['glass', '液态玻璃'], ['manga', '赤潮少年漫']].map(function (x) {
        /* 载具属性必须是 data-skin 而不是 data-theme：
           主题变量块是 [data-theme="glass"] { --text: … }，若按钮自己带 data-theme="glass"，
           它就会把玻璃主题的变量套在自己身上——暗色页里这个按钮取 var(--text) 得到深藏青，
           变成"深底深字"看不见。换成 data-skin 彻底断开这个串味。 */
        return '<button class="skin-chip' + (s.theme === x[0] ? ' active' : '') + '" data-action="set-theme" data-skin="' + x[0] + '">' + x[1] + '</button>';
      }).join('') + '</div><span class="skin-scroll-hint" aria-hidden="true">更多 ›</span></div></div>' +
      '<div class="form-row"><div class="field"><label>自动刷新间隔</label><select id="setInterval">' +
      [5, 10, 30, 60].map(function (v) { return '<option value="' + v + '"' + (s.intervalSec === v ? ' selected' : '') + '>' + v + ' 秒</option>'; }).join('') +
      '</select></div><div class="field"><label>日内波动观察阈值（%）</label><input id="setAmp" type="number" step="0.1" value="' + esc(s.ampThreshold) + '"></div></div>' +
      '<div class="field"><label>相邻快照波动观察阈值（%）</label><input id="setQuick" type="number" step="0.1" value="' + esc(s.quickThreshold) + '"><p class="hint">非交易时段自动降为每 60 秒刷新；以上阈值仅触发数据提醒，不含任何交易指引。</p></div>' +
      '<div class="form-row"><div class="field"><label>行情数据源</label><div class="skin-row">' +
      '<span class="skin-chip active" style="cursor:default">' + esc((window.API && API.getSource) ? API.getSource() : '检测中') + '</span>' +
      '<button class="ghost-btn" data-action="reset-source">重新检测</button></div>' +
      '<p class="hint">自动在东方财富 / 腾讯 / 新浪公开行情接口间切换，主源不可用时启用备用源。全部数据仅用于历史统计与行情记录，非投资建议。</p></div></div>' +
      llmSettingsHtml();
    /* v1.12.42：皮肤横滑到底时隐藏右缘渐隐与「更多 ›」提示 */
    var skinRow = $('#skinRow');
    if (skinRow && skinRow.parentElement) {
      var skinWrap = skinRow.parentElement;
      var syncSkinHint = function () {
        skinWrap.classList.toggle('at-end', skinRow.scrollLeft + skinRow.clientWidth >= skinRow.scrollWidth - 4);
      };
      skinRow.addEventListener('scroll', syncSkinHint, { passive: true });
      syncSkinHint();
    }
    linkFieldLabels($('#settingsPanel'));
    syncToggleAria($('#settingsPanel'));
  }
  /* 入场信号页（v1.12.16）：相对低位与入场信号参数独立成页（原在「我的」设置面板内）。 */
  function renderEntry() {
    var box = $('#entryPanel');
    if (box) box.innerHTML = lowZoneSettingsHtml(true);
  }
  /* 设置页：相对低位信号参数（v1.8.9）。全部阈值可配置，恢复默认只清本地覆盖项。 */
  function lowZoneSettingsHtml(standalone) {
    if (!window.LowZone) return '';
    var c = LowZone.cfg();
    var w = c.weights || {};
    var pct = function (k) { return Math.round((w[k] || 0) * 100); };
    var f = function (label, id, val, step, unit, hint) {
      return '<div class="lz-cfg-field"><label>' + esc(label) + '</label>' +
        '<input id="' + id + '" type="number" step="' + step + '" value="' + esc(val) + '">' +
        (hint ? '<span class="unit">' + esc(hint) + '</span>' : (unit ? '<span class="unit">' + esc(unit) + '</span>' : '')) +
        '</div>';
    };
    return '<div class="lz-cfg-card' + (standalone ? ' lz-cfg-standalone' : '') + '">' +
      '<div class="switch-label" style="margin-bottom:4px">相对低位与入场信号参数</div>' +
      '<p class="hint" style="margin-top:0">以下阈值仅影响「相对低位识别」的判定口径，用于历史统计与复盘。' +
      '放宽条件会让更多股票进入观察；收紧条件只保留极端形态。修改后重新进入个股详情即生效。</p>' +

      '<div class="lz-cfg-sub">低位判定</div>' +
      '<div class="lz-cfg-grid">' +
      f('回看窗口（交易日）', 'lzWindow', c.window, 10, '根', '越大越严格，250 约一年') +
      f('低位分达标线', 'lzScoreMin', c.scoreMin, 1, '分', '位置分需达到该值') +
      f('区间分位命中线', 'lzPctHit', Math.round(c.pctRankHit * 100), 1, '%', '现价在区间内的位置') +
      f('回撤命中线', 'lzDdHit', c.drawdownHit, 1, '%', '距区间高点跌幅，负数') +
      '</div>' +

      '<div class="lz-cfg-sub">量能与放量（长期无量后突然放量的判别口径）</div>' +
      '<div class="lz-cfg-grid">' +
      f('量能基线窗口', 'lzVolBase', c.volBaseline, 5, '日', '取中位数，抗偶发放量污染') +
      f('放量倍数', 'lzVolSurge', c.volSurge, 0.1, '倍', '当日量 / 基线量') +
      f('缩量比例', 'lzShrink', c.shrinkRatio, 0.05, '倍', '低于该比例视为缩量') +
      f('放量持续检验', 'lzVolPersist', c.volPersistBars, 1, '根', '后续跌破实体下沿即失效') +
      '</div>' +

      '<div class="lz-cfg-sub">止跌 / 入场确认</div>' +
      '<div class="lz-cfg-grid">' +
      f('不创新低观察窗', 'lzStopDays', c.stopDropDays, 1, '日', '') +
      f('站上均线', 'lzEntryMa', c.entryMa, 1, '日', '收盘站上该均线算一项') +
      f('RSI 超卖线', 'lzRsiOversold', c.rsiOversold, 1, '', '') +
      f('KDJ 的 J 超卖线', 'lzJOversold', c.jOversold, 1, '', '') +
      '</div>' +

      '<div class="lz-cfg-sub">风控否决（一票否决）</div>' +
      '<div class="lz-cfg-grid">' +
      f('高位区判定分位', 'lzHighPct', Math.round(c.highZonePct * 100), 1, '%', '高于该分位视为高位') +
      f('单日破位跌幅', 'lzCrash', c.crashPct, 0.5, '%', '负数，如 -7') +
      f('波动失控倍数', 'lzAtrSpike', c.atrSpikeRatio, 0.1, '倍', 'ATR 占价比 / 60日均值') +
      '</div>' +

      '<div class="lz-cfg-sub">低位分权重（自动归一化）</div>' +
      '<div class="lz-cfg-grid">' +
      f('区间分位', 'lzWpct', pct('pctRank'), 5, '', '') +
      f('回撤幅度', 'lzWdd', pct('drawdown'), 5, '', '') +
      f('MA60 乖离', 'lzWma', pct('maBias'), 5, '', '') +
      f('布林位置', 'lzWboll', pct('bollPos'), 5, '', '') +
      f('超卖程度', 'lzWos', pct('oversold'), 5, '', '') +
      '</div>' +
      '<p class="hint">前两项（区间分位 + 回撤）合成「位置分」，决定是否构成相对低位；' +
      '后三项合成「择时分」，只作加成参考。这是为了避免长期横盘磨底时，' +
      'MA 乖离/布林/RSI 天然中性而把典型低位形态误判掉。</p>' +

      '<div class="lz-cfg-actions">' +
      '<button class="primary-btn" data-action="save-lzcfg">保存参数</button>' +
      '<button class="ghost-btn" data-action="reset-lzcfg">恢复默认</button></div>' +
      '</div>';
  }
  function saveLowZoneCfg() {
    if (!window.LowZone) return;
    var g = function (id) { var el = $('#' + id); return el ? el.value : ''; };
    var numOf = function (id) { var v = optNum(g(id)); return v; };
    var patch = {};
    var map = {
      lzWindow: 'window', lzScoreMin: 'scoreMin', lzVolBase: 'volBaseline', lzVolSurge: 'volSurge',
      lzShrink: 'shrinkRatio', lzVolPersist: 'volPersistBars', lzStopDays: 'stopDropDays',
      lzEntryMa: 'entryMa', lzRsiOversold: 'rsiOversold', lzJOversold: 'jOversold',
      lzCrash: 'crashPct', lzAtrSpike: 'atrSpikeRatio'
    };
    Object.keys(map).forEach(function (id) { var v = numOf(id); if (v != null) patch[map[id]] = v; });
    var pHit = numOf('lzPctHit'); if (pHit != null) patch.pctRankHit = pHit / 100;
    var dHit = numOf('lzDdHit'); if (dHit != null) patch.drawdownHit = dHit;
    var hPct = numOf('lzHighPct'); if (hPct != null) patch.highZonePct = hPct / 100;
    var wp = numOf('lzWpct'), wd = numOf('lzWdd'), wm = numOf('lzWma'), wb = numOf('lzWboll'), wo = numOf('lzWos');
    if (wp != null && wd != null && wm != null && wb != null && wo != null) {
      if (wp + wd + wm + wb + wo <= 0) { toast('权重不能全为 0', '至少给一项正权重', true); return; }
      patch.weights = { pctRank: wp / 100, drawdown: wd / 100, maBias: wm / 100, bollPos: wb / 100, oversold: wo / 100 };
    }
    /* 关系校验：命中线必须比满分线宽松，否则分项永远拿不到分 */
    var merged = LowZone.cfg(patch);
    if (merged.pctRankHit <= merged.pctRankFull) { toast('区间分位命中线需大于满分线', '满分线固定为 ' + Math.round(merged.pctRankFull * 100) + '%', true); return; }
    if (merged.drawdownHit <= merged.drawdownFull) { toast('回撤命中线需大于满分线', '满分线固定为 ' + merged.drawdownFull + '%', true); return; }
    if (merged.maBiasHit <= merged.maBiasFull) { toast('乖离命中线需大于满分线', '满分线固定为 ' + merged.maBiasFull + '%', true); return; }
    if (merged.bollHit <= merged.bollFull) { toast('布林位置命中线需大于满分线', '满分线固定为 ' + merged.bollFull, true); return; }
    Store.setLowZoneCfg(patch);
    renderEntry();
    /* 参数变了，已缓存的面板结论和图上标注都要作废 */
    S.lowZoneResult = {};
    S.lzMarkCache = null;
    toast('低位信号参数已保存', '重新进入个股详情即按新口径判定');
  }
  /* 设置页：AI 综合预测配置与用量 → 1.7.8 起改为打包内置密钥/模型，页面隐藏设置入口；1.8.0 支持多服务方切换 */
  function llmSettingsHtml() {
    return '';
  }
  function optNum(raw) {
    if (raw == null || String(raw).trim() === '') return null;
    var n = parseFloat(raw);
    return isFinite(n) ? n : null;
  }
  function validateAlertFields(f, toastErr) {
    if (f.upper != null && f.lower != null && f.upper <= f.lower) { if (toastErr) toast('数值关系有误', '上限数值应大于下限数值', true); return false; }
    if (f.pctUp != null && f.pctUp <= 0) { if (toastErr) toast('涨幅阈值需大于 0', '', true); return false; }
    if (f.pctDown != null && f.pctDown <= 0) { if (toastErr) toast('跌幅阈值需填正数（如 5 表示下跌 5%）', '', true); return false; }
    if (f.volRatio != null && f.volRatio <= 0) { if (toastErr) toast('量比阈值需大于 0', '', true); return false; }
    if (f.sigLong != null && f.sigLong <= 0) { if (toastErr) toast('看涨评分阈值应为正数，如 40', '', true); return false; }
    if (f.sigShort != null && f.sigShort >= 0) { if (toastErr) toast('看跌评分阈值应为负数，如 -40', '', true); return false; }
    if (f.sigLong != null && f.sigShort != null && f.sigLong <= f.sigShort) { if (toastErr) toast('信号阈值关系有误', '看涨评分阈值应大于看跌评分阈值', true); return false; }
    if (f.newHigh != null && f.newHigh <= 0) { if (toastErr) toast('N 日新高需大于 0', '', true); return false; }
    if (f.newLow != null && f.newLow <= 0) { if (toastErr) toast('N 日新低需大于 0', '', true); return false; }
    if (f.maCross) {
      var fast = Number(f.maCrossFast) || 5, slow = Number(f.maCrossSlow) || 10;
      if (fast >= slow) { if (toastErr) toast('均线周期有误', '快线周期应小于慢线周期', true); return false; }
    }
    if ((f.drawdownDays > 0) !== (f.drawdownPct > 0)) {
      if (toastErr) toast('回撤条件不完整', '「距 N 日高点回撤」需同时填写天数与回撤幅度', true);
      return false;
    }
    if (f.drawdownPct != null && (f.drawdownPct <= 0 || f.drawdownPct > 100)) {
      if (toastErr) toast('回撤幅度需在 0~100 之间', '', true); return false;
    }
    if (f.expireDays != null && f.expireDays <= 0) { if (toastErr) toast('规则有效期需大于 0 天', '', true); return false; }
    var any = f.upper != null || f.lower != null || f.pctUp != null || f.pctDown != null || f.volRatio != null ||
      f.sigLong != null || f.sigShort != null || f.sigStrong || !!f.lzLevel ||
      !!(f.maDir && f.maPeriod) || (f.newHigh > 0) || (f.newLow > 0) || !!f.maCross || (f.drawdownDays > 0 && f.drawdownPct > 0);
    if (!any) { if (toastErr) toast('请至少填写一个提醒条件', '可填写价位、涨跌幅、量比、均线形态、金叉死叉、高点回撤、新高新低、信号评分或低位信号条件', true); return false; }
    return true;
  }
  function addAlertFromForm() {
    var secid = ($('#alertStock') || {}).value;
    if (!secid) { toast('请先添加自选股', '', true); return; }
    var f = {
      upper: optNum(($('#alertUpper') || {}).value), lower: optNum(($('#alertLower') || {}).value),
      pctUp: optNum(($('#alertPctUp') || {}).value), pctDown: optNum(($('#alertPctDown') || {}).value),
      volRatio: optNum(($('#alertVol') || {}).value),
      maPeriod: optNum(($('#alertMaPeriod') || {}).value), maDir: (($('#alertMaPeriod') || {}).value ? (($('#alertMaDir') || {}).value || 'above') : ''),
      newHigh: optNum(($('#alertNewHigh') || {}).value), newLow: optNum(($('#alertNewLow') || {}).value),
      sigLong: optNum(($('#alertSigLong') || {}).value), sigShort: optNum(($('#alertSigShort') || {}).value),
      sigStrong: !!($('#alertSigStrong') || {}).checked,
      lzLevel: (($('#alertLzLevel') || {}).value || ''),
      maCross: (($('#alertMaCross') || {}).value || ''),
      maCrossFast: optNum(($('#alertCrossFast') || {}).value),
      maCrossSlow: optNum(($('#alertCrossSlow') || {}).value),
      drawdownDays: optNum(($('#alertDdDays') || {}).value),
      drawdownPct: optNum(($('#alertDdPct') || {}).value),
      expireDays: optNum(($('#alertExpireDays') || {}).value)
    };
    if (!validateAlertFields(f, true)) return;
    var stock = Store.getWatch().filter(function (s) { return s.secid === secid; })[0] || {};
    Store.addAlert(Object.assign({
      secid: secid, code: stock.code, name: stock.name, enabled: true
    }, f));
    toast('提醒已保存', '条件：' + alertCondText(f));
    renderAlertForm(); renderAlerts();
  }

  /* ================= 相对低位识别与入场信号面板（v1.8.9） =================
     展示六层流水线的结论：四态徽标 + 位置/择时双评分 + 命中/未命中清单 + 风控否决 + 历史表现。
     所有依据都要能看到实际数值，用户才知道「为什么是这个结论」。 */
  function lowZonePanelHtml(res, secid) {
    if (!res || res.ready === false) {
      return '<div class="chart-card lz-card"><div class="chart-title">相对低位与入场信号</div>' +
        '<div class="empty">' + esc((res && res.reason) || '日K数据不足，暂无法判定相对低位') + '</div></div>';
    }
    var st = res.state || 'none';
    var tagCls = st + (res.provisional ? ' provisional' : '');
    var low = res.low || {}, stop = res.stop || {}, entry = res.entry || {}, veto = res.veto || {};

    var html = '<div class="chart-card lz-card">' +
      '<div class="lz-head"><div class="lz-title">相对低位与入场信号' +
      (res.intraday ? '<span class="lz-tag provisional">盘中未收盘</span>' : '') +
      '</div><span class="lz-tag ' + tagCls + '">' + esc(res.stateText || '') + '</span></div>' +

      /* 双评分：位置分决定资格，择时分作参考 */
      '<div class="lz-score-row">' +
        '<div class="lz-score-main">' + (low.score == null ? '--' : low.score) + '<small>分</small></div>' +
        '<div class="lz-bars">' +
          '<div class="lz-bar-line"><span>位置</span><span class="lz-bar"><i style="width:' + Math.max(0, Math.min(100, low.positionScore || 0)) + '%"></i></span><b>' + (low.positionScore == null ? '--' : low.positionScore) + '</b></div>' +
          '<div class="lz-bar-line"><span>择时</span><span class="lz-bar"><i class="timing" style="width:' + Math.max(0, Math.min(100, low.timingScore || 0)) + '%"></i></span><b>' + (low.timingScore == null ? '--' : low.timingScore) + '</b></div>' +
        '</div>' +
      '</div>' +
      '<div class="lz-reason">' + esc(res.reason || '') + '</div>';

    /* 风控否决：优先级最高，放最前面 */
    if (veto.vetoed && veto.hits && veto.hits.length) {
      html += '<div class="lz-veto"><div class="lz-veto-title">风控否决（一票否决，优先于全部信号）</div>' +
        veto.hits.map(function (h) {
          return '<div class="lz-veto-row"><b>' + esc(h.name) + '</b>：' + esc(h.text) + '</div>';
        }).join('') + '</div>';
    }

    /* 低位分项 */
    html += lowItemsHtml('相对低位判定（位置类决定资格）', low.items, low.hitCount);
    /* 止跌 / 入场 */
    html += lowItemsHtml('止跌确认', stop.items, stop.hitCount, '需 ≥2 项');
    html += lowItemsHtml('入场确认', entry.items, entry.hitCount, '需 ≥1 项');

    /* 历史表现（该股该信号在历史上的实际表现） */
    html += lowBacktestHtml(res.bt, res.date);

    /* 口径说明与免责声明 */
    html += '<div class="lz-note">判定口径：日K前复权，信号以<b>收盘价</b>确认；盘中只作暂定。' +
      '量能基线取 60 日<b>中位数</b>（不用 5 日均量，避免被偶发放量污染而判不出「突然放量」）。' +
      '放量须同时满足位置与持续性检验：低位放量才加分，高位放量视为派发直接否决，放量后跌破实体下沿视为一日游。</div>' +
      '<div class="lz-disclaimer">以上为技术指标的统计计算与历史复盘，不预测最低价、不承诺收益，不构成投资建议。' +
      '技术信号存在失效与滞后，请自行判断风险。</div>' +
      '</div>';
    return html;
  }

  function lowItemsHtml(title, items, hitCount, needText) {
    if (!items || !items.length) return '';
    var cnt = hitCount == null ? items.filter(function (x) { return x.hit; }).length : hitCount;
    var html = '<div class="lz-group"><div class="lz-group-title"><span>' + esc(title) + '</span>' +
      '<span class="count">命中 ' + cnt + '/' + items.length + (needText ? ' · ' + esc(needText) : '') + '</span></div>';
    items.forEach(function (it) {
      html += '<div class="lz-item ' + (it.hit ? 'hit' : 'miss') + '">' +
        '<span class="mk">' + (it.hit ? '✓' : '·') + '</span>' +
        '<span class="txt"><b>' + esc(it.name || '') + '</b> · ' + esc(it.text || '') + '</span></div>';
    });
    return html + '</div>';
  }

  function lowBacktestHtml(bt, curDate) {
    if (!bt) return '';
    if (bt.ok === false) {
      return '<div class="lz-bt"><div class="lz-group-title"><span>历史表现</span></div>' +
        '<div class="lz-note">' + esc(bt.reason || '样本不足，暂无法回测') + '</div></div>';
    }
    if (!bt.total) {
      return '<div class="lz-bt"><div class="lz-group-title"><span>历史表现</span></div>' +
        '<div class="lz-note">' + esc(bt.note || '当前可见区间内未出现过「条件成立」信号，无历史样本') + '</div></div>';
    }
    var hs = bt.horizons || {};
    var keys = Object.keys(hs).filter(function (k) { return hs[k] && hs[k].n > 0; })
      .sort(function (a, b) { return (+a) - (+b); });
    var html = '<div class="lz-bt"><div class="lz-group-title"><span>历史表现 · 该信号触发 ' + bt.total + ' 次</span>' +
      '<span class="count">持有期收益统计</span></div>';
    if (!keys.length) {
      html += '<div class="lz-note">信号触发次数较少或均在区间末端，暂无完整的持有期收益样本。</div>';
    } else {
      html += '<div class="lz-bt-grid">' + keys.map(function (k) {
        var h = hs[k];
        var wr = h.winRate;
        var wrCls = wr >= 50 ? 'up' : 'down';
        return '<div class="lz-bt-cell">' +
          '<div class="k">持有 ' + esc(k) + ' 日 · ' + h.n + ' 次</div>' +
          '<div class="v ' + wrCls + '">' + (wr == null ? '--' : wr + '%') + '</div>' +
          '<div class="s">胜率 · 均值 ' + (h.avg == null ? '--' : (h.avg > 0 ? '+' : '') + h.avg + '%') + '</div>' +
          '<div class="s">最差 ' + (h.worst == null ? '--' : h.worst + '%') + ' · 回撤 ' + (h.maxDD == null ? '--' : h.maxDD + '%') + '</div>' +
          '</div>';
      }).join('') + '</div>';
    }
    html += '<div class="lz-note">回测规则：信号收盘后判定，入场取当日收盘价，持有 N 日后收盘价计算收益；' +
      '超出数据末尾的样本不计入（不使用未来数据），连续同向信号只取首次。样本 ' + bt.total + ' 次，样本量小则统计意义有限。</div>';
    return html + '</div>';
  }

  /* ================= 组合信号面板 / 策略广场 / 批量扫描 / 回测 ================= */
  function signalPanelHtml(all, stock, opts) {
    opts = opts || {};
    if (!all || !all.byId || !all.byId.weighted) return '';
    var w = all.byId.weighted;
    var cls = signalStateClass(w.state);
    var stockName = stock && stock.name ? stock.name : '';
    var code = stock && stock.code ? stock.code : '';
    var timeLabel = signalTimeLabel(all.date);
    var score = Number(w.score) || 0;
    var posPct = Math.max(0, Math.min(100, (score + 100) / 2));
    var leftPct = Math.min(50, posPct), widthPct = Math.abs(posPct - 50);
    var evHtml = (w.evidence || []).map(function (t) { return '<span class="sp-chip">' + esc(t) + '</span>'; }).join('');
    var detailRows = (w.details || []).map(function (d) {
      var sc = Number(d.score) || 0;
      var scCls = sc > 0 ? 'up' : (sc < 0 ? 'down' : 'flat');
      return '<div class="sp-drow" data-ind="' + esc(d.key || '') + '">' +
        '<div class="sp-dname">' + esc(d.label) + '<span class="sp-dweight">×' + d.weight + '%</span></div>' +
        '<div class="sp-dval">' + esc(d.value) + (d.note ? '<em>' + esc(d.note) + '</em>' : '') + '</div>' +
        '<div class="sp-dscore"><b class="' + scCls + '">' + (sc > 0 ? '+' : '') + sc + '</b><span>贡献 ' + (d.contribution > 0 ? '+' : '') + d.contribution + '</span></div>' +
        '</div>';
    }).join('');
    var modeRows = (all.strategies || []).map(function (r) {
      if (!r) return '';
      var c = signalStateClass(r.state);
      return '<button class="sp-mode ' + c + (r.id === 'weighted' ? ' cur' : '') + '" data-action="goto-strategy" data-secid="' + esc(S.selected || '') + '">' +
        '<span class="sp-mode-name">' + esc(r.name) + '</span>' +
        '<span class="sp-mode-tag ' + c + '">' + esc(r.state) + (r.strength && r.strength !== '—' ? '·' + esc(r.strength) : '') + '</span>' +
        '<span class="sp-mode-score">' + (r.score > 0 ? '+' : '') + r.score + '</span></button>';
    }).join('');
    return '<div class="signal-panel">' +
      '<div class="sp-head"><div><div class="sp-title">综合信号 · ' + esc(w.name) + '</div>' +
      '<div class="sp-sub">' + (stockName ? esc(stockName) + ' ' + esc(code) + ' · ' : '') + esc(all.date || '') + ' · <span class="sp-time">' + esc(timeLabel) + '</span> · 收盘 ' + Number(all.price || 0).toFixed(2) + ' · 更新 ' + fmtTime(Date.now()) + '</div></div>' +
      '<span class="sp-state ' + cls + '">' + esc(w.state) + '</span></div>' +
      '<div class="sp-metrics"><span>信号强度 <b class="' + signalStrengthClass(w.strength) + '">' + esc(w.strength === '—' ? '观望' : w.strength) + '</b></span>' +
      '<span>加权评分 <b class="' + (score > 0 ? 'up' : (score < 0 ? 'down' : 'flat')) + '">' + (score > 0 ? '+' : '') + score + '</b></span>' +
      '<span>背离提示 <b class="' + (w.divergence ? 'warn' : '') + '">' + esc(w.divergence || '无') + '</b></span></div>' +
      '<div class="sp-gauge"><div class="sp-gauge-track"><i class="sp-gauge-fill ' + cls + '" style="left:' + leftPct + '%;width:' + widthPct + '%"></i></div>' +
      '<div class="sp-gauge-labels"><span>看跌 -100</span><span>0</span><span>看涨 +100</span></div></div>' +
      '<div class="sp-block"><div class="sp-block-title">触发依据</div><div class="sp-chips">' + (evHtml || '<span class="sp-chip">暂无明确触发依据</span>') + '</div></div>' +
      '<div class="sp-block"><div class="sp-block-title">各指标得分明细（可追溯到指标贡献）</div><div class="sp-detail">' + detailRows + '</div></div>' +
      '<div class="sp-block"><div class="sp-block-title">八大组合信号一览</div><div class="sp-modes">' + modeRows + '</div></div>' +
      '<div class="sp-actions">' +
      (opts.showStrategyLink === false ? '' : '<button class="mini-btn primary" data-action="goto-strategy" data-secid="' + esc(S.selected || '') + '">策略广场 / 回测 →</button>') +
      (opts.extraActions || '') + '</div>' +
      '<p class="hint">指标信号仅为技术面统计参考，不构成投资建议，不承诺收益，市场有风险；盘后为收盘数据，盘中标记为「盘中参考」。信号强度：强 = 核心条件全部满足且辅助确认；中 = 核心条件满足；弱 = 部分条件满足。</p>' +
      '</div>';
  }

  function strategyCardsHtml(all, cfg) {
    if (!all || !all.strategies) return '';
    cfg = cfg || { enabled: {} };
    return '<div class="chart-card"><div class="chart-title">八大指标组合策略研判</div>' +
      '<div class="chart-note">每个组合独立输出看涨 / 看跌 / 观望三态信号、信号强度与触发依据；可在「策略广场」中启停、配置权重或回测。</div>' +
      all.strategies.map(function (r) {
        if (!r) return '';
        var c = signalStateClass(r.state);
        var enabled = !cfg.enabled || cfg.enabled[r.id] !== false;
        var ev = (r.evidence || []).slice(0, 4).map(function (t) { return '<span class="sp-chip">' + esc(t) + '</span>'; }).join('');
        var det = (r.details || []).map(function (d) {
          return '<div class="st-detail-row"><span>' + esc(d.label) + '</span><span>' + esc(d.value) + '</span><b class="' + (d.score > 0 ? 'up' : (d.score < 0 ? 'down' : 'flat')) + '">' + (d.score > 0 ? '+' : '') + d.score + '</b></div>';
        }).join('');
        var cond = r.cond || {};
        return '<div class="strategy-card' + (r.id === 'weighted' ? ' weighted' : '') + (enabled ? '' : ' disabled') + '" data-sid="' + esc(r.id) + '">' +
          '<div class="stc-head"><div class="stc-title"><span class="stc-name">' + esc(r.name) + '</span>' +
          '<span class="stc-cycle">' + esc(r.cycle || '') + '</span></div>' +
          '<div class="stc-state"><span class="sp-state sm ' + c + '">' + esc(r.state) + '</span>' +
          (r.strength && r.strength !== '—' ? '<span class="st-badge ' + signalStrengthClass(r.strength) + '">' + esc(r.strength) + '</span>' : '') +
          '<span class="stc-score ' + (r.score > 0 ? 'up' : (r.score < 0 ? 'down' : 'flat')) + '">' + (r.score > 0 ? '+' : '') + r.score + '</span></div></div>' +
          '<div class="stc-compose">' + esc(r.compose || '') + '</div>' +
          (r.divergence ? '<div class="stc-div">背离提示：' + esc(r.divergence) + '</div>' : '') +
          '<div class="sp-chips">' + ev + '</div>' +
          (det ? '<details class="stc-rules"><summary>指标明细 / 判定规则 / 适用场景</summary>' +
            '<div class="stc-details">' + det + '</div>' +
            (cond.long ? '<div class="rule-line"><b>看涨：</b>' + esc(cond.long) + '</div>' +
              '<div class="rule-line"><b>看跌：</b>' + esc(cond.short || '') + '</div>' +
              '<div class="rule-line"><b>观望 / 失效：</b>' + esc(cond.watch || '') + '</div>' +
              '<div class="rule-line"><b>背离提示：</b>' + esc(cond.div || '') + '</div>' : '') +
            (r.scene ? '<div class="rule-line"><b>适用场景：</b>' + esc(r.scene) + '</div>' : '') +
            '</details>' : '') +
          '</div>';
      }).join('') + '</div>';
  }

  /* ---------- 策略广场 ---------- */
  function customConfigs() {
    var cfg = Store.getStrategyCfg();
    return (cfg.custom || []).map(function (c) {
      var inds = c.inds || Object.keys(c.weights || {});
      return {
        id: c.id, name: c.name || '自建组合', short: '自建组合', type: 'custom',
        weights: c.weights || {}, longThreshold: c.longThreshold != null ? c.longThreshold : 20,
        shortThreshold: c.shortThreshold != null ? c.shortThreshold : -20,
        compose: '自建组合：' + inds.map(function (k) { return (window.Stats && Stats.IND_LABELS[k]) || k; }).join(' + '),
        scene: '用户自建指标组合', cycle: '自定义',
        cond: {
          long: '加权总分 ≥ ' + (c.longThreshold != null ? c.longThreshold : 20),
          short: '加权总分 ≤ ' + (c.shortThreshold != null ? c.shortThreshold : -20),
          watch: '总分位于阈值之间输出观望',
          div: '附带所选指标得分明细与背离提示'
        }
      };
    });
  }
  function customListHtml(rows, secid) {
    var list = customConfigs();
    if (!list.length) return '<p class="hint">尚未创建自建组合。</p>';
    var opts = evalOptionsFor(secid || S.selected);
    return list.map(function (c) {
      var r = (rows && window.Stats && Stats.evalStrategy) ? Stats.evalStrategy(rows, c, opts) : null;
      var stateTxt = r ? r.state + (r.strength && r.strength !== '—' ? '·' + r.strength : '') : '数据不足';
      var cls = r ? signalStateClass(r.state) : 'flat';
      return '<div class="custom-item"><div><b>' + esc(c.name) + '</b>' +
        '<div class="custom-desc">' + esc(c.compose) + ' · 阈值 ' + c.longThreshold + ' / ' + c.shortThreshold + '</div></div>' +
        '<div class="custom-right"><span class="sp-state sm ' + cls + '">' + esc(stateTxt) + '</span>' +
        '<button class="mini-btn" data-action="del-custom" data-id="' + esc(c.id) + '">删除</button></div></div>';
    }).join('');
  }
  function buildStrategyPageHtml(all, stock, rows, secid) {
    var cfg = Store.getStrategyCfg();
    var weights = cfg.weights || Stats.DEFAULT_WEIGHTS;
    var weightRows = Stats.IND_ORDER.map(function (key) {
      return '<div class="weight-cell"><label>' + esc(Stats.IND_LABELS[key] || key) + '</label>' +
        '<input id="w-' + key + '" type="number" min="0" max="100" step="1" value="' + esc(weights[key] != null ? weights[key] : 0) + '"></div>';
    }).join('');
    function opt(id, label) { return '<option value="' + esc(id) + '"' + (S.backtestId === id ? ' selected' : '') + '>' + esc(label) + '</option>'; }
    var btOptions = opt('weighted', '综合加权评分（默认综合策略）') +
      Stats.STRATEGIES.filter(function (s) { return s.id !== 'weighted'; }).map(function (s) { return opt(s.id, s.name); }).join('') +
      (cfg.custom || []).map(function (c) { return opt(c.id, (c.name || '自建组合') + '（自建）'); }).join('');
    var cardList = all.strategies.map(function (r) {
      if (!r) return '';
      var c = signalStateClass(r.state);
      var enabled = cfg.enabled[r.id] !== false;
      var ev = (r.evidence || []).slice(0, 4).map(function (t) { return '<span class="sp-chip">' + esc(t) + '</span>'; }).join('');
      var det = (r.details || []).map(function (d) {
        return '<div class="st-detail-row"><span>' + esc(d.label) + '</span><span>' + esc(d.value) + '</span><b class="' + (d.score > 0 ? 'up' : (d.score < 0 ? 'down' : 'flat')) + '">' + (d.score > 0 ? '+' : '') + d.score + '</b></div>';
      }).join('');
      var cond = r.cond || {};
      return '<div class="strategy-card' + (r.id === 'weighted' ? ' weighted' : '') + (enabled ? '' : ' disabled') + '">' +
        '<div class="stc-head"><div class="stc-title"><span class="stc-name">' + esc(r.name) + '</span><span class="stc-cycle">' + esc(r.cycle || '') + '</span></div>' +
        '<div class="stc-state"><span class="sp-state sm ' + c + '">' + esc(r.state) + '</span>' +
        (r.strength && r.strength !== '—' ? '<span class="st-badge ' + signalStrengthClass(r.strength) + '">' + esc(r.strength) + '</span>' : '') +
        '<span class="stc-score ' + (r.score > 0 ? 'up' : (r.score < 0 ? 'down' : 'flat')) + '">' + (r.score > 0 ? '+' : '') + r.score + '</span></div></div>' +
        '<div class="stc-compose">' + esc(r.compose || '') + '</div>' +
        (r.divergence ? '<div class="stc-div">背离提示：' + esc(r.divergence) + '</div>' : '') +
        '<div class="sp-chips">' + ev + '</div>' +
        '<div class="stc-actions"><button class="switch' + (enabled ? ' on' : '') + '" data-action="toggle-strategy" data-id="' + esc(r.id) + '" aria-label="启停策略"></button>' +
        '<span class="stc-enable-txt">' + (enabled ? '已启用（参与批量扫描组合同向统计）' : '已停用') + '</span></div>' +
        '<details class="stc-rules"><summary>指标明细 / 判定规则 / 适用场景</summary>' +
        '<div class="stc-details">' + det + '</div>' +
        (cond.long ? '<div class="rule-line"><b>看涨：</b>' + esc(cond.long) + '</div>' +
          '<div class="rule-line"><b>看跌：</b>' + esc(cond.short || '') + '</div>' +
          '<div class="rule-line"><b>观望 / 失效：</b>' + esc(cond.watch || '') + '</div>' +
          '<div class="rule-line"><b>背离提示：</b>' + esc(cond.div || '') + '</div>' : '') +
        (r.scene ? '<div class="rule-line"><b>适用场景：</b>' + esc(r.scene) + '</div>' : '') +
        '</details></div>';
    }).join('');
    return signalPanelHtml(all, stock, { extraActions: '<button class="mini-btn primary" data-action="run-scan">' + (S.scanBusy ? '扫描中…' : '扫描全部自选股') + '</button>' }) +
      '<div class="chart-card"><div class="chart-title">八大组合策略模板</div>' +
      '<div class="chart-note">默认 8 类组合模板可独立启停；停用的组合不参与批量扫描的「组合同向」统计。展开卡片下方可查看判定规则与适用场景。</div>' +
      cardList + '</div>' +
      '<div class="chart-card"><div class="chart-title">综合加权评分 · 权重与阈值配置</div>' +
      '<div class="chart-note">对 8 类指标按权重加权打分（权重合计不必等于 100，系统自动归一化）；总分决定看涨 / 看跌 / 观望与信号强度。</div>' +
      '<div class="weight-grid">' + weightRows + '</div>' +
      '<div class="form-row"><div class="field"><label>看涨阈值（总分 ≥）</label><input id="wt-long" type="number" step="1" value="' + esc(cfg.longThreshold) + '"></div>' +
      '<div class="field"><label>看跌阈值（总分 ≤）</label><input id="wt-short" type="number" step="1" value="' + esc(cfg.shortThreshold) + '"></div></div>' +
      '<div class="skin-row"><button class="primary-btn small" data-action="save-weights">保存权重与阈值</button>' +
      '<button class="ghost-btn" data-action="reset-weights">恢复默认权重</button></div></div>' +
      '<div class="chart-card"><div class="chart-title">自建组合</div>' +
      '<div class="chart-note">从指标库勾选参与评分的指标并设置权重与多空阈值，保存后会出现在回测选择与批量扫描的组合同向统计中。</div>' +
      '<div class="field"><label>组合名称</label><input id="ct-name" type="text" maxlength="20" placeholder="例如：我的短线组合"></div>' +
      '<div class="weight-grid">' + Stats.IND_ORDER.map(function (key) {
        return '<div class="weight-cell custom"><label><input type="checkbox" id="cc-' + key + '"' + (key === 'ma' || key === 'macd' ? ' checked' : '') + '> ' + esc(Stats.IND_LABELS[key] || key) + '</label>' +
          '<input id="cw-' + key + '" type="number" min="0" max="100" step="1" value="' + esc(Stats.DEFAULT_WEIGHTS[key] || 10) + '"></div>';
      }).join('') + '</div>' +
      '<div class="form-row"><div class="field"><label>看涨阈值（≥）</label><input id="ct-long" type="number" step="1" value="20"></div>' +
      '<div class="field"><label>看跌阈值（≤）</label><input id="ct-short" type="number" step="1" value="-20"></div></div>' +
      '<button class="primary-btn small" data-action="save-custom">保存自建组合</button>' +
      '<div id="customList">' + customListHtml(rows, secid) + '</div></div>' +
      '<div class="chart-card"><div class="chart-title">自选股批量信号扫描</div>' +
      '<div class="chart-note">用「综合加权评分」对全部自选股批量打分排序，并统计已启用组合中同向看涨 / 看跌的数量（信号强度与背离一并展示）。</div>' +
      '<div class="skin-row"><button class="primary-btn small" data-action="run-scan">' + (S.scanBusy ? '扫描中…' : '扫描全部自选股') + '</button>' +
      (S.scanTs ? '<span class="scan-time">上次扫描 ' + fmtTime(S.scanTs) + '</span>' : '') + '</div>' +
      '<div id="scanResults"></div></div>' +
      '<div class="chart-card"><div class="chart-title">历史信号回测（区间 / 手续费滑点 / 净值曲线）</div>' +
      '<div class="chart-note">选择策略与回测区间，扣除手续费与滑点后模拟「看涨持有 / 其余空仓」的净值表现，输出累计收益、最大回撤、年化波动率与命中率，并可保存多个方案横向对比。回测为历史统计，不代表未来表现。</div>' +
      '<div class="form-row"><div class="field"><label>回测策略</label><select id="bt-strategy">' + btOptions + '</select></div>' +
      '<div class="field"><label>当前股票</label><input type="text" value="' + esc((stock.name || '') + ' ' + (stock.code || '')) + '" disabled></div></div>' +
      '<div class="form-row"><div class="field"><label>开始日期（可留空）</label><input id="bt-start" type="date" value="' + esc(S.btStart || '') + '"' + (rows && rows.length ? ' min="' + esc(rows[0].date) + '" max="' + esc(rows[rows.length - 1].date) + '"' : '') + '></div>' +
      '<div class="field"><label>结束日期（可留空）</label><input id="bt-end" type="date" value="' + esc(S.btEnd || '') + '"' + (rows && rows.length ? ' min="' + esc(rows[0].date) + '" max="' + esc(rows[rows.length - 1].date) + '"' : '') + '></div></div>' +
      '<div class="form-row"><div class="field"><label>手续费率（%/单边）</label><input id="bt-fee" type="number" step="0.01" min="0" inputmode="decimal" value="' + esc(S.btFee) + '"></div>' +
      '<div class="field"><label>滑点（%/单边）</label><input id="bt-slip" type="number" step="0.01" min="0" inputmode="decimal" value="' + esc(S.btSlip) + '"></div></div>' +
      (rows && rows.length ? '<p class="hint" style="margin-top:-2px">可用历史数据：' + esc(rows[0].date) + ' ~ ' + esc(rows[rows.length - 1].date) + '（' + rows.length + ' 个交易日）</p>' : '') +
      '<div class="skin-row"><button class="primary-btn small" data-action="run-backtest">运行历史回测</button>' +
      '<button class="ghost-btn" data-action="save-bt-scheme">保存当前结果为对比方案</button></div>' +
      '<div id="backtestResult"></div></div>' +
      '<div class="chart-card"><div class="chart-title">策略方案对比</div>' +
      '<div class="chart-note">最多保存 10 个回测方案（含策略、区间、成本与核心指标），用于横向比较同一只股票下不同策略 / 区间 / 成本的历史统计表现。</div>' +
      '<div id="btCompare"></div></div>';
  }

  function renderCustomListFor(rows, secid) {
    var el = $('#customList');
    if (el) el.innerHTML = customListHtml(rows, secid);
  }

  function renderScanResults() {
    var box = $('#scanResults');
    if (!box) return;
    if (S.scanBusy && !S.scanResults) return;
    if (!S.scanResults) {
      box.innerHTML = '<p class="hint">点击「扫描全部自选股」开始批量评估；扫描完成后首页自选卡也会显示综合信号标签。</p>';
      return;
    }
    var watch = Store.getWatch();
    var list = watch.map(function (s) { return S.scanResults[s.secid]; }).filter(Boolean);
    var filters = [['all', '全部'], ['long', '看涨'], ['short', '看跌'], ['watch', '观望'], ['strong', '强信号']];
    list = list.filter(function (r) {
      if (S.scanFilter === 'long') return r.state === '看涨';
      if (S.scanFilter === 'short') return r.state === '看跌';
      if (S.scanFilter === 'watch') return r.state === '观望';
      if (S.scanFilter === 'strong') return r.strength === '强';
      return true;
    }).sort(function (a, b) { return Math.abs(b.score) - Math.abs(a.score); });
    var head = '<div class="scan-filters">' + filters.map(function (f) {
      return '<button class="chip-btn' + (S.scanFilter === f[0] ? ' active' : '') + '" data-action="scan-filter" data-filter="' + f[0] + '">' + f[1] + '</button>';
    }).join('') + '</div>';
    if (!list.length) { box.innerHTML = head + '<div class="empty">该筛选下暂无股票。</div>'; return; }
    box.innerHTML = head + '<div class="scan-list">' + list.map(function (r) {
      var c = signalStateClass(r.state);
      var pcls = dirClass(r.pct);
      return '<div class="scan-row" data-action="detail" data-secid="' + esc(r.secid) + '" data-tab="kline" data-name="' + esc(r.name) + '">' +
        '<div class="scan-main"><div class="scan-name">' + esc(r.name) + ' <span class="stock-code">' + esc(r.code) + '</span></div>' +
        '<div class="scan-sub">现价 ' + Number(r.price || 0).toFixed(2) + ' <span class="' + pcls + '">' + signNum(r.pct || 0) + '%</span> · 组合同向 多' + r.upN + ' / 空' + r.downN + '（' + r.enabledN + ' 项启用）' + (r.divergence ? ' · ' + esc(r.divergence) : '') + '</div></div>' +
        '<div class="scan-right"><span class="sp-state sm ' + c + '">' + esc(r.state) + '</span>' +
        '<span class="st-badge ' + signalStrengthClass(r.strength) + '">' + esc(r.strength === '—' ? '观望' : r.strength) + '</span>' +
        '<b class="scan-score ' + (r.score > 0 ? 'up' : (r.score < 0 ? 'down' : 'flat')) + '">' + (r.score > 0 ? '+' : '') + r.score + '</b></div></div>';
    }).join('') + '</div>' +
      '<p class="hint">扫描结果基于日线收盘数据与历史计算，仅作技术面统计参考，不构成投资建议；盘中扫描结果为「盘中参考」。</p>';
  }

  /* ---------- 首页看涨/看跌：综合指标为主、AI 双模型为辅 ----------
     trad: 综合加权评分结果 { state: 看涨|看跌|观望, score }
     ai:   AI 双模型 nextDay { direction: 涨|跌|震荡, clear, resonance, confidence }，或 null（不可用）
     规则（综合指标为主）：
       1. 综合指标有方向 → 以它为准；AI 同向 → 标注「AI印证」；AI 反向 → 标注「AI背离」但仍以综合指标为准
       2. 综合指标观望、AI 有明确方向 → 沿用 AI 方向，标注「仅AI」（单一来源，可信度较低）
       3. 两者都无方向 → 观望
       4. AI 不可用 → 完全沿用综合指标（行为与改造前一致）
     返回 { state, source, aiDir } */
  function fuseWatchSignal(trad, ai) {
    var ts = trad ? normState(trad.state) : '观望';
    var out = { state: ts, source: ts === '观望' ? 'none' : 'trad', aiDir: '' };
    if (!ai || !ai.direction) return out;
    var ad = ai.direction;
    out.aiDir = ad;
    var aiHasDir = (ad === '涨' || ad === '跌') && ai.clear !== false;
    if (ts === '看涨' || ts === '看跌') {
      if (!aiHasDir) return out;
      var same = (ts === '看涨' && ad === '涨') || (ts === '看跌' && ad === '跌');
      out.source = same ? 'both' : 'conflict';
      return out;
    }
    /* 综合指标观望：AI 有明确方向时作为唯一依据 */
    if (aiHasDir) { out.state = (ad === '涨') ? '看涨' : '看跌'; out.source = 'ai'; }
    return out;
  }
  function fuseSourceLabel(src) {
    return src === 'both' ? 'AI印证' : (src === 'conflict' ? 'AI背离' : (src === 'ai' ? '仅AI' : ''));
  }

  /** 评估单只自选股的综合扫描结果（供批量扫描与新增自动扫描复用） */
  function evaluateWatchForScan(s, cfg) {
    return Promise.all([
      ensureKline(s.secid).catch(function () { return null; }),
      ensureM60(s.secid).catch(function () { return null; })
    ]).then(function (arr) {
      var rows = arr[0];
      if (!rows || !rows.length || !window.Stats || !Stats.evaluateAll) return null;
      var all = Stats.evaluateAll(rows, evalOptionsFor(s.secid));
      if (!all) return null;
      var w = all.byId.weighted || { state: '观望', strength: '—', score: 0, divergence: '' };
      var upN = 0, downN = 0, enabledN = 0;
      (all.strategies || []).forEach(function (r) {
        if (!r) return;
        var on = r.id === 'weighted' ? true : (cfg.enabled[r.id] !== false);
        if (!on) return;
        enabledN++;
        if (r.state === '看涨') upN++;
        else if (r.state === '看跌') downN++;
      });
      var base = {
        secid: s.secid, code: s.code, name: s.name, price: all.price, pct: all.pct,
        state: w.state, strength: w.strength, score: w.score, divergence: w.divergence || '',
        upN: upN, downN: downN, enabledN: enabledN,
        modeSummary: (all.strategies || []).map(function (r) { return { id: r.id, name: r.name, state: r.state, strength: r.strength, score: r.score, divergence: r.divergence || '' }; }),
        date: all.date,
        tradState: w.state, aiDir: '', aiRes: '', aiConf: '', fuseSrc: 'trad'
      };
      /* AI 双模型（辅助）：复用已取到的日K，失败或不可用时静默降级为仅综合指标 */
      var aiOk = window.AIEngine && window.FeatureEngine && window.ModelInfer && typeof AIEngine.run === 'function';
      if (!aiOk) return base;
      return AIEngine.run(s.secid, { rows: rows, horizons: [1] }).then(function (res) {
        var nd = res && res.nextDay;
        base.aiRes = nd && nd.resonance ? nd.resonance : '';
        base.aiConf = nd && nd.confidence ? nd.confidence : '';
        var f = fuseWatchSignal({ state: base.tradState, score: base.score }, nd || null);
        base.state = f.state;
        base.fuseSrc = f.source;
        base.aiDir = f.aiDir;
        return base;
      }).catch(function () { return base; });
    }).catch(function () { return null; });
  }
  /** 新增自选股后自动扫描该股：静默并入结果，并刷新首页信号标签/订阅与提醒检查 */
  function scanNewStock(secid, tries) {
    if (!window.Stats || !Stats.evaluateAll || !secid) return;
    var s = null;
    Store.getWatch().forEach(function (w) { if (w.secid === secid) s = w; });
    if (!s) return;
    /* 尚未做过全量扫描：直接全量静默扫描（已覆盖新加入的这只） */
    if (!S.scanResults && !S.scanBusy) { runBatchScan(true); return; }
    /* 批量扫描进行中：排队等待其完成后再扫新加入的这只（有次数上限） */
    if (S.scanBusy) {
      if ((tries || 0) < 10) setTimeout(function () { scanNewStock(secid, (tries || 0) + 1); }, 1200);
      return;
    }
    evaluateWatchForScan(s, Store.getStrategyCfg()).then(function (res) {
      if (!res) return;
      if (!S.scanResults) S.scanResults = {};
      S.scanResults[s.secid] = res;
      S.scanTs = Date.now();
      S.scanEvents = null;
      renderScanResults();
      renderWatch();
      checkSignalSubs(S.scanResults);
      checkAlertSignals();
      checkLowZoneAlerts();
      checkTechAlerts();
      if (S.page === 'alerts') renderSignalSubs();
    });
  }

  function runBatchScan(silent) {
    if (!window.Stats || !Stats.evaluateAll) { toast('统计引擎未加载', '', true); return; }
    var watch = Store.sortWatch(Store.getWatch());
    if (!watch.length) { toast('自选列表为空', '请先添加自选股', true); return; }
    if (S.scanBusy) { toast('扫描进行中', '请稍候…'); return; }
    S.scanBusy = true;
    var priorResults = S.scanResults || {};
    S.scanResults = null;
    var box = $('#scanResults');
    if (box && !silent) box.innerHTML = '<div class="loading">正在扫描 ' + watch.length + ' 只自选股…</div>';
    var cfg = Store.getStrategyCfg();
    var results = {}, idx = 0;
    function next() {
      if (idx >= watch.length) {
        /* 保留扫描期间新增单股的结果（批量启动之后新加入的） */
        var curSecids = {};
        watch.forEach(function (s) { curSecids[s.secid] = true; });
        Object.keys(priorResults).forEach(function (k) {
          if (!results[k] && curSecids[k]) results[k] = priorResults[k];
        });
        S.scanBusy = false; S.scanTs = Date.now(); S.scanResults = results;
        S.scanEvents = null;
        renderScanResults();
        checkSignalSubs(results);
        checkAlertSignals();
        checkLowZoneAlerts();
        checkTechAlerts();
        renderWatch();
        if (S.page === 'alerts') renderSignalSubs();
        var upN = 0, downN = 0;
        Object.keys(results).forEach(function (k) { if (results[k].state === '看涨') upN++; else if (results[k].state === '看跌') downN++; });
        if (!silent) toast('扫描完成', '共 ' + Object.keys(results).length + ' 只：看涨 ' + upN + ' · 看跌 ' + downN);
        return;
      }
      var s = watch[idx++];
      if (box && !silent) box.innerHTML = '<div class="loading">正在扫描（' + idx + '/' + watch.length + '）' + esc(s.name) + '…</div>';
      evaluateWatchForScan(s, cfg).then(function (res) {
        if (res) results[s.secid] = res;
        next();
      });
    }
    next();
  }

  function renderBtCompare() {
    var box = $('#btCompare');
    if (!box) return;
    var list = Store.getBtSchemes();
    if (!list.length) {
      box.innerHTML = '<p class="hint">还没有保存对比方案：运行回测后点击「保存当前结果为对比方案」即可添加，最多保留 10 个。</p>';
      return;
    }
    var rows = list.map(function (s) {
      var trCls = s.totalReturn > 0 ? 'up' : (s.totalReturn < 0 ? 'down' : 'flat');
      return '<div class="bt-cmp-row">' +
        '<div class="bt-cmp-head"><div class="bt-cmp-main"><div class="bt-cmp-name">' + esc(s.strategy || '') + '</div>' +
        '<div class="bt-cmp-sub">' + esc(s.stockName || '') + ' ' + esc(s.stockCode || '') + ' · ' + esc(s.startDate || '') + ' ~ ' + esc(s.endDate || '') +
        ' · 手续费 ' + Number(s.fee || 0).toFixed(2) + '% / 滑点 ' + Number(s.slip || 0).toFixed(2) + '%</div></div>' +
        '<button class="mini-btn" data-action="remove-bt-scheme" data-id="' + esc(s.id) + '">删除</button></div>' +
        '<div class="bt-cmp-metrics">' +
        '<span>信号 <b>' + Number(s.signalCount || 0) + '</b></span>' +
        '<span>次日 <b>' + Number(s.winRate1 || 0).toFixed(1) + '%</b></span>' +
        '<span>5日 <b>' + Number(s.winRate5 || 0).toFixed(1) + '%</b></span>' +
        '<span>累计 <b class="' + trCls + '">' + signNum(s.totalReturn || 0) + '%</b></span>' +
        '<span>回撤 <b>' + Number(s.maxDrawdown || 0).toFixed(2) + '%</b></span>' +
        '<span>波动 <b>' + Number(s.volatility || 0).toFixed(2) + '%</b></span>' +
        '</div></div>';
    }).join('');
    box.innerHTML = '<div class="bt-cmp-list">' + rows + '</div>' +
      '<div class="skin-row" style="margin-top:8px"><button class="ghost-btn" data-action="clear-bt-schemes">清空对比方案</button></div>';
  }
  function renderBacktest() {
    var box = $('#backtestResult');
    if (!box) return;
    renderBtCompare();
    var bt = S.backtestResult;
    if (!bt) { box.innerHTML = '<p class="hint">选择策略与区间后点击「运行历史回测」查看历史信号命中、净值曲线、最大回撤与波动情况。</p>'; return; }
    var sigRows = bt.signals.slice(-12).reverse().map(function (s) {
      var cls = signalStateClass(s.state);
      var r1 = s.ret1 == null ? '--' : (s.ret1 > 0 ? '+' : '') + s.ret1.toFixed(2) + '%';
      var r5 = s.ret5 == null ? '--' : (s.ret5 > 0 ? '+' : '') + s.ret5.toFixed(2) + '%';
      var hit1 = s.ret1 == null ? '' : ((s.state === '看涨' ? s.ret1 > 0 : s.ret1 < 0) ? ' hit' : ' miss');
      return '<div class="bt-sig-row"><span>' + esc(s.date) + '</span><span class="sp-state sm ' + cls + '">' + esc(s.state) + '</span>' +
        '<span class="st-badge ' + signalStrengthClass(s.strength) + '">' + esc(s.strength === '—' ? '—' : s.strength) + '</span>' +
        '<span class="bt-sig-ret">次日 <b class="' + (s.ret1 > 0 ? 'up' : (s.ret1 < 0 ? 'down' : 'flat')) + hit1 + '">' + r1 + '</b> · 5日 <b class="' + (s.ret5 > 0 ? 'up' : (s.ret5 < 0 ? 'down' : 'flat')) + '">' + r5 + '</b></span></div>';
    }).join('');
    var trCls = bt.totalReturn > 0 ? 'up' : (bt.totalReturn < 0 ? 'down' : 'flat');
    box.innerHTML = '<div class="bt-head">' + esc(bt.strategy) + ' · 区间 ' + esc(bt.startDate) + ' ~ ' + esc(bt.endDate) + '（' + bt.totalDays + ' 个交易日）· 手续费 ' + Number(bt.fee).toFixed(2) + '%/边 + 滑点 ' + Number(bt.slip).toFixed(2) + '%/边</div>' +
      '<div class="bt-grid">' +
      '<div class="bt-cell"><span>信号次数</span><b>' + bt.signalCount + '</b><em>看涨 ' + bt.longN + ' / 看跌 ' + bt.shortN + '</em></div>' +
      '<div class="bt-cell"><span>次日命中率</span><b>' + bt.winRate1.toFixed(1) + '%</b><em>n=' + bt.valid1 + '</em></div>' +
      '<div class="bt-cell"><span>5日命中率</span><b>' + bt.winRate5.toFixed(1) + '%</b><em>n=' + bt.valid5 + '</em></div>' +
      '<div class="bt-cell"><span>平均方向收益</span><b>' + (bt.avg1 > 0 ? '+' : '') + bt.avg1 + '%</b><em>5日 ' + (bt.avg5 > 0 ? '+' : '') + bt.avg5 + '%</em></div>' +
      '<div class="bt-cell"><span>累计净值收益（策略）</span><b class="' + trCls + '">' + signNum(bt.totalReturn) + '%</b><em>同期买入持有 ' + signNum(bt.benchReturn) + '%</em></div>' +
      '<div class="bt-cell"><span>最大回撤</span><b>' + Number(bt.maxDrawdown || 0).toFixed(2) + '%</b><em>区间净值峰值回落</em></div>' +
      '<div class="bt-cell"><span>年化波动率</span><b>' + Number(bt.volatility || 0).toFixed(2) + '%</b><em>策略日收益标准差×√252</em></div>' +
      '<div class="bt-cell"><span>调仓次数</span><b>' + (bt.buys + bt.sells) + '</b><em>买入 ' + bt.buys + ' / 卖出 ' + bt.sells + '</em></div>' +
      '</div>' +
      '<div class="bt-chart-box"><canvas id="btChart"></canvas></div>' +
      '<p class="hint">净值曲线：按信号「看涨持有、看跌/观望空仓」逐日模拟，每次调仓按设定单边成本扣减；灰线为同期买入持有基准（不计成本）。期末未强制平仓。</p>' +
      (sigRows ? '<div class="bt-detail-list"><div class="sub-title small">最近 ' + Math.min(12, bt.signals.length) + ' 次历史信号（倒序）</div>' + sigRows + '</div>' : '<p class="hint">区间内未出现方向信号。</p>') +
      '<p class="hint">命中率 = 信号方向与后续涨跌方向一致的比例（看涨后上涨 / 看跌后下跌），为历史收盘价统计；历史统计不代表未来表现，不构成投资建议。</p>';
    if (window.Chart && bt.equity && bt.equity.length > 1) {
      makeChart('btChart', 'line', {
        labels: bt.equity.map(function (p) { return p.date; }),
        datasets: [
          { label: '策略净值', data: bt.equity.map(function (p) { return p.nav; }), borderColor: '#e03131', backgroundColor: 'rgba(224,49,49,.08)', borderWidth: 1.8, pointRadius: 0, fill: true, tension: .15 },
          { label: '买入持有', data: bt.equity.map(function (p) { return p.bench; }), borderColor: '#94a3b8', borderWidth: 1.2, borderDash: [4, 3], pointRadius: 0, fill: false, tension: .15 }
        ]
      }, {
        interaction: { mode: 'index', intersect: false },
        plugins: { legend: { display: true, position: 'bottom', labels: { color: '#64748b', boxWidth: 12, font: { size: 10 } } } },
        scales: {
          x: { ticks: { color: '#64748b', font: { size: 9 }, maxTicksLimit: 5, maxRotation: 0 }, grid: { display: false } },
          y: { ticks: { color: '#64748b', font: { size: 9 } }, grid: { color: '#eef1f6' } }
        }
      });
    }
  }

  function runBacktest() {
    var sel = $('#bt-strategy');
    var configId = sel ? sel.value : 'weighted';
    S.backtestId = configId;
    var secid = S.selected;
    if (!secid) { toast('请先添加自选股', '', true); return; }
    var rows = S.strategyRows || (S.klineCache[secid] && S.klineCache[secid].data);
    if (!rows) { toast('历史数据未加载', '请稍候再试', true); return; }
    var start = ($('#bt-start') || {}).value || '';
    var end = ($('#bt-end') || {}).value || '';
    if (start && end && start > end) { toast('回测区间有误', '开始日期不能晚于结束日期', true); return; }
    var fee = parseFloat(($('#bt-fee') || {}).value);
    var slip = parseFloat(($('#bt-slip') || {}).value);
    if (!isFinite(fee) || fee < 0) fee = 0.03;
    if (!isFinite(slip) || slip < 0) slip = 0.02;
    S.btStart = start; S.btEnd = end; S.btFee = fee; S.btSlip = slip;
    var config;
    if (configId === 'weighted') config = weightedConfigFromStore();
    else if (configId.indexOf('custom_') === 0) config = customConfigs().filter(function (c) { return c.id === configId; })[0];
    else config = Stats.STRATEGY_BY_ID[configId];
    if (!config) { toast('策略不存在', '', true); return; }
    var bt = Stats.backtest(rows, config, { startDate: start, endDate: end, fee: fee, slip: slip });
    if (!bt) { S.backtestResult = null; renderBacktest(); toast('回测区间数据不足', '请调整起止日期（需至少 70 个交易日历史数据）或选择更长区间', true); return; }
    var stock = Store.getWatch().filter(function (s) { return s.secid === secid; })[0] || {};
    var q = S.quotes[secid];
    var stockName = (q && q.name) || stock.name || '';
    var stockCode = (q && q.code) || stock.code || '';
    S.backtestResult = {
      strategy: bt.strategy, strategyId: configId, secid: secid, stockName: stockName, stockCode: stockCode,
      startDate: bt.startDate, endDate: bt.endDate, totalDays: bt.totalDays,
      signalCount: bt.signalCount, longN: bt.longN, shortN: bt.shortN, watchN: bt.watchN, strongN: bt.strongN,
      winRate1: bt.winRate1, winRate5: bt.winRate5, avg1: bt.avg1, avg5: bt.avg5, valid1: bt.valid1, valid5: bt.valid5,
      fee: bt.feePct, slip: bt.slipPct, totalReturn: bt.totalReturn, benchReturn: bt.benchReturn,
      maxDrawdown: bt.maxDrawdown, volatility: bt.volatility, buys: bt.buys, sells: bt.sells, closedTrades: bt.closedTrades,
      equity: bt.equity, signals: bt.signals.slice(-40)
    };
    renderBacktest();
    toast('回测完成', bt.strategy + '：信号 ' + bt.signalCount + ' 次，次日命中率 ' + bt.winRate1 + '%，累计净值 ' + signNum(bt.totalReturn) + '%');
  }
  function saveBtScheme() {
    var bt = S.backtestResult;
    if (!bt) { toast('请先运行一次回测', '回测完成后才能保存为对比方案', true); return; }
    Store.addBtScheme({
      strategy: bt.strategy, strategyId: bt.strategyId, secid: bt.secid, stockName: bt.stockName, stockCode: bt.stockCode,
      startDate: bt.startDate, endDate: bt.endDate, fee: bt.fee, slip: bt.slip,
      signalCount: bt.signalCount, winRate1: bt.winRate1, winRate5: bt.winRate5, avg1: bt.avg1, avg5: bt.avg5,
      totalReturn: bt.totalReturn, benchReturn: bt.benchReturn, maxDrawdown: bt.maxDrawdown, volatility: bt.volatility,
      buys: bt.buys, sells: bt.sells
    });
    renderBtCompare();
    toast('方案已保存', '可在「策略方案对比」中横向查看（最多 10 个）');
  }

  function renderStrategy() {
    var box = $('#strategyContent');
    if (!box) return;
    var secid = ensureSelected();
    var selBox = $('#strategySelector');
    if (selBox) selBox.innerHTML = selectorHtml();
    if (!secid) { box.innerHTML = '<div class="empty">请先添加自选股</div>'; return; }
    if (box.getAttribute('data-sid') !== secid) box.innerHTML = '<div class="loading">正在计算八大组合信号…</div>';
    Promise.all([ensureKline(secid), ensureM60(secid)]).then(function (arr) {
      if (S.page !== 'strategy' || S.selected !== secid) return;
      var rows = arr[0];
      if (!rows || !rows.length || !window.Stats || !Stats.evaluateAll) { box.innerHTML = '<div class="empty">暂无可用的历史数据</div>'; return; }
      var all = Stats.evaluateAll(rows, evalOptionsFor(secid));
      if (!all) { box.innerHTML = '<div class="empty">历史数据不足，无法计算组合信号</div>'; return; }
      S.strategyRows = rows; S.strategyAll = all;
      var q = S.quotes[secid];
      var stock = Store.getWatch().filter(function (s) { return s.secid === secid; })[0] || {};
      if (q && q.name) stock = { name: q.name, code: q.code || stock.code };
      box.setAttribute('data-sid', secid);
      box.innerHTML = buildStrategyPageHtml(all, stock, rows, secid);
      renderScanResults();
      renderBacktest();
    }).catch(function () {
      if (S.page === 'strategy') box.innerHTML = '<div class="empty">策略数据读取失败，请稍后重试。</div>';
    });
  }

  /* ---------- 信号订阅设置与推送 ---------- */
  function renderSignalSubs() {
    var box = $('#signalPanel');
    if (!box) return;
    var subs = Store.getSignalSubs();
    var logs = Store.getSignalLogs().slice(0, 8);
    var types = [['long', '看涨信号'], ['short', '看跌信号'], ['divergence', '背离信号'], ['breakout', '突破信号']];
    box.innerHTML = '<div class="panel-title">信号提醒订阅</div>' +
      '<div class="switch-row"><div><div class="switch-label">信号推送开关</div><div class="switch-desc">开启后，批量扫描出现新信号（方向反转 / 背离 / 突破）时推送到手机系统通知栏；需上方「系统通知」已开启</div></div>' +
      '<button class="switch' + (subs.enabled ? ' on' : '') + '" data-action="toggle-subs" aria-label="信号推送开关"></button></div>' +
      '<div class="sub-check-grid">' + types.map(function (t) {
        return '<label class="check-pill"><input type="checkbox" id="sub-' + t[0] + '"' + (subs.types[t[0]] ? ' checked' : '') + '><span>' + t[1] + '</span></label>';
      }).join('') + '</div>' +
      '<div class="form-row"><div class="field"><label>免打扰开始</label><input id="sub-qs" type="time" value="' + esc(subs.quietStart) + '"></div>' +
      '<div class="field"><label>免打扰结束</label><input id="sub-qe" type="time" value="' + esc(subs.quietEnd) + '"></div></div>' +
      '<label class="check-pill"><input type="checkbox" id="sub-quiet"' + (subs.quietOn ? ' checked' : '') + '><span>启用免打扰时段（非交易时段不打扰）</span></label>' +
      '<label class="check-pill"><input type="checkbox" id="sub-strong"' + (subs.onlyStrong ? ' checked' : '') + '><span>仅推送强信号</span></label>' +
      '<button class="primary-btn small" data-action="save-subs">保存订阅设置</button>' +
      '<p class="hint">同一方向不重复推送，只在信号出现变化时提醒（首次扫描记录基准）；推送内容仅含股票、信号方向、强度与触发原因，不含任何买卖建议。</p>' +
      (logs.length ? '<div class="sub-title small">最近信号提醒记录</div><div class="signal-log-list">' + logs.map(function (l) {
        return '<div class="signal-log"><div class="sl-top"><b>' + esc(l.name || '') + ' ' + esc(l.code || '') + '</b><span class="sp-state sm ' + signalStateClass(l.state) + '">' + esc(normState(l.state) || '') + '</span>' +
          '<span class="st-badge ' + signalStrengthClass(l.strength) + '">' + esc(l.strength || '—') + '</span><em>' + fmtTime(l.ts) + '</em></div>' +
          '<div class="sl-body">' + esc(normText(l.typeLabel || '')) + '：' + esc(normText(l.body || '')) + '</div></div>';
      }).join('') + '</div>' : '');
  }

  function saveSignalSubs() {
    function chk(id) { var el = document.getElementById(id); return !!(el && el.checked); }
    Store.setSignalSubs({
      types: { long: chk('sub-long'), short: chk('sub-short'), divergence: chk('sub-divergence'), breakout: chk('sub-breakout') },
      quietOn: chk('sub-quiet'), onlyStrong: chk('sub-strong'),
      quietStart: ($('#sub-qs') || {}).value || '22:00', quietEnd: ($('#sub-qe') || {}).value || '08:00'
    });
    renderSignalSubs();
    toast('订阅设置已保存', '信号变化时将按新设置推送');
  }

  /* v1.12.44：这里是「信号订阅」的免打扰，与上方设置页的勿扰时段 inQuietHours() 不是同一套配置。
     两者曾同名，后声明覆盖前声明，导致 notify() 无参调用时抛出 quietOn 未定义，行情刷新链路被误判为离线。 */
  function inSignalQuietHours(subs) {
    subs = subs || Store.getSignalSubs();
    if (!subs.quietOn) return false;
    function toMin(s) { var a = String(s || '').split(':'); return (parseInt(a[0], 10) || 0) * 60 + (parseInt(a[1], 10) || 0); }
    var now = new Date(), cur = now.getHours() * 60 + now.getMinutes();
    var st = toMin(subs.quietStart), en = toMin(subs.quietEnd);
    if (st === en) return false;
    return st < en ? (cur >= st && cur < en) : (cur >= st || cur < en);
  }
  function triggerTypeOf(r, types) {
    types = types || {};
    var boll = null;
    (r.modeSummary || []).forEach(function (m) { if (m.id === 'boll') boll = m; });
    if (r.divergence && types.divergence) return 'divergence';
    if (boll && boll.state !== '观望' && types.breakout) return 'breakout';
    if (r.state === '看涨' && types.long) return 'long';
    if (r.state === '看跌' && types.short) return 'short';
    return '';
  }
  function checkSignalSubs(results) {
    var subs = Store.getSignalSubs();
    if (!subs.enabled) return;
    if (inSignalQuietHours(subs)) return;
    var lastMap = Store.getLastSignals();
    var fired = [];
    Object.keys(results).forEach(function (secid) {
      var r = results[secid];
      var key = r.state + '|' + (r.divergence || '') + '|' + (r.strength || '');
      if (lastMap[secid] == null) { lastMap[secid] = key; return; }   // 首次扫描仅记录基准
      if (lastMap[secid] === key) return;
      if (subs.onlyStrong && r.strength !== '强') { lastMap[secid] = key; return; }
      var type = triggerTypeOf(r, subs.types);
      if (!type) { lastMap[secid] = key; return; }
      fired.push({ r: r, type: type, key: key });
    });
    fired.forEach(function (f) {
      lastMap[f.r.secid] = f.key;
      pushSignalAlert(f.r, f.type);
    });
    Store.setLastSignals(lastMap);
  }
  function pushSignalAlert(r, type) {
    var map = { long: '看涨信号', short: '看跌信号', divergence: '背离信号', breakout: '突破信号' };
    var typeLabel = map[type] || '信号提醒';
    var title = '股票盯盘 · ' + typeLabel;
    var body = (r.name || '') + ' ' + (r.code || '') + '：' + r.state + (r.strength && r.strength !== '—' ? '（强度：' + r.strength + '）' : '') + '，综合评分 ' + (r.score > 0 ? '+' : '') + r.score + (r.divergence ? '，' + r.divergence : '') + '。仅为技术面统计参考，不构成投资建议。';
    Store.addSignalLog({ secid: r.secid, code: r.code, name: r.name, type: type, typeLabel: typeLabel, state: r.state, strength: r.strength, score: r.score, divergence: r.divergence || '', price: r.price, pct: r.pct, body: body });
    var settings = Store.getSettings();
    var PA = priceAlertPlugin();
    if (settings.notify && PA && PA.fireNow) {
      PA.fireNow({ key: 'sig_' + r.secid + '_' + type + '_' + Store.dateStr(), title: title, body: body, secid: r.secid, tab: 'kline' }).catch(function () {});
    } else if ('Notification' in window && Notification.permission === 'granted') {
      try { new Notification(title, { body: body }); } catch (e) {}
    }
    toast(title, body);
  }

  /* ---------- 自选资讯（新闻 + 公告；分类 / 已读未读 / 收藏 / 搜索） ---------- */
  var NEWS_TTL = 5 * 60 * 1000;
  var NEWS_PAGE_SIZE = 10;   /* v1.12.25：资讯列表每次最多展示 10 条，下方用「加载更多」逐批展开 */
  var NEWS_CATS = ['业绩', '分红', '减持', '股东大会', '风险提示'];
  function pad2(n) { return n < 10 ? '0' + n : '' + n; }
  function newsTimeVal(t) {
    var n = Date.parse(String(t || '').trim().replace(/-/g, '/'));
    return isFinite(n) ? n : 0;
  }
  function newsDateKey(t) { return String(t || '').trim().slice(0, 10); }
  function newsDateLabel(key) {
    var d = new Date();
    var today = d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
    d.setDate(d.getDate() - 1);
    var yest = d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
    if (key === today) return '今天 · ' + key.slice(5);
    if (key === yest) return '昨天 · ' + key.slice(5);
    return key;
  }
  function fmtNewsTime(t) {
    var ts = newsTimeVal(t);
    if (!ts) return '';
    var d = new Date(ts);
    var now = new Date();
    var sameDay = d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate();
    return sameDay ? (pad2(d.getHours()) + ':' + pad2(d.getMinutes())) : (pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()) + ' ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes()));
  }
  function newsItemKey(x) {
    if (!x) return '';
    if (x.key) return x.key;
    if (x.id) return (x.type || 'news') + ':' + x.id;
    var s = (x.type || 'news') + '|' + (x.url || '') + '|' + (x.title || '');
    var h = 0;
    for (var i = 0; i < s.length; i++) h = ((h << 5) - h + s.charCodeAt(i)) | 0;
    return (x.type || 'news') + ':h' + Math.abs(h);
  }
  function enrichNewsItems(watch) {
    var all = [], failedN = 0, loadedN = 0;
    (watch || []).forEach(function (st) {
      var c = S.newsCache[st.secid];
      if (!c) return;
      loadedN++;
      if (c.failed) failedN++;
      function push(arr) {
        (arr || []).forEach(function (x) {
          if (!x || !x.title) return;
          var item = {
            type: x.type || 'news', cat: x.cat || '', id: x.id || '', title: x.title, time: x.time || '',
            src: x.src || '', summary: x.summary || '', url: x.url || '',
            stockName: st.name, stockCode: st.code, secid: st.secid
          };
          item.key = newsItemKey(item);
          all.push(item);
        });
      }
      push(c.news); push(c.ann);
    });
    return { all: all, loadedN: loadedN, failedN: failedN };
  }
  function allCachedNewsItems() { return enrichNewsItems(Store.getWatch()).all; }
  function updateNewsBadge() {
    var el = $('#newsNavBadge');
    if (!el) return;
    var marks = Store.getNewsMarks();
    var all = allCachedNewsItems(), seen = {}, n = 0;
    all.forEach(function (x) {
      if (seen[x.key]) return;
      seen[x.key] = 1;
      if (!marks.read[x.key]) n++;
    });
    if (n > 0) { el.textContent = n > 99 ? '99+' : String(n); el.style.display = 'inline-flex'; }
    else { el.textContent = ''; el.style.display = 'none'; }
  }
  function renderNewsStockFilter(watch) {
    var box = $('#newsStockFilter');
    if (!box) return;
    var html = '<button class="chip-btn' + (S.newsStock === 'all' ? ' active' : '') + '" data-action="news-stock" data-secid="all">全部自选</button>';
    watch.forEach(function (st) {
      html += '<button class="chip-btn' + (S.newsStock === st.secid ? ' active' : '') + '" data-action="news-stock" data-secid="' + esc(st.secid) + '">' + esc(st.name) + '</button>';
    });
    box.innerHTML = html;
  }
  function renderNews() {
    var watch = Store.getWatch();
    if (S.newsStock !== 'all' && !watch.some(function (st) { return st.secid === S.newsStock; })) S.newsStock = 'all';
    renderNewsStockFilter(watch);
    var input = $('#newsSearch');
    if (input && input.value !== S.newsQuery) input.value = S.newsQuery;
    loadNews(false);
  }
  function loadNews(force) {
    S.newsLimit = NEWS_PAGE_SIZE;   /* 进入资讯页/刷新时重新从第 10 条开始 */
    var watch = Store.getWatch();
    var now = Date.now();
    var token = ++S.newsToken;
    var jobs = [];
    watch.forEach(function (st) {
      var c = S.newsCache[st.secid];
      if (!force && c && now - c.ts < NEWS_TTL) return;
      jobs.push(API.getStockNews(st.secid, 12).then(function (r) {
        S.newsCache[st.secid] = { news: r.news || [], ann: r.ann || [], failed: !!r.failed, ts: Date.now() };
      }).catch(function () {
        S.newsCache[st.secid] = { news: [], ann: [], failed: true, ts: Date.now() };
      }));
    });
    if (!jobs.length) { S.newsLoading = false; renderNewsView(); return Promise.resolve(); }
    S.newsLoading = true;
    renderNewsView();
    return Promise.all(jobs).then(function () {
      if (token !== S.newsToken) return;
      S.newsLoading = false;
      S.newsUpdated = Date.now();
      renderNewsView();
    });
  }
  function renderNewsView() {
    var listBox = $('#newsList');
    if (!listBox) return;
    var watch = Store.getWatch();
    renderNewsStockFilter(watch);
    $$('#newsTabs .chip-btn').forEach(function (b) {
      b.classList.toggle('active', (b.getAttribute('data-type') || 'all') === S.newsFilter);
    });
    $$('#newsCatRow .chip-btn').forEach(function (b) {
      b.classList.toggle('active', (b.getAttribute('data-cat') || 'all') === S.newsCat);
    });
    $$('#newsMarkRow .chip-btn').forEach(function (b) {
      b.classList.toggle('active', (b.getAttribute('data-mark') || 'all') === S.newsMark);
    });
    var up = $('#newsUpdated');
    if (up) up.textContent = S.newsLoading ? '加载中…' : (S.newsUpdated ? '更新于 ' + fmtTime(S.newsUpdated).slice(0, 5) : '');
    S.newsMap = {};
    if (!watch.length && S.newsMark !== 'fav') {
      listBox.innerHTML = '<div class="empty">还没有自选股，添加后这里会自动汇总相关新闻与公告。</div>' +
        '<div class="news-empty-act"><button class="primary-btn" data-action="goto-watch">去添加自选股</button></div>';
      updateNewsBadge();
      return;
    }
    var enriched = enrichNewsItems(watch);
    var all = enriched.all, failedN = enriched.failedN, loadedN = enriched.loadedN;
    if (S.newsMark === 'fav') {
      all = Store.getNewsFavs().map(function (x) { x.key = x.key || newsItemKey(x); return x; });
      if (S.newsFilter !== 'all') all = all.filter(function (x) { return x.type === S.newsFilter; });
    } else if (S.newsFilter !== 'all') {
      all = all.filter(function (x) { return x.type === S.newsFilter; });
    }
    if (S.newsCat !== 'all') all = all.filter(function (x) { return x.type === 'ann' && x.cat === S.newsCat; });
    if (S.newsStock !== 'all') all = all.filter(function (x) { return x.secid === S.newsStock; });
    var marks = Store.getNewsMarks();
    if (S.newsMark === 'unread') all = all.filter(function (x) { return !marks.read[x.key]; });
    var q = String(S.newsQuery || '').trim().toLowerCase();
    if (q) {
      var tokens = q.split(/\s+/).filter(Boolean);
      all = all.filter(function (x) {
        var hay = (x.title + ' ' + (x.summary || '') + ' ' + (x.src || '') + ' ' + (x.stockName || '') + ' ' + (x.stockCode || '') + ' ' + (x.cat || '')).toLowerCase();
        return tokens.every(function (t) { return hay.indexOf(t) >= 0; });
      });
    }
    all.sort(function (a, b) { return newsTimeVal(b.time) - newsTimeVal(a.time); });
    /* v1.12.25：每次最多渲染 10 条，其余由下方「加载更多」逐批展开。
       newsMap 仍收录全部筛选结果，保证收藏 / 已读 / 打开原文按 key 都能查到条目。 */
    all.forEach(function (x) { x.key = x.key || newsItemKey(x); S.newsMap[x.key] = x; });
    var totalN = all.length;
    if (S.newsLimit < NEWS_PAGE_SIZE) S.newsLimit = NEWS_PAGE_SIZE;
    var visible = all.slice(0, S.newsLimit);
    if (S.newsLoading && !all.length && S.newsMark !== 'fav') {
      listBox.innerHTML = '<div class="loading">正在汇总 ' + watch.length + ' 只自选股的新闻与公告…</div>';
      updateNewsBadge();
      return;
    }
    if (!all.length) {
      var msg;
      if (S.newsMark === 'fav') msg = '还没有收藏的资讯，点击卡片右上角的 ☆ 即可收藏。';
      else if (S.newsMark === 'unread') msg = '当前没有未读资讯。';
      else if (q) msg = '没有匹配「' + esc(S.newsQuery) + '」的资讯或公告。';
      else if (S.newsCat !== 'all') msg = '当前公告分类下暂无内容。';
      else if (loadedN && failedN === loadedN) msg = '资讯接口暂不可用，请稍后点击右上角刷新重试。';
      else msg = '当前筛选下暂无相关新闻或公告。';
      listBox.innerHTML = '<div class="empty">' + msg + '</div>';
      updateNewsBadge();
      return;
    }
    var html = '', lastKey = '';
    visible.forEach(function (x) {
      var key = newsDateKey(x.time) || '较早';
      if (key !== lastKey) {
        lastKey = key;
        html += '<div class="news-date">' + esc(newsDateLabel(key)) + '</div>';
      }
      var unread = !marks.read[x.key];
      var fav = !!marks.fav[x.key];
      html += '<div class="news-card' + (unread ? ' unread' : ' read') + (fav ? ' faved' : '') + '" role="button" tabindex="0" data-action="open-news" data-key="' + esc(x.key) + '">' +
        '<div class="news-meta">' +
        (unread ? '<span class="news-unread-dot" title="未读"></span>' : '') +
        '<span class="news-tag ' + (x.type === 'ann' ? 'ann' : 'news') + '">' + (x.type === 'ann' ? '公告' : '新闻') + '</span>' +
        (x.type === 'ann' && x.cat ? '<span class="news-cat-tag">' + esc(x.cat) + '</span>' : '') +
        '<span class="news-stock-tag">' + esc(x.stockName) + ' ' + esc(x.stockCode) + '</span>' +
        '<span class="news-src">' + esc(x.src) + '</span>' +
        '<span class="news-time">' + esc(fmtNewsTime(x.time)) + '</span>' +
        '<button class="news-fav-btn' + (fav ? ' on' : '') + '" data-action="news-fav" data-key="' + esc(x.key) + '" aria-label="' + (fav ? '取消收藏' : '收藏') + '" title="' + (fav ? '取消收藏' : '收藏') + '">' + (fav ? '★' : '☆') + '</button>' +
        '</div>' +
        '<div class="news-title">' + esc(x.title) + '</div>' +
        (x.summary ? '<div class="news-sum">' + esc(x.summary) + '</div>' : '') +
        '<div class="news-foot"><span>' + (x.type === 'ann' ? '公告分类：' + esc(x.cat || x.src) : '来源：' + esc(x.src)) + '</span>' +
        '<span class="news-foot-ops">' +
        '<button class="news-read-btn" data-action="news-toggle-read" data-key="' + esc(x.key) + '">' + (unread ? '标为已读' : '标为未读') + '</button>' +
        '<span class="news-open">查看原文 ›</span></span></div>' +
        '</div>';
    });
    if (visible.length < totalN) {
      html += '<button class="ghost-btn news-more-btn" data-action="news-more">加载更多（还有 ' + (totalN - visible.length) + ' 条）</button>';
    }
    if (S.newsLoading) html = '<div class="news-loading-tip">正在刷新…</div>' + html;
    if (failedN) html += '<div class="news-part-tip">有 ' + failedN + ' 只自选股的资讯暂时获取失败，可稍后刷新重试。</div>';
    listBox.innerHTML = html;
    updateNewsBadge();
  }
  /* 应用内打开网页阅读层（浏览器 / PWA 环境备用；APK 内由原生 WebViewActivity 打开） */
  function openWebOverlay(url, title) {
    var ov = $('#webOverlay'), frame = $('#webFrame');
    if (!ov || !frame) return false;
    var t = $('#webTitle');
    if (t) t.textContent = title || '资讯原文';
    frame.setAttribute('data-url', url);
    frame.src = url;
    ov.classList.add('open');
    ov.setAttribute('aria-hidden', 'false');
    S.webOverlayOpen = true;
    return true;
  }
  function closeWebOverlay() {
    var ov = $('#webOverlay'), frame = $('#webFrame');
    if (!ov) return;
    ov.classList.remove('open');
    ov.setAttribute('aria-hidden', 'true');
    if (frame) frame.src = 'about:blank';
    S.webOverlayOpen = false;
  }
  /* ---------- 公告正文阅读层：直接展示原文文字（PDF内容），不跳网页 ---------- */
  function openDoc(title, meta) {
    var ov = $('#docOverlay'), body = $('#docBody'), t = $('#docTitle');
    if (!ov || !body) return false;
    if (t) t.textContent = title || '公告原文';
    body.innerHTML = '<div class="doc-meta">' + esc(meta || '') + '</div><div class="doc-empty">正在读取公告原文…</div>';
    ov.classList.add('open');
    ov.setAttribute('aria-hidden', 'false');
    S.docOverlayOpen = true;
    applyDocFont();
    return true;
  }
  function closeDoc() {
    var ov = $('#docOverlay');
    if (!ov) return;
    ov.classList.remove('open');
    ov.setAttribute('aria-hidden', 'true');
    S.docOverlayOpen = false;
  }
  function applyDocFont() {
    var body = $('#docBody');
    if (!body) return;
    var el = body.querySelector('.doc-text');
    if (el) el.style.fontSize = S.docFont + 'px';
  }
  function setDocFont(dir) {
    S.docFont = Math.max(13, Math.min(26, S.docFont + (dir === 'out' ? 2 : -2)));
    applyDocFont();
    toast('字号', S.docFont + 'px');
  }
  /** 公告：拉取正文全文直接展示（PDF 里的文字），失败则给出可读提示，不跳外部页面 */
  function openAnnouncement(item) {
    if (!openDoc(item.title || '公告原文', (item.stockName || '') + ' ' + (item.stockCode || '') + ' · ' + fmtNewsTime(item.time))) return;
    if (!window.API || !API.getAnnContent) {
      $('#docBody').innerHTML = '<div class="doc-empty">当前版本不支持正文读取，请升级 App。</div>';
      return;
    }
    API.getAnnContent(item.id).then(function (content) {
      var body = $('#docBody');
      if (!body || !S.docOverlayOpen) return;
      var meta = (item.stockName || '') + ' ' + (item.stockCode || '') + ' · ' + fmtNewsTime(item.time);
      if (!content || !content.text) {
        body.innerHTML = '<div class="doc-meta">' + esc(meta) + '</div>' +
          '<div class="doc-empty">该公告暂未提供文字正文。<br>可稍后重试或在交易所网站查阅原文。</div>';
        return;
      }
      body.innerHTML = '<div class="doc-meta">' + esc(meta) + '</div>' +
        '<div class="doc-text">' + esc(content.text) + '</div>';
      applyDocFont();
    }).catch(function () {
      var body = $('#docBody');
      if (body && S.docOverlayOpen) body.innerHTML = '<div class="doc-empty">公告正文读取失败，请检查网络后重试。</div>';
    });
  }
  /** 打开资讯 / 公告原文：始终在软件内打开（APK → 原生应用内 WebView 页；浏览器/PWA → 应用内嵌网页层） */
  function openNewsUrl(url, title) {
    if (!/^https?:\/\//i.test(String(url || ''))) { toast('链接不可用', '', true); return; }
    var PA = priceAlertPlugin();
    if (PA && PA.openInApp) {
      PA.openInApp({ url: url, title: title || '资讯原文' }).catch(function () {
        // 原生打开失败时退回应用内嵌网页层，不跳外部浏览器
        if (!openWebOverlay(url, title)) toast('无法打开原文', '请稍后重试', true);
      });
    } else if (!openWebOverlay(url, title)) {
      toast('无法打开原文', '请稍后重试', true);
    }
  }
  function openNewsItem(key) {
    var item = S.newsMap[key];
    if (!item) return;
    Store.markNewsRead(key, true);
    if (item.type === 'ann') openAnnouncement(item);
    else if (item.url) openNewsUrl(item.url, item.title);
    var y = window.scrollY || 0;
    renderNewsView();
    try { window.scrollTo(0, y); } catch (e) {}
  }
  function refreshNewsViewKeepScroll(resetLimit) {
    if (resetLimit) S.newsLimit = NEWS_PAGE_SIZE;
    var y = window.scrollY || 0;
    renderNewsView();
    try { window.scrollTo(0, y); } catch (e) {}
  }
  function markAllNewsRead() {
    var all = allCachedNewsItems();
    all.forEach(function (x) { Store.markNewsRead(x.key, true); });
    return all.length;
  }

  /* ---------- 每日报告 ---------- */
  function generateDailyReport() {
    var date = Store.dateStr();
    var reports = Store.getReports();
    var old = reports[date];
    if (old && old.generatedAt && Date.now() - old.generatedAt < 12 * 3600 * 1000) return Promise.resolve();
    var watch = Store.sortWatch(Store.getWatch()).slice(0, 12);
    return Promise.all(watch.map(function (s) {
      return ensureKline(s.secid).then(function (k) {
        var a = Stats.analyzeKline(k);
        return { secid: s.secid, code: s.code, name: s.name, upProb: a.upProb, downProb: a.downProb, flatProb: a.flatProb, sampleSize: a.sampleSize, endDate: a.endDate, latestPct: a.latestPct };
      }).catch(function () { return null; });
    })).then(function (items) {
      Store.saveReport(date, { generatedAt: Date.now(), items: items.filter(Boolean) });
      if (S.page === 'history') renderHistory();
    });
  }

  /* ================= 复盘：每日预测快照（v1.12.12） =================
     口径：只保存「收盘后」的预测 —— 当日最后一根日K的日期等于今天，且已过收盘时间。
     每个交易日只保存一次；盘中不保存（盘中数据仍在变化，与收盘口径不同）。
     端侧模型对自选股逐只推理；大模型结果在生成时另行写入（见 llmFinish）。 */
  function reviewLocalItem(res) {
    if (!res || res.excluded || !res.binary) return null;
    var bh = res.binary.byHorizon && res.binary.byHorizon['1'];
    if (!bh || !isFinite(Number(bh.pUp))) return null;
    var pUp = Number(bh.pUp);
    /* 与详情页 aiBinaryNextDayDetail 同一口径：基准命中率取模型自带的样本外统计 */
    var o = (res.binary.oos && res.binary.oos['1']) || {};
    var base = isFinite(Number(o.baseHit)) ? Number(o.baseHit) : (window.Review ? Review.DEFAULT_BASE : 0.2372);
    var ratio = base > 0 ? pUp / base : 1;
    var dir = ratio >= 1.25 ? '看涨' : (ratio <= 0.75 ? '看跌' : '震荡');
    return { dir: dir, pUp: pUp };
  }
  function reviewSaveDaily() {
    if (S.reviewBusy) return Promise.resolve(false);
    if (!window.AIEngine || !window.FeatureEngine || !window.ModelInfer) return Promise.resolve(false);
    var st = marketState();
    if (st.cls === 'live' || st.auction || st.text === '待开盘' || st.text === '午间休市') return Promise.resolve(false);
    /* v1.12.22：只有「收盘口径已定稿」（day.done=true）才跳过；
       v1.12.26：仅认带 doneAt 的新版定稿——旧版盘中误写 done=true 且无 doneAt 的快照
       不再阻断收盘重算（启动时另有 Store.migrateLegacyReviewDays 做一次性迁移） */
    return reviewRun(function (date, day) { return !(day && day.done && day.doneAt); }, false, { auto: true });
  }

  /* 实际执行一次「对全部自选股生成预测快照」。
     shouldRun(归属交易日, 当日记录) 返回 false 时跳过，用于自动保存的「每日一次」去重；
     手动生成传 null 表示总是重新生成。
     关键：预测归属的交易日 = 日K最后一根的日期，而不是手机当天日期。
     否则周末或盘前点击时，预测会被记到非交易日名下，永远对不上「下一交易日」。 */
  /* v1.12.18：复盘生成
     - 任何早退路径都必须复位 S.reviewBusy（此前模型未加载/无自选股时直接 return，按钮会永久卡在「正在生成…」）
     - AI 推理失败不再丢弃整条记录：综合加权评分（trad）可独立计算，融合方向按「AI 不可用」降级保留
     - 所有记录合并为一次落盘（Store.saveReviewDay），写入失败返回 reason:'storage' 由界面明确提示，不再「提示成功但没数据」 */
  /* v1.12.22：判断本次生成的归属交易日是否为「未收盘」口径。
     - 归属日早于北京时间今天：历史交易日，日K已是收盘数据 → 收盘口径；
     - 归属日等于今天且市场处于盘中（交易时段 / 集合竞价 / 待开盘 / 午间休市）→ 盘中暂定；
     - 归属日等于今天且已收盘 → 收盘口径；
     - 归属日晚于今天（异常数据）→ 保守按盘中暂定处理，不写 done。 */
  function reviewDateProvisional(date) {
    var today = bjTodayStr();
    if (date < today) return false;
    if (date > today) return true;
    var st = marketState();
    return !!(st.cls === 'live' || st.auction || st.text === '待开盘' || st.text === '午间休市');
  }

  function reviewRun(shouldRun, alreadyBusy, opts) {
    opts = opts || {};
    function bail(res) {
      S.reviewBusy = false;
      if (S.page === 'review') renderReviewToolbar();
      return res;
    }
    if (S.reviewBusy && !alreadyBusy) return Promise.resolve({ ok: false, reason: 'busy' });
    if (!window.AIEngine || !window.FeatureEngine || !window.ModelInfer) return Promise.resolve(bail({ ok: false, reason: 'error' }));
    var watch = Store.sortWatch(Store.getWatch());
    if (!watch.length) return Promise.resolve(bail({ ok: false, reason: 'noWatch' }));
    S.reviewBusy = true;
    var limit = (window.AIEngine && AIEngine.KLINE_LIMIT) || 1500;
    /* 先逐只取日K，用出现最多的「最后一根日期」作为本次归属交易日 */
    var klines = {};
    return Promise.all(watch.map(function (s) {
      return ensureKline(s.secid).then(function (rows) {
        if (rows && rows.length) klines[s.secid] = rows;
        return null;
      }).catch(function () { return null; });
    })).then(function () {
      var counts = {};
      Object.keys(klines).forEach(function (sid) {
        var d = klines[sid][klines[sid].length - 1].date;
        counts[d] = (counts[d] || 0) + 1;
      });
      var date = Object.keys(counts).sort(function (a, b) { return counts[b] - counts[a] || (a < b ? 1 : -1); })[0];
      if (!date) return bail({ ok: false, reason: 'noData' });
      var day = Store.getReviewDay(date);
      if (shouldRun && !shouldRun(date, day)) return bail({ ok: false, reason: 'skipped', date: date });
      /* 自动保存只在收盘口径下执行；盘中暂定只在用户手动生成时写入，且不写 done */
      var provisional = reviewDateProvisional(date);
      if (opts.auto && provisional) return bail({ ok: false, reason: 'open', date: date });
      /* 已按收盘口径定稿的交易日不再被盘中暂定覆盖（防止设备时间异常时把定稿降级）；
         旧版无 doneAt 的 done 不视作权威定稿，允许升级后重算 */
      if (provisional && day && day.done && day.doneAt) return bail({ ok: false, reason: 'finalized', date: date });
      return Promise.all(watch.map(function (s) {
        var rows = klines[s.secid];
        /* 停牌或数据落后的股票（最后一根日期不等于归属日）不生成，避免用旧行情冒充当日预测 */
        if (!rows || rows[rows.length - 1].date !== date) return Promise.resolve(null);
        /* 综合加权评分先算：不依赖 AI，AI 失败时这条记录仍可复盘 */
        var trad = null;
        try {
          var all = (window.Stats && Stats.evaluateAll) ? Stats.evaluateAll(rows, evalOptionsFor(s.secid)) : null;
          var w = all && all.byId && all.byId.weighted;
          if (w) trad = { state: w.state, score: w.score };
        } catch (e) {}
        function build(aiNextDay, local) {
          var it = { secid: s.secid, code: s.code, name: s.name, local: local };
          if (trad) {
            var f = fuseWatchSignal(trad, aiNextDay || null);
            it.trad = trad;
            it.fuse = { state: f.state, src: f.source, aiDir: f.aiDir };
          }
          return it;
        }
        return AIEngine.run(s.secid, { rows: rows.slice(-limit), horizons: [1] }).then(function (res) {
          var local = reviewLocalItem(res);
          if (!local && !trad) return null;
          return build(res && res.nextDay, local);
        }).catch(function () {
          /* AI 不可用：仍用综合评分（与首页降级一致），仅当两者都没有才跳过 */
          return trad ? build(null, null) : null;
        });
      })).then(function (list) {
        var items = list.filter(Boolean);
        if (!items.length) return bail({ ok: false, reason: 'noData', date: date });
        /* 合并为一次写入：失败（本机存储配额不足）必须明确返回，不能假装成功。
           v1.12.22：盘中暂定只标 provisional、不写 done，收盘后自动保存仍会重算定稿；
           收盘口径才写 done=true 并清除暂定标记。 */
        if (provisional) items.forEach(function (it) { it.provisional = true; });
        var saved = Store.saveReviewDay ? Store.saveReviewDay(date, items, !provisional, { provisional: provisional }) : (function () {
          items.forEach(function (it) { Store.setReviewItem(date, it.secid, it); });
          var a = Store.getReviews();
          if (provisional) {
            a[date] = Object.assign({}, a[date] || {}, { provisionalAt: Date.now() });
          } else {
            a[date] = Object.assign({}, a[date] || {}, { done: true, savedAt: Date.now() });
          }
          return Store.saveReviews(a);
        })();
        S.reviewBusy = false;
        if (S.page === 'review') renderReview();
        if (!saved) {
          var usedMB = Store.storageUsed ? (Store.storageUsed() / 1048576).toFixed(1) : '';
          return { ok: false, reason: 'storage', date: date, usedMB: usedMB };
        }
        return { ok: true, date: date, count: items.length, total: watch.length, provisional: provisional };
      });
    }).catch(function () { return bail({ ok: false, reason: 'error' }); });
  }

  /* 复盘页工具栏：「生成复盘」按钮 + 当前口径说明。
     按交易时段如实标注——只有收盘后生成的才是复盘所用的收盘口径；盘中生成属于暂定结果。 */
  function renderReviewToolbar() {
    var bar = $('#reviewToolbar');
    if (!bar) return;
    var watchN = Store.getWatch().length;
    var note = !watchN
      ? '请先在「盯盘」页添加自选股。'
      : '每个交易日收盘后会自动为当前 ' + watchN + ' 只自选股生成收盘预测快照，下一交易日收盘后可对照涨跌。';
    bar.innerHTML =
      '<div class="review-toolbar">' +
      '<div class="review-toolbar-note">' + esc(note) + '</div>' +
      '</div>';
  }

  /* 复盘提醒：最近一个「已保存预测」的交易日，在它的下一交易日收盘后提示一次。
     用日期键去重，同一交易日（以提示发生的当天计）只提醒一次；可在设置中关闭。 */
  function reviewCheckNotify() {
    if (S.reviewNotified) return;
    if (Store.getSettings().reviewNotify === false) return;
    var st = marketState();
    /* 下一交易日收盘后才提示：非交易时段（已收盘）或非交易日 */
    if (st.cls === 'live' || st.auction || st.text === '待开盘' || st.text === '午间休市') return;
    var today = Store.dateStr();
    var notified = '';
    try { notified = localStorage.getItem(REVIEW_NOTIFY_KEY) || ''; } catch (e) {}
    if (notified === today) { S.reviewNotified = true; return; }
    var all = Store.getReviews();
    /* v1.12.22：只复盘「收盘口径已定稿」的交易日，且只统计非暂定条目 */
    var dates = Object.keys(all).filter(function (d) {
      return all[d] && all[d].items && d < today && Store.isReviewDayDone(all[d]) &&
        Object.keys(Store.settledReviewItems(all[d].items)).length;
    }).sort();
    if (!dates.length) return;
    var last = dates[dates.length - 1];
    var settled = Store.settledReviewItems(all[last].items);
    var secids = Object.keys(settled);
    Promise.all(secids.map(function (sid) {
      return reviewNextDayPct(sid, last).then(function (p) { return { sid: sid, p: p }; });
    })).then(function (arr) {
      var pctMap = {};
      var ready = 0;
      arr.forEach(function (x) { if (x.p != null) { pctMap[x.sid] = x.p; ready++; } });
      /* 下一交易日尚未走完（没有任一只取到次日涨跌）就不提示 */
      if (!ready) return;
      var s = Review.summarize(settled, pctMap);
      var llmN = s.llm.up.n + s.llm.down.n, llmHit = s.llm.up.hit + s.llm.down.hit;
      var loN = s.local.up.n + s.local.down.n, loHit = s.local.up.hit + s.local.down.hit;
      var body = last + ' 的 ' + s.stocks + ' 只自选股预测已可复盘' +
        (llmN ? '，大模型命中 ' + llmHit + '/' + llmN : '') +
        (loN ? (llmN ? '，' : '，') + '本地模型命中 ' + loHit + '/' + loN : '') + '。请打开应用，在底部导航点击「复盘」查看';
      S.reviewNotified = true;
      try { localStorage.setItem(REVIEW_NOTIFY_KEY, today); } catch (e) {}
      notify('复盘提醒', body, { type: 'review', title: '复盘提醒', body: body });
    }).catch(function () {});
  }

  /* v1.16.0 订阅板块收盘速览：收盘后首次刷新汇总一次，按日期去重；无订阅时零开销 */
  var SECTOR_NOTIFY_KEY = 'sdtool.sectorNotifiedDate';
  function checkSectorSubs() {
    if (S.sectorNotifyBusy) return;
    var subs = Store.getSectorSubs();
    if (!subs.length) return;
    if (marketState().text !== '已收盘') return;
    var today = Store.dateStr();
    var done = '';
    try { done = localStorage.getItem(SECTOR_NOTIFY_KEY) || ''; } catch (e) {}
    if (done === today) return;
    S.sectorNotifyBusy = true;
    var kinds = {};
    subs.forEach(function (s) { kinds[s.kind || 'industry'] = 1; });
    Promise.all(Object.keys(kinds).map(function (kind) {
      return heatCached('sectors_' + kind, function () { return API.getSectors(kind); }).catch(function () { return []; });
    })).then(function (groups) {
      var byCode = {};
      groups.forEach(function (rows) { (rows || []).forEach(function (r) { byCode[String(r.code)] = r; }); });
      var parts = [];
      subs.forEach(function (s) {
        var r = byCode[String(s.code)];
        if (r) parts.push(s.name + ' ' + signNum(r.pct) + '%');
      });
      if (!parts.length) { S.sectorNotifyBusy = false; return; }
      try { localStorage.setItem(SECTOR_NOTIFY_KEY, today); } catch (e) {}
      var body = '已订阅板块收盘涨跌：' + parts.join('、') + '。仅为板块涨跌数据统计，不构成投资建议。';
      notify('订阅板块收盘速览', body, { type: 'sector', title: '订阅板块收盘速览', body: body, text: parts.join('、') });
      S.sectorNotifyBusy = false;
    }).catch(function () { S.sectorNotifyBusy = false; });
  }

  /* v1.16.0 收盘一句播报（Web 端）：交易日 15:00 后首次刷新时汇总
     大盘状态 + 自选涨跌统计 + 上一交易日预测命中率，按日期去重，走现有通知与日志链路。
     后台关闭 App 时的定时播报需要改 Android 原生插件，本版不含。 */
  var DAILY_BRIEF_KEY = 'sdtool.dailyBriefDate';
  var REVIEW_HIT_CACHE_KEY = 'sdtool.reviewHitCache';
  function reviewHitBrief() {
    var today = Store.dateStr();
    var all = Store.getReviews();
    var dates = Object.keys(all).filter(function (d) {
      return all[d] && all[d].items && d < today && Store.isReviewDayDone(all[d]) &&
        Object.keys(Store.settledReviewItems(all[d].items)).length;
    }).sort();
    if (!dates.length) return Promise.resolve('');
    var last = dates[dates.length - 1];
    try {
      var cache = JSON.parse(localStorage.getItem(REVIEW_HIT_CACHE_KEY) || '{}');
      if (cache && cache.date === last && cache.text) return Promise.resolve(cache.text);
    } catch (e) {}
    var settled = Store.settledReviewItems(all[last].items);
    return Promise.all(Object.keys(settled).map(function (sid) {
      return reviewNextDayPct(sid, last).then(function (p) { return { sid: sid, p: p }; });
    })).then(function (arr) {
      var pctMap = {}, ready = 0;
      arr.forEach(function (x) { if (x.p != null) { pctMap[x.sid] = x.p; ready++; } });
      if (!ready) return '';
      var s = Review.summarize(settled, pctMap);
      var llmN = s.llm.up.n + s.llm.down.n, llmHit = s.llm.up.hit + s.llm.down.hit;
      var loN = s.local.up.n + s.local.down.n, loHit = s.local.up.hit + s.local.down.hit;
      var seg = [];
      if (llmN) seg.push('大模型命中 ' + llmHit + '/' + llmN);
      if (loN) seg.push('本地模型命中 ' + loHit + '/' + loN);
      if (!seg.length) return '';
      var txt = last + ' 预测复盘：' + seg.join('、');
      try { localStorage.setItem(REVIEW_HIT_CACHE_KEY, JSON.stringify({ date: last, text: txt })); } catch (e) {}
      return txt;
    }).catch(function () { return ''; });
  }
  function dailyBriefCheck() {
    if (S.dailyBriefBusy || S.dailyBriefDone) return;
    if (Store.getSettings().dailyBrief === false) return;
    if (marketState().text !== '已收盘') return;
    var today = Store.dateStr();
    var done = '';
    try { done = localStorage.getItem(DAILY_BRIEF_KEY) || ''; } catch (e) {}
    if (done === today) { S.dailyBriefDone = true; return; }
    S.dailyBriefBusy = true;
    var day = Store.getDay(today);
    var up = 0, down = 0, flat = 0, quoted = 0;
    Store.getWatch().forEach(function (st) {
      var q = S.quotes[st.secid] || (day.quotes && day.quotes[st.secid] && day.quotes[st.secid].last);
      if (!q || typeof q.pct !== 'number') return;
      quoted++;
      if (q.pct > 0) up++; else if (q.pct < 0) down++; else flat++;
    });
    var parts = ['今日' + marketState().text];
    if (quoted) parts.push('自选 ' + quoted + ' 只：上涨 ' + up + ' / 下跌 ' + down + ' / 平盘 ' + flat);
    function finish(hit) {
      if (hit) parts.push(hit);
      try { localStorage.setItem(DAILY_BRIEF_KEY, today); } catch (e) {}
      S.dailyBriefDone = true; S.dailyBriefBusy = false;
      var body = parts.join('；') + '。仅为行情与历史统计播报，不构成投资建议。';
      notify('收盘一句播报', body, { type: 'dailyBrief', title: '收盘一句播报', body: body, text: parts.join('；') });
    }
    reviewHitBrief().then(finish, function () { finish(''); });
  }

  /* 取某只股票在「date 之后的下一个交易日」的实际涨跌幅（小数）。
     v1.12.22：严格按交易日历校验——
     1) 预测日 date 必须是交易日，且它在日K里存在；
     2) 下一根日K的日期必须恰好等于日历上的下一交易日（nextTradingDay），
        中间停牌 / 数据缺日（例如 12-21 后直接 12-24）都不能把后几天的收盘当作次日涨跌；
     3) 下一交易日必须已收盘（早于北京时间今天，或等于今天且市场已收盘），盘中未走完的日K不判定。
     统一按 下一交易日收盘 / 预测日收盘 - 1 计算，不依赖各数据源的 pct 字段。
     不满足任一条件返回 null（界面显示「待复盘」）。 */
  function reviewNextDayPct(secid, date) {
    date = String(date || '').slice(0, 10);
    function calc(rows, nextTd) {
      if (!rows || !rows.length || !nextTd) return null;
      var i = -1;
      for (var k = 0; k < rows.length; k++) { if (String(rows[k].date).slice(0, 10) === date) { i = k; break; } }
      if (i < 0 || i + 1 >= rows.length) return null;
      var actual = String(rows[i + 1].date || '').slice(0, 10);
      if (actual !== nextTd) return null;            /* 停牌/缺日：下一交易日没有该股收盘数据 */
      /* 下一交易日必须已收盘：早于今天，或等于今天且当前已收盘（非交易时段/非交易日） */
      var today = bjTodayStr();
      if (nextTd > today) return null;
      if (nextTd === today) {
        var st = marketState();
        if (st.cls === 'live' || st.auction || st.text === '待开盘' || st.text === '午间休市') return null;
      }
      var base = Number(rows[i].close), next = Number(rows[i + 1].close);
      if (!(base > 0) || !(next > 0)) return null;
      return Review.pctOf({ close: next, prevClose: base });
    }
    return ensureKline(secid).then(function (rows) {
      if (!rows || !rows.length) return null;
      var calReady = (window.TradeCal && TradeCal.nextTradingDay) ? TradeCal.whenReady() : Promise.resolve(null);
      return calReady.then(function () {
        if (!window.TradeCal || !TradeCal.nextTradingDay) return null;
        /* 预测日必须是交易日；日历覆盖期内以日历为准（超出覆盖期或未就绪时 whenReady resolve(null)） */
        var dayOk = TradeCal.isTradingDayStrict ? TradeCal.isTradingDayStrict(date) : null;
        if (dayOk === false) return null;
        var nextTd = TradeCal.nextTradingDay(date);
        if (!nextTd) return null;
        return calc(rows, nextTd);
      });
    }).catch(function () { return null; });
  }

  function reviewRateText(rate) {
    return rate == null ? '—' : (rate * 100).toFixed(1) + '%';
  }
  /* v1.12.35 复盘汇总：命中率用横向柱状条展示（0~100%），无样本时留空条 */
  function reviewRateBar(rate, cls) {
    var w = rate == null ? 0 : Math.max(0, Math.min(100, Number(rate) * 100));
    return '<div class="review-bar"><i class="' + (cls || '') + '" style="width:' + w.toFixed(1) + '%"></i></div>';
  }
  /* v1.12.40 复盘：按个股汇总（大模型 / 本地模型 / 融合各自的命中条数）与按大模型置信度分层 */
  function reviewDetailStats(settledDates, dayMeta, pctMaps) {
    var stocks = {}, conf = {};
    function addLlm(b, dir, pct) {
      if (pct == null) return;
      if (dir !== '涨' && dir !== '跌') return;
      b.n++;
      if (dir === '涨' ? pct > 0 : pct < 0) b.hit++;
    }
    function localKind(dir) {
      if (dir === '看涨' || dir === '偏涨') return 'up';
      if (dir === '看跌' || dir === '偏跌') return 'down';
      return '';
    }
    function addLocal(b, dir, pct) {
      if (pct == null) return;
      var k = localKind(dir);
      if (!k) return;
      b.n++;
      if (k === 'up' ? pct > 0 : pct < 0) b.hit++;
    }
    function addFuse(b, state, pct) {
      if (pct == null) return;
      if (state !== '看涨' && state !== '看跌') return;
      b.n++;
      if (state === '看涨' ? pct > 0 : pct < 0) b.hit++;
    }
    settledDates.forEach(function (d) {
      var items = dayMeta[d].settledItems, pm = pctMaps[d] || {};
      Object.keys(items).forEach(function (sid) {
        var it = items[sid] || {};
        var pct = pm[sid] != null ? Number(pm[sid]) : null;
        var st = stocks[sid] || (stocks[sid] = {
          secid: sid, name: it.name || sid, code: it.code || '',
          llm: { n: 0, hit: 0 }, local: { n: 0, hit: 0 }, fuse: { n: 0, hit: 0 }
        });
        if (it.llm && it.llm.direction) addLlm(st.llm, it.llm.direction, pct);
        if (it.local && it.local.dir) addLocal(st.local, it.local.dir, pct);
        if (it.fuse && it.fuse.state) addFuse(st.fuse, it.fuse.state, pct);
        var c = it.llm && it.llm.confidence;
        if (c === '高' || c === '中' || c === '低') {
          var cb = conf[c] || (conf[c] = { up: { n: 0, hit: 0 }, down: { n: 0, hit: 0 } });
          if (it.llm.direction === '涨') addLlm(cb.up, '涨', pct);
          else if (it.llm.direction === '跌') addLlm(cb.down, '跌', pct);
        }
      });
    });
    var list = Object.keys(stocks).map(function (k) { return stocks[k]; })
      .filter(function (s) { return (s.llm.n + s.local.n + s.fuse.n) > 0; })
      .sort(function (a, b) { return (b.llm.n + b.local.n + b.fuse.n) - (a.llm.n + a.local.n + a.fuse.n); });
    return { stocks: list, conf: conf };
  }
  function reviewTag(j, pct) {
    if (j === 'hit') return '<span class="review-tag hit">命中</span>';
    if (j === 'miss') return '<span class="review-tag miss">未中</span>';
    /* pct 已有值但仍判 na：说明是震荡 / 中性方向，按口径不参与涨跌命中统计，并非数据未出 */
    if (pct != null) return '<span class="review-tag">不参与统计</span>';
    return '<span class="review-tag">待复盘</span>';
  }
  function reviewPredHtml(pred, kind) {
    if (!pred) return '<span class="review-pred flat">—</span>';
    if (kind === 'llm') return '<span class="review-pred ' + llmDirCls(pred.direction) + '">' + esc(pred.direction) + '</span>';
    if (kind === 'fuse') return '<span class="review-pred ' + (pred.state === '看涨' ? 'up' : (pred.state === '看跌' ? 'down' : 'flat')) + '">' + esc(pred.state) + '</span>';
    return '<span class="review-pred ' + (pred.dir === '偏涨' ? 'up' : (pred.dir === '偏跌' ? 'down' : 'flat')) + '">' + esc(pred.dir) + '</span>';
  }

  /* 旧版快照（v1.12.14 及之前）没有融合字段：用「截至预测日」的日K补算，
     严禁使用预测日之后的行情，否则会把未来信息混进历史预测。补算结果写回存储，只做一次。 */
  function reviewBackfillFuse(date, items) {
    var todo = Object.keys(items).filter(function (sid) {
      var it = items[sid];
      /* v1.12.22：暂定（盘中）条目不做补算：补算基于「截至预测日」的日K，对盘中数据没有意义 */
      return it && !it.provisional && !it.fuse && !it.fuseTried;
    });
    if (!todo.length || !window.AIEngine || !window.Stats || !Stats.evaluateAll) return Promise.resolve(false);
    var limit = (window.AIEngine && AIEngine.KLINE_LIMIT) || 1500;
    return Promise.all(todo.map(function (sid) {
      return ensureKline(sid).then(function (rows) {
        if (!rows || !rows.length) return null;
        var cut = -1;
        for (var k = 0; k < rows.length; k++) { if (rows[k].date === date) { cut = k; break; } }
        if (cut < 0) return null;                       /* 该日不在日K里，无法还原当时行情 */
        var hist = rows.slice(0, cut + 1);
        if (!hist.length) return null;
        var all = Stats.evaluateAll(hist, evalOptionsFor(sid));
        var w = all && all.byId && all.byId.weighted;
        if (!w) return null;
        return AIEngine.run(sid, { rows: hist.slice(-limit), horizons: [1] }).then(function (res) {
          var f = fuseWatchSignal({ state: w.state, score: w.score }, (res && res.nextDay) || null);
          return { sid: sid, trad: { state: w.state, score: w.score }, fuse: { state: f.state, src: f.source, aiDir: f.aiDir } };
        }).catch(function () {
          /* AI 不可用时仍可用综合评分单独构成融合结果（与首页降级行为一致） */
          var f = fuseWatchSignal({ state: w.state, score: w.score }, null);
          return { sid: sid, trad: { state: w.state, score: w.score }, fuse: { state: f.state, src: f.source, aiDir: f.aiDir } };
        });
      }).catch(function () { return null; });
    })).then(function (list) {
      var got = list.filter(Boolean);
      /* 无论成功与否都标记已尝试，避免每次进页面重复请求 */
      todo.forEach(function (sid) { items[sid].fuseTried = true; });
      got.forEach(function (x) {
        items[x.sid].trad = x.trad;
        items[x.sid].fuse = x.fuse;
      });
      /* v1.12.22：写回时按条合并到已存档的当日 items，不整体替换——
         避免把同一交易日里的暂定条目（或本轮未参与补算的条目）覆盖丢 */
      var all = Store.getReviews();
      if (all[date] && all[date].items) {
        got.forEach(function (x) {
          if (all[date].items[x.sid]) {
            all[date].items[x.sid].trad = x.trad;
            all[date].items[x.sid].fuse = x.fuse;
          }
        });
        todo.forEach(function (sid) {
          if (all[date].items[sid]) all[date].items[sid].fuseTried = true;
        });
        Store.saveReviews(all);
      }
      return got.length > 0;
    });
  }

  /* 复盘页：默认展示「已可复盘」的交易日汇总 + 按天明细；无数据时给出明确引导
     v1.12.22：
     - 只有「收盘口径已定稿」(done=true) 的交易日参与汇总统计与命中率；盘中暂定的交易日只列明细分项、标注「暂定」、不进分母；
     - 每只股票的命中标签与明细：暂定条目显示「暂定中」，待复盘显示「待复盘（次日数据未出/停牌）」；
     - 统计卡上方增加暂定提示，避免用户把盘中暂定当作已复盘。 */
  function renderReview() {
    var box = $('#reviewSummary'), list = $('#reviewList');
    if (!box || !list) return;
    renderReviewToolbar();
    if (!window.Review) { box.innerHTML = '<div class="empty">复盘模块未加载。</div>'; list.innerHTML = ''; return; }
    var all = Store.getReviews();
    var dates = Object.keys(all).filter(function (d) { return all[d] && all[d].items && Object.keys(all[d].items).length; }).sort().reverse();
    if (!dates.length) {
      box.innerHTML = '<div class="panel"><div class="empty">还没有复盘数据。<br>每个交易日收盘后会自动为自选股保存当日预测快照；下一个交易日收盘后即可查看命中情况。</div></div>';
      list.innerHTML = '';
      return;
    }
    box.innerHTML = '<div class="loading">正在汇总复盘数据…</div>';
    /* 计算某交易日是否已定稿、暂定条目数（供汇总与明细共用） */
    var dayMeta = {};
    var settledDates = [];
    dates.forEach(function (d) {
      var day = all[d];
      var settledItems = Store.settledReviewItems(day.items);
      var provN = Object.keys(day.items).length - Object.keys(settledItems).length;
      dayMeta[d] = { done: Store.isReviewDayDone(day), settledItems: settledItems, provN: provN };
      if (dayMeta[d].done) settledDates.push(d);
    });
    /* 每个交易日需要各股「下一交易日」的涨跌：按日期分组并行取（暂定条目不取涨跌、不参与判定） */
    var jobs = dates.map(function (d) {
      var secids = dayMeta[d].done ? Object.keys(dayMeta[d].settledItems) : [];
      return Promise.all(secids.map(function (sid) {
        return reviewNextDayPct(sid, d).then(function (p) { return { sid: sid, p: p }; });
      })).then(function (arr) {
        var m = {};
        arr.forEach(function (x) { if (x.p != null) m[x.sid] = x.p; });
        return { date: d, pct: m };
      });
    });
    Promise.all(jobs).then(function (maps) {
      var pctMaps = {};
      maps.forEach(function (m) { pctMaps[m.date] = m.pct; });
      /* 旧快照补算融合方向（仅定稿交易日；暂定条目不补算、不引入未来信息） */
      return Promise.all(settledDates.map(function (d) { return reviewBackfillFuse(d, dayMeta[d].settledItems).catch(function () { return false; }); }))
        .then(function () { return { pctMaps: pctMaps, maps: maps }; });
    }).then(function (ctx) {
      var pctMaps = ctx.pctMaps, maps = ctx.maps;
      /* 只汇总已定稿的交易日 */
      var total = Review.summarizeAll(settledDates.map(function (d) { return { date: d, items: dayMeta[d].settledItems }; }), pctMaps);
      var rt = Review.rates(total);
      /* 是否已有融合数据：看存档字段，而不是「已判定条数」 */
      var fuseStored = 0;
      settledDates.forEach(function (d) {
        Object.keys(dayMeta[d].settledItems).forEach(function (sid) { if (dayMeta[d].settledItems[sid] && dayMeta[d].settledItems[sid].fuse) fuseStored++; });
      });
      var itemN = 0, provDayN = 0, provItemN = 0;
      dates.forEach(function (d) {
        itemN += Object.keys(dayMeta[d].settledItems).length;
        provItemN += dayMeta[d].provN;
        if (!dayMeta[d].done) provDayN++;
      });
      var pendingN = itemN - total.judged;
      var pendingHtml = '';
      if (provDayN) {
        pendingHtml += '<div class="notice-card review-pending review-provisional"><span class="notice-dot"></span><span>有 <b>' + provDayN + '</b> 个交易日仅有盘中暂定快照（' + provItemN + ' 条），暂不纳入命中统计；收盘后会自动重算为收盘口径。</span></div>';
      }
      if (pendingN > 0 || (itemN === 0 && !provDayN)) {
        pendingHtml += '<div class="notice-card review-pending"><span class="notice-dot"></span><span>已存档 <b>' + itemN + '</b> 条自选股预测' +
          (pendingN > 0 && pendingN < itemN ? '，其中 <b>' + pendingN + '</b> 条' : '，') +
          '待下一交易日收盘后自动对照涨跌（在此之前命中率显示「—」属正常）。' +
          '<button class="review-goto" data-action="review-goto-list">查看预测明细 ↓</button></span></div>';
      }
      var settledDayN = settledDates.length;
      box.innerHTML = pendingHtml +
        '<div class="metric-grid">' +
        '<div class="panel stat-card"><div class="stat-label">已定稿交易日</div><div class="stat-value">' + settledDayN + '</div></div>' +
        '<div class="panel stat-card"><div class="stat-label">已复盘预测</div><div class="stat-value">' + total.judged + '</div></div>' +
        '<div class="panel stat-card"><div class="stat-label">融合 · 看涨命中率</div><div class="stat-value up">' + reviewRateText(rt.fuseUp) + '</div>' + reviewRateBar(rt.fuseUp, 'up') + '<div class="stat-label">' + total.fuse.up.n + ' 条</div></div>' +
        '<div class="panel stat-card"><div class="stat-label">融合 · 看跌命中率</div><div class="stat-value down">' + reviewRateText(rt.fuseDown) + '</div>' + reviewRateBar(rt.fuseDown, 'down') + '<div class="stat-label">' + total.fuse.down.n + ' 条</div></div>' +
        '<div class="panel stat-card"><div class="stat-label">大模型 · 涨命中率</div><div class="stat-value up">' + reviewRateText(rt.llmUp) + '</div>' + reviewRateBar(rt.llmUp, 'up') + '<div class="stat-label">' + total.llm.up.n + ' 条</div></div>' +
        '<div class="panel stat-card"><div class="stat-label">大模型 · 跌命中率</div><div class="stat-value down">' + reviewRateText(rt.llmDown) + '</div>' + reviewRateBar(rt.llmDown, 'down') + '<div class="stat-label">' + total.llm.down.n + ' 条</div></div>' +
        '<div class="panel stat-card"><div class="stat-label">本地模型 · 看涨命中率</div><div class="stat-value up">' + reviewRateText(rt.localUp) + '</div>' + reviewRateBar(rt.localUp, 'up') + '<div class="stat-label">' + total.local.up.n + ' 条</div></div>' +
        '<div class="panel stat-card"><div class="stat-label">本地模型 · 看跌命中率</div><div class="stat-value down">' + reviewRateText(rt.localDown) + '</div>' + reviewRateBar(rt.localDown, 'down') + '<div class="stat-label">' + total.local.down.n + ' 条</div></div>' +
        '</div>' +
        '<div class="review-ref">融合预测 = 综合指标加权评分为主 + 本地双模型（XGBoost / LightGBM）为辅（与首页同一口径）；观望不参与统计。只统计收盘口径已定稿的交易日。' +
        (fuseStored ? ('已存档 ' + fuseStored + ' 条融合预测。') : '本版本起开始积累融合预测，更早的交易日没有该数据。') + '</div>' +
        '<div class="review-ref">看涨命中率 = 预测「看涨」且下一交易日收盘涨幅 &gt; 0 的条数 ÷ 有下一交易日收盘数据的看涨条数；看跌命中率同理（&lt; 0）。持平（0%）不算命中，观望 / 震荡 / 中性不参与统计，停牌或次日未收盘显示「待复盘」也不进分母。</div>';
      var ds = reviewDetailStats(settledDates, dayMeta, pctMaps);
      function rvCell(n, hit) { return n ? reviewRateText(hit / n) + ' <small>' + hit + '/' + n + '</small>' : '—'; }
      var confHtml = ['高', '中', '低'].map(function (c) {
        var b = ds.conf[c] || { up: { n: 0, hit: 0 }, down: { n: 0, hit: 0 } };
        return '<div class="rv-conf-row"><span class="rv-conf-lv">' + c + '</span>' +
          '<span class="rv-conf-cell up">' + (b.up.n ? reviewRateText(b.up.hit / b.up.n) + '<small>' + b.up.hit + '/' + b.up.n + '</small>' : '—') + '</span>' +
          '<span class="rv-conf-cell down">' + (b.down.n ? reviewRateText(b.down.hit / b.down.n) + '<small>' + b.down.hit + '/' + b.down.n + '</small>' : '—') + '</span></div>';
      }).join('');
      var stockHtml = ds.stocks.map(function (s) {
        return '<div class="rv-stock-row"><span class="rv-stock-name">' + esc(s.name) + '<small>' + esc(s.code) + '</small></span>' +
          '<span class="rv-cell">' + rvCell(s.llm.n, s.llm.hit) + '</span>' +
          '<span class="rv-cell">' + rvCell(s.local.n, s.local.hit) + '</span>' +
          '<span class="rv-cell">' + rvCell(s.fuse.n, s.fuse.hit) + '</span></div>';
      }).join('');
      box.innerHTML += '<div class="sub-title">按 AI 置信度分层（大模型）</div>' +
        '<div class="panel rv-conf-card">' +
        '<div class="rv-conf-head"><span>置信度</span><span>看涨命中</span><span>看跌命中</span></div>' + confHtml +
        '<div class="rv-hint">置信度来自大模型输出（高 / 中 / 低），只统计有次日涨跌的条目；条目少时仅供参考。</div></div>' +
        '<div class="sub-title">按个股复盘</div>' +
        '<div class="panel rv-stock-card">' +
        (ds.stocks.length
          ? '<div class="rv-stock-head"><span>股票</span><span>大模型</span><span>本地模型</span><span>融合</span></div>' + stockHtml
          : '<div class="empty">暂无已定稿的个股复盘数据</div>') +
        '<div class="rv-hint">每格为命中率与「命中 / 参与统计条数」；按参与统计条数从多到少排列。</div></div>';

      var REVIEW_PAGE = 14;
      var limit = Math.max(REVIEW_PAGE, Number(S.reviewDayLimit) || REVIEW_PAGE);
      var shownDates = dates.slice(0, limit);
      var openMap = S.reviewOpen || (S.reviewOpen = {});
      /* 首次进入默认只展开最新一天，其余折叠，避免存放很多天后首屏被拉得很长 */
      if (!S.reviewOpenInit) { S.reviewOpenInit = true; if (!Object.keys(openMap).length) openMap[dates[0]] = true; }
      var ctlHtml = '<div class="review-list-ctl">' +
        '<label class="review-date-pick">跳到 <select id="reviewDateJump">' + dates.map(function (d) { return '<option value="' + esc(d) + '">' + esc(d) + '</option>'; }).join('') + '</select></label>' +
        '<button class="mini-btn" data-action="review-expand-all">全部展开</button>' +
        '<button class="mini-btn" data-action="review-collapse-all">全部收起</button></div>';
      list.innerHTML = '<div class="sub-title">按交易日（共 ' + dates.length + ' 天，显示最近 ' + shownDates.length + ' 天，点击日期展开/收起）</div>' + ctlHtml + shownDates.map(function (d) {
        var meta = dayMeta[d];
        var itemsShown = all[d].items;
        var s = meta.done ? Review.summarize(meta.settledItems, pctMaps[d] || {}) : { stocks: 0, judged: 0 };
        var pending = s.stocks - s.judged;
        var dayCls, dayTxt;
        if (!meta.done) { dayCls = ' prov'; dayTxt = '盘中暂定'; }
        else if (pending) { dayCls = ''; dayTxt = s.judged ? '部分待复盘' : '待下一交易日'; }
        else { dayCls = ' hit'; dayTxt = '已复盘'; }
        var isOpen = !!openMap[d];
        var head = '<div class="review-day-head" data-action="review-toggle" data-date="' + esc(d) + '" role="button" aria-expanded="' + (isOpen ? 'true' : 'false') + '"><span class="review-day-title"><b>' + esc(d) + '</b> · ' + (meta.done ? s.stocks : Object.keys(itemsShown).length) + ' 只' +
          (meta.done && meta.provN ? ' <small class="review-prov-note">含 ' + meta.provN + ' 条盘中小结</small>' : '') + '</span>' +
          '<span class="review-day-right"><span class="review-tag' + dayCls + '">' + dayTxt + '</span><span class="review-day-arrow" aria-hidden="true">▾</span></span></div>';
        var body = Object.keys(itemsShown).map(function (sid) {
          var it = itemsShown[sid] || {};
          var isProv = !!it.provisional;
          /* 暂定条目：不显示次日涨跌与命中标签；定稿日里的暂定条目同样按暂定展示 */
          var pct = (!isProv && meta.done) ? (pctMaps[d] && pctMaps[d][sid] != null ? Number(pctMaps[d][sid]) : null) : null;
          var parts = [];
          var tagOf = function (j) {
            if (isProv || !meta.done) return '<span class="review-tag prov">暂定</span>';
            return reviewTag(j, pct);
          };
          if (it.llm) parts.push('大模型 ' + reviewPredHtml(it.llm, 'llm') + ' ' + tagOf(Review.judgeLlm(it.llm.direction, pct)));
          if (it.local) parts.push('本地模型 ' + reviewPredHtml(it.local, 'local') + ' ' + tagOf(Review.judgeLocal(it.local.dir, pct)));
          if (it.fuse) parts.push('融合 ' + reviewPredHtml(it.fuse, 'fuse') + ' ' + tagOf(Review.judgeFuse(it.fuse.state, pct)));
          return '<div class="review-row' + (isProv ? ' prov-row' : '') + '">' +
            '<div class="review-row-top"><span class="review-name">' + esc(it.name || sid) + '<small>' + esc(it.code || '') + '</small>' + (isProv ? '<span class="review-tag prov">盘中暂定</span>' : '') + '</span>' +
            '<span class="review-pct ' + (pct == null ? 'flat' : (pct > 0 ? 'up' : (pct < 0 ? 'down' : 'flat'))) + '">' + (isProv || !meta.done ? '暂不判定' : (pct == null ? '次日 —' : '次日 ' + signNum(pct * 100) + '%')) + '</span></div>' +
            '<div class="review-row-preds">' + parts.map(function (x) { return '<span>' + x + '</span>'; }).join('') + '</div></div>';
        }).join('');
        return '<div class="panel review-day' + (isOpen ? '' : ' collapsed') + '" data-review-day="' + esc(d) + '">' + head + (body ? '<div class="review-day-body">' + body + '</div>' : '') + '</div>';
      }).join('') +
        (dates.length > shownDates.length ? '<button class="ghost-btn review-more-btn" data-action="review-more">加载更早的复盘（还有 ' + (dates.length - shownDates.length) + ' 天）</button>' : '');
      var sel = $('#reviewDateJump');
      if (sel) sel.addEventListener('change', function () {
        var jd = sel.value;
        if (!jd) return;
        openMap[jd] = true;
        var idx = dates.indexOf(jd);
        if (idx >= 0 && idx + 1 > limit) S.reviewDayLimit = idx + 1;
        S.reviewScrollTo = jd;
        renderReview();
      });
      if (S.reviewScrollTo) {
        var targetDate = S.reviewScrollTo;
        S.reviewScrollTo = '';
        setTimeout(function () {
          var el = document.querySelector('.review-day[data-review-day="' + targetDate + '"]');
          if (el && el.scrollIntoView) { try { el.scrollIntoView({ behavior: 'smooth', block: 'start' }); } catch (e) { el.scrollIntoView(); } }
        }, 60);
      }
    }).catch(function () {
      box.innerHTML = '<div class="empty">复盘数据读取失败，请下拉刷新后重试。</div>';
      list.innerHTML = '';
    });
  }

  /* ---------- 板块热度 / 龙虎榜 ---------- */
  function heatCached(key, loader) {
    var c = S.heatCache[key];
    if (c && Date.now() - c.ts < 60000) return Promise.resolve(c.data);
    return loader().then(function (data) {
      S.heatCache[key] = { ts: Date.now(), data: data };
      return data;
    });
  }
  function stockRowHtml(row, idx, showAdd) {
    var cls = dirClass(row.pct);
    var sid = esc(row.secid || '');
    return '<div class="heat-item" data-action="detail" data-secid="' + sid + '" data-name="' + esc(row.name) + '" role="button" aria-label="查看' + esc(row.name) + '详情"><div class="heat-item-head">' +
      '<span class="heat-rank">' + (idx + 1) + '</span>' +
      '<span class="heat-name">' + esc(row.name) + ' <span class="stock-code">' + esc(row.code) + '</span></span>' +
      '<span class="heat-pct ' + cls + '">' + signNum(row.pct) + '%</span>' +
      '</div><div class="heat-info"><span>现价 ' + Number(row.price || 0).toFixed(2) + '</span>' +
      '<span>成交额 ' + fmtAmount(row.amount) + '</span>' +
      '<span>换手 ' + (row.turnover || 0).toFixed(2) + '%</span>' +
      (typeof row.netAmt === 'number' && row.netAmt ? '<span>' + (row.netAmt > 0 ? '龙虎榜净买 ' : '龙虎榜净卖 ') + fmtAmount(Math.abs(row.netAmt)) + '</span>' : '') +
      '</div>' +
      (row.billboardReason ? '<div class="heat-reason">上榜原因：' + esc(row.billboardReason) + '</div>' : '') +
      '<div class="heat-actions">' +
      '<button class="mini-btn" data-action="detail" data-secid="' + sid + '" data-name="' + esc(row.name) + '">查看详情</button>' +
      (showAdd ? watchToggleBtn(row.secid || '', row.code, row.name) : '') +
      '</div></div>';
  }
  function renderHeat() {
    var box = $('#heatContent');
    $('#heatTabs').innerHTML =
      '<button class="selector-chip' + (S.heatTab === 'sector' ? ' active' : '') + '" data-action="heat-tab" data-tab="sector">板块热度</button>' +
      '<button class="selector-chip' + (S.heatTab === 'dragon' ? ' active' : '') + '" data-action="heat-tab" data-tab="dragon">龙虎榜 TOP30</button>';
    if (S.heatTab === 'dragon') { renderDragon(box); return; }
    if (S.heatSector) { renderSectorStocks(box); return; }
    renderSectorHeat(box);
  }
  /* v1.16.2：顶部「我的订阅板块」条 HTML，整块重绘与订阅局部更新共用 */
  function mySectorsHtml(subs, rows) {
    var byCode = {};
    (rows || []).forEach(function (r) { byCode[String(r.code)] = r; });
    var myRows = (subs || []).map(function (s) { return byCode[String(s.code)]; }).filter(Boolean);
    return '<div class="panel-title">我的订阅板块（' + (subs || []).length + '）</div>' +
      '<div class="my-sector-row">' + (myRows.length ? myRows.map(function (r) {
        return '<button class="selector-chip" data-action="open-sector" data-code="' + esc(r.code) + '" data-name="' + esc(r.name) + '">' +
          esc(r.name) + ' <b class="' + dirClass(r.pct) + '">' + signNum(r.pct) + '%</b></button>';
      }).join('') : '<span class="hint">当前分类下暂无订阅板块，切换「行业 / 概念」查看</span>') + '</div>' +
      '<p class="hint">收盘后首次打开会汇总推送订阅板块涨跌；星标可取消订阅。</p>';
  }
  function renderSectorHeat(box) {
    box.innerHTML = '<div class="selector-bar">' +
      '<button class="selector-chip' + (S.heatKind === 'industry' ? ' active' : '') + '" data-action="heat-kind" data-kind="industry">行业板块</button>' +
      '<button class="selector-chip' + (S.heatKind === 'concept' ? ' active' : '') + '" data-action="heat-kind" data-kind="concept">概念板块</button></div>' +
      '<div class="loading">正在统计板块涨跌数据…</div>';
    heatCached('sectors_' + S.heatKind, function () { return API.getSectors(S.heatKind); }).then(function (rows) {
      if (S.page !== 'heat' || S.heatTab !== 'sector' || S.heatSector) return;
      if (!rows.length) { box.innerHTML = '<div class="empty">暂无板块数据</div>'; return; }
      /* v1.16.0 板块订阅：订阅星标 + 顶部「我的订阅板块」涨跌条（复用同一份板块数据，零额外请求） */
      var subs = Store.getSectorSubs();
      var subCodes = {};
      subs.forEach(function (s) { if (s && s.code) subCodes[String(s.code)] = 1; });
      var myHtml = subs.length ? '<div class="panel my-sectors" id="mySectorsPanel">' + mySectorsHtml(subs, rows) + '</div>' : '';
      box.innerHTML = myHtml + '<div class="panel" style="padding:0;margin-top:4px">' + rows.map(function (r, i) {
        var cls = dirClass(r.pct);
        var width = Math.min(100, Math.abs(r.pct || 0) / 8 * 100);
        var color = (r.pct || 0) >= 0 ? '#e03131' : '#0f9960';
        var subbed = !!subCodes[String(r.code)];
        return '<div class="heat-item" data-action="open-sector" data-code="' + esc(r.code) + '" data-name="' + esc(r.name) + '">' +
          '<div class="heat-item-head"><span class="heat-rank">' + (i + 1) + '</span>' +
          '<span class="heat-name">' + esc(r.name) + '</span>' +
          '<span class="heat-pct ' + cls + '">' + signNum(r.pct) + '%</span></div>' +
          '<div class="heat-track"><div class="heat-fill" style="width:' + width.toFixed(1) + '%;background:' + color + '"></div></div>' +
          '<div class="heat-info"><span>成交额 ' + fmtAmount(r.amount) + '</span>' +
          (typeof r.upCount === 'number' ? '<span>涨 ' + r.upCount + ' / 跌 ' + (r.downCount || 0) + '</span>' : '') +
          (r.leadName ? '<span>领涨 ' + esc(r.leadName) + ' ' + signNum(r.leadPct) + '%</span>' : '') +
          '<button class="mini-btn sector-star' + (subbed ? ' on' : '') + '" data-action="toggle-sector-sub" data-code="' + esc(r.code) + '" data-name="' + esc(r.name) + '" data-kind="' + esc(S.heatKind) + '">' +
          (subbed ? '★ 已订阅' : '☆ 订阅') + '</button></div></div>';
      }).join('') + '</div><p class="hint">点击板块查看该板块按涨幅倒序排列的前 30 只股票样本。</p>';
    }).catch(function () {
      if (S.page === 'heat') box.innerHTML = '<div class="empty">板块数据暂不可用，请稍后重试。</div>';
    });
  }
  function renderSectorStocks(box) {
    box.innerHTML = '<div class="back-bar"><button class="ghost-btn" data-action="back-heat">返回板块列表</button>' +
      '<strong style="font-size:13px">' + esc(S.heatSector.name) + '</strong></div>' +
      '<div class="loading">正在读取板块成分股…</div>';
    heatCached('sector_' + S.heatSector.code, function () { return API.getSectorStocks(S.heatSector.code, 30); }).then(function (rows) {
      if (S.page !== 'heat' || !S.heatSector) return;
      box.innerHTML = '<div class="back-bar"><button class="ghost-btn" data-action="back-heat">返回板块列表</button>' +
        '<strong style="font-size:13px">' + esc(S.heatSector.name) + ' · 涨幅前 30</strong></div>' +
        '<div class="notice-card"><span class="notice-dot"></span><span>按当日涨幅倒序排列，仅展示数据样本，不代表推荐。加自选由用户主动操作。</span></div>' +
        (rows.length ? '<div class="panel" style="padding:0">' + rows.map(function (r, i) { return stockRowHtml(r, i, true); }).join('') + '</div>' :
          '<div class="empty">该板块暂无成分股数据</div>');
    }).catch(function () {
      if (S.page === 'heat') box.innerHTML = '<div class="empty">成分股数据暂不可用，请稍后重试。</div>';
    });
  }
  function renderDragon(box) {
    var note = '<div class="notice-card"><span class="notice-dot"></span><span>龙虎榜 TOP30 取最近交易日上榜个股，按当日涨幅倒序排列，仅用于数据观察与复盘学习，不代表推荐、不构成投资建议。</span></div>';
    box.innerHTML = note + '<div class="loading">正在读取最近交易日龙虎榜数据…</div>';
    heatCached('dragon', function () { return API.getDragonTiger(30); }).then(function (rows) {
      if (S.page !== 'heat' || S.heatTab !== 'dragon') return;
      box.innerHTML = note +
        (rows.length ? '<div class="panel" style="padding:0">' + rows.map(function (r, i) { return stockRowHtml(r, i, true); }).join('') + '</div>' :
          '<div class="empty">暂无龙虎榜数据</div>');
    }).catch(function () {
      if (S.page === 'heat') box.innerHTML = note + '<div class="empty">龙虎榜数据暂不可用，请稍后重试。</div>';
    });
  }

  /* ---------- AI 统计推演（端侧本地推理） ---------- */
  function fmtPct(v) { return (Number(v) * 100).toFixed(2) + '%'; }
  function fmtSignedPct(v) {
    if (v == null || !isFinite(Number(v))) return '—';
    var n = Number(v) * 100;
    return (n > 0 ? '+' : '') + n.toFixed(2) + '%';
  }
  function fmtInt(n) { return Number(n).toLocaleString('zh-CN'); }
  /* 由 manifest.decision 动态解析参考阈值/排除前缀；1～5 日均为预测周期（不再区分观察期） */
  function aiDecisionInfo(decision) {
    var d = decision || {};
    var all = [1, 2, 3, 4, 5];
    var names = function (arr) { return arr.map(function (h) { return h + '日'; }).join('、'); };
    return {
      all: all,
      active: all,
      inactive: [],
      threshold: Number(d.marginThreshold == null ? 0.5 : d.marginThreshold),
      allNames: names(all),
      activeNames: names(all),
      inactiveNames: '',
      excludePrefixes: (d.excludePrefixes || []).map(String)
    };
  }
  /* 推理结果必须与当前选择的股票和周期一致，避免切换后旧结果串台 */
  function aiResultMatches(r) {
    if (!r || r.secid !== S.aiSecid) return false;
    var want = S.aiHorizons.slice().sort(function (a, b) { return a - b; }).join(',');
    var got = (r.horizons || []).map(function (x) { return x.horizon; }).sort(function (a, b) { return a - b; }).join(',');
    return want === got;
  }
  function aiIntradayNote(intraday, date) {
    if (!intraday) return '';
    return '<div class="ai-intraday">盘中提示：当前处于交易时段，最新一根为 ' + esc(date || '当日') +
      ' 未收盘 K 线，结果仅供参考，收盘后数值可能变化。</div>';
  }
  /* 模型训练与样本外信息（来自 manifest.training） */
  function aiTrainingHtml(training, activeH) {
    if (!training) return '';
    var lines = [], head = [], dr = training.dataRange || [];
    if (dr.length === 2) head.push('训练数据 ' + dr[0] + ' ~ ' + dr[1]);
    if (training.stocks) head.push(fmtInt(training.stocks) + ' 只股票');
    if (training.rows) head.push(fmtInt(training.rows) + ' 行特征样本');
    if (head.length) lines.push(head.join(' · '));
    var fr = training.finalTrain || {};
    var cut = (activeH || []).map(function (h) {
      var t = fr[String(h)];
      if (!t) return '';
      var x = t.xgb || {}, l = t.lgb || {};
      var end = [x.range && x.range[1], l.range && l.range[1]].filter(Boolean).sort().pop();
      var rows = Math.max(Number(x.rows) || 0, Number(l.rows) || 0);
      return end ? (h + '日最终训练截至 ' + end + (rows ? '（' + fmtInt(rows) + ' 行）' : '')) : '';
    }).filter(Boolean);
    if (cut.length) lines.push(cut.join('；'));
    var tr = training.testRange || {}, trs = [];
    (activeH || []).forEach(function (h) {
      var t = tr[String(h)];
      if (!t) return;
      ['xgb', 'lgb'].forEach(function (k) { var rg = t[k]; if (rg && rg.length === 2) trs.push(rg[0], rg[1]); });
    });
    if (trs.length) { trs.sort(); lines.push('样本外测试区间 ' + trs[0] + ' ~ ' + trs[trs.length - 1]); }
    var rg = training.regression;
    if (rg) {
      var rft = rg.finalTrain || {};
      var rEnds = [(rft.xgb && rft.xgb.range) || [], (rft.lgb && rft.lgb.range) || []]
        .map(function (r) { return r[1]; }).filter(Boolean).sort();
      var rRows = Math.max(Number((rft.xgb || {}).rows) || 0, Number((rft.lgb || {}).rows) || 0);
      var rEnd = rEnds.length ? rEnds[rEnds.length - 1] : '';
      if (rEnd) lines.push((rg.horizon || 5) + '日收益回归最终训练截至 ' + rEnd + (rRows ? '（' + fmtInt(rRows) + ' 行）' : ''));
      var rtr = rg.testRange || [];
      if (rtr.length === 2) lines.push('收益回归样本外测试区间 ' + rtr[0] + ' ~ ' + rtr[1]);
      var ro = rg.oos || {};
      var rparts = [];
      if (ro.hit != null) rparts.push('方向命中率 ' + (Number(ro.hit) * 100).toFixed(2) + '%');
      if (ro.ic != null) rparts.push('IC ' + Number(ro.ic).toFixed(3));
      if (ro.dailyIc != null) rparts.push('日截面IC ' + Number(ro.dailyIc).toFixed(3));
      if (ro.mae != null) rparts.push('MAE ' + (Number(ro.mae) * 100).toFixed(2) + '%');
      if (ro.n) rparts.push(fmtInt(ro.n) + ' 股日');
      if (rparts.length) lines.push('收益回归样本外：' + rparts.join(' · '));
    }
    var oos = training.oos || {};
    var oosTxt = (activeH || []).map(function (h) {
      var o = oos[String(h)];
      if (!o) return '';
      var win = Number(o.win), net = Number(o.net);
      return h + '日 胜率 ' + (isFinite(win) ? (win * 100).toFixed(2) + '%' : '—') +
        ' · 均值净收益 ' + (isFinite(net) ? signNum(net * 100, 2) + '%' : '—') +
        (o.n ? ' · ' + fmtInt(o.n) + ' 股日' : '') +
        (o.thr != null ? '（差值阈值 ' + Number(o.thr).toFixed(2) + '）' : '');
    }).filter(Boolean);
    if (oosTxt.length) lines.push('样本外检验：' + oosTxt.join('；'));
    if (!lines.length) return '';
    return '<div class="ai-meta">' + lines.map(function (t) { return '<div>' + esc(t) + '</div>'; }).join('') + '</div>';
  }

  /* 五日收益回归：直接预测未来 5 日收益率，输出「预计涨跌幅」 */
  function aiRegStatLine(training) {
    var rg = training && training.regression;
    if (!rg) return '';
    var ro = rg.oos || {};
    var parts = [];
    if (ro.hit != null) parts.push('样本外方向命中率 ' + (Number(ro.hit) * 100).toFixed(2) + '%');
    if (ro.ic != null) parts.push('IC ' + Number(ro.ic).toFixed(3));
    if (ro.mae != null) parts.push('MAE ' + (Number(ro.mae) * 100).toFixed(2) + '%');
    return parts.join(' · ');
  }

  function aiRegressionCard(r) {
    var g = r && r.regression;
    if (!g || !isFinite(Number(g.value))) return '';
    var v = Number(g.value);
    var cls = v > 0 ? 'up' : (v < 0 ? 'down' : 'flat');
    var dirTxt = v > 0 ? '预计上涨' : (v < 0 ? '预计下跌' : '预计持平');
    var parts = [];
    if (g.xgb != null && isFinite(Number(g.xgb))) parts.push('XGBoost ' + fmtSignedPct(g.xgb));
    if (g.lgb != null && isFinite(Number(g.lgb))) parts.push('LightGBM ' + fmtSignedPct(g.lgb));
    var stats = aiRegStatLine(r.training);
    return '<div class="ai-horizon-card ai-reg-card">' +
      '<div class="ai-horizon-head"><strong>预计未来 ' + esc(g.horizon) + ' 日涨跌幅</strong>' +
      '<span class="ai-signal ' + cls + '">收益回归</span></div>' +
      '<div class="ai-reg-value ' + cls + '">' + fmtSignedPct(v) + '<em>' + dirTxt + '</em></div>' +
      (parts.length ? '<div class="ai-reg-sub">双模型融合：' + esc(parts.join(' · ')) + '</div>' : '') +
      '<div class="ai-status-note">回归模型直接估计未来 ' + esc(g.horizon) + ' 个交易日收益率（固定 ' + esc(g.horizon) + ' 日，不随所选分类周期变化），与三分类模型并行独立训练' +
      (stats ? '（' + esc(stats) + '）' : '') + '；方向命中率接近五成、幅度误差较大，仅作幅度参考，不构成投资建议。</div>' +
      '</div>';
  }

  function aiDirClsOf(dir) { return dir === '涨' ? 'up' : (dir === '跌' ? 'down' : 'flat'); }
  function aiHorizonCard(r) {
    if (r.excluded || !r.proba) {
      return '<div class="ai-horizon-card ai-excluded">' +
        '<div class="ai-horizon-head"><strong>' + r.horizon + ' 日</strong>' +
        '<span class="ai-signal flat">' + esc(r.signal || '不参与') + '</span></div>' +
        '<div class="ai-status-note">该代码按排除规则不参与预测，不输出概率与方向。</div></div>';
    }
    var bars = ['跌', '震荡', '涨'].map(function (label, i) {
      var cls = i === 0 ? 'down' : (i === 2 ? 'up' : 'flat');
      var val = Number(r.proba[i]) || 0;
      return '<div class="ai-prob-row"><span class="ai-prob-label ' + cls + '">' + label + '</span>' +
        '<span class="ai-prob-track"><span class="ai-prob-fill ' + cls + '" style="width:' + Math.max(0, Math.min(100, val * 100)).toFixed(2) + '%"></span></span>' +
        '<span class="ai-prob-val">' + fmtPct(val) + '</span></div>';
    }).join('');
    /* 门槛口径已改为「最高概率」：低于门槛显示信号不明确，并标出倾向与门槛值 */
    var clear = r.clear !== false;
    var gate = Number(r.threshold);
    var maxP = Number(r.maxProba == null ? Math.max.apply(null, r.proba) : r.maxProba);
    var headSig = clear
      ? '<span class="ai-signal ' + aiDirClsOf(r.signal) + '">预计' + esc(r.signal) + '</span>'
      : '<span class="ai-signal unclear">信号不明确</span>';
    var gateLine = '<div class="ai-margin">最高概率 <b class="' + (clear ? 'up' : 'flat') + '">' + fmtPct(maxP) + '</b>' +
      ' · 门槛 ' + fmtPct(gate) + (r.calibrated ? ' · 已概率校准' : '') + '</div>';
    var unclearNote = clear ? '' :
      '<div class="ai-status-note">最高概率未达该方向门槛，判为信号不明确；倾向<b>' + esc(r.lean || '—') +
      '</b>仅作弱参考，不构成方向结论。</div>';
    /* 如实披露：过门槛≠方向可靠。涨/跌类样本外命中率提升有限、覆盖率极低，
       必须把该类自己的历史命中率与覆盖率标出来，不能让整体准确率冒充方向能力。 */
    var oosNote = '';
    var go = r.gateOos;
    if (clear && go && isFinite(go.acc)) {
      var weak = (r.classKey === 'up' || r.classKey === 'down');
      oosNote = '<div class="ai-oos-note' + (weak ? ' weak' : '') + '">该方向历史过门槛命中率 <b>' +
        fmtPct(go.acc) + '</b>' + (go.cover == null ? '' : ' · 出现频率 ' + fmtPct(go.cover)) +
        (weak ? '（样本外提升有限，仅作弱参考）' : '') + '</div>';
    }
    return '<div class="ai-horizon-card' + (clear ? '' : ' ai-unclear') + '">' +
      '<div class="ai-horizon-head"><strong>' + r.horizon + ' 日</strong>' + headSig + '</div>' +
      bars + gateLine + oosNote + unclearNote +
      '</div>';
  }

  /* 二分类「涨 vs 不涨」通道卡片：只讲相对强弱与样本外排序能力，不给买卖建议 */
  /* 二分类通道的样本外提升幅度：Top10% 命中率 - 当日基准命中率。
     实测随周期快速衰减（h1 约 +8pp，h4 仅 +2pp），必须显式标出弱周期，
     否则用户会把长周期的分位排序当成同样可靠。 */
  function aiBinLift(o) {
    if (!o) return null;
    if (o.lift != null && isFinite(Number(o.lift))) return Number(o.lift);
    if (o.topHit != null && o.baseHit != null) return Number(o.topHit) - Number(o.baseHit);
    return null;
  }
  /* 弱：AUC < 0.56 或 提升 < 3pp —— 排序能力已接近噪声 */
  function aiBinWeak(o) {
    if (!o) return false;
    var lift = aiBinLift(o);
    var auc = o.auc == null ? null : Number(o.auc);
    if (auc == null && lift == null) return false;
    return (auc != null && auc < 0.56) || (lift != null && lift < 0.03);
  }

  function aiBinaryCard(r) {
    var b = r && r.binary;
    if (!b || !b.byHorizon) return '';
    var hs = Object.keys(b.byHorizon).map(Number).sort(function (x, y) { return x - y; });
    if (!hs.length) return '';
    var thr = Number(b.upThreshold || 0.015);
    var rows = hs.map(function (h) {
      var it = b.byHorizon[String(h)];
      var o = (b.oos || {})[String(h)] || {};
      var stat = [];
      if (o.auc != null) stat.push('AUC ' + Number(o.auc).toFixed(3));
      if (o.topHit != null && o.baseHit != null) {
        stat.push('每日前10%上涨占比 ' + (Number(o.topHit) * 100).toFixed(1) + '%（基准 ' + (Number(o.baseHit) * 100).toFixed(1) + '%）');
      }
      var lift = aiBinLift(o);
      if (lift != null) stat.push('提升 ' + (lift >= 0 ? '+' : '') + (lift * 100).toFixed(1) + 'pp');
      return '<div class="ai-bin-row' + (aiBinWeak(o) ? ' weak' : '') + '"><span class="ai-bin-h">' + h + ' 日' +
        (aiBinWeak(o) ? '<i class="ai-bin-weak">弱</i>' : '') + '</span>' +
        '<span class="ai-bin-track"><span class="ai-bin-fill" style="width:' + Math.max(0, Math.min(100, Number(it.pUp) * 100)).toFixed(2) + '%"></span></span>' +
        '<span class="ai-bin-val">' + fmtPct(it.pUp) + '</span>' +
        (stat.length ? '<span class="ai-bin-stat">' + esc(stat.join(' · ')) + '</span>' : '') + '</div>';
    }).join('');
    return '<div class="ai-horizon-card ai-bin-card">' +
      '<div class="ai-horizon-head"><strong>上涨概率（涨 vs 不涨 · 已校准）</strong>' +
      '<span class="ai-signal flat">相对强弱</span></div>' +
      rows +
      '<div class="ai-status-note">独立二分类通道：概率指「未来 h 日收益超过 ' + (thr * 100).toFixed(1) +
      '%」的可能性（已按训练先验校正为真实命中率口径），用于同一交易日候选池内的相对强弱排序。样本外检验显示其排序能力强于绝对方向判断能力，' +
      '但提升幅度随周期迅速衰减：1 日最明显，3 日及以后已接近噪声（标注「弱」的周期不建议据此排序）；' +
      '概率高不代表一定上涨，不构成投资建议、不承诺收益。</div>' +
      '</div>';
  }

  /* 相对强弱排序面板（方案4/5）：批量算自选股，按当日横截面分位分档 */
  function aiRankRowsHtml(res) {
    var items = (res && res.items) || [];
    if (!items.length) return '<div class="empty">没有可排序的样本（需至少 260 根日K，且不含排除代码）。</div>';
    if (!res.ranked) {
      return '<div class="empty">同一交易日样本不足 5 只，暂不做分位排序（小样本分位易失真）。' +
        '当前可比较样本 ' + res.n + ' 只。</div>';
    }
    return '<div class="ai-rank-list">' + items.map(function (it) {
      if (it.rank == null) {
        return '<div class="ai-rank-row na"><span class="ai-rank-no">—</span>' +
          '<span class="ai-rank-name">' + esc(it.name || it.code) + '</span>' +
          '<span class="ai-rank-sub">' + esc(it.date || '') + ' 数据日期不同，不参与同日排序</span></div>';
      }
      var binCls = it.bin <= 1 ? 'up' : (it.bin >= res.bins ? 'down' : 'flat');
      var retTxt = it.ret5 == null ? '—' : fmtSignedPct(it.ret5);
      var retBinTxt = it.retBin == null ? '' : '（收益分位第 ' + it.retBin + ' 档）';
      return '<div class="ai-rank-row" data-action="detail" data-secid="' + esc(it.secid) + '" data-tab="kline" data-name="' + esc(it.name || '') + '">' +
        '<span class="ai-rank-no ' + binCls + '">' + it.rank + '</span>' +
        '<span class="ai-rank-name">' + esc(it.name || it.code) + ' <em class="stock-code">' + esc(it.code) + '</em></span>' +
        '<span class="ai-rank-pct">' + fmtPct(it.pUp) + '</span>' +
        '<span class="ai-rank-bin ' + binCls + '">第 ' + it.bin + '/' + res.bins + ' 档</span>' +
        '<span class="ai-rank-sub">5日收益回归 ' + retTxt + retBinTxt + '</span>' +
        '</div>';
    }).join('') + '</div>';
  }

  function aiRankCard() {
    var st = S.aiRank;
    if (!st) return '';
    if (st.busy) {
      return '<div class="ai-horizon-card ai-rank-card"><div class="ai-horizon-head"><strong>自选股相对强弱排序</strong></div>' +
        '<div class="loading">正在逐只本地推理并排序…</div></div>';
    }
    if (st.err) {
      return '<div class="ai-horizon-card ai-rank-card"><div class="ai-horizon-head"><strong>自选股相对强弱排序</strong></div>' +
        '<div class="empty">排序失败：' + esc(st.err) + '</div></div>';
    }
    var res = st.res;
    if (!res) return '';
    var o = res.oos || {};
    var meta = [];
    if (res.date) meta.push('数据截至 ' + res.date);
    meta.push('周期 ' + res.horizon + ' 日');
    meta.push('样本 ' + res.n + ' 只');
    if (o.auc != null) meta.push('样本外 AUC ' + Number(o.auc).toFixed(3));
    if (o.lift != null) meta.push('前10%超额 ' + (Number(o.lift) * 100).toFixed(2) + 'pp');
    return '<div class="ai-horizon-card ai-rank-card">' +
      '<div class="ai-horizon-head"><strong>自选股相对强弱排序</strong>' +
      '<span class="ai-signal flat">第 1 档最强</span></div>' +
      '<div class="ai-rank-meta">' + esc(meta.join(' · ')) + '</div>' +
      aiRankRowsHtml(res) +
      '<div class="ai-status-note">' + esc(res.note || '') + '</div>' +
      '</div>';
  }

  /* ---------- 下个交易日预测（固定 h=1，双模型分别输出 + 共振/分歧） ---------- */
  function aiNdDirTxt(dir) { return dir === '涨' ? '预计上涨' : (dir === '跌' ? '预计下跌' : '预计震荡'); }
  function aiNdConfCls(c) { return c === '高' ? 'high' : (c === '中' ? 'mid' : 'low'); }
  function aiNdProbOf(proba, dir) {
    var arr = proba || [];
    var i = dir === '跌' ? 0 : (dir === '震荡' ? 1 : 2);
    return Number(arr[i]) || 0;
  }
  function aiNdNums(proba) {
    var p = proba || [];
    return '<span class="up">涨 ' + fmtPct(p[2]) + '</span>' +
      '<span class="flat">震荡 ' + fmtPct(p[1]) + '</span>' +
      '<span class="down">跌 ' + fmtPct(p[0]) + '</span>';
  }
  function aiNdSourceText(nd, r) {
    var w = Array.isArray(nd.weights) ? nd.weights : [];
    var parts = ['XGBoost / LightGBM 本地模型推理（次日 1 日三分类模型 xgb_t1 / lgb_t1）'];
    if (w.length >= 2 && isFinite(Number(w[0])) && isFinite(Number(w[1]))) {
      parts.push('融合权重 XGBoost ' + (Number(w[0]) * 100).toFixed(2) + '% / LightGBM ' + (Number(w[1]) * 100).toFixed(2) + '%');
    }
    if (nd.calibrated) parts.push('已 isotonic 概率校准');
    if (r && r.date) parts.push('数据截至 ' + r.date + (r.intraday ? ' 盘中' : ' 收盘'));
    if (r && r.rows) parts.push('窗口 ' + r.rows + ' 根日K');
    if (r && r.featureVersion) parts.push('特征版本 ' + r.featureVersion);
    return parts.join(' · ');
  }
  function aiNdRiskText(nd, r) {
    var t = (r && r.training) || {};
    var o = (t.oos || {})['1'];
    var tr = ((t.testRange || {})['1'] || {});
    var rg = (tr.xgb || tr.lgb || []);
    var range = (rg && rg.length === 2) ? (rg[0] + ' ~ ' + rg[1]) : '';
    var tail = '共振/分歧仅表示两模型方向是否一致，不代表确定性；模型仅基于历史量价统计，不构成任何投资建议。';
    if (!o) return '风险提示：次日涨跌方向为三分类统计判断，历史准确率有限；' + tail;
    var seg = '样本外信号胜率 ' + (Number(o.win) * 100).toFixed(2) + '%';
    if (o.net != null && isFinite(Number(o.net))) seg += '、均值净收益 ' + signNum(Number(o.net) * 100, 2) + '%';
    if (o.n) seg += '（' + fmtInt(o.n) + ' 股日' + (range ? '，测试区间 ' + range : '') + '）';
    var weak = Number(o.win) < 0.5 ? '，胜率不足五成' : '';
    return '风险提示：次日方向为三分类（涨 / 震荡 / 跌）统计判断，' + seg + weak + '；' + tail;
  }
  function aiNdModelRow(name, m) {
    if (!m || !m.proba) return '';
    var cls = aiDirClsOf(m.dir);
    return '<div class="ai-nd-model">' +
      '<div class="ai-nd-mhead"><b>' + esc(name) + '</b>' +
      '<span class="ai-signal ' + cls + '">' + esc(aiNdDirTxt(m.dir)) + '</span>' +
      '<em class="ai-nd-mprob ' + cls + '">' + fmtPct(m.top) + '</em>' +
      '<i class="ai-nd-conf ' + aiNdConfCls(m.confidence) + '">置信度 ' + esc(m.confidence || '—') + '</i></div>' +
      '<div class="ai-nd-mnums">' + aiNdNums(m.proba) + '</div>' +
      '</div>';
  }
  function aiNdHead(nd) {
    var cls = aiDirClsOf(nd.direction);
    var same = !!nd.sameDirection;
    /* 未过 max 门槛时统一按「信号不明确」呈现，方向降级为倾向 */
    var clear = nd.clear !== false;
    var tagCls = !clear ? 'unclear' : (same ? ('same ' + cls) : 'diff');
    var tagTxt = !clear ? '信号不明确' : (nd.resonance || (same ? '共振' : '分歧'));
    var tag = '<span class="ai-nd-tag ' + tagCls + '">' + esc(tagTxt) + '</span>';
    var note;
    if (!clear) {
      note = '最高概率 ' + fmtPct(nd.maxProba == null ? aiNdProbOf(nd.blend && nd.blend.proba, nd.direction) : nd.maxProba) +
        ' 未达该方向门槛 ' + fmtPct(nd.gate) + '，判为信号不明确；倾向' + esc(nd.direction) +
        '仅作弱参考，置信度统一为低。';
    } else if (same) {
      note = '两模型方向一致（' + esc(aiNdDirTxt(nd.xgb && nd.xgb.dir)) + '），综合方向取两模型共识，置信度取两者较低档。';
    } else {
      note = '两模型方向不一致，综合方向取双模型融合概率最高的一类，置信度统一为低。';
    }
    var prob = aiNdProbOf(nd.blend && nd.blend.proba, nd.direction);
    var bigTxt = clear ? aiNdDirTxt(nd.direction) : '信号不明确';
    var bigCls = clear ? cls : 'flat';
    return {
      tag: tag, note: note,
      main: '<div class="ai-nd-main">' +
        '<span class="ai-nd-big ' + bigCls + '">' + esc(bigTxt) + '</span>' +
        '<span class="ai-nd-pct ' + cls + '">' + fmtPct(prob) + '</span>' +
        '<span class="ai-nd-conf ' + aiNdConfCls(nd.confidence) + '">置信度 ' + esc(nd.confidence || '—') + '</span>' +
        '</div>'
    };
  }
  function aiNextDayCard(r) {
    var nd = r && r.nextDay;
    if (!nd || !nd.blend || !nd.xgb || !nd.lgb) return '';
    var h = aiNdHead(nd);
    return '<div class="ai-horizon-card ai-nd-card">' +
      '<div class="ai-horizon-head"><strong>下个交易日预测</strong>' + h.tag + '</div>' +
      h.main +
      '<div class="ai-nd-note">' + h.note + '</div>' +
      '<div class="ai-nd-models">' +
      aiNdModelRow('XGBoost', nd.xgb) +
      aiNdModelRow('LightGBM', nd.lgb) +
      '</div>' +
      '<div class="ai-nd-fuse"><b>双模型融合</b><span class="ai-signal ' + aiDirClsOf(nd.direction) + '">' + esc(aiNdDirTxt(nd.direction)) + '</span>' +
      '<em class="ai-nd-mprob ' + aiDirClsOf(nd.direction) + '">' + fmtPct(aiNdProbOf(nd.blend.proba, nd.direction)) + '</em>' +
      '<div class="ai-nd-mnums">' + aiNdNums(nd.blend.proba) + '</div></div>' +
      '<div class="ai-nd-src">信号来源：' + esc(aiNdSourceText(nd, r)) + '</div>' +
      '<div class="ai-status-note">' + esc(aiNdRiskText(nd, r)) + '</div>' +
      '</div>';
  }

  function renderAI() {
    var box = $('#aiContent');
    if (!box) return;
    var watch = Store.sortWatch(Store.getWatch());
    if (!watch.length) {
      box.innerHTML = '<div class="panel"><div class="empty">还没有自选股，添加后才能做本地统计推演。</div>' +
        '<button class="primary-btn" data-action="open-add">添加股票</button></div>';
      return;
    }
    if (!S.aiSecid || !watch.some(function (s) { return s.secid === S.aiSecid; })) {
      S.aiSecid = S.selected || watch[0].secid;
    }
    var selector = watch.map(function (s) {
      return '<button class="chip-btn ' + (s.secid === S.aiSecid ? 'active' : '') + '" data-action="ai-stock" data-secid="' + esc(s.secid) + '">' + esc(s.name || s.code) + '</button>';
    }).join('');
    var horizonChips = [1, 2, 3, 4, 5].map(function (h) {
      var on = S.aiHorizons.indexOf(h) >= 0;
      return '<button class="chip-btn ' + (on ? 'active' : '') + '" data-action="ai-horizon" data-h="' + h + '">' + h + '日</button>';
    }).join('');
    var result = '';
    if (S.aiBusy) {
      result = '<div class="panel"><div class="loading">正在本地加载模型并计算特征…</div></div>';
    } else if (S.aiError) {
      result = '<div class="panel"><div class="empty">推理失败：' + esc(S.aiError) + '</div></div>';
    } else if (S.aiResult && aiResultMatches(S.aiResult)) {
      var r = S.aiResult;
      var info = aiDecisionInfo(r.decision);
      var hint, summary;
      var dirTxts = (r.horizons || []).map(function (x) { return x.horizon + '日 ' + (x.signal || '—'); });
      if (r.excluded) {
        hint = '该代码（前缀 ' + esc(info.excludePrefixes.join('、') || '排除') + '）按排除规则不参与预测，本地模型不输出概率、预计涨跌幅与方向。';
        summary = '当前自选 ' + watch.length + ' 只 · 该股票不参与预测';
      } else {
        hint = '1～5 日取融合并校准后概率最高的一类（涨 / 震荡 / 跌）；最高概率未达该方向门槛时标注「信号不明确」，不当作方向结论。';
        summary = '当前自选 ' + watch.length + ' 只 · 本次所选周期预测：' + esc(dirTxts.join('、'));
      }
      var f = r.features || {};
      var featHtml = '';
      if (r.features) {
        featHtml = '<div class="ai-feature-strip">关键特征：MA20 ' + fmtPct(f.MA20) + ' · RSI6 ' + Number(f.RSI6).toFixed(2) +
          ' · BOLL ' + Number(f.BOLL).toFixed(3) + ' · 量比 ' + Number(f.VR).toFixed(2) + '</div>';
      }
      var metaActive = (r.horizons && r.horizons.length) ? r.horizons.map(function (x) { return x.horizon; }) : info.active;
      result = '<div class="ai-result-head"><span>' + esc((r.code || '') + ' · ' + (r.date || '')) + '</span>' +
        '<span class="report-meta">' + r.rows + ' 根K线 · 特征版本 ' + esc(r.featureVersion || '') + '</span></div>' +
        aiIntradayNote(r.intraday, r.date) +
        '<div class="ai-hint">' + hint + '</div>' +
        '<div class="ai-watch-summary">' + summary + '</div>' +
        aiNextDayCard(r) +
        (r.horizons || []).map(aiHorizonCard).join('') +
        aiBinaryCard(r) +
        aiRegressionCard(r) +
        featHtml +
        aiTrainingHtml(r.training, metaActive);
    } else {
      result = '<div class="panel"><div class="empty">' +
        (S.aiResult ? '已切换股票或周期，请重新点击「本地推理」。' : '选择股票与周期后，点击「本地推理」开始统计推演。') +
        '</div></div>';
    }
    var rankBusy = !!(S.aiRank && S.aiRank.busy);
    box.innerHTML = '<div class="selector-bar">' + selector + '</div>' +
      '<div class="ai-toolbar"><span class="sub-title-inline">推演周期</span><div class="news-tabs">' + horizonChips + '</div>' +
      '<button class="primary-btn small" data-action="ai-run"' + (S.aiBusy ? ' disabled' : '') + '>' + (S.aiBusy ? '推理中…' : '本地推理') + '</button></div>' +
      result +
      '<div class="ai-toolbar ai-rank-toolbar"><span class="sub-title-inline">相对强弱</span>' +
      '<button class="mini-btn primary" data-action="ai-rank"' + (rankBusy ? ' disabled' : '') + '>' +
      (rankBusy ? '排序中…' : '按自选股排序') + '</button>' +
      '<span class="hint-inline">同一交易日候选池内比较上涨概率分位，不给买卖建议</span></div>' +
      aiRankCard();
  }

  /* ================= 选股（v1.11.0，替换原 AI 推演页） =================
     两级漏斗：全市场列表按价格/成交额粗筛 → 逐股跑「相对低位与入场信号」精筛。
     与详情页面板共用 LowZone.evaluate + Store.getLowZoneCfg，口径完全一致。 */

  function pickCfgNow() {
    if (!S.pickCfg) S.pickCfg = (window.StockPick ? StockPick.cfg(Store.getPickCfg()) : {});
    return S.pickCfg;
  }

  /* 金额输入：允许「5000万」这种写法，统一解析成元 */
  function parseAmountInput(v) {
    var s = String(v == null ? '' : v).trim();
    if (!s) return 0;
    var m = /^([\d.]+)\s*(亿|万|w|W)?$/.exec(s);
    if (!m) return Number(s.replace(/[^\d.]/g, '')) || 0;
    var n = Number(m[1]) || 0;
    if (m[2] === '亿') n *= 1e8;
    else if (m[2] === '万' || m[2] === 'w' || m[2] === 'W') n *= 1e4;
    return Math.round(n);
  }
  function amountToInput(v) {
    v = Number(v) || 0;
    if (v >= 1e8 && v % 1e8 === 0) return (v / 1e8) + '亿';
    if (v >= 1e4 && v % 1e4 === 0) return (v / 1e4) + '万';
    return String(v);
  }

  function pickFilterHtml() {
    var c = pickCfgNow();
    var au = !!S.pickAuction || !!marketState().auction;
    return '<div class="panel pick-filter">' +
      '<div class="pick-f-row">' +
        '<label class="pick-f-label">价格区间</label>' +
        '<div class="pick-f-inline">' +
          '<input class="pick-input" id="pickPriceMin" type="number" inputmode="decimal" step="0.01" min="0" value="' + esc(c.priceMin) + '" placeholder="0">' +
          '<span class="pick-f-dash">~</span>' +
          '<input class="pick-input" id="pickPriceMax" type="number" inputmode="decimal" step="0.01" min="0" value="' + esc(c.priceMax) + '" placeholder="不限">' +
          '<span class="pick-f-unit">元</span>' +
        '</div>' +
      '</div>' +
      '<div class="pick-f-row">' +
        '<label class="pick-f-label">最低成交额</label>' +
        '<div class="pick-f-inline">' +
          '<input class="pick-input wide" id="pickMinAmount" type="text" value="' + esc(amountToInput(c.minAmount)) + '" placeholder="5000万">' +
          '<span class="pick-f-unit">保证流动性</span>' +
        '</div>' +
      '</div>' +
      '<div class="pick-f-row">' +
        '<label class="pick-f-label">股票池</label>' +
        '<div class="pick-f-inline">' +
          '<div class="pick-seg">' +
            '<button class="selector-chip' + (c.pool === 'all' ? ' active' : '') + '" data-action="pick-pool" data-pool="all">全 A</button>' +
            '<button class="selector-chip' + (c.pool === 'watch' ? ' active' : '') + '" data-action="pick-pool" data-pool="watch">仅自选</button>' +
          '</div>' +
        '</div>' +
      '</div>' +
      '<div class="pick-f-row">' +
        '<label class="pick-f-label">精筛上限</label>' +
        '<div class="pick-f-inline">' +
          '<input class="pick-input" id="pickMaxScan" type="number" inputmode="numeric" min="1" max="2000" step="50" value="' + esc(c.maxScan) + '">' +
          '<span class="pick-f-unit">只（' + (au ? '竞价期按代码序' : '按成交额倒序') + '）</span>' +
        '</div>' +
      '</div>' +
      '<div class="pick-f-checks">' +
        '<label class="pick-check"><input type="checkbox" id="pickExcludeSt"' + (c.excludeSt ? ' checked' : '') + '><span>排除 ST / 退市</span></label>' +
        '<label class="pick-check"><input type="checkbox" id="pickShowWatch"' + (c.showWatch ? ' checked' : '') + '><span>同时列出「观察」</span></label>' +
      '</div>' +
      '<div class="pick-f-actions">' +
        '<button class="mini-btn primary" data-action="pick-run"' + (S.pickPhase === 'listing' || S.pickPhase === 'scanning' ? ' disabled' : '') + '>' +
          (S.pickPhase === 'listing' ? '获取全市场…' : (S.pickPhase === 'scanning' ? '筛选中…' : '开始选股')) + '</button>' +
        ((S.pickPhase === 'listing' || S.pickPhase === 'scanning') ? '<button class="mini-btn" data-action="pick-abort">取消</button>' : '') +
        '<button class="mini-btn" data-action="pick-reset">恢复默认</button>' +
      '</div>' +
      '<div class="pick-f-hint">低位阈值与「相对低位与入场信号」面板共用同一套配置，改设置后选股同步生效。</div>' +
      (au ? '<div class="pick-f-hint">当前为集合竞价时段：价格按昨收价筛选，当日成交额门槛暂不生效，9:30 后自动恢复完整口径。</div>' : '') +
      '</div>';
  }

  function pickProgressHtml() {
    var p = S.pickProgress;
    if (S.pickPhase === 'error') {
      return '<div class="panel pick-progress"><div class="pick-err">' + esc(S.pickError || '选股失败') + '</div>' +
        '<div class="pick-f-hint">可稍后重试；若持续失败，多半是数据源在当前网络下不可用。</div></div>';
    }
    if (S.pickPhase === 'listing') {
      return '<div class="panel pick-progress"><div class="loading">正在获取全市场行情列表…</div></div>';
    }
    if (S.pickPhase === 'scanning' && p) {
      var pct = p.total ? Math.min(100, p.scanned / p.total * 100) : 0;
      return '<div class="panel pick-progress">' +
        '<div class="pick-pg-head"><span>逐股判定「相对低位与入场信号」</span><em>' + p.scanned + ' / ' + p.total + '</em></div>' +
        '<div class="pick-pg-track"><div class="pick-pg-fill" style="width:' + pct.toFixed(1) + '%"></div></div>' +
        '<div class="pick-pg-sub">命中 ' + p.found + ' 只 · 当前 ' + esc(p.name || '') + '</div>' +
        '</div>';
    }
    return '';
  }

  function pickStateCls(state, vetoed) {
    if (vetoed) return 'veto';
    if (state === 'confirm') return 'confirm';
    if (state === 'candidate') return 'candidate';
    if (state === 'watch') return 'watch';
    if (state === 'nodata') return 'nodata';
    return 'none';
  }
  /* 状态文案：每个状态都要能从字面看懂，不要求用户去猜「条件成立」到底指什么。
     口径与详情页「相对低位与入场信号」面板一致：低位 + 止跌 + 入场 三项同时满足才算成立。 */
  function pickStateText(it) {
    if (it.vetoed) return '风控否决';
    if (it.state === 'confirm') return '三项全满足';
    if (it.state === 'candidate') return '低位成立·待入场';
    if (it.state === 'watch') return '接近低位';
    if (it.state === 'nodata') return '数据不足';
    return '不在低位';
  }
  /* 状态的一句话解释，紧跟在标签后面，让结论自解释 */
  function pickStateHint(it) {
    if (it.unsupported) return '';
    if (it.vetoed) return '触发风控条件，不参与筛选';
    if (it.state === 'confirm') return '低位/止跌/入场 同时成立';
    if (it.state === 'candidate') return '还需等入场信号确认';
    if (it.state === 'watch') return '低位分未达门槛，继续观察';
    if (it.state === 'none') return '当前不在相对低位区间';
    return '';
  }
  /* 三项判定做成小方块：满足的染主色并带实心点，不满足的留灰。
     数值只写自身（低位分/止跌次数/入场次数），不写「x/门槛」——
     门槛是内部配置项，写成 84.4/60 会被误读成「84.4 分里拿了 60 分」。 */
  function pickChecksHtml(it) {
    if (it.unsupported) return '';
    var items = [
      { k: '低位分', ok: !!it.isLow, val: String(it.score) },
      { k: '止跌', ok: it.stopHits >= it.stopNeed, val: it.stopHits + '/' + it.stopNeed },
      { k: '入场', ok: it.entryHits >= it.entryNeed, val: it.entryHits >= it.entryNeed ? '已确认' : it.entryHits + '/' + it.entryNeed }
    ];
    return '<div class="pick-r-checks">' + items.map(function (x) {
      return '<span class="pick-chk' + (x.ok ? ' ok' : '') + '">' +
        '<i></i>' + esc(x.k) + '<em>' + esc(x.val) + '</em></span>';
    }).join('') + '</div>';
  }

  function pickRowHtml(it, idx) {
    var cls = pickStateCls(it.state, it.vetoed);
    var tags = '<span class="pick-tag ' + cls + '">' + esc(pickStateText(it)) + '</span>';
    if (it.provisional) tags += '<span class="pick-tag prov">盘中暂定</span>';
    var hint = pickStateHint(it);
    return '<div class="pick-row' + (it.vetoed ? ' picked-veto' : '') + (it.unsupported ? ' pick-row-na' : '') +
      '" data-action="detail" data-secid="' + esc(it.secid) +
      '" data-tab="kline" data-name="' + esc(it.name || '') + '">' +
      '<div class="pick-r-top">' +
        '<span class="pick-r-no">' + (idx + 1) + '</span>' +
        '<div class="pick-r-id">' +
          '<span class="pick-r-name">' + esc(it.name || it.code) + '</span>' +
          '<span class="pick-r-code">' + esc(it.code) + '</span>' +
        '</div>' +
        '<div class="pick-r-px">' +
          '<span class="pick-r-pxrow">' +
            '<span class="pick-r-pxlabel">现价</span>' +
            '<span class="pick-r-price ' + dirClass(it.pct) + '">' + (Number(it.price) || 0).toFixed(2) + '</span>' +
          '</span>' +
          '<span class="pick-r-pct ' + dirClass(it.pct) + '">' + signNum(it.pct) + '%</span>' +
        '</div>' +
      '</div>' +
      '<div class="pick-r-tags">' + tags +
        (hint ? '<span class="pick-tag-hint">' + esc(hint) + '</span>' : '') + '</div>' +
      pickChecksHtml(it) +
      '<div class="pick-r-sub">' +
        (it.unsupported ? esc(it.reason || '数据不足')
          : esc(it.reason || '') + ' · 成交额 ' + fmtAmount(it.amount) + ' · 截至 ' + esc(it.date || '--')) +
      '</div>' +
      '<div class="pick-r-ops">' +
        watchToggleBtn(it.secid, it.code, it.name || '') +
        '<button class="mini-btn" data-action="pick-alert" data-secid="' + esc(it.secid) + '" data-code="' + esc(it.code) + '" data-name="' + esc(it.name || '') + '">设低位提醒</button>' +
      '</div>' +
      '</div>';
  }

  /* 粗筛剔除明细：空结果时告诉用户到底卡在哪一关，而不是笼统让「放宽条件」 */
  function pickDropText(coarse) {
    if (!coarse || !coarse.dropped) return '';
    var d = coarse.dropped, parts = [];
    if (d.price) parts.push('价格不符 ' + d.price + ' 只');
    if (d.suspended) parts.push('无有效价/停牌 ' + d.suspended + ' 只');
    if (d.risk) parts.push('ST/退市 ' + d.risk + ' 只');
    if (d.amount) parts.push('成交额不足 ' + d.amount + ' 只');
    if (d.bj) parts.push('北交所 ' + d.bj + ' 只');
    return parts.length ? '粗筛剔除：' + parts.join(' · ') : '';
  }

  function pickResultHtml() {
    if (!S.pickItems) {
      if (S.pickPhase === 'done') {
        var dropNote = pickDropText(S.pickCoarse);
        return '<div class="panel">' +
          (S.pickAuction ? '<div class="pick-h-warn">集合竞价时段 · 价格按昨收价筛选，当日成交额门槛暂不生效；低位判定基于上一交易日收盘日 K。9:30 后自动恢复完整口径。</div>' : '') +
          '<div class="empty">' +
          (S.pickAuction ? '当前条件下没有结果，可放宽价格上限后重试；若仍无结果请 9:30 开盘后再试。' : '没有符合条件的结果。可放宽价格区间或降低成交额门槛后重试。') +
          (dropNote ? '<div class="pick-f-hint">' + esc(dropNote) + '</div>' : '') +
          '</div></div>';
      }
      return '';
    }
    var shown = StockPick.sortItems(StockPick.filterStates(S.pickItems, pickCfgNow()));
    var sm = S.pickSummary || StockPick.summarize(S.pickItems);
    var head = '<div class="panel pick-head">' +
      '<div class="pick-h-line"><b>筛选结果 ' + shown.length + ' 只</b>' +
        '<span class="pick-h-src">' + esc(S.pickSource || '') + (S.pickDelayed ? '（延时行情）' : '') + '</span></div>' +
      '<div class="pick-h-sub">三项全满足 ' + (sm.confirm || 0) + ' · 低位待入场 ' + (sm.candidate || 0) +
        ' · 接近低位 ' + (sm.watch || 0) + ' · 不在低位 ' + (sm.none || 0) +
        ' · 否决 ' + (sm.veto || 0) + ' · 扫描 ' + (S.pickCoarse ? S.pickCoarse.picked.length : 0) + ' 只</div>' +
      (S.pickAuction ? '<div class="pick-h-warn">集合竞价时段 · 价格按昨收价筛选，当日成交额门槛暂不生效，精筛按代码序取前 ' + (S.pickCoarse ? S.pickCoarse.picked.length : pickCfgNow().maxScan) +
        ' 只；低位判定基于上一交易日收盘日 K，非盘中确认信号，9:30 后自动恢复完整口径。该结果仅为历史统计复盘，不构成投资建议。</div>' : '') +
      '<div class="pick-h-note">判定口径：<b>低位</b>（低位分达门槛）+ <b>止跌</b>（出现止跌信号）+ <b>入场</b>（入场信号确认）三项同时成立，才标为「三项全满足」。</div>' +
      (sm.nodata ? '<div class="pick-h-note">「数据不足」指日 K 少于 60 根或行情拉取失败，无法判定相对低位，已排除在筛选结果之外。</div>' : '') +
      (S.pickTruncated ? '<div class="pick-h-warn">全市场按成交额降序取前 ' + (S.pickCoarse ? (S.pickCoarse.total > S.pickCoarse.picked.length ? S.pickCoarse.picked.length : S.pickCoarse.total) : '') +
        ' 只以内做精筛，成交额更低的股票未纳入；如需扩大范围可调高「精筛上限」。</div>' : '') +
      (shown.length ? '<div class="pick-h-ops"><button class="mini-btn" data-action="pick-add-all">三项全满足的加自选</button></div>' : '') +
      '</div>';
    if (!shown.length) {
      return head + '<div class="panel"><div class="empty">当前条件下没有「低位待入场」或「三项全满足」的标的。' +
        '可勾选「同时列出观察」，或放宽价格区间再看。</div></div>';
    }
    return head + '<div class="pick-list">' + shown.map(pickRowHtml).join('') + '</div>';
  }

  /* ================= v1.12.51 强势三连筛 =================
     收盘后三步：① 当日成交额前 N（默认 30）→ ② 放量上涨（涨幅 > 阈值、成交量 > 前 3 日每一天）→ ③ 收盘站稳 MA5 与 MA10。
     与「相对低位入场」互不干扰，靠 pickStrategyBar 切换。 */
  function strongCfg() {
    var s = Store.getSettings().strongPick || {};
    var topN = parseInt(s.topN, 10); if (!(topN > 0)) topN = 30;
    var pctMin = parseFloat(s.pctMin); if (!(pctMin > 0)) pctMin = 5;
    return { topN: Math.max(5, Math.min(100, topN)), pctMin: pctMin };
  }
  function strongFilterHtml() {
    var c = strongCfg();
    return '<div class="panel pick-filter">' +
      '<div class="pick-f-row"><label class="pick-f-label">第 1 步 · 成交额前</label>' +
        '<div class="pick-f-inline"><input class="pick-input" id="strongTopN" type="number" inputmode="numeric" min="5" max="100" step="1" value="' + c.topN + '">' +
        '<span class="pick-f-unit">只（收盘后按当日成交额降序）</span></div></div>' +
      '<div class="pick-f-row"><label class="pick-f-label">第 2 步 · 放量上涨</label>' +
        '<div class="pick-f-inline"><input class="pick-input" id="strongPctMin" type="number" inputmode="decimal" min="0.1" step="0.1" value="' + c.pctMin + '">' +
        '<span class="pick-f-unit">% 以上，且成交量大于前 3 天每一天</span></div></div>' +
      '<div class="pick-f-row"><label class="pick-f-label">第 3 步 · 均线</label>' +
        '<div class="pick-f-inline"><span class="pick-f-unit">收盘价站稳 MA5 与 MA10 之上</span></div></div>' +
      '<div class="pick-f-actions">' +
        '<button class="mini-btn primary" data-action="strong-run"' + (S.strongPhase === 'running' ? ' disabled' : '') + '>' +
          (S.strongPhase === 'running' ? '筛选中…' : '开始强势选股') + '</button>' +
        '<button class="mini-btn" data-action="strong-reset">恢复默认</button>' +
      '</div>' +
      '<div class="pick-f-hint">只在收盘后（15:00 之后）生成，盘中不可用；仅为历史量价统计，不构成投资建议。</div>' +
      '</div>';
  }
  function strongProgressHtml() {
    if (S.strongPhase === 'error') {
      return '<div class="panel pick-progress"><div class="pick-err">' + esc(S.strongError || '选股失败') + '</div>' +
        '<div class="pick-f-hint">可稍后重试；若持续失败，多半是数据源在当前网络下不可用。</div></div>';
    }
    if (S.strongPhase === 'running') {
      var pr = S.strongProgress || {};
      if (pr.phase === 'listing') return '<div class="panel pick-progress"><div class="loading">正在获取全市场行情…</div></div>';
      return '<div class="panel pick-progress"><div class="loading">正在逐只校验成交额前 ' + (pr.total || 30) + ' 只的放量 / 均线条件…</div></div>';
    }
    return '';
  }
  function strongResultHtml() {
    if (!S.strongRes) return '';
    var res = S.strongRes;
    var st = res.steps || {};
    var head = '<div class="panel pick-head">' +
      '<div class="pick-h-line"><b>强势三连筛结果</b><span class="pick-h-src">' + esc(res.source || '') + '</span></div>' +
      '<div class="pick-h-sub">第 1 步成交额前 ' + (st.topN || 0) + ' 只 → 第 2 步放量上涨 ' + (st.volN || 0) + ' 只 → 第 3 步站稳 5/10 日线 ' + (st.maN || 0) + ' 只</div>' +
      '<div class="pick-h-ops">' +
        '<button class="mini-btn primary" data-action="strong-add-final">把入选的 ' + (res.final ? res.final.length : 0) + ' 只加入自选</button>' +
        '<button class="mini-btn" data-action="strong-add-top">把成交额前 ' + (st.topN || 0) + ' 加入自选（成交额Top30分组）</button>' +
        '<button class="mini-btn" data-action="strong-remove-top">一键移出该分组</button>' +
      '</div>' +
      '<div class="pick-h-note">口径：① 收盘后当日成交额前 ' + strongCfg().topN + '；② 当日涨幅 &gt; ' + strongCfg().pctMin + '% 且成交量大于前 3 个交易日成交量；③ 收盘价 ≥ MA5 且 ≥ MA10。仅基于历史量价统计，不构成投资建议。</div>' +
      '</div>';
    var all = res.all || [];
    var topDetails = '';
    if (all.length) {
      topDetails = '<details class="strong-all"><summary>查看成交额前 ' + all.length + ' 只的筛选明细（' + (res.final ? res.final.length : 0) + ' 只通过）</summary>' +
        all.map(function (it, idx) {
          function tag(ok, label) { return '<span class="strong-chk' + (ok ? ' ok' : '') + '">' + (ok ? '✓ ' : '✗ ') + label + '</span>'; }
          return '<div class="strong-all-row"><span class="strong-all-no">' + (idx + 1) + '</span>' +
            '<span class="strong-all-name">' + esc(it.name || it.code) + '<small>' + esc(it.code) + '</small></span>' +
            '<span class="strong-all-pct ' + dirClass(it.pct) + '">' + signNum(it.pct) + '%</span>' +
            '<span class="strong-all-tags">' + tag(it.pctPass, '涨幅') + tag(it.volPass, '放量') + tag(it.maPass, '均线') + '</span></div>';
        }).join('') + '</details>';
    }
    if (!res.final || !res.final.length) {
      return head + topDetails + '<div class="panel"><div class="empty">本轮没有同时满足三步的标的。<br>可放宽涨幅阈值或增大成交额范围后重试。</div></div>';
    }
    return head + topDetails + '<div class="pick-list">' + res.final.map(function (it, idx) {
      return '<div class="pick-row" data-action="detail" data-secid="' + esc(it.secid) + '" data-tab="kline" data-name="' + esc(it.name || '') + '">' +
        '<div class="pick-r-top">' +
          '<span class="pick-r-no">' + (idx + 1) + '</span>' +
          '<div class="pick-r-id"><span class="pick-r-name">' + esc(it.name || it.code) + '</span><span class="pick-r-code">' + esc(it.code) + '</span></div>' +
          '<div class="pick-r-px"><span class="pick-r-pxrow"><span class="pick-r-pxlabel">现价</span>' +
            '<span class="pick-r-price ' + dirClass(it.pct) + '">' + (Number(it.price) || 0).toFixed(2) + '</span></span>' +
            '<span class="pick-r-pct ' + dirClass(it.pct) + '">' + signNum(it.pct) + '%</span></div>' +
        '</div>' +
        '<div class="pick-r-tags"><span class="pick-tag confirm">三连筛通过</span></div>' +
        '<div class="pick-r-sub">成交额 ' + fmtAmount(it.amount) + ' · 成交量 ' + fmtVol(it.volume) + '（大于前 3 日）· 收盘 ' + (Number(it.close) || 0).toFixed(2) +
          ' ≥ MA5 ' + (isFinite(it.ma5) ? it.ma5.toFixed(2) : '--') + ' / MA10 ' + (isFinite(it.ma10) ? it.ma10.toFixed(2) : '--') + ' · 截至 ' + esc(it.date || '--') + '</div>' +
        '<div class="pick-r-ops">' + watchToggleBtn(it.secid, it.code, it.name || '') + '</div>' +
        '</div>';
    }).join('') + '</div>';
  }

  function runStrongPick() {
    if (S.strongPhase === 'running') return;
    if (!window.API || !API.getAllAStocks) { toast('缺少全市场列表接口', '', true); return; }
    var ms = marketState();
    var openNow = !!(ms.cls === 'live' || ms.auction || ms.text === '待开盘' || ms.text === '午间休市');
    if (openNow) { toast('尚未收盘', '「强势三连筛」只在收盘后生成，请在 15:00 之后再试', true); return; }
    var topN = parseInt(($('#strongTopN') || {}).value, 10) || 30;
    topN = Math.max(5, Math.min(100, topN));
    var pctMin = parseFloat(($('#strongPctMin') || {}).value) || 5;
    Store.setSettings({ strongPick: { topN: topN, pctMin: pctMin } });
    S.strongPhase = 'running'; S.strongError = ''; S.strongRes = null;
    S.strongProgress = { phase: 'listing', scanned: 0, total: topN };
    renderPick();
    var token = ++S.strongToken;
    API.getAllAStocks({ maxPages: 6, pz: 6000 }).then(function (res) {
      if (token !== S.strongToken) return null;
      var rows = (res && res.rows) || [];
      if (!rows.length) throw new Error('未取到全市场行情，数据源可能被拦截');
      rows.sort(function (a, b) { return (Number(b.amount) || 0) - (Number(a.amount) || 0); });
      var top = rows.slice(0, topN).map(function (r) {
        return { secid: r.secid, code: r.code, name: r.name, price: Number(r.price) || 0, pct: Number(r.pct) || 0, amount: Number(r.amount) || 0, volume: Number(r.volume) || 0 };
      });
      S.strongRes = { top: top, steps: { topN: top.length, volN: 0, maN: 0 }, final: [], source: res.source || '' };
      S.strongProgress = { phase: 'scanning', scanned: 0, total: top.length };
      renderPick();
      return Promise.all(top.map(function (r) {
        return ensureKline(r.secid).then(function (krows) {
          if (!krows || krows.length < 10) return Object.assign({}, r, { close: NaN, ma5: NaN, ma10: NaN, pctPass: false, volPass: false, maPass: false, pass: false });
          var last = krows[krows.length - 1];
          var close = Number(last.close);
          var vol = Number(last.volume);
          var prev3 = krows.slice(-4, -1).map(function (k) { return Number(k.volume) || 0; });
          var volPass = vol > 0 && prev3.length === 3 && prev3.every(function (v) { return vol > v; });
          var ma5 = 0, ma10 = 0, k;
          for (k = krows.length - 5; k < krows.length; k++) ma5 += Number(krows[k].close) || 0;
          for (k = krows.length - 10; k < krows.length; k++) ma10 += Number(krows[k].close) || 0;
          ma5 /= 5; ma10 /= 10;
          var pctPass = (Number(r.pct) || 0) > pctMin;
          var maPass = isFinite(close) && close >= ma5 && close >= ma10;
          return Object.assign({}, r, { close: close, ma5: ma5, ma10: ma10, pctPass: pctPass, volPass: volPass, maPass: maPass, pass: pctPass && volPass && maPass, date: last.date });
        }).catch(function () {
          return Object.assign({}, r, { close: NaN, ma5: NaN, ma10: NaN, pctPass: false, volPass: false, maPass: false, pass: false });
        });
      })).then(function (list) {
        if (token !== S.strongToken) return;
        var volN = list.filter(function (x) { return x && x.pctPass && x.volPass; }).length;
        var final = list.filter(function (x) { return x && x.pass; });
        S.strongRes.steps = { topN: top.length, volN: volN, maN: final.length };
        S.strongRes.final = final;
        S.strongRes.all = list;
        S.strongPhase = 'done'; S.strongProgress = null;
        renderPick();
        toast('强势三连筛完成', '成交额前 ' + top.length + ' → 放量上涨 ' + volN + ' → 站稳 5/10 日线 ' + final.length + ' 只');
      });
    }).catch(function (e) {
      if (token !== S.strongToken) return;
      S.strongPhase = 'error'; S.strongError = String((e && e.message) || e); S.strongProgress = null;
      renderPick();
    });
  }

  function strongAddFinal() {
    var list = (S.strongRes && S.strongRes.final) || [];
    if (!list.length) { toast('本轮没有入选标的'); return; }
    var added = 0;
    list.forEach(function (r) {
      var has = Store.getWatch().some(function (w) { return w.secid === r.secid; });
      if (!has && Store.addWatch({ secid: r.secid, code: r.code, name: r.name })) added++;
    });
    toast('已加入自选', '入选的 ' + list.length + ' 只已加入自选（新增 ' + added + ' 只）');
  }
  function strongAddTop() {
    var top = (S.strongRes && S.strongRes.top) || [];
    if (!top.length) { toast('请先运行强势三连筛'); return; }
    var added = 0;
    top.forEach(function (r) {
      var have = Store.getWatch().some(function (w) { return w.secid === r.secid; });
      if (!have) { if (Store.addWatch({ secid: r.secid, code: r.code, name: r.name, group: '成交额Top30' })) added++; }
      else Store.setWatchGroup(r.secid, '成交额Top30');
    });
    toast('已加入自选', '成交额Top30 分组共 ' + top.length + ' 只（新增 ' + added + ' 只）');
  }
  function strongRemoveTop() {
    var all = Store.getWatch();
    var hit = all.filter(function (s) { return s.group === '成交额Top30'; });
    if (!hit.length) { toast('自选里没有「成交额Top30」分组的股票'); return; }
    Store.setWatch(all.filter(function (s) { return s.group !== '成交额Top30'; }));
    toast('已移出该分组', '已从自选移除 ' + hit.length + ' 只成交额Top30股票');
  }

  function renderPick() {
    var f = $('#pickFilter'), p = $('#pickProgress'), r = $('#pickResult');
    if (!f) return;
    if (!S.pickStrategyInit) { S.pickStrategyInit = true; S.pickStrategy = Store.getSettings().pickStrategy || 'strong'; }
    var bar = $('#pickStrategyBar');
    if (bar) Array.prototype.forEach.call(bar.querySelectorAll('[data-strategy]'), function (b) {
      b.classList.toggle('active', b.getAttribute('data-strategy') === S.pickStrategy);
    });
    var sub = $('#pickSubTitle'), nt = $('#pickNoticeText');
    if (sub) sub.textContent = S.pickStrategy === 'strong'
      ? '收盘后：成交额前 30 → 放量上涨 → 站稳 5/10 日均线'
      : '价格粗筛 → 相对低位与入场信号精筛';
    if (nt) nt.textContent = S.pickStrategy === 'strong'
      ? '按三步连续筛选：① 收盘后当日成交额前 30；② 只保留放量上涨（成交量大于前 3 日、当日涨幅超过 5%）；③ 收盘价站稳 MA5 与 MA10 之上。仅为历史量价统计，不构成投资建议。'
      : '按价格区间筛出候选后，逐股用「相对低位 + 止跌确认 + 入场确认 + 风控否决」判定。仅为历史量价统计筛选，不预测最低价、不承诺收益。';
    if (S.pickStrategy === 'strong') {
      f.innerHTML = strongFilterHtml();
      if (p) p.innerHTML = strongProgressHtml();
      if (r) r.innerHTML = strongResultHtml();
      /* 结果列表出现/清空会改变页面高度，小火箭的显示条件要跟着重算 */
      requestAnimationFrame(updateRocketTop);
      return;
    }
    f.innerHTML = pickFilterHtml();
    if (p) p.innerHTML = pickProgressHtml();
    if (r) r.innerHTML = pickResultHtml();
    requestAnimationFrame(updateRocketTop);
  }

  /* 只在进度变化时刷新进度条，避免整体重绘导致输入框失焦 */
  function updatePickProgress() {
    var p = $('#pickProgress');
    if (p) p.innerHTML = pickProgressHtml();
  }

  /* 读取表单 → 写回 Store.pickCfg（输入框失焦/点开始时统一采集） */
  function collectPickCfg() {
    var c = pickCfgNow();
    var el;
    if ((el = $('#pickPriceMin'))) c.priceMin = Number(el.value) || 0;
    if ((el = $('#pickPriceMax'))) c.priceMax = Number(el.value) || 0;
    if ((el = $('#pickMinAmount'))) c.minAmount = parseAmountInput(el.value);
    if ((el = $('#pickMaxScan'))) c.maxScan = Number(el.value) || 300;
    if ((el = $('#pickExcludeSt'))) c.excludeSt = !!el.checked;
    if ((el = $('#pickShowWatch'))) c.showWatch = !!el.checked;
    S.pickCfg = StockPick.cfg(c);
    Store.setPickCfg({
      priceMin: S.pickCfg.priceMin, priceMax: S.pickCfg.priceMax, minAmount: S.pickCfg.minAmount,
      maxScan: S.pickCfg.maxScan, excludeSt: S.pickCfg.excludeSt, showWatch: S.pickCfg.showWatch,
      pool: S.pickCfg.pool
    });
    return S.pickCfg;
  }

  /* 执行选股：粗筛 → 精筛。token 防串场，abort 支持取消。 */
  function runPick() {
    if (!window.StockPick || !window.LowZone) { toast('选股组件未就绪'); return; }
    if (S.pickPhase === 'listing' || S.pickPhase === 'scanning') return;
    var c = collectPickCfg();
    var token = ++S.pickToken;
    S.pickAbort = false;
    S.pickItems = null; S.pickSummary = null; S.pickCoarse = null;
    S.pickError = ''; S.pickProgress = null; S.pickAuction = false;
    S.pickPhase = 'listing';
    renderPick();

    var poolPromise;
    if (c.pool === 'watch') {
      var watch = Store.sortWatch(Store.getWatch());
      if (!watch.length) {
        S.pickPhase = 'error'; S.pickError = '还没有自选股，无法按「仅自选」选股。'; renderPick(); return;
      }
      /* 自选池：先刷新一次行情拿到现价，再走同一条精筛路径 */
      poolPromise = API.getQuotes(watch.map(function (s) { return s.secid; })).then(function (quotes) {
        quotes.forEach(function (q) { S.quotes[q.secid] = q; });
        return { rows: StockPick.watchPool(watch, quotes), source: '自选股', delayed: false, truncated: false };
      }).catch(function () {
        /* 行情失败时退回已有本地快照，仍可对自选股做低位判定 */
        return { rows: StockPick.watchPool(watch, Object.keys(S.quotes).map(function (k) { return S.quotes[k]; })), source: '自选股(本地快照)', delayed: false, truncated: false };
      });
    } else {
      if (!API.getAllAStocks) {
        S.pickPhase = 'error'; S.pickError = '当前版本缺少全市场列表接口，请升级后再试。'; renderPick(); return;
      }
      poolPromise = API.getAllAStocks({ maxPages: c.maxPages, pz: 6000 });
    }

    poolPromise.then(function (res) {
      if (token !== S.pickToken) return;
      var rows = (res && res.rows) || [];
      if (!rows.length) throw new Error('未取到全市场行情，数据源可能被拦截');
      var ms = marketState();
      var auctionMode = false;
      /* 集合竞价时段 + 全市场尚无当日价/成交额 → 降级为「昨收价 + 跳过成交额门槛」口径。
         双判定避免时钟不准或数据源异常时误入降级分支；无昨收价可参考时直接明确报错。 */
      if (c.pool !== 'watch' && ms.auction) {
        var liveCnt = 0, prevCnt = 0;
        var sample = Math.min(rows.length, 300);
        for (var ai = 0; ai < sample; ai++) {
          if ((Number(rows[ai].price) || 0) > 0 || (Number(rows[ai].amount) || 0) > 0) liveCnt++;
          if ((Number(rows[ai].prevClose) || 0) > 0) prevCnt++;
        }
        if (liveCnt === 0 && prevCnt > 0) {
          auctionMode = true;
          rows = rows.map(function (r) {
            var cp = {};
            Object.keys(r).forEach(function (k) { cp[k] = r[k]; });
            cp.price = (Number(r.prevClose) || 0) || (Number(r.price) || 0);
            cp.priceIsPrevClose = true;
            cp.amount = 0;
            return cp;
          });
        } else if (liveCnt === 0 && prevCnt === 0) {
          throw new Error('集合竞价尚未产生成交且暂无昨收价参考，请 9:25 后重试');
        }
      }
      S.pickAuction = auctionMode || (c.pool === 'watch' && !!ms.auction);
      S.pickSource = res.source || '';
      S.pickDelayed = !!res.delayed;
      S.pickTruncated = auctionMode ? false : !!res.truncated;
      S.pickTotal = Number(res.total) || 0;
      var cUse = c;
      if (auctionMode) { cUse = StockPick.cfg(c); cUse.skipAmount = true; }
      var coarse = StockPick.coarse(rows, cUse);
      S.pickCoarse = coarse;
      if (!coarse.picked.length) {
        S.pickPhase = 'done';
        S.pickItems = [];
        S.pickSummary = StockPick.summarize([]);
        renderPick();
        return;
      }
      S.pickPhase = 'scanning';
      S.pickProgress = { scanned: 0, total: coarse.picked.length, found: 0, name: '' };
      renderPick();
      var today = Store.dateStr();
      var live = marketState().cls === 'live';
      return StockPick.refine(coarse.picked, {
        ensureKline: function (sid) { return ensureKline(sid); },
        lzCfg: Store.getLowZoneCfg(),
        isLive: live,
        today: today,
        concurrency: 4,
        shouldAbort: function () { return token !== S.pickToken || S.pickAbort; },
        onProgress: function (p) {
          if (token !== S.pickToken) return;
          S.pickProgress = p;
          updatePickProgress();
        }
      }).then(function (out) {
        if (token !== S.pickToken) return;
        S.pickItems = out.items;
        S.pickSummary = StockPick.summarize(out.items);
        S.pickPhase = 'done';
        S.pickProgress = null;
        S.pickTs = Date.now();
        renderPick();
        if (out.aborted) toast('已取消筛选', '已完成 ' + out.scanned + ' 只');
        else if (out.failed) toast('筛选完成（部分失败）', '成功 ' + out.scanned + ' 只，其中 ' + out.failed + ' 只取数失败', true);
      });
    }).catch(function (err) {
      if (token !== S.pickToken) return;
      S.pickPhase = 'error';
      S.pickError = (err && err.message) || '选股失败';
      renderPick();
    });
  }

  function abortPick() {
    if (S.pickPhase !== 'listing' && S.pickPhase !== 'scanning') return;
    S.pickAbort = true;
    S.pickToken++;   // 让在途回调失效
    S.pickPhase = 'idle';
    S.pickProgress = null;
    renderPick();
    toast('已取消筛选');
  }

  /* 结果行的「加自选 / 删自选」已统一走 watchToggle；这里只留批量加自选与设低位提醒 */
  function pickAddAll() {
    var items = S.pickItems || [];
    var shown = StockPick.sortItems(StockPick.filterStates(items, pickCfgNow()))
      .filter(function (it) { return !it.vetoed && it.state === 'confirm'; });
    if (!shown.length) { toast('没有「三项全满足」的标的', '', true); return; }
    var added = 0;
    shown.forEach(function (it) {
      if (Store.addWatch({ secid: it.secid, code: it.code, name: it.name })) {
        added++;
        syncWatchButtons(it.secid);
      }
    });
    toast(added ? '已加入自选' : '均已在自选中', added ? ('新增 ' + added + ' 只') : '没有新增', !added);
    if (added) refreshAll(false);
  }
  function pickSetAlert(secid, code, name) {
    if (!secid) return;
    var alerts = Store.getAlerts();
    var hit = alerts.filter(function (a) { return a.secid === secid; })[0];
    if (hit) {
      if (!hit.lzLevel) {
        Store.setAlerts(alerts.map(function (a) {
          return a.secid === secid ? Object.assign({}, a, { lzLevel: 'candidate', enabled: true }) : a;
        }));
        toast('已开启低位提醒', (name || code) + ' · 候选及以上');
      } else {
        toast('已在低位提醒中', (name || code) + ' · ' + hit.lzLevel, true);
      }
    } else {
      /* 未加自选时先加自选，再挂低位提醒（提醒依附于自选股） */
      if (!Store.addWatch({ secid: secid, code: code, name: name })) {
        toast('写入失败', '本机存储空间不足，请到「我的 → 数据备份与恢复」清理旧快照', true);
        return;
      }
      syncWatchButtons(secid);
      Store.setAlerts(Store.getAlerts().concat([{
        id: 'a' + Date.now() + Math.floor(Math.random() * 1000), secid: secid, code: code, name: name,
        enabled: true, lzLevel: 'candidate', amp: false, quick: false
      }]));
      toast('已设低位提醒', (name || code) + ' · 候选及以上');
      refreshAll(false);
    }
    if (typeof syncNativeAlerts === 'function') syncNativeAlerts();
  }


  /* 相对强弱排序：批量本地推理自选股，按当日横截面分位分档（方案4/5） */
  function runAiRank() {
    if (!window.AIEngine || !window.AIEngine.rankBatch) { toast('推理组件未就绪'); return; }
    if (S.aiRank && S.aiRank.busy) return;
    var watch = Store.sortWatch(Store.getWatch());
    if (!watch.length) { toast('还没有自选股'); return; }
    var token = ++S.aiRankToken;
    S.aiRank = { busy: true, res: null, err: '' };
    if (S.page === 'ai') renderAI();
    var items = watch.map(function (s) { return { secid: s.secid, name: s.name || s.code }; });
    var h = (S.aiHorizons && S.aiHorizons.length) ? Math.min.apply(null, S.aiHorizons) : 1;
    window.AIEngine.rankBatch(items, { horizon: h }).then(function (res) {
      if (token !== S.aiRankToken) return;
      S.aiRank = { busy: false, res: res, err: '' };
    }).catch(function (err) {
      if (token !== S.aiRankToken) return;
      S.aiRank = { busy: false, res: null, err: String(err && err.message || err) };
    }).then(function () {
      if (token !== S.aiRankToken) return;
      if (S.page === 'ai') renderAI();
    });
  }

  function runAI() {
    if (!window.AIEngine || !window.ModelInfer || !window.FeatureEngine) {
      toast('推理组件未就绪', '请确认应用资源完整'); return;
    }
    if (S.aiBusy) return;
    if (!S.aiHorizons.length) { toast('请选择推演周期'); return; }
    var secid = S.aiSecid, horizons = S.aiHorizons.slice();
    var token = ++S.aiToken;
    S.aiBusy = true; S.aiError = ''; S.aiResult = null; renderAI();
    window.AIEngine.run(secid, { horizons: horizons }).then(function (r) {
      if (token !== S.aiToken) return;
      S.aiResult = r;
    }).catch(function (err) {
      if (token !== S.aiToken) return;
      S.aiError = String(err && err.message || err);
    }).then(function () {
      if (token !== S.aiToken) return;
      S.aiBusy = false;
      if (S.page === 'ai') renderAI();
    });
  }

  /* ---------- 详情页 AI 模型研判（端侧本地推理） ---------- */
  function aiMaxProb(v) { return Math.max(Number(v.pDown) || 0, Number(v.pFlat) || 0, Number(v.pUp) || 0); }
  function aiVoteDir(labels) {
    if (!labels.length) return '—';
    var first = labels[0];
    for (var i = 1; i < labels.length; i++) if (labels[i] !== first) return '分歧';
    return first;
  }
  function aiDirCls(dir) { return dir === '涨' ? 'up' : (dir === '跌' ? 'down' : 'flat'); }

  function aiRegressionDetail(res) {
    var g = res && res.regression;
    if (!g || !isFinite(Number(g.value))) return '';
    var v = Number(g.value);
    var cls = v > 0 ? 'up' : (v < 0 ? 'down' : 'flat');
    var parts = [];
    if (g.xgb != null && isFinite(Number(g.xgb))) parts.push('XGBoost ' + fmtSignedPct(g.xgb));
    if (g.lgb != null && isFinite(Number(g.lgb))) parts.push('LightGBM ' + fmtSignedPct(g.lgb));
    var stats = aiRegStatLine(res.training);
    return '<div class="sp-block"><div class="sp-block-title">五日收益回归 · 预计未来 ' + esc(g.horizon) + ' 个交易日涨跌幅</div>' +
      '<div class="ai-reg-detail"><span class="ai-reg-value ' + cls + '">' + fmtSignedPct(v) + '</span>' +
      (parts.length ? '<span class="ai-reg-sub">双模型融合：' + esc(parts.join(' · ')) + '</span>' : '') + '</div>' +
      '<div class="ai-status-note">回归模型直接估计未来 ' + esc(g.horizon) + ' 日收益率（固定 ' + esc(g.horizon) + ' 日，不随所选分类周期变化），与三分类模型并行独立训练' +
      (stats ? '（' + esc(stats) + '）' : '') + '；方向命中率接近五成、幅度误差较大，仅作幅度参考，不构成投资建议。</div></div>';
  }

  /* 详情页：下个交易日预测区块（固定 h=1，与所选分类周期无关） */
  function aiNextDayDetail(res) {
    var nd = res && res.nextDay;
    if (!nd || !nd.blend || !nd.xgb || !nd.lgb) return '';
    var h = aiNdHead(nd);
    function row(name, m) {
      if (!m || !m.proba) return '';
      var cls = aiDirClsOf(m.dir);
      return '<div class="ai-nd-model">' +
        '<div class="ai-nd-mhead"><b>' + esc(name) + '</b>' +
        '<span class="ai-signal ' + cls + '">' + esc(m.dir) + '</span>' +
        '<em class="ai-nd-mprob ' + cls + '">' + fmtPct(m.top) + '</em>' +
        '<i class="ai-nd-conf ' + aiNdConfCls(m.confidence) + '">置信度 ' + esc(m.confidence || '—') + '</i></div>' +
        '<div class="ai-nd-mnums">' + aiNdNums(m.proba) + '</div>' +
        '</div>';
    }
    var b = nd.blend, bcls = aiDirClsOf(nd.direction);
    return '<div class="sp-block"><div class="sp-block-title">下个交易日预测 · 次日涨跌方向</div>' +
      '<div class="ai-nd-detail">' +
      '<div class="ai-nd-dhead">' + h.tag + h.main + '</div>' +
      '<div class="ai-nd-note">' + h.note + '</div>' +
      '<div class="ai-nd-models">' + row('XGBoost', nd.xgb) + row('LightGBM', nd.lgb) + '</div>' +
      '<div class="ai-nd-fuse"><b>双模型融合</b>' +
      '<span class="ai-signal ' + bcls + '">' + esc(aiNdDirTxt(nd.direction)) + '</span>' +
      '<em class="ai-nd-mprob ' + bcls + '">' + fmtPct(aiNdProbOf(b.proba, nd.direction)) + '</em>' +
      '<div class="ai-nd-mnums">' + aiNdNums(b.proba) + '</div></div>' +
      '<div class="ai-nd-src">信号来源：' + esc(aiNdSourceText(nd, res)) + '</div>' +
      '<div class="ai-status-note">' + esc(aiNdRiskText(nd, res)) + '</div>' +
      '</div></div>';
  }

  /* 详情页：下个交易日方向 · 二分类 h1（涨 vs 不涨通道）
     口径：pUp = 次日涨幅超过 upThreshold(默认1.5%) 的真实概率（已按训练先验校正，基准命中率约 23.7%）。
     方向用「相对基准的偏离」映射为 看涨 / 看跌 / 震荡（>=1.25 倍看涨、<=0.75 倍看跌），
     其中「看跌」只表示大涨概率低于同期基准，并非预测股价会下跌。 */
  function aiBinaryNextDayDetail(res) {
    var b = res && res.binary;
    if (!b || !b.byHorizon) return '';
    var bh = b.byHorizon['1'];
    if (!bh || !isFinite(Number(bh.pUp))) return '';
    var pUp = Number(bh.pUp);
    var o = (b.oos && b.oos['1']) || {};
    var base = isFinite(Number(o.baseHit)) ? Number(o.baseHit) : 0.237;
    var top = isFinite(Number(o.topHit)) ? Number(o.topHit) : null;
    var auc = isFinite(Number(o.auc)) ? Number(o.auc) : null;
    var lift = isFinite(Number(o.lift)) ? Number(o.lift) : null;
    var days = o.days || null;
    var thr = isFinite(Number(b.upThreshold)) ? Number(b.upThreshold) : 0.015;
    var ratio = base > 0 ? pUp / base : 1;
    var dir, cls, tone;
    if (ratio >= 1.25) { dir = '看涨'; cls = 'up'; tone = '大涨概率高于同期基准'; }
    else if (ratio <= 0.75) { dir = '看跌'; cls = 'down'; tone = '大涨概率低于同期基准'; }
    else { dir = '震荡'; cls = 'flat'; tone = '接近同期基准'; }
    function br(name, v) {
      if (!isFinite(Number(v))) return '';
      var mcls = Number(v) >= base ? 'up' : 'down';
      return '<div class="ai-bin-mrow"><span>' + esc(name) + '</span>' +
        '<em class="' + mcls + '">' + fmtPct(v) + '</em></div>';
    }
    var stat = [];
    if (auc != null) stat.push('样本外 AUC ' + auc.toFixed(4));
    if (top != null && base > 0) {
      stat.push('顶部信号真涨率 ' + fmtPct(top) + ' vs 基准 ' + fmtPct(base) +
        (lift != null ? '（+' + (lift * 100).toFixed(1) + 'pp）' : ''));
    } else if (base > 0) {
      stat.push('基准涨超 ' + fmtPct(thr) + ' 概率 ' + fmtPct(base));
    }
    if (days) stat.push('测试 ' + days + ' 个交易日');
    return '<div class="sp-block"><div class="sp-block-title">下个交易日方向 · 二分类模型（h1）</div>' +
      '<div class="ai-bin-detail">' +
      '<div class="ai-bin-head">' +
      '<span class="ai-bin-big ' + cls + '">' + dir + '</span>' +
      '<span class="ai-bin-tag ' + cls + '">' + esc(tone) + '</span></div>' +
      '<div class="ai-bin-main"><span class="ai-bin-pup ' + cls + '">涨超 ' + fmtPct(thr) + ' 概率 ' + fmtPct(pUp) + '（已校准）</span>' +
      '<span class="ai-bin-base">同期基准 ' + fmtPct(base) + '</span></div>' +
      '<div class="ai-bin-models">' + br('XGBoost', bh.xgb) + br('LightGBM', bh.lgb) + '</div>' +
      (stat.length ? '<div class="ai-bin-stats">' + esc(stat.join(' · ')) + '</div>' : '') +
      '<div class="ai-status-note">' + esc(b.note || '') +
      ' 概率已按训练先验（平衡样本权重）校正为真实命中率口径。看涨 / 看跌 / 震荡由 pUp 与同期基准的偏离映射（≥1.25 倍看涨、≤0.75 倍看跌）；「看跌」仅表示次日涨超 1.5% 的概率低于同期基准，并非预测股价会下跌。单股次日方向准确率约五成，仅基于历史量价统计，不构成投资建议、不承诺收益。</div>' +
      '</div></div>';
  }

  /* 详情页 AI 研判：只保留二分类 h1（下个交易日涨超 1.5% 概率）+ 传统组合对照。
     三分类 h1~h5 与五日收益回归不在本卡片展示，避免两套"明日方向"口径互相冲突。 */
  function detailAiHtml(res, all) {
    var hs = (res.horizons || []).slice().sort(function (a, b) { return a.horizon - b.horizon; });
    if (!hs.length) return '';
    var info = aiDecisionInfo(res.decision);
    var subLine = 'XGBoost + LightGBM 本地模型推理 · 截至 ' + esc(res.date || '') + (res.intraday ? ' 盘中' : ' 收盘') +
      ' · 窗口 ' + res.rows + ' 根日K · 二分类 h1（次日涨超 1.5% 概率）';
    /* 训练信息只披露全量数据规模：finalTrain/testRange/oos 属三分类与回归口径，不在本卡片展示 */
    var tr = res.training || {};
    var detailTraining = { dataRange: tr.dataRange, stocks: tr.stocks, rows: tr.rows };
    if (res.excluded) {
      return '<div class="signal-panel ai-detail">' +
        '<div class="sp-head"><div><div class="sp-title">AI 模型研判 · 传统组合对照</div>' +
        '<div class="sp-sub">' + subLine + '</div></div>' +
        '<span class="ai-consist flat">不参与预测</span></div>' +
        aiIntradayNote(res.intraday, res.date) +
        '<div class="ai-status-note">该代码（' + esc(res.code || '') + '，前缀 ' + esc(info.excludePrefixes.join('、') || '排除') +
        '）按排除规则不参与预测，本地模型不输出概率与方向；上方传统组合指标仍可参考。</div>' +
        aiTrainingHtml(detailTraining, []) +
        '</div>';
    }
    var trad = all && all.byId && all.byId.weighted ? all.byId.weighted : null;
    var tradState = trad ? normState(trad.state) : '—';
    var strat = (all && all.strategies) ? all.strategies : [];
    var nBull = 0, nBear = 0, nWatch = 0, nCombo = 0;
    strat.forEach(function (s) {
      if (!s || s.id === 'weighted' || s.type === 'weighted') return;
      nCombo++;
      var st = normState(s.state);
      if (st === '看涨') nBull++; else if (st === '看跌') nBear++; else nWatch++;
    });
    var tradNote = trad
      ? ('加权评分 ' + (trad.score > 0 ? '+' : '') + trad.score + ' · 其余 ' + nCombo + ' 组合 看涨 ' + nBull + ' / 看跌 ' + nBear + ' / 观望 ' + nWatch)
      : '暂无传统组合信号';
    return '<div class="signal-panel ai-detail">' +
      '<div class="sp-head"><div><div class="sp-title">AI 模型研判 · 传统组合对照</div>' +
      '<div class="sp-sub">' + subLine + '</div></div></div>' +
      aiIntradayNote(res.intraday, res.date) +
      '<div class="ai-dir-list">' +
      '<div class="ai-dir-row"><span class="ai-dir-name">传统组合指标</span>' +
      '<span class="sp-state sm ' + signalStateClass(tradState) + '">' + esc(tradState) + '</span>' +
      '<span class="ai-dir-note">' + esc(tradNote) + '</span></div>' +
      '</div>' +
      aiBinaryNextDayDetail(res) +
      '<p class="hint">AI 方向取二分类 h1 的「涨超 1.5% 概率」相对同期基准的强弱偏离：高于基准 1.25 倍为看涨、低于 0.75 倍为看跌、其余为震荡；' +
      '看跌仅表示大涨概率低于同期基准，不代表预测下跌。传统组合看涨/看跌为有方向信号，观望视为无方向，仅作对照。' +
      '模型仅基于历史量价统计，不构成投资建议、不承诺收益。</p>' +
      aiTrainingHtml(detailTraining, []) +
      '</div>';
  }

  function loadDetailAI(secid, daily, all) {
    var box = document.getElementById('detailAiCard');
    if (!box) return;
    if (!window.AIEngine || !window.FeatureEngine || !window.ModelInfer) {
      box.innerHTML = '<div class="signal-panel ai-detail"><div class="sp-title">AI 模型研判 · 传统组合对照</div><div class="hint">推理组件未加载，暂不可用。</div></div>';
      return;
    }
    var token = ++S.detailAiToken;
    box.innerHTML = '<div class="signal-panel ai-detail"><div class="sp-title">AI 模型研判 · 传统组合对照</div><div class="loading">正在本地加载二分类 h1 模型并推理…</div></div>';
    /* 用尽量长的历史窗口（上限与 AI 推演页一致），减少 OBV/EMA/ADX 预热偏差 */
    var limit = (window.AIEngine && window.AIEngine.KLINE_LIMIT) || 1500;
    var rows = (daily && daily.length > limit) ? daily.slice(-limit) : daily;
    if (!rows || !rows.length) {
      box.innerHTML = '<div class="signal-panel ai-detail"><div class="sp-title">AI 模型研判 · 传统组合对照</div><div class="hint">缺少日K数据，暂不可用。</div></div>';
      return;
    }
    window.AIEngine.run(secid, { rows: rows, horizons: [1] }).then(function (res) {
      if (token !== S.detailAiToken) return;
      var cur = document.getElementById('detailAiCard');
      if (!cur || S.detailSecid !== secid) return;
      cur.innerHTML = detailAiHtml(res, all);
    }).catch(function (err) {
      if (token !== S.detailAiToken) return;
      var cur = document.getElementById('detailAiCard');
      if (!cur || S.detailSecid !== secid) return;
      cur.innerHTML = '<div class="signal-panel ai-detail"><div class="sp-title">AI 模型研判 · 传统组合对照</div><div class="empty">本地推理失败：' + esc(String(err && err.message || err)) + '</div></div>';
    });
  }

  /* ================= AI 综合预测（大模型，1.7.8 内置配置）：详情页卡片置于 AI 模型研判之上 ================= */
  function llmRound(v, d) { var n = Number(v); return isFinite(n) ? Number(n.toFixed(d == null ? 4 : d)) : null; }
  function llmDirWord(d) { return d === '涨' ? '上涨' : (d === '跌' ? '下跌' : '震荡'); }
  function llmDirCls(d) { return d === '涨' ? 'up' : (d === '跌' ? 'down' : 'flat'); }
  function llmConfCls(c) { return c === '高' ? 'high' : (c === '中' ? 'mid' : 'low'); }
  function fmtDateTime(ts) {
    var d = new Date(ts || 0), p = function (n) { return n < 10 ? '0' + n : '' + n; };
    return p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
  }
  function llmQuotaLine() {
    if (!window.LlmJudge) return '';
    var cfg = null;
    try { cfg = LlmJudge.getConfig(); } catch (e) {}
    var q = LlmJudge.quota(cfg && cfg.model);
    /* v1.12.50：免费模型不再展示「免费模型 · 不计次数、不计估算」字样，只保留月度估算金额 */
    if (q.freeModel) return '本月估算 ¥' + q.monthCost.toFixed(2) + '/' + Math.round(q.monthBudget);
    return '今日剩余 ' + q.dayLeft + '/' + q.dayLimit + ' 次 · 本月估算 ¥' + q.monthCost.toFixed(2) + '/' + Math.round(q.monthBudget);
  }
  function llmKeyNow(st) {
    if (!window.LlmJudge || !st) return '';
    var cfg = LlmJudge.getConfig();
    return LlmJudge.cacheKey({
      secid: st.secid, date: st.date, intraday: st.intraday, model: cfg.model,
      promptVersion: LlmJudge.PROMPT_VERSION, modelVersion: st.modelVersion || 'na'
    });
  }
  /* 跨交易日沿用：同股同口径、生成于今天或上一交易日的结果，交易日变了也直接展示。
     判定按交易日而非自然日：周末与节假日不产生新交易日，周五生成的结果到下周一仍然有效，
     再下一个交易日（如周二）才需要重新生成。 */
  function llmCarryHit(st) {
    if (!window.LlmJudge || !st || !LlmJudge.carryCache) return null;
    var cfg = LlmJudge.getConfig();
    return LlmJudge.carryCache({
      secid: st.secid, model: cfg.model,
      promptVersion: LlmJudge.PROMPT_VERSION, modelVersion: st.modelVersion || 'na'
    });
  }
  function llmPendingMap() { if (!S.llmPending) S.llmPending = {}; return S.llmPending; }

  function llmBaseBrief(st) {
    var b = st && st.base;
    if (!b) return '';
    if (b.excluded) return '<div class="llm-base"><div class="llm-base-title">本地模型基准信号（不消耗 token）</div><div class="llm-base-row">· 该代码不参与本地模型预测，综合判断仅依据行情、指标与资讯</div></div>';
    var parts = [];
    if (b.nextDay) parts.push('次日模型方向 <b class="' + llmDirCls(b.nextDay.direction) + '">' + esc(b.nextDay.direction) + '</b>（' + esc(b.nextDay.resonance) + ' · 置信度' + esc(b.nextDay.confidence) + '）');
    if (b.regression) {
      var rdir = b.regression.value > 0 ? '涨' : (b.regression.value < 0 ? '跌' : '震荡');
      parts.push('未来 ' + b.regression.horizon + ' 日预计涨跌幅 <b class="' + llmDirCls(rdir) + '">' + fmtSignedPct(b.regression.value) + '</b>');
    }
    var w = st.all && st.all.byId && st.all.byId.weighted;
    if (w) parts.push('综合加权评分 <b>' + (w.score > 0 ? '+' : '') + w.score + '（' + esc(normState(w.state)) + '）</b>');
    if (!parts.length) return '';
    return '<div class="llm-base"><div class="llm-base-title">本地模型基准信号（不消耗 token）</div>' +
      parts.map(function (p) { return '<div class="llm-base-row">· ' + p + '</div>'; }).join('') + '</div>';
  }

  function llmHeadHtml(fromCache, st) {
    var from = st && st.from;
    var badge = (from === 'cache' || fromCache) ? '<span class="llm-tag cache">缓存</span>' :
      (from === 'carry' ? '<span class="llm-tag carry">沿用</span>' :
        ((st && st.phase === 'result') ? '<span class="llm-tag fresh">已生成</span>' : ''));
    return '<div class="sp-head"><div><div class="sp-title">AI 综合预测</div>' +
      '<div class="sp-sub">大模型 + 本地双模型 / 技术指标 / 资讯公告 · 下个交易日方向</div></div>' + badge + '</div>';
  }

  function llmResultHtml(st) {
    var r = st.result, m = st.meta || {};
    var cfg = window.LlmJudge ? LlmJudge.getConfig() : { model: '' };
    var modelName = (m && m.model) || cfg.model || '';
    var when = m && m.ts ? fmtDateTime(m.ts) : '';
    var fromCache = st.from === 'cache';
    var fromCarry = st.from === 'carry';
    /* 沿用时展示的必须是那条结果自己的交易日与口径，不能套用今天的日期 */
    var asOf = (fromCarry && m && m.date) ? m.date : (st.date || (m && m.date) || '');
    var sess = (fromCarry ? !!(m && m.intraday) : st.intraday) ? '盘中' : '收盘';
    var html = '<div class="signal-panel llm-card">' + llmHeadHtml(fromCache, st) +
      '<div class="llm-dhead"><span class="llm-dir ' + llmDirCls(r.direction) + '">' + esc(llmDirWord(r.direction)) + '</span>' +
      '<span class="llm-conf ' + llmConfCls(r.confidence) + '">置信度 ' + esc(r.confidence) + '</span>' +
      '<span class="llm-date">数据截至 ' + esc(asOf) + ' ' + sess + '</span></div>' +
      '<div class="llm-summary">' + esc(r.summary) + '</div>';
    if (r.basis && r.basis.length) {
      html += '<div class="llm-sec"><div class="llm-sec-title">判断依据</div><ul class="llm-list">' +
        r.basis.map(function (b) { return '<li>' + esc(b) + '</li>'; }).join('') + '</ul></div>';
    }
    if (r.risks && r.risks.length) {
      html += '<div class="llm-sec"><div class="llm-sec-title">主要风险</div><ul class="llm-list risk">' +
        r.risks.map(function (b) { return '<li>' + esc(b) + '</li>'; }).join('') + '</ul></div>';
    }
    if (st.lastErr) html += '<div class="llm-err">重新生成失败：' + esc(st.lastErr) + '（当前展示的仍是上一次结果）</div>';
    var qres = window.LlmJudge ? LlmJudge.quota(cfg.model) : { blocked: '' };
    var blkRes = st.blocked || qres.blocked;
    if (blkRes) html += '<div class="llm-err">' + (blkRes === 'day'
      ? '今日调用次数已用完（每设备每日 ' + LlmJudge.DAILY_LIMIT + ' 次），明日 0 点重置；以上为已生成结果，仍可继续查看。'
      : '本月 token 预算（' + LlmJudge.MONTHLY_BUDGET + ' 元）已用完，下月 1 日重置；以上为已生成结果，仍可继续查看。') + '</div>';
    html += '<div class="llm-actions"><button class="ghost-btn" data-action="llm-regen" data-secid="' + esc(st.secid) + '"' + (blkRes ? ' disabled' : '') + '>重新生成</button>' +
      '<span class="llm-quota">' + esc(llmQuotaLine()) + '</span></div>';
    html += '<div class="llm-meta">大模型 ' + esc(modelName) + (when ? ' · 生成于 ' + esc(when) : '') +
      (fromCarry ? ' · 沿用上次结果（生成于 ' + esc(fmtDateTime(m && m.ts)) + '，本交易日尚未重新生成；下一个交易日起需重新生成）'
        : (fromCache ? ' · 缓存结果（同股同日同口径不重复调用，不耗 token 与次数）' : '')) + '</div></div>';
    return html;
  }

  function llmCardHtml() {
    var st = S.llmState;
    if (!st) return '';
    if (!window.LlmJudge) return '<div class="signal-panel llm-card">' + llmHeadHtml(false, st) + '<div class="llm-err">AI 综合预测模块未加载，暂不可用。</div></div>';
    var cfg = LlmJudge.getConfig();
    var hasKey = !!cfg.apiKey;
    if (st.phase === 'result' && st.result) return llmResultHtml(st);
    var body = '';
    if (st.phase === 'running') {
      /* v1.12.49：调用中只显示「生成中…」，不再展示重试/切换数据源的中间进度提示 */
      body = '<div class="llm-running"><span class="llm-spin"></span><span>' + ('生成中… ' +
        (llmNative() ? '可离开本页或切到后台，完成后会通过系统通知提示；' : '') + '请稍候（约 5~20 秒）') + '</span></div>' + llmBaseBrief(st);
    } else if (st.phase === 'error') {
      body = '<div class="llm-err">调用失败：' + esc(st.err || '未知错误') + '</div>' +
        '<div class="llm-err-hint">请检查网络后点「重试」；失败不会消耗调用次数。</div>' +
        '<div class="llm-actions"><button class="primary-btn small" data-action="llm-run" data-secid="' + esc(st.secid) + '">重试</button>' +
        '<span class="llm-quota">' + esc(llmQuotaLine()) + '</span></div>' + llmBaseBrief(st);
    } else {
      var main;
      var blk = st.blocked || LlmJudge.quota(cfg.model).blocked;
      if (!hasKey) {
        main = '<div class="llm-err">大模型服务尚未配置（内置密钥缺失），暂不可调用。</div>';
      } else if (!st.baseReady) {
        main = '<div class="llm-running"><span class="llm-spin"></span><span>正在准备本地模型基准信号…</span></div>';
      } else if (blk) {
        main = '<div class="llm-err">' + (blk === 'day'
          ? '今日调用次数已用完（每设备每日 ' + LlmJudge.DAILY_LIMIT + ' 次），明日 0 点重置。'
          : '本月 token 预算（' + LlmJudge.MONTHLY_BUDGET + ' 元）已用完，下月 1 日重置。') + '</div>';
      } else {
        main = '<div class="llm-intro">结合本地双模型次日预测、技术指标、传统组合评分与近期新闻公告，由大模型综合给出下个交易日涨 / 震荡 / 跌判断。不预生成、不批量，仅在点击时调用一次。</div>';
      }
      body = main + '<div class="llm-actions"><button class="primary-btn small" data-action="llm-run" data-secid="' + esc(st.secid) + '"' +
        ((!hasKey || blk || !st.baseReady) ? ' disabled' : '') + '>AI 综合预测</button>' +
        '<span class="llm-quota">' + esc(llmQuotaLine()) + '</span></div>' + llmBaseBrief(st);
    }
    return '<div class="signal-panel llm-card">' + llmHeadHtml(false, st) + body + '</div>';
  }

  function renderLlmCard() {
    var box = document.getElementById('detailLlmCard');
    if (!box) return;
    var st = S.llmState;
    if (!st || S.detailSecid !== st.secid) { box.innerHTML = ''; return; }
    box.innerHTML = llmCardHtml();
  }

  function llmApplyEntry(entry, st, from) {
    if (!st || !entry || !entry.result) return;
    st.phase = 'result'; st.result = entry.result; st.meta = entry; st.from = from || 'cache';
    st.err = ''; st.lastErr = ''; st.blocked = ''; st.runningKey = '';
    /* 沿用旧结果时保留本次（今日）缓存键，避免把昨天的键写回状态影响后续重新生成判断 */
    if (from !== 'carry') st.key = entry.key || st.key;
    renderLlmCard();
  }

  function pullNativeStored(st, key) {
    ensureLlmNativeListener();
    llmNativeCall('getStored', { key: key }).then(function (r) {
      if (!r || !r.found || !r.entry) return;
      if (S.llmState !== st || !st.baseReady) return;
      if (LlmJudge.getCache(key)) return;
      var res = LlmJudge.parseResult(r.entry.content);
      if (!res) return;
      var cfg = LlmJudge.getConfig();
      /* 该结果由原生层后台任务产生（预留次数在当时已完成），这里只补记 token 估算，不重复计次数 */
      LlmJudge.settle(cfg.model, r.entry.usage || null, true);
      var e = { key: key, result: res, ts: r.entry.ts || Date.now(), model: cfg.model, date: st.date, intraday: st.intraday,
        secid: st.secid, name: r.entry.name || st.name, code: r.entry.code || st.code, usage: r.entry.usage || null };
      LlmJudge.setCache(key, e);
      llmApplyEntry(e, st, 'fresh');
    }).catch(function () {});
  }

  /* 相对低位面板初始化：算四态结论 + 历史表现，异步填充，不阻塞 K 线首绘 */
  var _lowZoneToken = 0;
  function initDetailLowZone(secid, period, daily) {
    var box = document.getElementById('detailLowZone');
    if (!box) return;
    if (!window.LowZone) { box.innerHTML = ''; return; }
    var token = ++_lowZoneToken;
    box.innerHTML = '<div class="chart-card lz-card"><div class="lz-head"><div class="lz-title">相对低位与入场信号</div></div>' +
      '<div class="loading">正在判定相对低位…</div></div>';
    var rows = (daily && daily.length) ? daily : null;
    var ready = rows ? Promise.resolve(rows)
      : ((window.API && API.getKline) ? API.getKline(secid, 1500).catch(function () { return null; }) : Promise.resolve(null));
    ready.then(function (list) {
      if (token !== _lowZoneToken) return;
      if (!list || !list.length) {
        if (box = document.getElementById('detailLowZone')) {
          box.innerHTML = '<div class="chart-card lz-card"><div class="chart-title">相对低位与入场信号</div>' +
            '<div class="empty">暂无可用的日K线数据，无法判定相对低位</div></div>';
        }
        return;
      }
      /* 盘中未收盘时只给「暂定」态，收盘后才算确认 */
      var intraday = marketState().cls === 'live' && String(list[list.length - 1].date) === Store.dateStr();
      var res = null;
      try { res = LowZone.evaluate(list, { intraday: intraday }); } catch (e) { res = null; }
      if (!res) {
        if (box = document.getElementById('detailLowZone')) {
          box.innerHTML = '<div class="chart-card lz-card"><div class="chart-title">相对低位与入场信号</div>' +
            '<div class="empty">判定过程出错，请稍后重试</div></div>';
        }
        return;
      }
      /* 历史表现：只在有样本时才算，避免每次进详情都跑一遍长循环 */
      try { res.bt = LowZone.backtest(list, {}); } catch (e) { res.bt = null; }
      if (token !== _lowZoneToken) return;
      if (box = document.getElementById('detailLowZone')) box.innerHTML = lowZonePanelHtml(res, secid);
      S.lowZoneResult = S.lowZoneResult || {};
      S.lowZoneResult[secid] = res;
      /* 图上标注需要在算出结果后刷新一次 */
      try { redrawDetailKline(periodKlineRows(secid, S.klineView.period || 'day')); } catch (e) {}
    }).catch(function () {
      if (token !== _lowZoneToken) return;
      var el = document.getElementById('detailLowZone');
      if (el) el.innerHTML = '<div class="chart-card lz-card"><div class="chart-title">相对低位与入场信号</div>' +
        '<div class="empty">判定失败，请稍后重试</div></div>';
    });
  }

  function initDetailLlm(secid, period, daily, q, all) {
    var token = ++S.detailLlmToken;
    var box = document.getElementById('detailLlmCard');
    if (!box) return;
    q = q || S.quotes[secid] || null;
    var stock = Store.getWatch().filter(function (s) { return s.secid === secid; })[0] || {};
    var st = {
      secid: secid, period: period, phase: 'idle', date: '', intraday: false, modelVersion: 'na',
      baseReady: false, base: null, all: all || null, q: q, daily: daily || null,
      result: null, meta: null, from: 'none', err: '', lastErr: '', blocked: '', runningKey: '', key: '',
      code: (q && q.code) || stock.code || String(secid || '').split('.')[1] || '',
      name: (q && q.name) || stock.name || ''
    };
    S.llmState = st;
    renderLlmCard();
    /* 交易日历用于判定「跨交易日沿用」，尽早开始加载，避免判定时还没就绪退回自然日口径 */
    if (window.LlmJudge && LlmJudge.preloadTradeCalendar) { try { LlmJudge.preloadTradeCalendar(); } catch (e) {} }
    if (!window.AIEngine) { st.baseReady = true; renderLlmCard(); return; }
    var ready = (daily && daily.length) ? Promise.resolve(daily)
      : ((window.API && API.getKline) ? API.getKline(secid, AIEngine.KLINE_LIMIT || 1500).catch(function () { return null; }) : Promise.resolve(null));
    ready.then(function (rows) {
      if (token !== S.detailLlmToken || S.llmState !== st) return;
      if (!rows || !rows.length) { st.baseReady = true; renderLlmCard(); return; }
      st.daily = rows;
      st.date = rows[rows.length - 1].date || '';
      st.intraday = marketState().cls === 'live' && st.date === Store.dateStr();
      if (!st.all && window.Stats && Stats.evaluateAll) { try { st.all = Stats.evaluateAll(rows, evalOptionsFor(secid)); } catch (e) {} }
      renderLlmCard();
      return window.AIEngine.init().then(function (manifest) {
        if (token !== S.detailLlmToken || S.llmState !== st) return;
        st.modelVersion = (manifest && manifest.generatedAt) || 'na';
        var limit = AIEngine.KLINE_LIMIT || 1500;
        var use = rows.length > limit ? rows.slice(-limit) : rows;
        return window.AIEngine.run(secid, { rows: use, horizons: [1] }).then(function (res) {
          if (token !== S.detailLlmToken || S.llmState !== st) return;
          st.base = res; st.baseReady = true;
          st.date = res.date || st.date; st.intraday = !!res.intraday;
          var key = llmKeyNow(st); st.key = key;
          var hit = window.LlmJudge ? LlmJudge.getCache(key) : null;
          if (hit) { llmApplyEntry(hit, st, 'cache'); }
          else {
            /* 交易日已变（次日打开）但上次结果仍在沿用窗口内 → 直接展示，不打扰用户 */
            var carry = llmCarryHit(st);
            if (carry) { llmApplyEntry(carry, st, 'carry'); }
            else { renderLlmCard(); if (llmNative() && window.LlmJudge) pullNativeStored(st, key); }
          }
        }).catch(function () {
          if (token === S.detailLlmToken && S.llmState === st) { st.baseReady = true; renderLlmCard(); }
        });
      });
    }).catch(function () {
      if (token === S.detailLlmToken && S.llmState === st) { st.baseReady = true; renderLlmCard(); }
    });
  }

  /* 端侧数据摘要（压缩后给大模型：行情 + 近5日走势 + 37 特征 + 模型输出 + 传统评分 + 新闻/公告标题 + 市场环境） */
  function llmQuoteInfo(st) {
    var q = st.q || (S.quotes && S.quotes[st.secid]) || null;
    if (!q) return null;
    var out = {
      price: llmRound(q.price, 2), prevClose: llmRound(q.prevClose, 2), open: llmRound(q.open, 2),
      high: llmRound(q.high, 2), low: llmRound(q.low, 2), pct: llmRound(q.pct, 2), change: llmRound(q.change, 2),
      turnoverRatePct: llmRound(q.turnover, 2), volumeRatio: llmRound(q.volRatio, 2), amplitudePct: llmRound(q.amplitude, 2),
      amountYi: llmRound((Number(q.amount) || 0) / 1e8, 2)
    };
    Object.keys(out).forEach(function (k) { if (out[k] == null || out[k] === 0 && k === 'prevClose') { if (out[k] == null) delete out[k]; } });
    return out;
  }
  function llmKlineInfo(rows) {
    if (!rows || rows.length < 21) return null;
    var n = rows.length, c = Number(rows[n - 1].close);
    function ret(k) { var p = rows[n - 1 - k]; return p ? llmRound((c / Number(p.close) - 1) * 100, 2) : null; }
    var win = rows.slice(-60), hi = -Infinity, lo = Infinity;
    win.forEach(function (r) { hi = Math.max(hi, Number(r.high) || Number(r.close)); lo = Math.min(lo, Number(r.low) || Number(r.close)); });
    var vols = 0, cnt = 0;
    rows.slice(-6, -1).forEach(function (r) { var v = Number(r.volume); if (isFinite(v)) { vols += v; cnt++; } });
    var volMa = cnt ? vols / cnt : 0, lastVol = Number(rows[n - 1].volume);
    var upDays = 0;
    for (var i = n - 1; i > 0 && Number(rows[i].close) > Number(rows[i - 1].close); i--) upDays++;
    return {
      ret1dPct: ret(1), ret5dPct: ret(5), ret20dPct: ret(20),
      high60: llmRound(hi, 2), low60: llmRound(lo, 2),
      fromHigh60Pct: hi > 0 ? llmRound((c / hi - 1) * 100, 2) : null,
      fromLow60Pct: lo > 0 ? llmRound((c / lo - 1) * 100, 2) : null,
      volVsPrev5Avg: volMa > 0 ? llmRound(lastVol / volMa, 2) : null,
      consecutiveUpDays: upDays
    };
  }
  function llmFeatureInfo(base) {
    var f = base && base.features;
    if (!f) return null;
    var out = {};
    Object.keys(f).forEach(function (k) { out[k] = llmRound(f[k], 5); });
    return out;
  }
  function llmModelInfo(base) {
    if (!base) return null;
    if (base.excluded) return { excluded: true, note: '该代码按规则不参与端侧模型预测，无概率输出' };
    function tri(p) { return p ? { down: llmRound(p[0], 4), flat: llmRound(p[1], 4), up: llmRound(p[2], 4) } : null; }
    var r4 = function (v) { return v == null ? null : llmRound(v, 4); };
    var nd = base.nextDay;
    var bh = base.binary && base.binary.byHorizon ? base.binary.byHorizon['1'] : null;
    var bo = base.binary && base.binary.oos ? base.binary.oos['1'] : null;
    var out = {
      note: '端侧三分类 h1（跌/震荡/涨，31项纯个股特征）+ 二分类 h1（次日涨幅超 1.5% 概率，已按训练先验校正为真实命中率口径，相对基准强弱）；horizons1to5 仅含 h1；return5d 为旧 500 只池回归，仅作幅度背景；t日收盘数据预测之后交易日',
      nextDay: nd ? {
        direction: nd.direction, resonance: nd.resonance, confidence: nd.confidence,
        xgb: { dir: nd.xgb.dir, proba: tri(nd.xgb.proba), lead: llmRound(nd.xgb.lead, 4), confidence: nd.xgb.confidence },
        lgb: { dir: nd.lgb.dir, proba: tri(nd.lgb.proba), lead: llmRound(nd.lgb.lead, 4), confidence: nd.lgb.confidence },
        fused: { dir: nd.blend.dir, proba: tri(nd.blend.proba), margin: llmRound(nd.blend.margin, 4) }
      } : null,
      binaryH1: bh ? {
        pUp: r4(bh.pUp), xgb: r4(bh.xgb), lgb: r4(bh.lgb),
        upThreshold: r4(base.binary.upThreshold),
        baseHit: bo ? r4(bo.baseHit) : null,
        auc: bo ? r4(bo.auc) : null,
        topHit: bo ? r4(bo.topHit) : null
      } : null,
      horizons1to5: (base.horizons || []).map(function (h) {
        return { horizon: h.horizon, fusedDir: h.argmax, fusedProba: tri(h.proba), margin: llmRound(h.margin, 4),
          xgbDir: h.xgb ? h.xgb.argmax : null, lgbDir: h.lgb ? h.lgb.argmax : null };
      }),
      return5d: base.regression ? {
        expectedReturnPct: llmRound(base.regression.value * 100, 2),
        xgbPct: llmRound(base.regression.xgb * 100, 2),
        lgbPct: base.regression.lgb != null ? llmRound(base.regression.lgb * 100, 2) : null
      } : null
    };
    if (base.training && base.training.dataRange) out.trainDataRange = base.training.dataRange.join('~');
    if (base.training && base.training.oos && base.training.oos['1']) out.nextDayOosWinRate = llmRound(base.training.oos['1'].win, 4);
    return out;
  }
  function llmTradInfo(all) {
    if (!all || !all.byId) return null;
    var w = all.byId.weighted;
    if (!w) return null;
    return {
      weighted: {
        name: w.name, state: normState(w.state), strength: w.strength, score: w.score,
        divergence: w.divergence || '无', evidence: (w.evidence || []).slice(0, 8).map(normText)
      },
      strategies: (all.strategies || []).filter(function (s) { return s && !s.type && s.id !== 'weighted'; })
        .map(function (s) { return { name: s.name, state: normState(s.state), score: s.score }; })
    };
  }
  function llmNewsInfo(secid) {
    var c = S.newsCache[secid];
    var p;
    if (c && Date.now() - c.ts < 10 * 60 * 1000 && ((c.news && c.news.length) || (c.ann && c.ann.length))) {
      p = Promise.resolve(c);
    } else if (window.API && API.getStockNews) {
      p = Promise.race([
        API.getStockNews(secid, 12).then(function (r) {
          S.newsCache[secid] = { news: r.news || [], ann: r.ann || [], failed: !!r.failed, ts: Date.now() };
          return S.newsCache[secid];
        }),
        new Promise(function (resolve) { setTimeout(function () { resolve({ news: [], ann: [], failed: true, timeout: true }); }, 6000); })
      ]).catch(function () { return { news: [], ann: [], failed: true }; });
    } else {
      p = Promise.resolve({ news: [], ann: [], failed: true });
    }
    return p.then(function (r) {
      var news = (r.news || []).slice(0, 6).map(function (x) {
        return { date: String(x.time || '').slice(0, 10), title: String(x.title || '').slice(0, 60) };
      }).filter(function (x) { return x.title; });
      var anns = (r.ann || []).slice().sort(function (a, b) {
        return (a.cat === '风险提示' ? 0 : 1) - (b.cat === '风险提示' ? 0 : 1);
      });
      var risk = anns.filter(function (x) { return x.cat === '风险提示'; }).slice(0, 2);
      var ann = anns.slice(0, 6).map(function (x) {
        return { date: String(x.time || '').slice(0, 10), title: String(x.title || '').slice(0, 60), cat: x.cat || '其他' };
      });
      var riskJobs = risk.map(function (x) {
        if (!x.id || !API.getAnnContent) return Promise.resolve(null);
        return Promise.race([
          API.getAnnContent(x.id), new Promise(function (resolve) { setTimeout(function () { resolve(null); }, 3500); })
        ]).then(function (d) {
          if (!d || !d.text) return null;
          return { date: String(x.time || '').slice(0, 10), title: String(x.title || '').slice(0, 60), excerpt: String(d.text).replace(/\s+/g, ' ').slice(0, 300) };
        }).catch(function () { return null; });
      });
      return Promise.all(riskJobs).then(function (rk) {
        return {
          news: news, announcements: ann, riskAnnouncements: rk.filter(Boolean),
          newsFailed: (!!r.failed || !!r.timeout) && !news.length && !ann.length
        };
      });
    });
  }
  function buildLlmSummary(st) {
    return llmNewsInfo(st.secid).then(function (nw) {
      return {
        asOf: st.date,
        session: st.intraday ? '盘中（未收盘）' : '收盘',
        stock: { code: st.code, name: st.name },
        quote: llmQuoteInfo(st),
        recentPrice: llmKlineInfo(st.daily),
        features37: llmFeatureInfo(st.base),
        model: llmModelInfo(st.base),
        traditional: llmTradInfo(st.all),
        news: nw.news,
        announcements: nw.announcements,
        riskAnnouncements: nw.riskAnnouncements,
        newsFailed: nw.newsFailed
      };
    });
  }

  function llmFailCurrent(secid, key, msg) {
    var st = S.llmState;
    if (st && st.secid === secid && st.runningKey === key) {
      st.runningKey = '';
      st.err = msg;
      st.phase = st.result ? 'result' : 'error';
      if (st.result) st.lastErr = msg;
      renderLlmCard();
      toast('AI 综合预测失败', msg + '；可继续参考本地模型基准信号', true);
    }
    if (S.page === 'me') renderSettings();
  }

  function llmApplyFresh(secid, entry) {
    var st = S.llmState;
    if (!st || st.secid !== secid) return;
    if (st.runningKey && st.runningKey !== entry.key) return;
    llmApplyEntry(entry, st, 'fresh');
    if (S.page === 'me') renderSettings();
  }

  /* 统一完成处理：原生事件 / 原生 Promise / 浏览器 fetch 都汇聚到这里（按 key 去重） */
  function llmFinish(key, r) {
    var pend = llmPendingMap();
    var ctx = pend[key];
    if (!ctx || !window.LlmJudge) return;
    delete pend[key];
    if (!r || !r.ok) {
      var msg = String((r && r.error) || '请求失败');
      LlmJudge.refund(ctx.counted);
      llmFailCurrent(ctx.secid, key, msg);
      return;
    }
    var res = LlmJudge.parseResult(r.content);
    if (!res) {
      LlmJudge.refund(ctx.counted);
      llmFailCurrent(ctx.secid, key, '大模型返回内容无法解析为结构化结论');
      return;
    }
    /* v1.12.48 计费口径：
       - 实际成功的是免费模型（单价 0）：不计次数、不计估算；
       - 预占时为付费模型却实际用免费模型成功（理论上不出现）：把预占的次数退回；
       - 预占时为免费/付费，实际成功为付费模型（如免费主源失败 → 备用源付费成功）：按付费模型记 1 次并累计估算。 */
    if (ctx.counted && LlmJudge.isFreeModel && LlmJudge.isFreeModel(ctx.model)) LlmJudge.refund(true);
    LlmJudge.settle(ctx.model, r.usage || null, ctx.counted);
    var entry = {
      key: key, result: res, ts: Date.now(), model: ctx.model, provider: ctx.provider || '', viaFallback: !!ctx.viaFallback,
      date: ctx.date || '', intraday: ctx.intraday,
      secid: ctx.secid, name: ctx.name || '', code: ctx.code || '', usage: r.usage || null
    };
    LlmJudge.setCache(key, entry);
    /* 复盘：收盘后生成的大模型结果同步写入当日预测快照（盘中结果口径不同，不收录） */
    if (!entry.intraday && entry.date) {
      try {
        Store.setReviewItem(entry.date, entry.secid, {
          code: entry.code, name: entry.name,
          llm: { direction: res.direction, confidence: res.confidence }
        });
      } catch (e) {}
    }
    llmApplyFresh(ctx.secid, entry);
  }
  /* v1.12.47：原生调用按 key 触发 llmDone；重试/切备用源期间由调用链集中收口，忽略中间事件（否则提前判失败并退回次数） */
  function onLlmNativeDone(ev) {
    var key = ev && ev.key;
    var ctx = S.llmPending && S.llmPending[key];
    if (ctx && ctx.chainActive) return;
    llmFinish(key, ev);
  }

  /* v1.12.47：调用链 = 主数据源失败自动重试 1 次 → 仍失败则切换到「上一个 DeepSeek 数据源」（内置配置 fallback，如火山方舟）继续调用。
     两种情况都算「本次点击的一次调用」：只预扣 1 次配额，最终成功才结算、全部失败才退回。 */
  function llmLiveCfg() {
    var cfg = LlmJudge.getConfig();
    var b = {};
    try { b = LlmJudge.builtinConfig() || {}; } catch (e) {}
    return { cfg: cfg, retries: Math.max(0, Number(b.retries) || 0), fallback: String(b.fallback || '').trim() };
  }
  function llmProviderLabel(name) {
    try {
      var list = LlmJudge.PROVIDERS() || [];
      for (var i = 0; i < list.length; i++) if (list[i].name === name) return list[i].label || name;
    } catch (e) {}
    return name;
  }

  function llmRun(secid, force) {
    var st = S.llmState;
    if (!st || st.secid !== secid) return;
    if (st.phase === 'running') { toast('正在生成中', '完成后卡片会自动显示结果', false); return; }
    if (!window.LlmJudge) { toast('大模型模块未加载', '', true); return; }
    var cfg = LlmJudge.getConfig();
    if (!cfg.apiKey) { toast('大模型服务尚未配置', '内置密钥缺失，暂不可调用', true); return; }
    if (!st.baseReady) { toast('本地模型基准信号仍在准备', '请稍候 1~2 秒再点击', false); return; }
    var key = llmKeyNow(st);
    st.key = key;
    if (!force) {
      var hit = LlmJudge.getCache(key);
      if (hit) { llmApplyEntry(hit, st, 'cache'); return; }
      /* 交易日已变但上次结果仍在沿用窗口内：直接展示，不消耗次数 */
      var carry = llmCarryHit(st);
      if (carry) { llmApplyEntry(carry, st, 'carry'); return; }
    }
    /* v1.12.48：按主数据源模型预占配额——免费模型（单价 0）不计次数、不受每日 50 次/月预算阻断 */
    var rv = LlmJudge.reserve(cfg.model);
    if (!rv.ok) {
      st.blocked = rv.reason; renderLlmCard();
      toast(rv.reason === 'day' ? '今日调用次数已达上限' : '本月 token 预算已用完',
        rv.reason === 'day' ? ('每设备每日最多 ' + LlmJudge.DAILY_LIMIT + ' 次，明日 0 点重置；已生成的结果仍可在缓存中查看')
          : ('本月估算费用已达 ' + LlmJudge.MONTHLY_BUDGET + ' 元上限，下月 1 日重置'), true);
      return;
    }
    st.blocked = ''; st.phase = 'running'; st.err = ''; st.lastErr = ''; st.from = 'fresh'; st.runningKey = key; st.retryNote = '';
    /* v1.12.44 看门狗：无论浏览器还是 APK 原生回调丢失，超时后都要落到错误态并给出「重试」，
       不把卡片永久停在「生成中」。成功/失败路径都会清空 runningKey，定时器到点自然空跑。 */
    setTimeout(function () {
      var cur = S.llmState;
      if (cur && cur.secid === secid && cur.runningKey === key && cur.phase === 'running') {
        var secs = Math.round(((window.LlmJudge && LlmJudge.REQ_TIMEOUT_MS) || 60000) / 1000);
        llmFailCurrent(secid, key, '调用超时（' + secs + ' 秒内未收到大模型返回）');
      }
    }, ((window.LlmJudge && LlmJudge.REQ_TIMEOUT_MS) || 60000) + 15000);
    renderLlmCard();
    var live = llmLiveCfg();
    var pend = llmPendingMap();
    pend[key] = { secid: secid, model: cfg.model, provider: cfg.provider, viaFallback: false, chainActive: true, counted: !!rv.counted, date: st.date, intraday: st.intraday, name: st.name, code: st.code, ts: Date.now() };
    buildLlmSummary(st).then(function (summary) {
      var msgs = LlmJudge.buildMessages(summary);
      /* 备用源：内置配置里 fallback 指定的服务方（默认 ark = 火山方舟 DeepSeek），必须配了 key 才启用 */
      var fb = null;
      if (live.fallback && live.fallback !== cfg.provider) {
        try {
          var fc = LlmJudge.providerCfg(live.fallback);
          if (fc && fc.apiKey && fc.apiBase && fc.model) { fc.label = llmProviderLabel(live.fallback); fb = fc; }
        } catch (e) {}
      }
      function once(useCfg, useBody) {
        var p;
        if (llmNative()) {
          ensureLlmNativeListener();
          p = llmNativeCall('run', {
            key: key, secid: secid, code: st.code, name: st.name, apiKey: useCfg.apiKey, apiBase: useCfg.apiBase, model: useCfg.model,
            body: JSON.stringify(useBody), notify: true, tab: st.period === 'trend' ? 'trend' : 'kline',
            timeoutMs: (window.LlmJudge && LlmJudge.REQ_TIMEOUT_MS) || 60000
          }).then(function (r) {
            if (r && r.pending) return { ok: true, pending: true };
            return r || {};
          }, function (e) {
            return { ok: false, error: String((e && e.message) || e || '后台任务启动失败') };
          });
        } else {
          p = LlmJudge.httpChat(useCfg, useBody).then(function (r) {
            return { ok: true, content: r.content, usage: r.usage };
          }, function (e) {
            return { ok: false, error: String((e && e.message) || e || '请求失败') };
          });
        }
        return p;
      }
      function textOk(r) { return r && r.ok && LlmJudge.parseResult(r.content); }
      var primaryBody = LlmJudge.buildBody(cfg.model, msgs, cfg.provider);
      var sleep = function (ms) { return new Promise(function (res) { setTimeout(res, ms); }); };
      var left = live.retries;
      var errPrimary = '';
      var used = cfg, usedBody = primaryBody, viaFallback = false;

      function tryPrimary() {
        return once(cfg, primaryBody).then(function (r) {
          if (r && r.pending) return r;
          if (textOk(r)) return r;
          errPrimary = String((r && r.error) || '大模型返回内容无法解析为结构化结论');
          if (left > 0) {
            left--;
            st.retryNote = '主数据源调用失败（' + errPrimary.slice(0, 50) + '），1.5 秒后自动重试…';
            renderLlmCard();
            return sleep(1500).then(tryPrimary);
          }
          return { ok: false, error: errPrimary };
        });
      }

      function startFallback() {
        if (!fb) return Promise.resolve({ ok: false, error: errPrimary });
        /* v1.12.48：备用源若为付费模型，且每日次数/月度预算已达上限 → 不切付费源，直接回报失败（免费主源不受限，但付费备用源仍受限） */
        var fq = null;
        try { fq = LlmJudge.quota(fb.model); } catch (e) {}
        if (fq && fq.blocked) {
          return Promise.resolve({ ok: false, error: errPrimary + '；备用模型 ' + fb.label +
            (fq.blocked === 'day' ? ' 今日调用次数已达上限（每设备每日 ' + LlmJudge.DAILY_LIMIT + ' 次）' : ' 本月 token 预算（' + LlmJudge.MONTHLY_BUDGET + ' 元）已用完') + '，未切换' });
        }
        viaFallback = true; used = fb;
        usedBody = LlmJudge.buildBody(fb.model, msgs, fb.name);
        st.retryNote = '主数据源重试仍失败，已切换到备用模型（' + fb.label + '）继续调用…';
        renderLlmCard();
        return once(fb, usedBody).then(function (r) {
          if (r && r.pending) return r;
          if (textOk(r)) return r;
          var e2 = String((r && r.error) || '大模型返回内容无法解析为结构化结论');
          return { ok: false, error: errPrimary + '；' + fb.label + ' 同样失败：' + e2 };
        });
      }

      /* 原生事件回传 / 浏览器 fetch 都会走 llmFinish(key, r)，这里把本次实际使用的模型与是否备用源写进上下文 */
      function bindUsed() {
        var c = pend[key];
        if (c) { c.model = used.model; c.provider = used.provider || used.name; c.viaFallback = viaFallback; }
      }

      return tryPrimary().then(function (r1) {
        if (r1 && r1.pending) { bindUsed(); return r1; }
        if (r1 && r1.ok) { bindUsed(); return r1; }
        return startFallback();
      }).then(function (r) {
        if (r && r.pending) {
          /* 原生层已有同键后台任务在跑：交回 llmDone 事件收口，此时不能再拦截事件 */
          bindUsed();
          var pc = pend[key];
          if (pc) pc.chainActive = false;
          return;
        }
        bindUsed();
        st.retryNote = '';
        llmFinish(key, r || {});
      });
    }).catch(function (e) {
      llmFinish(key, { ok: false, error: '摘要准备失败：' + String((e && e.message) || e) });
    });
  }

  /* 设置页：保存 / 清除 API Key、清空缓存 */
  function saveLlmSettings() {
    if (!window.LlmJudge) return;
    var keyEl = $('#llmKey'), modelEl = $('#llmModel');
    var key = keyEl ? String(keyEl.value || '').trim() : '';
    var model = modelEl ? String(modelEl.value || '').trim() : '';
    if (!model) model = LlmJudge.DEFAULT_MODEL;
    if (!/^[\w.\-:/]{1,80}$/.test(model)) { toast('模型名称格式有误', '仅支持字母、数字、点、横线、下划线、冒号、斜杠', true); return; }
    if (key && !/^[\x21-\x7e]+$/.test(key)) { toast('API Key 格式有误', '请检查是否包含空格或中文', true); return; }
    LlmJudge.setConfig({ apiKey: key, model: model });
    renderSettings();
    toast(key ? 'AI 综合预测配置已保存' : '已保存（未填写 API Key，暂不可调用）', 'API Key 仅保存在本机，不随导出数据上传');
  }
  function clearLlmKey() {
    if (!window.LlmJudge) return;
    var cfg = LlmJudge.getConfig();
    if (!cfg.apiKey) { toast('尚未填写 API Key'); return; }
    if (!window.confirm('确定清除本机保存的大模型 API Key？清除后将无法调用 AI 综合预测（已生成的缓存结果仍可查看）。')) return;
    LlmJudge.setConfig({ apiKey: '' });
    renderSettings();
    toast('API Key 已清除');
  }
  function clearLlmCache() {
    if (!window.LlmJudge) return;
    if (!window.confirm('确定清空全部 AI 综合预测缓存结果？（不会重置今日次数与本月用量）')) return;
    LlmJudge.clearCache();
    renderSettings();
    toast('AI 综合预测缓存已清空');
  }

  /* ---------- 历史复盘 ---------- */
  function renderHistory() {
    var box = $('#historyContent');
    var date = S.historyDate || Store.dateStr();
    var day = Store.getDay(date);
    var logs = Store.getAlertLogs().filter(function (l) { return l.date === date; });
    var report = Store.getReports()[date];
    var snapshotDates = Object.keys(Store.getSnapshots()).sort().reverse();
    var sigLogs = Store.getSignalLogs ? Store.getSignalLogs() : [];
    box.innerHTML =
      '<div class="date-bar"><input type="date" id="historyDate" value="' + esc(date) + '"><button class="ghost-btn" data-action="gen-report">生成当日报告</button></div>' +
      '<div class="section-head"><span>当日行情快照</span><span class="report-meta">' + Object.keys(day.quotes || {}).length + ' 只</span></div>' +
      '<div class="panel">' + (Object.keys(day.quotes || {}).length ? Object.keys(day.quotes).map(function (secid) {
        var rec = day.quotes[secid], last = rec.last || {};
        return '<div class="log-item"><span class="log-time">' + esc(last.code || secid) + '</span><span>' + esc(last.name || '') +
          ' · 末次记录 ' + fmtPrice(last) + ' <span class="' + dirClass(last.pct) + '">' + signNum(last.pct || 0) + '%</span>' +
          ' · 分时点 ' + (rec.points || []).length + ' 个</span></div>';
      }).join('') : '<div class="empty">该日期暂无本地行情快照</div>') + '</div>' +
      '<div class="section-head"><span>提醒触发记录</span><span class="report-meta">' + logs.length + ' 条</span></div>' +
      '<div class="panel">' + (logs.length ? logs.map(function (l) {
        return '<div class="log-item"><span class="log-time">' + fmtTime(l.ts) + '</span><span>' + esc(l.text || '') +
          ' · ' + esc(l.name || l.code || '') +
          (l.type === 'ann' ? '' : ' · 当时价 ' + (l.price ? Number(l.price).toFixed(2) : '--')) + '</span></div>';
      }).join('') : '<div class="empty">该日期暂无提醒记录</div>') + '</div>' +
      '<div class="section-head"><span>当日概率统计报告</span><span class="report-meta">' + (report ? '已生成' : '未生成') + '</span></div>' +
      '<div class="report-card">' + (report && report.items && report.items.length ?
        '<div class="report-head"><div class="report-title">历史数据概率统计报告</div><div class="report-meta">生成于 ' + fmtTime(report.generatedAt) + '</div></div>' +
        report.items.map(function (it) {
          return '<div class="log-item"><span class="log-time">' + esc(it.code) + '</span><span>' + esc(it.name) +
            ' · 上涨 ' + it.upProb.toFixed(1) + '% / 下跌 ' + it.downProb.toFixed(1) + '% / 横盘 ' + it.flatProb.toFixed(1) + '%' +
            '（样本 ' + it.sampleSize + '，截至 ' + esc(it.endDate) + '）</span></div>';
        }).join('') + '<p class="hint">报告为历史样本频率统计，不构成投资建议。</p>' :
        '<div class="empty">该日期暂无统计报告，可点击上方按钮生成</div>') + '</div>' +
      '<div class="section-head"><span>历史信号提醒记录</span><span class="report-meta">' + sigLogs.length + ' 条</span></div>' +
      '<div class="panel">' + (sigLogs.length ? '<div class="signal-log-list">' + sigLogs.slice(0, 15).map(function (l) {
        return '<div class="signal-log"><div class="sl-top"><b>' + esc(l.name || '') + ' ' + esc(l.code || '') + '</b>' +
          '<span class="sp-state sm ' + signalStateClass(l.state) + '">' + esc(normState(l.state) || '') + '</span>' +
          '<span class="st-badge ' + signalStrengthClass(l.strength) + '">' + esc(l.strength || '—') + '</span>' +
          '<em>' + fmtTime(l.ts) + '</em></div><div class="sl-body">' + esc(normText(l.typeLabel || '信号提醒')) + '：' + esc(normText(l.body || '')) + '</div></div>';
      }).join('') + '</div>' : '<div class="empty">暂无信号提醒记录（在预警中心开启信号推送后，出现新信号会记录在此）</div>') + '</div>' +
      '<div class="section-head"><span>可回看日期</span><span class="report-meta">最近 ' + snapshotDates.length + ' 天</span></div>' +
      '<div class="panel">' + (snapshotDates.length ? snapshotDates.slice(0, 20).map(function (d) {
        return '<button class="selector-chip" style="margin:0 6px 6px 0" data-action="pick-date" data-date="' + esc(d) + '">' + esc(d) + '</button>';
      }).join('') : '<div class="empty">暂无历史日期</div>') + '</div>' +
      '<div class="history-actions"><button class="ghost-btn" data-action="export">导出全部数据</button>' +
      '<button class="danger-btn" data-action="clear-history">清空本地历史</button></div>' +
      '<p class="hint">数据仅保存在本机浏览器，卸载浏览器数据或清理站点数据会丢失，建议定期导出。</p>';
    var input = $('#historyDate');
    input.addEventListener('change', function () { S.historyDate = input.value; renderHistory(); });
  }

  function fmtBytes(b) {
    if (b >= 1024 * 1024) return (b / 1024 / 1024).toFixed(1) + ' MB';
    return Math.round((b || 0) / 1024) + ' KB';
  }
  /* ---------- 数据备份与恢复（v1.15.19；v1.15.21 存储用量全量明细） ---------- */
  var STORAGE_KEY_LABELS = {
    snapshots: '分时行情快照', watch: '自选股列表', alerts: '价格提醒规则',
    settings: '个人设置', reviews: '每日复盘记录', reports: '历史统计报告',
    alertLogs: '预警触发日志', signalLogs: '信号触发日志', lastSignals: '上次信号状态',
    strategyCfg: '策略广场配置', lowZoneCfg: '入场信号参数', pickCfg: '选股筛选参数',
    signalSubs: '信号订阅设置', newsMarks: '资讯已读与收藏', btSchemes: '量化回测方案',
    groupCfg: '自选分组顺序', sectorSubs: '订阅板块列表',
    llm_provider: 'AI 服务方选择', llm_cfg: 'AI 自定义配置'
  };
  var STORAGE_LIMIT_CHARS = 5242880;
  function openBackupModal() {
    var bd = Store.storageBreakdown();
    var snap = 0;
    bd.items.forEach(function (it) { if (it.key === 'snapshots') snap = it.bytes; });
    var usedPct = Math.min(100, Math.round(bd.total / STORAGE_LIMIT_CHARS * 1000) / 10);
    var rows = bd.items.length ? bd.items.map(function (it) {
      var pct = bd.total ? Math.round(it.bytes / bd.total * 100) : 0;
      var w = bd.total ? Math.max(2, Math.round(it.bytes / bd.total * 100)) : 0;
      var label = STORAGE_KEY_LABELS[it.key] || it.key;
      return '<div class="store-usage-row" title="' + esc(it.key) + '">' +
        '<span class="store-usage-name">' + esc(label) + '</span>' +
        '<span class="store-usage-track"><i style="width:' + w + '%"></i></span>' +
        '<span class="store-usage-val">' + fmtBytes(it.bytes) + ' · ' + pct + '%</span>' +
      '</div>';
    }).join('') : '<div class="store-usage-empty">本机暂无已保存数据</div>';
    openModal(
      '<div class="modal-head"><h3>数据备份与恢复</h3><button class="close-btn" data-action="close-modal">×</button></div>' +
      '<div class="about-ver">本机已用 ' + fmtBytes(bd.total) + ' / 约 5 MB（' + usedPct + '%），其中分时快照 ' + fmtBytes(snap) + '</div>' +
      '<div class="store-usage"><div class="store-usage-bar"><i style="width:' + usedPct + '%"></i></div>' + rows + '</div>' +
      '<p class="hint" style="margin:6px 0 0">上方为总占用（WebView 上限 5MB = 524 万 UTF-16 字符），下方逐项占比按本机已用量计算；未列出的键尚无数据。</p>' +
      '<div class="menu-group" style="margin-top:12px">' +
        '<button class="menu-item" data-action="backup-lite"><span class="menu-label">精简备份（推荐）</span><span class="menu-extra">自选 / 预警 / 参数 / 复盘</span><span class="menu-arrow">›</span></button>' +
        '<button class="menu-item" data-action="backup-full"><span class="menu-label">完整备份</span><span class="menu-extra">含分时快照</span><span class="menu-arrow">›</span></button>' +
        '<button class="menu-item" data-action="import-backup"><span class="menu-label">导入恢复</span><span class="menu-extra">合并去重</span><span class="menu-arrow">›</span></button>' +
        '<button class="menu-item" data-action="clean-old-snapshots"><span class="menu-label">清理 30 天前快照</span><span class="menu-extra">释放空间</span><span class="menu-arrow">›</span></button>' +
      '</div>' +
      '<p class="hint" style="margin-top:10px">备份仅包含本机浏览器 / App 内的配置与统计记录，不含交易记录（本工具无交易功能）、K 线原始数据、安装包及电脑端策略后端数据库。导入只补充本地缺失项，不会覆盖已有自选、预警或 AI 密钥。</p>' +
      '<input type="file" id="backupImportFile" accept=".json,application/json" style="display:none">' +
      '<div class="modal-foot"><button class="primary-btn" data-action="close-modal">关闭</button></div>',
      null, { centered: true }
    );
  }
  function exportData(mode) {
    var full = mode === 'full';
    var data = Store.exportAll(full ? 'full' : 'lite');
    var text = JSON.stringify(data, null, 2);
    var blob = new Blob([text], { type: 'application/json;charset=utf-8' });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = '盯盘学习工具_' + (full ? '完整备份' : '精简备份') + '_' + Store.dateStr() + '.json';
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 1500);
    toast('已导出' + (full ? '完整备份' : '精简备份'), fmtBytes(blob.size) + ' · ' + (full ? '含分时快照' : '含全部配置与记录'));
  }
  function importBackupFile(file) {
    if (!file) return;
    var reader = new FileReader();
    reader.onload = function () {
      var data;
      try { data = JSON.parse(String(reader.result || '')); }
      catch (e) { toast('导入失败', '文件不是有效的 JSON 备份', true); return; }
      var r = Store.importData(data);
      if (!r.ok) { toast('导入失败', r.error || ('写入失败：' + (r.failed || []).join('、')), true); return; }
      closeModal();
      renderPage(S.page);
      renderMe();
      toast('已恢复 ' + r.restored + ' 项数据', r.failed && r.failed.length ? ('部分项因空间不足未写入：' + r.failed.join('、')) : '与本机数据合并去重，未覆盖已有内容', !!(r.failed && r.failed.length));
    };
    reader.onerror = function () { toast('导入失败', '读取文件出错', true); };
    reader.readAsText(file, 'utf-8');
  }

  /* ---------- 我的 / 检查更新 / 返回手势 ---------- */
  function renderMe() {
    var vEl = $('#meVersion'), vRow = $('#meVersionRow');
    if (vEl) vEl.textContent = '当前版本 v' + APP_VERSION;
    if (vRow) vRow.textContent = 'v' + APP_VERSION;
    var stRow = $('#meStorageRow');
    if (stRow) stRow.textContent = '已用 ' + fmtBytes(Store.storageUsed());
    renderSettings();
  }
  function cmpVer(a, b) {
    var pa = String(a || '').replace(/^v/i, '').split('.');
    var pb = String(b || '').replace(/^v/i, '').split('.');
    var n = Math.max(pa.length, pb.length);
    for (var i = 0; i < n; i++) {
      var x = parseInt(pa[i], 10) || 0, y = parseInt(pb[i], 10) || 0;
      if (x > y) return 1;
      if (x < y) return -1;
    }
    return 0;
  }
  function verifyUpdateManifest(envelope) {
    if (!window.UpdateTrust) return Promise.reject(new Error('更新安全校验模块未加载'));
    var i = envelope && envelope.integrity;
    if (!i) return Promise.reject(new Error('更新清单缺少可信签名'));
    if (capBridge()) {
      /* 原生环境：java.security 独立验签为准，外层字段与签名正文逐字段比对 */
      return window.Capacitor.nativePromise('AppUpdater', 'verifyUpdateManifest', { payload: i.payload, signature: i.signature })
        .then(function (info) {
          UpdateTrust.validateManifest(info);
          UpdateTrust.acceptEnvelope(envelope, info);
          return info;
        });
    }
    /* 浏览器/PWA：WebCrypto 验签 */
    return UpdateTrust.verifyEnvelope(envelope);
  }
  function fetchUpdateManifest() {
    return fetch(UPDATE_MANIFEST_URL + '?t=' + Date.now(), { cache: 'no-store' }).then(function (r) {
      if (!r || !r.ok) throw new Error('HTTP ' + (r ? r.status : 'ERR'));
      return r.json();
    }).then(verifyUpdateManifest);
  }
  /** 发现新版本弹窗：展示更新说明，点「立即更新」由原生下载更新包并调起系统安装 */
  function showUpdateDialog(info) {
    if (!info) return;
    S.updateInfo = info;
    S.updateDownloading = false;
    var notesArr = Array.isArray(info.notes) ? info.notes : (info.notes ? String(info.notes).split(/\n+/) : []);
    var notes = notesArr.map(function (t) { return '<li>' + esc(t) + '</li>'; }).join('');
    openModal(
      '<div class="modal-head"><h3>发现新版本 v' + esc(info.version) + '</h3><button class="close-btn" data-action="close-modal">×</button></div>' +
      '<div class="update-box">' +
        '<div class="update-cur">当前版本 v' + esc(APP_VERSION) + (info.date ? ' · 更新日期 ' + esc(info.date) : '') + '</div>' +
        '<div class="update-cur">已验证发布签名 · 下载后将校验安装包指纹</div>' +
        (notes ? '<ul class="update-notes">' + notes + '</ul>' : '') +
      '</div>' +
      '<div class="update-progress" id="updateProgressWrap" hidden>' +
        '<div class="update-bar"><i id="updateProgressBar"></i></div>' +
        '<div class="update-state" id="updateState">准备下载…</div>' +
      '</div>' +
      '<div class="update-tip" id="updatePermTip" hidden>首次更新会打开系统设置：请在列表中找到「股票盯盘」，开启「允许安装未知应用」后返回，即可继续安装。</div>' +
      '<div class="modal-foot">' +
        '<button class="ghost-btn" id="btnUpdateLater" data-action="close-modal">稍后再说</button>' +
        '<button class="primary-btn" id="btnUpdateNow" data-action="do-update">立即更新</button>' +
      '</div>'
    , null, { centered: true });
  }
  /** 立即更新：原生环境从 TOS 直接下载 APK（直链内容即安装包）→ 保存为 .apk → 调起系统安装；浏览器环境打开下载链接 */
  function doUpdate() {
    var info = S.updateInfo || {};
    if (!info.url) { toast('提示', '更新清单里未配置下载地址，请稍后重试或从原渠道获取新版安装包', true); return; }
    if (S.updateDownloading) return;
    var cap = capBridge();
    if (!cap) {
      if (!window.UpdateTrust) { toast('更新失败', '安全校验模块未加载，已阻止下载', true); return; }
      S.updateDownloading = true;
      var webBtn = $('#btnUpdateNow'), webState = $('#updateState'), webWrap = $('#updateProgressWrap');
      if (webBtn) { webBtn.disabled = true; webBtn.textContent = '正在校验…'; }
      if (webWrap) webWrap.hidden = false;
      if (webState) webState.textContent = '正在下载并校验 APK 指纹…';
      fetch(info.url, { cache: 'no-store' }).then(function (r) {
        if (!r || !r.ok) throw new Error('APK 下载失败');
        return r.blob();
      }).then(function (blob) {
        return UpdateTrust.verifyBlob(blob, info.sha256).then(function () { return blob; });
      }).then(function (blob) {
        var link = document.createElement('a'), objectUrl = URL.createObjectURL(blob);
        link.href = objectUrl;
        link.download = '股票盯盘-v' + String(info.version).replace(/[^\w.\-]/g, '') + '.apk';
        document.body.appendChild(link); link.click(); link.remove();
        setTimeout(function () { URL.revokeObjectURL(objectUrl); }, 30000);
        S.updateDownloading = false;
        toast('校验通过', 'APK 指纹匹配，已开始下载', false);
      }).catch(function (err) {
        S.updateDownloading = false;
        var msg = (err && err.message) || '无法校验下载文件';
        if (webBtn) { webBtn.disabled = false; webBtn.textContent = '重试下载'; }
        if (webState) webState.textContent = '更新失败：' + msg;
        toast('更新失败', msg + '；未提供未校验的安装包', true);
      });
      return;
    }
    S.updateDownloading = true;
    var nowEl = $('#btnUpdateNow'), laterEl = $('#btnUpdateLater');
    var wrap = $('#updateProgressWrap'), bar = $('#updateProgressBar'), stateEl = $('#updateState');
    if (nowEl) { nowEl.disabled = true; nowEl.textContent = '准备下载…'; }
    if (laterEl) laterEl.disabled = true;
    if (wrap) wrap.hidden = false;
    if (stateEl) stateEl.textContent = '正在连接更新服务器…';
    // 先查一次安装权限：未授权时提前给出开启路径提示（真正安装前原生层也会再引导一次）
    try {
      cap.nativePromise('AppUpdater', 'canInstall', {}).then(function (r) {
        if (r && r.granted === false) {
          var tip = $('#updatePermTip');
          if (tip) tip.hidden = false;
        }
      }).catch(function () {});
    } catch (e) {}
    if (S.updateListener && S.updateListener.remove) { try { S.updateListener.remove(); } catch (e) {} S.updateListener = null; }
    if (cap.addListener) {
      S.updateListener = cap.addListener('AppUpdater', 'updateProgress', function (d) {
        var p = Math.max(0, Math.min(100, (d && d.percent) || 0));
        var barEl = $('#updateProgressBar'), nowBtn = $('#btnUpdateNow'), stEl = $('#updateState');
        if (barEl) barEl.style.width = p + '%';
        if (nowBtn) nowBtn.textContent = '下载中 ' + p + '%';
        if (stEl) stEl.textContent = '正在下载安装包 ' + p + '%';
      });
    }
    var fileName = '股票盯盘-v' + String(info.version || '').replace(/[^\w.\-]/g, '') + '.apk';
    cap.nativePromise('AppUpdater', 'downloadAndInstall', { url: info.url, fileName: fileName, sha256: info.sha256 }).then(function () {
      S.updateDownloading = false;
      if (S.updateListener && S.updateListener.remove) { try { S.updateListener.remove(); } catch (e) {} S.updateListener = null; }
      closeModal();
      toast('下载完成', '请在系统安装界面确认安装新版本 v' + (info.version || ''), false);
    }).catch(function (err) {
      S.updateDownloading = false;
      if (S.updateListener && S.updateListener.remove) { try { S.updateListener.remove(); } catch (e) {} S.updateListener = null; }
      var msg = (err && (err.message || err.errorMessage)) || String(err || '未知错误');
      var nowBtn = $('#btnUpdateNow'), laterBtn = $('#btnUpdateLater'), stEl = $('#updateState');
      if (nowBtn) { nowBtn.disabled = false; nowBtn.textContent = '重试下载'; }
      if (laterBtn) laterBtn.disabled = false;
      if (stEl) stEl.textContent = '更新失败：' + msg;
      toast('更新失败', msg, true);
    });
  }
  /** 手动检查更新（我的 → 检查更新）：拉取 TOS 清单比对版本；状态就地显示在版本号处，完成后恢复 */
  function setVersionRowText(txt) {
    var vRow = $('#meVersionRow');
    if (vRow) vRow.textContent = txt;
  }
  function restoreVersionRow() { setVersionRowText('v' + APP_VERSION); }
  function checkUpdate() {
    if (S.updateChecking) return;
    S.updateChecking = true;
    setVersionRowText('正在检查更新…');
    fetchUpdateManifest().then(function (info) {
      S.updateChecking = false;
      restoreVersionRow();
      if (cmpVer(info.version, APP_VERSION) > 0) {
        showUpdateDialog(info);
      } else {
        openModal(
          '<div class="modal-head"><h3>检查更新</h3><button class="close-btn" data-action="close-modal">×</button></div>' +
          '<div class="update-box"><div class="update-ok">当前版本 v' + esc(APP_VERSION) + '</div><div class="update-cur">已是最新版本</div></div>' +
          '<div class="modal-foot"><button class="primary-btn" data-action="close-modal">知道了</button></div>'
        , null, { centered: true });
      }
    }).catch(function (err) {
      S.updateChecking = false;
      restoreVersionRow();
      toast('检查更新失败', (err && err.message) || '请检查网络后重试', true);
    });
  }
  /** 每天首次打开 App（或当天首次回到前台）自动检查更新：静默拉取清单，有新版才弹窗，无新版/断网不打扰 */
  var autoUpdateChecking = false;
  function autoCheckUpdateDaily() {
    if (autoUpdateChecking) return;
    var today = Store.dateStr();
    try { if (localStorage.getItem(UPDATE_AUTO_KEY) === today) return; } catch (e) {}
    if (!Store.getSettings().ack) return;
    var root = $('#modalRoot');
    if (root && root.innerHTML.trim()) return;
    autoUpdateChecking = true;
    fetchUpdateManifest().then(function (info) {
      autoUpdateChecking = false;
      try { localStorage.setItem(UPDATE_AUTO_KEY, today); } catch (e) {}
      if (!info || !info.url) return;
      if (cmpVer(info.version, APP_VERSION) <= 0) return;
      var r2 = $('#modalRoot');
      if (r2 && r2.innerHTML.trim()) return;
      showUpdateDialog(info);
    }).catch(function () {
      // 网络不可用不记录日期，下次打开或回到前台会再尝试
      autoUpdateChecking = false;
    });
  }
  function showAbout() {
    openModal(
      '<div class="modal-head"><h3>关于股票盯盘</h3><button class="close-btn" data-action="close-modal">×</button></div>' +
      '<div class="about-ver">版本 v' + esc(APP_VERSION) + ' · 个人金融数据学习与历史统计工具</div>' +
      '<div class="disclaimer-text">' +
      '<p><strong>本软件为个人金融数据学习、复盘与统计分析工具。</strong></p>' +
      '<p>不构成任何股票投资建议，不指导买卖，不承诺收益，不荐股，不具备证券咨询资质。</p>' +
      '<p>指标组合信号与涨跌预测由技术指标计算与历史同信号频率得出，仅供学习参考，不保证准确；所有投资决策与风险由用户自行承担。</p>' +
      '<p>价格到达提醒仅提示"价格已到指定数值"，不含任何交易建议。</p>' +
      '</div>' +
      '<div class="modal-foot"><button class="primary-btn" data-action="close-modal">知道了</button></div>',
      null, { centered: true }
    );
  }
  /* 通知点击直达个股详情：原生层把 secid/tab 通过 evaluateJavascript 或 consumeRoute 传入 */
  function handleNativeRoute(secid, tab) {
    if (!secid) return false;
    if (S.klineFull) { S.klineFull = false; S.klineFullRedraw = null; exitFullLandscape(); }
    closeModal();
    if (S.page !== 'watch') switchPage('watch', 'reset');
    openDetail(String(secid), tab === 'kline' ? 'kline' : 'trend');
    return true;
  }
  function consumeNativeRoute() {
    var PA = priceAlertPlugin();
    if (!PA || !PA.consumeRoute) return;
    try {
      PA.consumeRoute().then(function (r) {
        /* 预留：若原生层日后支持无 secid 的页面路由（tab === 'review'），这里直达复盘页。
           当前原生层 consumeRoute 在 secid 为空时不返回路由，复盘提醒的通知点击暂不跳转。 */
        if (r && !r.secid && r.tab === 'review') { switchPage('review', 'reset'); return; }
        if (r && r.secid) handleNativeRoute(r.secid, r.tab);
      }).catch(function () {});
    } catch (e) {}
  }

  /* 全面屏手势/系统返回键：阅读层 → 弹窗 → 详情页 → 按页面历史逐页回退；
     栈底（首页 watch）再返回则交还系统退出。返回 false 表示交给系统退出。 */
  function handleBack() {
    if (S.docOverlayOpen) { closeDoc(); return true; }
    if (S.webOverlayOpen) { closeWebOverlay(); return true; }
    var root = $('#modalRoot');
    if (root && root.innerHTML.trim()) {
      var wasFull = S.klineFull;
      if (wasFull) {
        /* 横屏全屏：必须走同一收尾逻辑，否则屏幕方向会卡在横屏 */
        S.klineFull = false;
        S.klineFullRedraw = null;
        exitFullLandscape();
        closeModal();
        if (S.detailOpen) renderDetailTab();
      } else {
        closeModal();
      }
      return true;
    }
    if (S.detailOpen) { closeDetail(); return true; }
    if (S.pageStack.length > 1) {
      S.pageStack.pop();
      switchPage(S.pageStack[S.pageStack.length - 1], 'back');
      return true;
    }
    return false;
  }

  /* ---------- 事件绑定 ---------- */
  function bindEvents() {
    document.addEventListener('click', function (e) {
      var nav = e.target.closest('[data-page]');
      if (nav) { switchPage(nav.getAttribute('data-page')); return; }
      var btn = e.target.closest('[data-action]');
      if (!btn) return;
      var action = btn.getAttribute('data-action');
      var secid = btn.getAttribute('data-secid');
      var id = btn.getAttribute('data-id');
      /* 批量管理模式下点卡片不打开个股详情，避免与勾选冲突 */
      if (S.batchMode && action === 'detail') return;

      /* v1.13.0 量化策略实验室：quant-* / q2-* 动作优先交给 js/quant.js 与 js/quant2.js 处理 */
      if (action && (action.indexOf('quant-') === 0 || action.indexOf('q2-') === 0)) {
        if (window.Quant && window.Quant.handleAction(action, btn)) return;
        if (window.Quant2 && window.Quant2.handleAction(action, btn)) return;
      }

      if (action === 'refresh') { refreshAll(true); }
      else if (action === 'scroll-top') {
        var rk = $('#rocketTop');
        if (rk) {
          rk.classList.remove('show');
          rk.classList.add('launching');
          setTimeout(function () {
            rk.classList.remove('launching');
            updateRocketTop();
          }, 820);
        }
        try { window.scrollTo({ top: 0, behavior: 'smooth' }); } catch (e) { window.scrollTo(0, 0); }
      }
      else if (action === 'retry-detail-kline') {
        var rsecid = secid || S.detailSecid;
        if (rsecid) { delete S.klineCache[rsecid]; renderDetailKline(rsecid); }
      }
      else if (action === 'close-web') { closeWebOverlay(); }
      else if (action === 'close-doc') { closeDoc(); }
      else if (action === 'doc-font') { setDocFont(btn.getAttribute('data-dir')); }
      else if (action === 'reload-web') {
        var wf = $('#webFrame');
        if (wf && wf.src) { try { wf.contentWindow.location.reload(); } catch (e) { wf.src = wf.src; } }
      }
      else if (action === 'web-external') {
        var wu = ($('#webFrame') || {}).getAttribute ? $('#webFrame').getAttribute('data-url') : '';
        if (wu) { try { window.open(wu, '_blank'); } catch (e) {} }
      }
      else if (action === 'close-modal') { closeModal(); }
      else if (action === 'ack-disclaimer') { Store.setSettings({ ack: true }); closeModal(); toast('已确认', '请始终以学习统计视角使用本工具'); setTimeout(autoCheckUpdateDaily, 400); }
      else if (action === 'open-add') { openAddModal(); }
      else if (action === 'watch-sort') {
        var stype = btn.getAttribute('data-sort');
        var curKey = S.watchSort || 'default';
        var curType = curKey.split('_')[0];
        var curDesc = curKey.slice(-4) !== '_asc';
        var nextKey;
        if (stype === 'default') nextKey = 'default';
        else nextKey = stype + ((curType === stype ? !curDesc : true) ? '_desc' : '_asc');
        if (nextKey !== curKey) {
          S.watchSort = nextKey;
          S.watchLimit = WATCH_PAGE_SIZE;
          Store.setSettings({ watchSort: nextKey });
          renderWatch();
        }
      }
      else if (action === 'confirm-add') { addStock({ secid: secid, code: btn.getAttribute('data-code'), name: btn.getAttribute('data-name') }); }
      else if (action === 'add-by-code') {
        var code = ($('#stockSearch') || {}).value || '';
        var sid = API.secidOf(code);
        if (!sid) { toast('代码格式有误', '请输入 6 位沪深 A 股代码', true); return; }
        addStock({ secid: sid, code: String(code).replace(/\D/g, ''), name: '自定义代码 ' + String(code).replace(/\D/g, '') });
      }
      else if (action === 'detail') { openDetail(secid, btn.getAttribute('data-tab'), btn.getAttribute('data-name') || ''); }
      else if (action === 'close-detail') { closeDetail(); }
      else if (action === 'open-backup') { openBackupModal(); }
      else if (action === 'check-update') { checkUpdate(); }
      else if (action === 'do-update') { doUpdate(); }
      else if (action === 'show-about') { showAbout(); }
      else if (action === 'kline-sub') {
        S.klineView.sub = btn.getAttribute('data-sub');
        var full = btn.getAttribute('data-full') === '1';
        var rows = periodKlineRows(S.detailSecid || S.selected, S.klineView.period);
        if (rows) {
          var cv = document.getElementById(full ? 'klineCanvasFull' : 'klineCanvas');
          if (cv) drawKlineCanvas(cv, rows, S.klineView);
          $$('.kline-sub').forEach(function (b) { b.classList.toggle('active', b.getAttribute('data-sub') === S.klineView.sub); });
        }
      }
      else if (action === 'kline-zoom') {
        var dir = btn.getAttribute('data-dir');
        S.klineView.count = Math.max(8, Math.round(S.klineView.count * (dir === 'in' ? 0.8 : 1.25)));
        clampKlineView(); redrawKlineActive();
      }
      else if (action === 'kline-pan') {
        var d = btn.getAttribute('data-dir');
        S.klineView.offset = Math.max(0, S.klineView.offset + (d === 'left' ? 10 : -10));
        clampKlineView(); redrawKlineActive();
      }
      else if (action === 'kline-reset') {
        S.klineView.count = 20; S.klineView.offset = 0; S.klineView.cross = null;
        redrawKlineActive();
      }
      else if (action === 'kline-full') { S.klineFull = true; openKlineFull(secid || S.detailSecid); }
      else if (action === 'close-full') { closeKlineFull(); }
      else if (action === 'refresh-news') { toast('正在刷新自选资讯'); loadNews(true); }
      else if (action === 'news-type') {
        S.newsFilter = btn.getAttribute('data-type') || 'all';
        if (S.newsFilter !== 'ann') S.newsCat = 'all';
        refreshNewsViewKeepScroll(true);
      }
      else if (action === 'news-stock') { S.newsStock = btn.getAttribute('data-secid') || 'all'; refreshNewsViewKeepScroll(true); }
      else if (action === 'news-cat') {
        S.newsCat = btn.getAttribute('data-cat') || 'all';
        if (S.newsCat !== 'all') S.newsFilter = 'ann';
        refreshNewsViewKeepScroll(true);
      }
      else if (action === 'news-mark') { S.newsMark = btn.getAttribute('data-mark') || 'all'; refreshNewsViewKeepScroll(true); }
      else if (action === 'news-more') {
        S.newsLimit += NEWS_PAGE_SIZE;
        refreshNewsViewKeepScroll();
      }
      else if (action === 'open-news') {
        var okey = btn.getAttribute('data-key');
        if (okey) openNewsItem(okey); else openNewsUrl(btn.getAttribute('data-url'));
      }
      else if (action === 'news-fav') {
        var fkey = btn.getAttribute('data-key');
        var fitem = S.newsMap[fkey];
        var favOn = Store.toggleNewsFav(fkey, fitem);
        refreshNewsViewKeepScroll();
        toast(favOn ? '已收藏' : '已取消收藏', favOn ? '可在资讯页「收藏」筛选中查看' : '');
      }
      else if (action === 'news-toggle-read') {
        var rkey = btn.getAttribute('data-key');
        Store.markNewsRead(rkey, !Store.isNewsRead(rkey));
        refreshNewsViewKeepScroll();
      }
      else if (action === 'news-read-all') {
        var markedN = markAllNewsRead();
        refreshNewsViewKeepScroll();
        toast('已全部标为已读', markedN ? '共处理 ' + markedN + ' 条资讯' : '暂无可标记的资讯');
      }
      else if (action === 'goto-watch') { switchPage('watch'); }
      else if (action === 'pin') { Store.togglePin(secid); renderWatch(); renderAlertForm(); }
      else if (action === 'watch-group') { openWatchGroupModal(secid); }
      else if (action === 'watch-group-filter') {
        S.watchGroup = btn.getAttribute('data-group') || '';
        S.watchLimit = WATCH_PAGE_SIZE;
        renderWatch();
      }
      else if (action === 'watch-more') {
        S.watchLimit = (Number(S.watchLimit) || WATCH_PAGE_SIZE) + WATCH_PAGE_SIZE;
        renderWatch();
        updateRocketTop();
      }
      /* v1.16.0 分组管理：重命名 / 排序 */
      else if (action === 'open-group-manage') { openGroupManageModal(); }
      else if (action === 'group-move') {
        var mvG = btn.getAttribute('data-group') || '', mvDir = Number(btn.getAttribute('data-dir')) || 0;
        var order = watchGroupNames(Store.getWatch());
        var mi = order.indexOf(mvG), mj = mi + mvDir;
        if (mi >= 0 && mj >= 0 && mj < order.length) {
          var tmp = order[mi]; order[mi] = order[mj]; order[mj] = tmp;
          Store.setGroupOrder(order);
          renderWatchGroupBar(watchGroupNames(Store.getWatch()));
          openGroupManageModal();
        }
      }
      else if (action === 'group-rename') {
        var oldG = btn.getAttribute('data-group') || '';
        var rowEl = btn.closest('.group-manage-row');
        var nameEl = rowEl ? rowEl.querySelector('.gm-name') : null;
        var newG = nameEl ? String(nameEl.value || '').trim().slice(0, 12) : '';
        if (!newG) { toast('分组名称不能为空', '', true); return; }
        if (newG === oldG) { toast('名称未变化'); return; }
        var renamedN = Store.renameWatchGroup(oldG, newG);
        if (S.watchGroup === oldG) S.watchGroup = newG;
        renderWatch(); openGroupManageModal();
        toast('分组已重命名', '「' + oldG + '」→「' + newG + '」，' + renamedN + ' 只自选股已迁移');
      }
      /* v1.16.0 批量管理 */
      else if (action === 'toggle-batch-mode') {
        S.batchMode = !S.batchMode;
        S.batchSel = {};
        renderWatch();
        toast(S.batchMode ? '已进入批量管理' : '已退出批量管理', S.batchMode ? '勾选股票后可批量改分组或批量移出' : '');
      }
      else if (action === 'batch-check') {
        if (S.batchSel[secid]) delete S.batchSel[secid]; else S.batchSel[secid] = true;
        renderWatch();
      }
      else if (action === 'batch-select-all') {
        var curAll = watchGroupNames(Store.getWatch());
        var kwAll = String(S.watchQuery || '').trim().toLowerCase();
        var visibleAll = Store.getWatch().filter(function (s) {
          if (S.watchGroup && String(s.group || '') !== S.watchGroup) return false;
          return watchMatchQuery(s, kwAll);
        }).slice(0, Math.max(S.watchLimit, WATCH_PAGE_SIZE));
        var allChecked = visibleAll.length > 0 && visibleAll.every(function (s) { return !!S.batchSel[s.secid]; });
        visibleAll.forEach(function (s) { if (allChecked) delete S.batchSel[s.secid]; else S.batchSel[s.secid] = true; });
        renderWatch();
      }
      else if (action === 'batch-set-group') {
        var selList = Object.keys(S.batchSel).filter(function (k) { return S.batchSel[k]; });
        if (!selList.length) { toast('请先勾选自选股', '', true); return; }
        var gList = watchGroupNames(Store.getWatch());
        openModal(
          '<div class="modal-head"><h3>批量改分组</h3><button class="close-btn" data-action="close-modal">×</button></div>' +
          '<div class="field"><label>目标分组（留空 = 移出分组）</label>' +
          '<input id="batchGroupName" type="text" maxlength="12" placeholder="例如：白酒 / 科技" autocomplete="off"></div>' +
          (gList.length ? '<div class="sub-title">已有分组（点击填入）</div><div class="skin-row wg-chips">' + gList.map(function (g) {
            return '<button class="skin-chip" data-action="pick-batch-group" data-group="' + esc(g) + '">' + esc(g) + '</button>';
          }).join('') + '</div>' : '') +
          '<div class="modal-foot"><button class="primary-btn" data-action="confirm-batch-group">应用到 ' + selList.length + ' 只</button>' +
          '<button class="ghost-btn" data-action="close-modal">取消</button></div>',
          null, { centered: true }
        );
      }
      else if (action === 'pick-batch-group') {
        var bgi = $('#batchGroupName');
        if (bgi) { bgi.value = btn.getAttribute('data-group') || ''; bgi.focus(); }
      }
      else if (action === 'confirm-batch-group') {
        var selIds = Object.keys(S.batchSel).filter(function (k) { return S.batchSel[k]; });
        var tgt = (($('#batchGroupName') || {}).value || '').trim().slice(0, 12);
        var bn = Store.setWatchGroupBatch(selIds, tgt);
        S.batchSel = {}; S.batchMode = false;
        closeModal(); renderWatch(); renderAlertForm();
        toast('批量分组已更新', '已将 ' + bn + ' 只自选股' + (tgt ? '移入「' + tgt + '」' : '移出分组'));
      }
      else if (action === 'batch-remove') {
        var rmIds = Object.keys(S.batchSel).filter(function (k) { return S.batchSel[k]; });
        if (!rmIds.length) { toast('请先勾选自选股', '', true); return; }
        openModal(
          '<div class="modal-head"><h3>批量移出自选</h3><button class="close-btn" data-action="close-modal">×</button></div>' +
          '<div class="update-box"><div class="update-ok">确定移出勾选的 ' + rmIds.length + ' 只自选股？</div>' +
          '<div class="update-cur">相关价格提醒也会一并删除，此操作不可恢复。</div></div>' +
          '<div class="modal-foot"><button class="ghost-btn" data-action="close-modal">取消</button>' +
          '<button class="primary-btn" data-action="confirm-batch-remove">确认移出</button></div>',
          null, { centered: true }
        );
      }
      else if (action === 'confirm-batch-remove') {
        var cfIds = Object.keys(S.batchSel).filter(function (k) { return S.batchSel[k]; });
        var rn = Store.removeWatchBatch(cfIds);
        cfIds.forEach(function (sid) { delete S.quotes[sid]; syncWatchButtons(sid); });
        S.batchSel = {}; S.batchMode = false;
        closeModal(); refreshWatchDependents();
        toast('已批量移出', '共移出 ' + rn + ' 只自选股及相关提醒');
      }
      else if (action === 'delete-watch-group') {
        var dg = btn.getAttribute('data-group') || '';
        if (!dg) return;
        var dgCount = Store.getWatch().filter(function (s) { return String(s.group || '') === dg; }).length;
        openModal(
          '<div class="modal-head"><h3>删除分组</h3><button class="close-btn" data-action="close-modal">×</button></div>' +
          '<div class="update-box"><div class="update-ok">确定删除分组「' + esc(dg) + '」？</div>' +
          '<div class="update-cur">组内共 ' + dgCount + ' 只自选股，请选择删除方式：</div></div>' +
          '<div class="wg-del-opts">' +
            '<button class="wg-del-opt" data-action="confirm-delete-watch-group" data-group="' + esc(dg) + '" data-mode="group">' +
              '<b>只删除分组</b><span>保留 ' + dgCount + ' 只自选股和价格提醒，仅取消分组标记</span></button>' +
            '<button class="wg-del-opt danger" data-action="confirm-delete-watch-group" data-group="' + esc(dg) + '" data-mode="all">' +
              '<b>删除分组和股票</b><span>一并移除 ' + dgCount + ' 只自选股及相关价格提醒，不可恢复</span></button>' +
          '</div>' +
          '<div class="modal-foot"><button class="ghost-btn" data-action="close-modal">取消</button></div>'
        , null, { centered: true });
      }
      else if (action === 'confirm-delete-watch-group') {
        var cg = btn.getAttribute('data-group') || '';
        var cgAll = btn.getAttribute('data-mode') === 'all';
        var cgSecids = cgAll ? Store.getWatch().filter(function (s) { return String(s.group || '') === cg; })
          .map(function (s) { return s.secid; }) : [];
        var cgCount = Store.deleteWatchGroup(cg, cgAll);
        if (S.watchGroup === cg) S.watchGroup = '';
        if (cgAll) {
          cgSecids.forEach(function (sid) { delete S.quotes[sid]; syncWatchButtons(sid); });
          refreshWatchDependents();
        } else {
          renderWatch();
        }
        closeModal();
        toast(cgAll ? '分组和股票已删除' : '分组已删除',
          cgAll ? '已删除「' + cg + '」及 ' + cgCount + ' 只自选股和相关提醒' : '已取消「' + cg + '」分组，' + cgCount + ' 只自选股已保留');
      }
      else if (action === 'pick-watch-group') {
        var wgIn = $('#wgName');
        if (wgIn) { wgIn.value = btn.getAttribute('data-group') || ''; wgIn.focus(); }
      }
      else if (action === 'save-watch-group') {
        var wgi = $('#wgName');
        Store.setWatchGroup(secid, wgi ? wgi.value : '');
        closeModal();
        renderWatch();
        toast('分组已更新');
      }
      else if (action === 'clear-watch-group') {
        Store.setWatchGroup(secid, '');
        closeModal();
        renderWatch();
        toast('已移出分组');
      }
      else if (action === 'del-watch') {
        var st = Store.getWatch().filter(function (s) { return s.secid === secid; })[0] || {};
        openModal(
          '<div class="modal-head"><h3>删除自选股</h3><button class="close-btn" data-action="close-modal">×</button></div>' +
          '<div class="update-box"><div class="update-ok">确定删除「' + esc(st.name || secid) + '」？</div>' +
          '<div class="update-cur">相关价格提醒也会一并删除，此操作不可恢复。</div></div>' +
          '<div class="modal-foot">' +
            '<button class="ghost-btn" data-action="close-modal">取消</button>' +
            '<button class="primary-btn" data-action="confirm-del-watch" data-secid="' + esc(secid) + '">确认删除</button>' +
          '</div>'
        , null, { centered: true });
      }
      else if (action === 'confirm-del-watch') {
        if (!secid) return;
        Store.removeWatch(secid); delete S.quotes[secid];
        /* 热度/龙虎榜/选股页删自选走的是同一个确认弹窗，
           删完要把这些页面上对应按钮从「删自选」翻回「加自选」。 */
        syncWatchButtons(secid);
        renderWatch(); renderAlertForm(); renderAlerts(); syncNativeAlerts();
        closeModal();
      }
      else if (action === 'set-alert') {
        if (S.detailOpen) closeDetail(true);
        switchPage('alerts');
        var sel = $('#alertStock');
        if (sel && secid) sel.value = secid;
      }
      else if (action === 'add-alert') { addAlertFromForm(); syncNativeAlerts(); }
      else if (action === 'save-alert') {
        function fval(prefix) { return optNum(($('#' + prefix + '-' + id) || {}).value); }
        var f = {
          upper: fval('up'), lower: fval('down'), pctUp: fval('pup'), pctDown: fval('pdn'),
          volRatio: fval('vr'),
          maPeriod: fval('ma'), maDir: (($('#ma-' + id) || {}).value ? (($('#mad-' + id) || {}).value || 'above') : ''),
          newHigh: fval('nh'), newLow: fval('nl'),
          sigLong: fval('sgl'), sigShort: fval('sgs'),
          sigStrong: !!($('#strong-' + id) || {}).checked,
          lzLevel: (($('#lzl-' + id) || {}).value || ''),
          maCross: (($('#mc-' + id) || {}).value || ''),
          maCrossFast: fval('mcf'), maCrossSlow: fval('mcs'),
          drawdownDays: fval('ddn'), drawdownPct: fval('ddp'),
          expireDays: fval('exp')
        };
        if (!validateAlertFields(f, true)) return;
        // 条件变更后重置当日触发标记，使新条件当日仍可生效；改有效期则重新计时
        Store.updateAlert(id, Object.assign({ triggered: {}, enabled: true, expired: false, createdAt: Date.now() }, f));
        renderAlerts(); syncNativeAlerts();
        toast('提醒条件已保存', alertCondText(f));
      }
      else if (action === 'toggle-alert') {
        var al = Store.getAlerts().filter(function (a) { return a.id === id; })[0];
        if (al) {
          var reEnable = al.enabled === false;
          /* 过期后手动重新启用：视为续用，清除过期标记并重新计算有效期 */
          Store.updateAlert(id, reEnable
            ? { enabled: true, expired: false, createdAt: Date.now() }
            : { enabled: false });
          renderAlerts(); syncNativeAlerts();
          if (reEnable && al.expired) toast('规则已重新启用', '有效期已从当前时间重新计算');
        }
      }
      else if (action === 'remove-alert') { Store.removeAlert(id); renderAlerts(); syncNativeAlerts(); toast('提醒已删除'); }
      else if (action === 'toggle-notify') { toggleNotify(); }
      else if (action === 'review-goto-list') {
        var rl = document.getElementById('reviewList');
        if (rl && rl.scrollIntoView) { try { rl.scrollIntoView({ behavior: 'smooth', block: 'start' }); } catch (e) { rl.scrollIntoView(); } }
      }
      else if (action === 'review-toggle') {
        var dayEl = btn.closest ? btn.closest('.review-day') : null;
        var dkey = btn.getAttribute('data-date');
        if (dayEl && dkey) {
          var nowCollapsed = dayEl.classList.toggle('collapsed');
          S.reviewOpen[dkey] = !nowCollapsed;
          btn.setAttribute('aria-expanded', nowCollapsed ? 'false' : 'true');
        }
      }
      else if (action === 'review-expand-all' || action === 'review-collapse-all') {
        var openAll = action === 'review-expand-all';
        $$('.review-day').forEach(function (el) {
          var dk = el.getAttribute('data-review-day');
          el.classList.toggle('collapsed', !openAll);
          if (dk) S.reviewOpen[dk] = openAll;
          var hd = el.querySelector('.review-day-head');
          if (hd) hd.setAttribute('aria-expanded', openAll ? 'true' : 'false');
        });
      }
      else if (action === 'review-more') {
        S.reviewDayLimit = (Number(S.reviewDayLimit) || 14) + 14;
        renderReview();
      }
      else if (action === 'review-generate') {
        if (S.reviewBusy) return;
        S.reviewBusy = true;
        renderReviewToolbar();
        reviewRun(null, true).then(function (r) {
          if (S.page === 'review') renderReviewToolbar();
          if (!r || !r.ok) {
            if (r && r.reason === 'storage') {
              toast('复盘未保存', '本机存储空间不足' + (r.usedMB ? '（已用约 ' + r.usedMB + 'MB）' : '') + '，无法写入今日预测。请清理浏览器站点数据后重试', true);
            } else if (r && r.reason === 'noData') toast('暂时无法生成', '没有取到自选股的日K数据，请检查网络后重试', true);
            else if (r && r.reason === 'noWatch') toast('暂时无法生成', '请先在「盯盘」页添加自选股', true);
            else if (r && r.reason === 'finalized') toast('该交易日已收盘定稿', r.date + ' 的收盘预测已保存，不再用盘中结果覆盖', false);
            else if (r && r.reason !== 'busy') toast('生成复盘失败', '请稍后重试', true);
            return;
          }
          var skipped = (r.total - r.count) > 0 ? '，' + (r.total - r.count) + '只因停牌或数据滞后未生成' : '';
          if (r.provisional) {
            toast('已生成盘中暂定结果', r.date + ' · ' + r.count + ' 只自选股标为「暂定」，不纳入命中统计；收盘后会自动重算为收盘口径' + skipped, false);
          } else {
            toast('复盘已生成', r.date + ' · 已存档 ' + r.count + ' 只自选股的收盘预测' + skipped + '。当日预测需等下一交易日收盘后才能对照涨跌，下滑可查看预测明细');
          }
          /* 生成后把明细列表滚进视野：统计卡首屏在无次日数据时全是 0 / —，容易让人误以为没生成 */
          setTimeout(function () {
            var el = document.getElementById('reviewList');
            if (el && el.scrollIntoView) { try { el.scrollIntoView({ behavior: 'smooth', block: 'start' }); } catch (e) { el.scrollIntoView(); } }
          }, 350);
        });
      }
      else if (action === 'toggle-review-notify') {
        var rset = Store.getSettings();
        var rOn = rset.reviewNotify === false;
        Store.setSettings({ reviewNotify: rOn });
        S.reviewNotified = false;
        renderSettings();
        toast(rOn ? '复盘提醒已开启' : '复盘提醒已关闭', rOn ? '下一交易日收盘后会提示上一交易日的预测命中情况' : '将不再发送复盘提醒');
      }
      else if (action === 'toggle-daily-brief') {
        var dset = Store.getSettings();
        var dOn = dset.dailyBrief === false;
        Store.setSettings({ dailyBrief: dOn });
        if (dOn) { S.dailyBriefDone = false; try { localStorage.removeItem(DAILY_BRIEF_KEY); } catch (e) {} }
        renderSettings();
        toast(dOn ? '收盘播报已开启' : '收盘播报已关闭', dOn ? '交易日收盘后首次打开会汇总播报一次' : '将不再发送收盘播报');
      }
      else if (action === 'toggle-quiet') {
        var qset = Store.getSettings();
        var qOn = !qset.quietEnabled;
        Store.setSettings({ quietEnabled: qOn });
        renderSettings();
        toast(qOn ? '勿扰时段已开启' : '勿扰时段已关闭', qOn ? (qset.quietStart || '22:00') + ' ~ ' + (qset.quietEnd || '07:00') + ' 内不弹提醒' : '提醒恢复正常');
      }
      else if (action === 'toggle-annpush') {
        var aset = Store.getSettings();
        var nextOn = aset.annPush === false;
        Store.setSettings({ annPush: nextOn });
        syncNativeAlerts(); renderSettings();
        toast(nextOn ? '重要公告推送已开启' : '重要公告推送已关闭', nextOn ? '后台发现自选股重要公告时会推送到系统通知栏' : '将不再推送新公告提醒');
      }
      else if (action === 'reset-source') {
        if (window.API && API.resetFuse) API.resetFuse();
        S.klineCache = {}; S.heatCache = {};
        refreshAll(true);
        toast('正在重新检测数据源', '将重新探测主源并自动选择可用接口');
      }
      else if (action === 'save-lzcfg') { saveLowZoneCfg(); }
      else if (action === 'reset-lzcfg') {
        if (!window.LowZone) return;
        Store.resetLowZoneCfg();
        S.lowZoneResult = {}; S.lzMarkCache = null;
        renderEntry();
        toast('已恢复默认参数', '低位判定回到出厂口径');
      }
      else if (action === 'select-stock') { S.selected = secid; renderPage(S.page); }
      /* ---- 策略广场 / 组合信号 / 扫描 / 回测 / 信号订阅 ---- */
      else if (action === 'kline-boll') {
        S.klineView.boll = !S.klineView.boll;
        $$('[data-action="kline-boll"]').forEach(function (b) { b.classList.toggle('active', !!S.klineView.boll); });
        redrawKlineActive();
      }
      else if (action === 'kline-period') {
        var pd = btn.getAttribute('data-period') || 'trend';
        S.klineView.period = pd;
        S.klineView.offset = 0;
        S.klineView.cross = null;
        var inFull = btn.getAttribute('data-full') === '1' || S.klineFull;
        if (inFull) openKlineFull(S.detailSecid || secid);
        else renderDetailTab();
      }
      else if (action === 'goto-strategy') {
        if (secid) S.selected = secid;
        closeModal();
        switchPage('strategy');
      }
      else if (action === 'toggle-strategy') {
        var scfg = Store.getStrategyCfg();
        var enabledMap = Object.assign({}, scfg.enabled || {});
        enabledMap[id] = enabledMap[id] === false;
        Store.setStrategyCfg({ enabled: enabledMap });
        if (S.strategyAll) {
          var scBox = $('#strategyContent');
          var scSecid = ensureSelected();
          var scRows = S.strategyRows || (S.klineCache[scSecid] && S.klineCache[scSecid].data);
          var scStock = Store.getWatch().filter(function (s) { return s.secid === scSecid; })[0] || {};
          if (scBox && scRows) scBox.innerHTML = buildStrategyPageHtml(S.strategyAll, scStock, scRows, scSecid);
          renderBacktest();
          renderScanResults();
        } else { renderStrategy(); }
        toast(enabledMap[id] === false ? '策略已停用' : '策略已启用', '批量扫描的组合同向统计将按新设置计算');
      }
      else if (action === 'save-weights') {
        var wObj = {};
        Stats.IND_ORDER.forEach(function (k) {
          var el = $('#w-' + k);
          var v = el ? parseInt(el.value, 10) : 0;
          wObj[k] = isFinite(v) ? Math.max(0, Math.min(100, v)) : 0;
        });
        var sumW = Stats.IND_ORDER.reduce(function (a, k) { return a + (wObj[k] || 0); }, 0);
        if (sumW <= 0) { toast('权重不能全部为 0', '请至少给一个指标设置大于 0 的权重', true); return; }
        var lt = parseInt(($('#wt-long') || {}).value, 10);
        var st = parseInt(($('#wt-short') || {}).value, 10);
        if (!isFinite(lt)) lt = 20;
        if (!isFinite(st)) st = -20;
        if (lt <= st) { toast('阈值关系有误', '看涨阈值应大于看跌阈值', true); return; }
        Store.setStrategyCfg({ weights: wObj, longThreshold: lt, shortThreshold: st });
        S.backtestResult = null;
        S.scanResults = null;
        renderStrategy();
        renderWatch();
        toast('权重与阈值已保存', '综合加权评分按新配置重新计算');
      }
      else if (action === 'reset-weights') {
        Store.setStrategyCfg({ weights: Object.assign({}, Stats.DEFAULT_WEIGHTS), longThreshold: 20, shortThreshold: -20 });
        S.backtestResult = null;
        S.scanResults = null;
        renderStrategy();
        renderWatch();
        toast('已恢复默认权重', '权重合计 ' + Object.keys(Stats.DEFAULT_WEIGHTS).reduce(function (a, k) { return a + Stats.DEFAULT_WEIGHTS[k]; }, 0) + '，阈值 ±20');
      }
      else if (action === 'save-custom') {
        var cname = (($('#ct-name') || {}).value || '').trim();
        if (!cname) { toast('请填写组合名称', '', true); return; }
        var cw = {}, cnt = 0;
        Stats.IND_ORDER.forEach(function (k) {
          var ck = $('#cc-' + k);
          if (ck && ck.checked) {
            var wv = parseInt(($('#cw-' + k) || {}).value, 10);
            cw[k] = isFinite(wv) && wv > 0 ? wv : 10; cnt++;
          }
        });
        if (!cnt) { toast('请至少勾选一个指标', '', true); return; }
        var clt = parseInt(($('#ct-long') || {}).value, 10), cst = parseInt(($('#ct-short') || {}).value, 10);
        if (!isFinite(clt)) clt = 20;
        if (!isFinite(cst)) cst = -20;
        if (clt <= cst) { toast('阈值关系有误', '看涨阈值应大于看跌阈值', true); return; }
        var ccfg = Store.getStrategyCfg();
        var list = (ccfg.custom || []).slice();
        list.push({ id: 'custom_' + Date.now(), name: cname, weights: cw, longThreshold: clt, shortThreshold: cst, createdAt: Date.now() });
        Store.setStrategyCfg({ custom: list });
        renderStrategy();
        toast('自建组合已保存', cname + ' 已加入批量扫描与回测可选策略');
      }
      else if (action === 'del-custom') {
        var dcfg = Store.getStrategyCfg();
        Store.setStrategyCfg({ custom: (dcfg.custom || []).filter(function (c) { return c.id !== id; }) });
        if (S.backtestId === id) { S.backtestId = 'weighted'; S.backtestResult = null; }
        renderStrategy();
        toast('已删除自建组合');
      }
      else if (action === 'run-scan') { runBatchScan(); }
      else if (action === 'scan-filter') {
        S.scanFilter = btn.getAttribute('data-filter') || 'all';
        renderScanResults();
      }
      else if (action === 'run-backtest') {
        var bs = $('#bt-strategy');
        if (bs) S.backtestId = bs.value;
        runBacktest();
      }
      else if (action === 'save-bt-scheme') { saveBtScheme(); }
      else if (action === 'remove-bt-scheme') {
        Store.removeBtScheme(id);
        renderBtCompare();
        toast('对比方案已删除');
      }
      else if (action === 'clear-bt-schemes') {
        if (!Store.getBtSchemes().length) { toast('暂无对比方案'); return; }
        if (window.confirm('确定清空全部已保存的回测对比方案？')) {
          Store.clearBtSchemes(); renderBtCompare(); toast('对比方案已清空');
        }
      }
      else if (action === 'toggle-subs') {
        var tsubs = Store.getSignalSubs();
        Store.setSignalSubs({ enabled: !tsubs.enabled });
        renderSignalSubs();
        toast(!tsubs.enabled ? '信号推送已开启' : '信号推送已关闭', !tsubs.enabled ? '出现新信号时推送到手机通知栏' : '将不再推送信号提醒');
      }
      else if (action === 'save-subs') { saveSignalSubs(); }
      else if (action === 'set-theme') {
        var theme = btn.getAttribute('data-skin');
        Store.setSettings({ theme: theme });
        applyTheme(theme); renderSettings();
        toast('皮肤已切换', theme === 'dark' ? '暗色主题'
          : (theme === 'system' ? '跟随系统（' + (systemTheme() === 'dark' ? '深色' : '浅色') + '）'
          : (theme === 'glass' ? '液态玻璃主题'
          : (theme === 'manga' ? '赤潮少年漫 · 红涨主题'
          : (theme === 'sakura' ? '樱花粉 · 静香主题' : '经典红主题')))));
      }
      else if (action === 'heat-tab') { S.heatTab = btn.getAttribute('data-tab'); S.heatSector = null; renderHeat(); }
      else if (action === 'heat-kind') { S.heatKind = btn.getAttribute('data-kind'); renderHeat(); }
      else if (action === 'open-sector') { S.heatSector = { code: btn.getAttribute('data-code'), name: btn.getAttribute('data-name') }; renderHeat(); }
      else if (action === 'toggle-sector-sub') {
        var sc = btn.getAttribute('data-code') || '', sn = btn.getAttribute('data-name') || '';
        var sk = btn.getAttribute('data-kind') || S.heatKind;
        var on = Store.toggleSectorSub(sc, sn, sk);
        /* v1.16.2：只局部更新星标与顶部订阅条，不整块重绘列表。
           重绘会先塞入 loading 占位使高度骤减，浏览器强制回退滚动位置，
           页面看起来会「往下动」；顶部面板高度变化时按差值补偿滚动。 */
        btn.classList.toggle('on', on);
        btn.textContent = on ? '★ 已订阅' : '☆ 订阅';
        var box = $('#heatContent'), panel = $('#mySectorsPanel');
        var oldH = panel ? panel.offsetHeight : 0;
        var y = window.scrollY || window.pageYOffset || 0;
        var subs = Store.getSectorSubs();
        var cached = S.heatCache['sectors_' + sk];
        var rows = cached && cached.data ? cached.data : [];
        if (!subs.length) {
          if (panel) panel.remove();
        } else if (!panel) {
          panel = document.createElement('div');
          panel.className = 'panel my-sectors';
          panel.id = 'mySectorsPanel';
          panel.innerHTML = mySectorsHtml(subs, rows);
          var bar = box && box.querySelector('.selector-bar');
          if (box) box.insertBefore(panel, bar && bar.nextSibling ? bar.nextSibling : box.firstChild);
        } else {
          panel.innerHTML = mySectorsHtml(subs, rows);
        }
        var delta = (panel ? panel.offsetHeight : 0) - oldH;
        if (delta) { try { window.scrollTo(0, y + delta); } catch (e) {} }
        updateRocketTop();
        toast(on ? '板块已订阅' : '已取消订阅', on ? (sn + ' · 收盘后汇总提醒板块涨跌') : sn);
      }
      else if (action === 'back-heat') { S.heatSector = null; renderHeat(); }
      else if (action === 'watch-toggle') {
        watchToggle(secid, btn.getAttribute('data-code') || '', btn.getAttribute('data-name') || '');
      }
      else if (action === 'ai-stock') { S.aiSecid = secid; S.aiResult = null; S.aiError = ''; S.aiBusy = false; S.aiToken++; renderAI(); }
      else if (action === 'ai-horizon') {
        var h = Number(btn.getAttribute('data-h'));
        var idx = S.aiHorizons.indexOf(h);
        if (idx >= 0) S.aiHorizons.splice(idx, 1); else S.aiHorizons.push(h);
        S.aiHorizons.sort(function (a, b) { return a - b; });
        S.aiResult = null; S.aiError = ''; S.aiBusy = false; S.aiToken++;
        renderAI();
      }
      else if (action === 'ai-run') { runAI(); }
      else if (action === 'ai-rank') { runAiRank(); }
      /* 选股（v1.11.0） */
      else if (action === 'pick-run') { runPick(); }
      else if (action === 'pick-abort') { abortPick(); }
      else if (action === 'pick-reset') {
        Store.resetPickCfg(); S.pickCfg = null;
        S.pickItems = null; S.pickSummary = null; S.pickCoarse = null;
        S.pickPhase = 'idle'; S.pickProgress = null; S.pickError = '';
        renderPick(); toast('已恢复默认筛选条件');
      }
      else if (action === 'pick-pool') {
        var pool = btn.getAttribute('data-pool') === 'watch' ? 'watch' : 'all';
        collectPickCfg();
        S.pickCfg.pool = pool;
        Store.setPickCfg({ pool: pool });
        renderPick();
      }
      else if (action === 'pick-alert') { pickSetAlert(secid, btn.getAttribute('data-code') || '', btn.getAttribute('data-name') || ''); }
      else if (action === 'pick-add-all') { pickAddAll(); }
      else if (action === 'pick-strategy') {
        var stg = btn.getAttribute('data-strategy') === 'strong' ? 'strong' : 'low';
        if (stg !== S.pickStrategy) { S.pickStrategy = stg; Store.setSettings({ pickStrategy: stg }); renderPick(); }
      }
      else if (action === 'strong-run') { runStrongPick(); }
      else if (action === 'strong-reset') {
        Store.setSettings({ strongPick: { topN: 30, pctMin: 5 } });
        renderPick(); toast('已恢复默认强势筛选条件');
      }
      else if (action === 'strong-add-final') { strongAddFinal(); }
      else if (action === 'strong-add-top') { strongAddTop(); }
      else if (action === 'strong-remove-top') { strongRemoveTop(); }
      else if (action === 'llm-run') { llmRun(secid || (S.llmState && S.llmState.secid), false); }
      else if (action === 'llm-regen') { llmRun(secid || (S.llmState && S.llmState.secid), true); }
      else if (action === 'save-llm') { saveLlmSettings(); }
      else if (action === 'clear-llm-key') { clearLlmKey(); }
      else if (action === 'clear-llm-cache') { clearLlmCache(); }
      else if (action === 'goto-llm-settings') { /* 1.7.8 起隐藏设置入口，保留动作名兼容旧缓存页面 */ }
      else if (action === 'gen-report') { generateDailyReport().then(function () { renderHistory(); toast('报告已生成', '仅用于个人复盘学习'); }); }
      else if (action === 'pick-date') { S.historyDate = btn.getAttribute('data-date'); renderHistory(); }
      else if (action === 'export') { exportData('full'); }
      else if (action === 'backup-lite') { exportData('lite'); }
      else if (action === 'backup-full') { exportData('full'); }
      else if (action === 'import-backup') {
        var fi = $('#backupImportFile');
        if (fi) { fi.value = ''; fi.click(); }
      }
      else if (action === 'clean-old-snapshots') {
        var res = Store.pruneSnapshotsBefore(30);
        openBackupModal();
        toast(res.days ? '已清理旧快照' : '无需清理', res.days ? ('删除 ' + res.days + ' 天，释放 ' + fmtBytes(res.bytes)) : '最近 30 天内已是全部快照');
      }
      else if (action === 'clear-history') {
        if (window.confirm('【重要提示】此操作将清空本机保存的行情快照、提醒记录和统计报告，且不可恢复。建议先导出数据。确定继续？')) {
          Store.clearHistory(); S.historyDate = null; renderHistory(); toast('本地历史已清空');
        }
      }
      /* 动态渲染后同步无障碍语义 */
      linkFieldLabels(document);
      syncToggleAria(document);
    });

    document.addEventListener('input', function (e) {
      var t = e.target;
      if (t && t.id === 'newsSearch') {
        S.newsQuery = t.value || '';
        S.newsLimit = NEWS_PAGE_SIZE;
        renderNewsView();
      }
      if (t && t.id === 'watchSearch') {
        S.watchQuery = t.value || '';
        S.watchLimit = WATCH_PAGE_SIZE;
        renderWatch();
      }
    });

    document.addEventListener('change', function (e) {
      var t = e.target;
      if (t.id === 'setInterval') { Store.setSettings({ intervalSec: parseInt(t.value, 10) || 10 }); scheduleTimer(); syncNativeAlerts(); toast('刷新间隔已更新'); }
      if (t.id === 'setAmp') { Store.setSettings({ ampThreshold: parseFloat(t.value) || 3 }); syncNativeAlerts(); }
      if (t.id === 'setQuick') { Store.setSettings({ quickThreshold: parseFloat(t.value) || 1.2 }); syncNativeAlerts(); }
      if (t.id === 'backupImportFile' && t.files && t.files[0]) importBackupFile(t.files[0]);
      if (t.id === 'quietStart' || t.id === 'quietEnd') {
        var qs = {};
        qs[t.id] = t.value || (t.id === 'quietStart' ? '22:00' : '07:00');
        Store.setSettings(qs);
        toast('勿扰时段已更新', (t.id === 'quietStart' ? t.value : (Store.getSettings().quietStart || '22:00')) + ' ~ ' +
          (t.id === 'quietEnd' ? t.value : (Store.getSettings().quietEnd || '07:00')));
      }
    });

    window.addEventListener('online', function () { refreshAll(false); });
    window.addEventListener('offline', function () { var n = $('#netStatus'); n.textContent = '离线'; n.className = 'status-chip status-soft offline'; });
    /* 横屏全屏看 K 线时旋转屏幕，画布尺寸会变，必须重绘（canvas 不会自动缩放内容） */
    var _fsResizeTimer = null;
    function onViewportResize() {
      if (!S.klineFullRedraw) return;
      if (_fsResizeTimer) clearTimeout(_fsResizeTimer);
      _fsResizeTimer = setTimeout(function () {
        _fsResizeTimer = null;
        if (S.klineFullRedraw) { try { S.klineFullRedraw(); } catch (e) {} }
      }, 120);
    }
    window.addEventListener('resize', onViewportResize);
    window.addEventListener('scroll', function () { trackPageScroll(); updateRocketTop(); }, { passive: true });
    window.addEventListener('orientationchange', function () {
      /* 部分安卓机 orientationchange 早于布局更新，延迟一点再算 */
      setTimeout(onViewportResize, 260);
    });
  }

  function toggleNotify() {
    var settings = Store.getSettings();
    var PA = priceAlertPlugin();
    // 原生环境：开启时申请系统通知权限，随后把配置同步给后台闹钟
    if (!settings.notify && PA && PA.requestPermission) {
      PA.requestPermission().then(function (r) {
        if (r && r.granted) {
          Store.setSettings({ notify: true });
          syncNativeAlerts(); renderSettings();
          toast('系统通知已开启', '价格到达时会推送到手机通知栏，App 关闭也生效');
        } else {
          toast('未获得通知权限', '请在系统设置中允许本应用通知', true);
        }
      }).catch(function () { toast('通知权限请求失败', '请在系统设置中允许本应用通知', true); });
      return;
    }
    var LN = localNotificationsPlugin();
    if (!settings.notify && LN && LN.requestPermission) {
      LN.requestPermission().then(function (r) {
        if (r && r.granted) { Store.setSettings({ notify: true }); syncNativeAlerts(); renderSettings(); toast('通知已开启'); }
        else { toast('未获得通知权限', '页面内提醒仍然可用', true); }
      }).catch(function () { toast('通知权限请求失败', '页面内提醒仍然可用', true); });
      return;
    }
    if (!settings.notify && 'Notification' in window && Notification.permission === 'default') {
      Notification.requestPermission().then(function (p) {
        if (p === 'granted') { Store.setSettings({ notify: true }); syncNativeAlerts(); renderSettings(); toast('通知已开启'); }
        else { toast('未获得通知权限', '页面内提醒仍然可用', true); }
      }).catch(function () { toast('通知权限请求失败', '页面内提醒仍然可用', true); });
    } else {
      Store.setSettings({ notify: !settings.notify });
      syncNativeAlerts();
      renderSettings();
      toast(settings.notify ? '通知已关闭' : '通知已开启', settings.notify ? '' : '页面内提醒仍然可用');
    }
  }

  function registerSW() {
    if ('serviceWorker' in navigator && location.protocol !== 'file:') {
      navigator.serviceWorker.register('sw.js').catch(function () {});
    }
  }

  var _lastStorageWarn = 0;
  function init() {
    /* v1.15.19：任何 localStorage 写入失败都冒泡到界面，不再静默丢自选/预警/复盘 */
    if (Store.setWriteErrorHandler) Store.setWriteErrorHandler(function (key) {
      var now = Date.now();
      if (now - _lastStorageWarn < 20000) return;
      _lastStorageWarn = now;
      toast('本机存储空间不足', '「' + key + '」未能保存，请到「我的 → 数据备份与恢复」清理旧快照', true);
    });
    /* v1.13.0 量化策略实验室：启动即注入工具（toast/弹窗/图表），保证 #quant hash 直达可用 */
    if (window.QuantInit) { window.QuantInit({ esc: esc, toast: toast, openModal: openModal, closeModal: closeModal, makeChart: makeChart, destroyCharts: destroyCharts }); window.QuantInit = null; }
    if (window.Quant2Init && window.Quant) { window.Quant2Init(window.Quant); window.Quant2Init = null; }
    bindEvents();
    /* 旧版「清爽蓝」皮肤已下线，历史设置归一到经典红，避免皮肤行无选中项 */
    if (Store.getSettings().theme === 'blue') Store.setSettings({ theme: 'red' });
    applyTheme(Store.getSettings().theme);
    S.watchSort = Store.getSettings().watchSort || 'default';
    if (!Store.getSettings().ack) showDisclaimer();
    /* v1.12.22：启动即预加载交易日历（法定节假日休市、复盘下一交易日判定依赖它）
       v1.12.26：日历就绪后迁移旧版盘中误定稿快照，并补跑一次收盘自动复盘
       （即使行情刷新失败，只要日K接口可用也能把当日暂定重算为收盘定稿） */
    if (window.TradeCal && TradeCal.preload) {
      try {
        TradeCal.preload(function () {
          try { Store.migrateLegacyReviewDays(); } catch (e) {}
          try { updateStatus(); } catch (e) {}
          if (S.page === 'review') { try { renderReview(); } catch (e) {} }
          try { reviewSaveDaily(); } catch (e) {}
        });
      } catch (e) {}
    }
    loadQuotesFromCache();
    updateStatus();
    renderWatch();
    var hash = (location.hash || '').replace('#', '');
    /* v1.11.0：AI 推演页已下线，旧链接 #ai / #history 统一落到选股页，避免点旧链接白屏 */
    var pageHash = (hash === 'ai' || hash === 'history') ? 'pick' : hash;
    if (['watch', 'alerts', 'strategy', 'news', 'heat', 'pick', 'review', 'me', 'quant'].indexOf(pageHash) >= 0) switchPage(pageHash, 'reset');
    window.__handleBack = handleBack;
    window.__getPageStack = function () { return S.pageStack.slice(); };
    window.__fuseWatchSignal = function (trad, ai) { return fuseWatchSignal(trad, ai); };
    window.__getWatchScan = function () { return S.scanResults; };
    window.__openDetail = function (secid, tab) { try { openDetail(secid, tab); return true; } catch (e) { return false; } };
    window.__scanNewStock = function (secid) { try { scanNewStock(secid); return true; } catch (e) { return false; } };
    window.__getScanState = function () { return { busy: S.scanBusy, keys: Object.keys(S.scanResults || {}), ts: S.scanTs || 0 }; };
    window.__openAnnouncement = function (item) { try { openAnnouncement(item); return true; } catch (e) { return false; } };
    window.__aiRun = function (secid) { if (secid) S.aiSecid = secid; runAI(); return true; };
    window.__aiResult = function () { return S.aiResult; };
    window.__llmRun = function (secid, force) { try { llmRun(secid || (S.llmState && S.llmState.secid), !!force); return true; } catch (e) { return false; } };
    window.__llmState = function () { return S.llmState; };
    window.__getLowZoneState = function () {
      return { keys: Object.keys(S.lowZoneResult || {}), markCache: S.lzMarkCache ? (S.lzMarkCache.marks || []).length : null };
    };
    window.__seedLowZoneState = function () {
      S.lowZoneResult = { '1.600519': { state: 'watch' } };
      S.lzMarkCache = { rows: [], marks: [{ i: 0, state: 'watch' }] };
    };
    window.__checkLowZoneAlerts = function () { try { checkLowZoneAlerts(); return true; } catch (e) { return false; } };
    window.__clearKlineCache = function () { S.klineCache = {}; S.lzMarkCache = null; S.lowZoneResult = {}; return true; };
    /* 全屏横屏 K 线测试钩子 */
    window.__openKlineFull = function (secid) { try { openKlineFull(secid); return true; } catch (e) { return false; } };
    window.__klineFullState = function () {
      return {
        open: !!document.querySelector('.modal-backdrop.modal-fs'),
        title: (($('.kline-fs-head h3') || {}).textContent) || '',
        klineFull: S.klineFull,
        count: S.klineView.count,
        prevCount: S.klineFullPrevCount == null ? null : S.klineFullPrevCount,
        canvas: !!document.getElementById('klineCanvasFull')
      };
    };
    window.__klineCount = function () { return S.klineView.count; };
    window.__openFromNotification = function (secid, tab) {
      try { return handleNativeRoute(secid, tab); } catch (e) { return false; }
    };
    /* v1.12.22 复盘口径 / 交易日历测试钩子 */
    window.__marketState = function () { return marketState(); };
    window.__reviewRun = function (auto) {
      if (auto) return reviewSaveDaily();
      return reviewRun(null, true, {});
    };
    window.__reviewNextDayPct = function (secid, date) { return reviewNextDayPct(secid, date); };
    window.__reviewRender = function () { try { renderReview(); return true; } catch (e) { return false; } };
    window.__reviewToolbarNote = function () {
      var el = document.querySelector('#reviewToolbar .review-toolbar-note');
      return el ? el.textContent : '';
    };
    scheduleTimer();
    refreshAll(false);
    registerSW();
    // 原生系统通知：启动时同步提醒规则并取回后台推送记录
    // 原生 APK：标记外壳，让 CSS 用 env(safe-area-inset-top) + fallback 避开系统状态栏
    if (capBridge() && document.body) document.body.classList.add('native-shell');
    if (hasNativeNotify()) {
      syncNativeAlerts();
      pullNativeLogs();
      consumeNativeRoute();
      ensureLlmNativeListener();
      // 前台时恢复监听：切回页面主动拉一次，保证离线期间的通知记录可见；并处理通知点击路由
      document.addEventListener('visibilitychange', function () {
        if (!document.hidden) { syncNativeAlerts(); pullNativeLogs(); consumeNativeRoute(); }
      });
    }
    // 每天首次打开自动检查更新（静默；有新版本才弹窗；断网不记录、下次再试）
    setTimeout(autoCheckUpdateDaily, 1200);
    document.addEventListener('visibilitychange', function () {
      if (!document.hidden) autoCheckUpdateDaily();
    });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
