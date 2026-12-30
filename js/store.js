/* 本地数据存储：自选股、提醒、行情快照、统计报告 */
window.Store = (function () {
  'use strict';

  var PREFIX = 'sdtool_';
  var KEEP_DAYS = 90;

  var DEFAULT_WATCH = [
    { secid: '1.600519', code: '600519', name: '贵州茅台', pinned: true, addedAt: Date.now() },
    { secid: '0.000001', code: '000001', name: '平安银行', pinned: false, addedAt: Date.now() },
    { secid: '0.300750', code: '300750', name: '宁德时代', pinned: false, addedAt: Date.now() }
  ];
  var DEFAULT_SETTINGS = { intervalSec: 10, ampThreshold: 3, quickThreshold: 1.2, notify: true, ack: false, theme: 'red', annPush: true, reviewNotify: true };

  function read(key, fallback) {
    try {
      var raw = localStorage.getItem(PREFIX + key);
      return raw ? JSON.parse(raw) : fallback;
    } catch (e) { return fallback; }
  }
  function write(key, value) {
    try { localStorage.setItem(PREFIX + key, JSON.stringify(value)); return true; } catch (e) { return false; }
  }
  function pad(n) { return n < 10 ? '0' + n : '' + n; }
  function dateStr(d) {
    /* v1.12.22：不传 d 时取北京时间（东八区）自然日，与 A 股交易日一致；
       设备时区不在东八区时，避免把行情记到前一天/后一天名下 */
    if (!d && window.TradeCal && TradeCal.bjDateStr) return TradeCal.bjDateStr();
    d = d || new Date();
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
  }
  function clockStr(ts) {
    var d = new Date(ts || Date.now());
    return pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds());
  }

  function getWatch() {
    var list = read('watch', null);
    return Array.isArray(list) ? list : DEFAULT_WATCH.slice();
  }
  function setWatch(list) { return write('watch', list); }
  function addWatch(stock) {
    var list = getWatch();
    if (list.some(function (s) { return s.secid === stock.secid; })) return false;
    var item = { secid: stock.secid, code: stock.code, name: stock.name, pinned: false, addedAt: Date.now() };
    if (stock.group) item.group = String(stock.group);
    list.push(item);
    setWatch(list);
    return true;
  }
  function setWatchGroup(secid, group) {
    var list = getWatch();
    var g = String(group == null ? '' : group).trim().slice(0, 12);
    var hit = false;
    list.forEach(function (s) {
      if (s.secid !== secid) return;
      hit = true;
      if (g) s.group = g; else delete s.group;
    });
    if (hit) setWatch(list);
    return hit;
  }
  /* 删除分组：默认仅清除组内股票的 group 标记，保留自选股与提醒；
     withStocks=true 时连同组内自选股及相关价格提醒一并删除 */
  function deleteWatchGroup(group, withStocks) {
    var g = String(group || '').trim();
    if (!g) return 0;
    var list = getWatch(), n = 0;
    if (withStocks) {
      var removed = {};
      var kept = list.filter(function (s) {
        if (String(s.group || '') === g) { removed[s.secid] = 1; n++; return false; }
        return true;
      });
      if (n) {
        setWatch(kept);
        setAlerts(getAlerts().filter(function (a) { return !removed[a.secid]; }));
      }
      return n;
    }
    list.forEach(function (s) {
      if (String(s.group || '') === g) { delete s.group; n++; }
    });
    if (n) setWatch(list);
    return n;
  }
  function removeWatch(secid) {
    setWatch(getWatch().filter(function (s) { return s.secid !== secid; }));
    setAlerts(getAlerts().filter(function (a) { return a.secid !== secid; }));
  }
  function togglePin(secid) {
    var list = getWatch();
    list.forEach(function (s) { if (s.secid === secid) s.pinned = !s.pinned; });
    list.sort(function (a, b) { return (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0); });
    setWatch(list);
  }
  function sortWatch(list) {
    return list.slice().sort(function (a, b) { return (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0); });
  }

  function getAlerts() {
    var list = read('alerts', []);
    return Array.isArray(list) ? list : [];
  }
  function setAlerts(list) { return write('alerts', list); }
  function addAlert(alert) {
    var list = getAlerts();
    list.push(Object.assign({ id: 'a' + Date.now() + Math.floor(Math.random() * 1000), createdAt: Date.now(), triggered: {} }, alert));
    setAlerts(list);
  }
  function updateAlert(id, patch) {
    var list = getAlerts();
    list.forEach(function (a) { if (a.id === id) Object.assign(a, patch); });
    setAlerts(list);
  }
  function removeAlert(id) { setAlerts(getAlerts().filter(function (a) { return a.id !== id; })); }

  function getSettings() { return Object.assign({}, DEFAULT_SETTINGS, read('settings', {})); }
  function setSettings(patch) { return write('settings', Object.assign(getSettings(), patch)); }

  function getSnapshots() { return read('snapshots', {}); }
  function getDay(date) {
    var all = getSnapshots();
    return all[date] || { quotes: {} };
  }
  function saveQuotes(quotes) {
    if (!quotes || !quotes.length) return;
    var all = getSnapshots();
    var date = dateStr();
    var day = all[date] || { quotes: {} };
    var hm = pad(new Date().getHours()) + ':' + pad(new Date().getMinutes());

    quotes.forEach(function (q) {
      var rec = day.quotes[q.secid] || { points: [], firstAt: Date.now() };
      rec.last = {
        code: q.code, name: q.name, price: q.price, pct: q.pct, change: q.change,
        high: q.high, low: q.low, volume: q.volume, amount: q.amount, ts: Date.now()
      };
      var points = rec.points || [];
      if (!points.length || points[points.length - 1][0] !== hm) {
        points.push([hm, q.price]);
        if (points.length > 500) points.shift();
      }
      rec.points = points;
      day.quotes[q.secid] = rec;
    });
    all[date] = day;
    prune(all);
    write('snapshots', all);
  }
  function prune(all) {
    var dates = Object.keys(all).sort();
    while (dates.length > KEEP_DAYS) { delete all[dates.shift()]; }
  }

  function getAlertLogs() { var a = read('alertLogs', []); return Array.isArray(a) ? a : []; }
  function addAlertLog(log) {
    var list = getAlertLogs();
    list.unshift(Object.assign({ id: 'l' + Date.now() + Math.floor(Math.random() * 1000), ts: Date.now(), date: dateStr() }, log));
    write('alertLogs', list.slice(0, 400));
  }

  /* ---------- 相对低位判定参数（v1.8.9） ----------
     只存用户改过的字段，缺省由 LowZone.cfg() 补默认值，升级加新参数时不必迁移数据。 */
  function getLowZoneCfg() {
    var c = read('lowZoneCfg', null);
    return (c && typeof c === 'object') ? c : {};
  }
  function setLowZoneCfg(patch) {
    return write('lowZoneCfg', Object.assign(getLowZoneCfg(), patch || {}));
  }
  function resetLowZoneCfg() {
    return write('lowZoneCfg', {});
  }

  /* ---------- 选股筛选条件（v1.11.0） ----------
     与低位判定参数分开存：低位阈值共用 getLowZoneCfg，这里只存「选股怎么筛」。 */
  function getPickCfg() {
    var c = read('pickCfg', null);
    return (c && typeof c === 'object') ? c : {};
  }
  function setPickCfg(patch) {
    return write('pickCfg', Object.assign(getPickCfg(), patch || {}));
  }
  function resetPickCfg() {
    return write('pickCfg', {});
  }

  /* ---------- 策略广场配置 / 信号订阅 / 信号历史 ---------- */
  var DEFAULT_STRATEGY_CFG = {
    enabled: { maMacd: true, maKdj: true, maRsi: true, volPrice: true, boll: true, resonance: true, multiPeriod: true, weighted: true },
    weights: null, longThreshold: 20, shortThreshold: -20, custom: []
  };
  function getStrategyCfg() {
    var c = read('strategyCfg', null) || {};
    return {
      enabled: Object.assign({}, DEFAULT_STRATEGY_CFG.enabled, c.enabled || {}),
      weights: c.weights || null,
      longThreshold: c.longThreshold != null ? c.longThreshold : DEFAULT_STRATEGY_CFG.longThreshold,
      shortThreshold: c.shortThreshold != null ? c.shortThreshold : DEFAULT_STRATEGY_CFG.shortThreshold,
      custom: Array.isArray(c.custom) ? c.custom : []
    };
  }
  function setStrategyCfg(patch) {
    return write('strategyCfg', Object.assign(getStrategyCfg(), patch || {}));
  }

  var DEFAULT_SIGNAL_SUBS = {
    enabled: true,
    types: { long: true, short: true, divergence: true, breakout: true },
    onlyStrong: false, quietOn: true, quietStart: '22:00', quietEnd: '08:00'
  };
  function getSignalSubs() {
    var c = read('signalSubs', null) || {};
    return {
      enabled: c.enabled !== false,
      types: Object.assign({}, DEFAULT_SIGNAL_SUBS.types, c.types || {}),
      onlyStrong: !!c.onlyStrong,
      quietOn: c.quietOn !== false,
      quietStart: c.quietStart || DEFAULT_SIGNAL_SUBS.quietStart,
      quietEnd: c.quietEnd || DEFAULT_SIGNAL_SUBS.quietEnd
    };
  }
  function setSignalSubs(patch) {
    var cur = getSignalSubs();
    var next = Object.assign({}, cur, patch || {});
    if (patch && patch.types) next.types = Object.assign({}, cur.types, patch.types);
    return write('signalSubs', next);
  }
  function getSignalLogs() { var a = read('signalLogs', []); return Array.isArray(a) ? a : []; }
  function addSignalLog(log) {
    var list = getSignalLogs();
    list.unshift(Object.assign({ id: 'sl' + Date.now() + Math.floor(Math.random() * 1000), ts: Date.now(), date: dateStr() }, log));
    write('signalLogs', list.slice(0, 200));
  }
  function getLastSignals() { var m = read('lastSignals', {}); return (m && typeof m === 'object') ? m : {}; }
  function setLastSignals(map) { return write('lastSignals', map || {}); }

  /* ---------- 自选资讯：已读 / 收藏 / 回测对比方案 ---------- */
  function getNewsMarks() {
    var m = read('newsMarks', null);
    if (!m || typeof m !== 'object') m = {};
    if (!m.read || typeof m.read !== 'object') m.read = {};
    if (!m.fav || typeof m.fav !== 'object') m.fav = {};
    return m;
  }
  function saveNewsMarks(m) {
    // 已读最多保留 1500 条、收藏最多 150 条，按时间裁剪最旧的
    function trim(obj, max) {
      var keys = Object.keys(obj);
      if (keys.length <= max) return obj;
      keys.sort(function (a, b) { return (Number(obj[a] && obj[a].ts) || 0) - (Number(obj[b] && obj[b].ts) || 0); });
      keys.slice(0, keys.length - max).forEach(function (k) { delete obj[k]; });
      return obj;
    }
    m.read = trim(m.read, 1500);
    m.fav = trim(m.fav, 150);
    return write('newsMarks', m);
  }
  function markNewsRead(key, read) {
    if (!key) return;
    var m = getNewsMarks();
    if (read === false) delete m.read[key];
    else if (!m.read[key]) m.read[key] = { ts: Date.now() };
    saveNewsMarks(m);
  }
  function isNewsRead(key) { return !!getNewsMarks().read[key]; }
  function toggleNewsFav(key, item) {
    if (!key) return false;
    var m = getNewsMarks();
    if (m.fav[key]) { delete m.fav[key]; saveNewsMarks(m); return false; }
    if (item) {
      m.fav[key] = {
        ts: Date.now(),
        item: {
          type: item.type, cat: item.cat || '', id: item.id || '', title: item.title || '',
          time: item.time || '', src: item.src || '', summary: item.summary || '', url: item.url || '',
          stockName: item.stockName || '', stockCode: item.stockCode || '', secid: item.secid || ''
        }
      };
    }
    saveNewsMarks(m);
    return true;
  }
  function isNewsFav(key) { return !!getNewsMarks().fav[key]; }
  function getNewsFavs() {
    var fav = getNewsMarks().fav;
    return Object.keys(fav).map(function (k) {
      var v = fav[k];
      if (!v || !v.item) return null;
      return Object.assign({ key: k }, v.item);
    }).filter(Boolean).sort(function (a, b) { return (fav[b.key].ts || 0) - (fav[a.key].ts || 0); });
  }
  function getBtSchemes() { var a = read('btSchemes', []); return Array.isArray(a) ? a : []; }
  function addBtScheme(scheme) {
    var list = getBtSchemes();
    list.unshift(Object.assign({ id: 'bs' + Date.now() + Math.floor(Math.random() * 1000), ts: Date.now() }, scheme));
    return write('btSchemes', list.slice(0, 10));
  }
  function removeBtScheme(id) {
    return write('btSchemes', getBtSchemes().filter(function (s) { return s.id !== id; }));
  }
  function clearBtSchemes() { return write('btSchemes', []); }

  function getReports() { return read('reports', {}); }
  function saveReport(date, report) {
    var all = getReports();
    all[date] = report;
    var keys = Object.keys(all).sort();
    while (keys.length > KEEP_DAYS) { delete all[keys.shift()]; }
    write('reports', all);
  }

  /* ---------- 复盘：每日预测快照（v1.12.12；v1.12.22 区分盘中暂定 / 收盘最终） ----------
     结构 { 交易日: { done: 是否已有「收盘口径」的完整快照, savedAt, doneAt, items: { secid: 预测记录 } } }
     - done=true 只代表「已按收盘口径定稿」；盘中生成的暂定快照写 provisional=true、不写 done，
       这样收盘后 reviewSaveDaily 仍会自动重算并定稿，不会被盘中结果永久占位。
     - items 记录里带 provisional:true 的条目属于暂定预测：复盘统计/提醒/前端命中判定一律不纳入，
       收盘定稿后同一只股票的条目会被收盘口径覆盖（暂定标记随之清除）。
     - 预测记录只保留复盘需要的字段；实际涨跌到复盘时再按日K回查，不在这里冗余。 */
  function getReviews() {
    var all = read('reviews', {});
    return (all && typeof all === 'object') ? all : {};
  }
  function saveReviews(all) {
    var keys = Object.keys(all).sort();
    while (keys.length > KEEP_DAYS) { delete all[keys.shift()]; }
    return write('reviews', all);
  }
  function getReviewDay(date) {
    var day = getReviews()[date];
    return (day && typeof day === 'object') ? day : null;
  }
  /* 某条预测记录是否暂定（盘中口径） */
  function isProvisionalItem(it) { return !!(it && it.provisional); }
  /* 某交易日是否已按收盘口径定稿（兼容旧数据：无 done 字段的旧记录按「有 items 即已定稿」处理？
     不——旧版本 done 恒写 true，只可能 true；缺失 done 说明从未保存过完整快照，不能当作已定稿） */
  function isReviewDayDone(day) { return !!(day && day.done); }
  /* 过滤掉暂定条目，返回可直接用于统计的 items 副本（不修改入参） */
  function settledReviewItems(items) {
    var out = {};
    if (!items || typeof items !== 'object') return out;
    Object.keys(items).forEach(function (sid) {
      var it = items[sid];
      if (!it || it.provisional) return;
      out[sid] = it;
    });
    return out;
  }
  /* v1.12.26：一次性迁移 v1.12.22 之前写入的旧复盘快照。
     旧版 reviewRun 无论盘中还是收盘都写 done=true，导致盘中生成的快照在升级后
     仍被 reviewSaveDaily 当作已定稿跳过，收盘后永远不会自动重算。
     按 doneAt 区分新旧定稿；对旧快照用 savedAt 的北京时间判断当时是否已过收盘：
       - 交易日 15:00 之后：确属收盘口径，补 doneAt 保留定稿，不改动历史统计；
       - 盘中 / 时间缺失 / 非交易日：清除 done，条目标 provisional，等待收盘自动重算。
     幂等：处理后要么有 doneAt、要么无 done，不会重复迁移。 */
  function migrateLegacyReviewDays() {
    var all = getReviews();
    var changed = 0, reset = 0;
    Object.keys(all).forEach(function (date) {
      var day = all[date];
      if (!day || day.done !== true || day.doneAt) return;
      var ts = Number(day.savedAt) || 0;
      var closed = false;
      if (ts > 0) {
        var raw = new Date(ts);
        if (!isNaN(raw.getTime())) {
          var bj = new Date(ts + (raw.getTimezoneOffset() + 480) * 60000);
          var ds = bj.getFullYear() + '-' + pad(bj.getMonth() + 1) + '-' + pad(bj.getDate());
          var mins = bj.getHours() * 60 + bj.getMinutes();
          var cal = (typeof window !== 'undefined' && window.TradeCal) ? window.TradeCal : null;
          var isTd = cal && cal.isTradingDay ? cal.isTradingDay(ds) : (bj.getDay() !== 0 && bj.getDay() !== 6);
          closed = !!isTd && mins >= 900;
        }
      }
      if (closed) {
        day.doneAt = ts;
      } else {
        delete day.done;
        delete day.savedAt;
        day.provisionalAt = ts || Date.now();
        day.legacyProvisional = true;
        if (day.items && typeof day.items === 'object') {
          Object.keys(day.items).forEach(function (sid) {
            if (day.items[sid]) day.items[sid].provisional = true;
          });
        }
        reset++;
      }
      all[date] = day;
      changed++;
    });
    if (changed) saveReviews(all);
    return { changed: changed, reset: reset };
  }
  /* 写入/覆盖某交易日的某只股票预测记录 */
  function setReviewItem(date, secid, item) {
    var all = getReviews();
    var day = all[date] || { items: {}, savedAt: 0 };
    if (!day.items || typeof day.items !== 'object') day.items = {};
    var merged = Object.assign({}, day.items[secid] || {}, item, { secid: secid });
    /* provisional 三态：true=本次是暂定；false=显式定稿；未提供（如 llmFinish 只补写 llm 字段）→ 沿用既有标记，
       避免把盘中暂定记录误标成收盘口径 */
    if (item && item.provisional === true) merged.provisional = true;
    else if (item && item.provisional === false) delete merged.provisional;
    day.items[secid] = merged;
    all[date] = day;
    saveReviews(all);
    return day;
  }
  /* v1.12.18：一次写入某交易日的全部预测记录（合并为单次序列化落盘）。
     逐股 setReviewItem 会让整份 reviews 被反复 JSON.stringify，条数多时既慢又放大配额风险；
     这里返回写入是否成功，供上层在「存不下」时明确提示，而不是静默丢数据。
     v1.12.22：options.provisional=true 表示本次是盘中暂定结果——条目带 provisional:true，
     且不写 done（收盘后自动保存仍会重算定稿）；options.provisional 为假表示收盘口径，
     写入 done=true、doneAt，并清除暂定标记。opts.done 兼容旧调用（true=收盘定稿）。 */
  function saveReviewDay(date, items, done, opts) {
    /* 兼容三种调用：saveReviewDay(date, items, true) / (date, items, true, {provisional:true})
       / (date, items, false)。provisional 只写暂定标记，绝不写 done。 */
    opts = opts || {};
    var provisional = !!opts.provisional;
    var finalDone = !provisional && done !== false;
    var all = getReviews();
    var day = all[date] || { items: {}, savedAt: 0 };
    if (!day.items || typeof day.items !== 'object') day.items = {};
    /* 收盘定稿时先处理上一次盘中暂定的条目：定稿是当日权威口径，
       上一轮有、本轮没生成的股票（停牌等）不应以暂定数据混进收盘口径。
       但若该条目上附有收盘后写入的大模型结果（llmFinish 只收录非盘中结果），保留 llm 部分不丢。 */
    if (finalDone) {
      Object.keys(day.items).forEach(function (sid) {
        var old = day.items[sid];
        if (!old || !old.provisional) return;
        if (old.llm) {
          day.items[sid] = { secid: old.secid || sid, code: old.code, name: old.name, llm: old.llm };
        } else {
          delete day.items[sid];
        }
      });
    }
    /* 已定稿的交易日不再被盘中暂定写入降级/污染 */
    if (provisional && day.done) { return false; }
    (items || []).forEach(function (it) {
      if (!it || !it.secid) return;
      var merged = Object.assign({}, day.items[it.secid] || {}, it, { secid: it.secid });
      if (provisional) merged.provisional = true;
      else delete merged.provisional;
      day.items[it.secid] = merged;
    });
    if (finalDone) { day.done = true; day.savedAt = Date.now(); day.doneAt = Date.now(); }
    else if (provisional) { day.provisionalAt = Date.now(); }
    all[date] = day;
    /* v1.12.18：先直接写；失败（本机配额被分时快照占满）时逐日丢弃最旧的分时快照再试。
       复盘是用户主动要保存的核心数据，分时点是可再取的辅助数据，配额不足时优先保住复盘。 */
    var keys = Object.keys(all).sort();
    while (keys.length > KEEP_DAYS) { delete all[keys.shift()]; }
    if (write('reviews', all)) return true;
    var snaps = getSnapshots();
    var sdates = Object.keys(snaps).sort();
    while (sdates.length) {
      delete snaps[sdates.shift()];
      write('snapshots', snaps);
      if (write('reviews', all)) return true;
    }
    return false;
  }
  /* 本机已用存储（字节，粗估：UTF-16 每字符 2 字节） */
  function storageUsed() {
    var used = 0;
    try {
      for (var i = 0; i < localStorage.length; i++) {
        var k = localStorage.key(i);
        if (k && k.indexOf(PREFIX) === 0) used += (k.length + (localStorage.getItem(k) || '').length) * 2;
      }
    } catch (e) {}
    return used;
  }

  function exportAll() {
    return {
      exportAt: new Date().toISOString(),
      note: '个人金融数据学习用途，不构成任何投资建议。',
      watch: getWatch(), alerts: getAlerts(), settings: getSettings(),
      snapshots: getSnapshots(), alertLogs: getAlertLogs(), reports: getReports(),
      reviews: getReviews()
    };
  }
  function clearHistory() {
    ['snapshots', 'alertLogs', 'reports'].forEach(function (k) { localStorage.removeItem(PREFIX + k); });
  }

  return {
    dateStr: dateStr, clockStr: clockStr,
    getWatch: getWatch, setWatch: setWatch, addWatch: addWatch, setWatchGroup: setWatchGroup, deleteWatchGroup: deleteWatchGroup, removeWatch: removeWatch,
    togglePin: togglePin, sortWatch: sortWatch,
    getAlerts: getAlerts, setAlerts: setAlerts, addAlert: addAlert, updateAlert: updateAlert, removeAlert: removeAlert,
    getSettings: getSettings, setSettings: setSettings,
    getSnapshots: getSnapshots, getDay: getDay, saveQuotes: saveQuotes,
    getStrategyCfg: getStrategyCfg, setStrategyCfg: setStrategyCfg,
    getLowZoneCfg: getLowZoneCfg, setLowZoneCfg: setLowZoneCfg, resetLowZoneCfg: resetLowZoneCfg,
    getPickCfg: getPickCfg, setPickCfg: setPickCfg, resetPickCfg: resetPickCfg,
    getSignalSubs: getSignalSubs, setSignalSubs: setSignalSubs,
    getSignalLogs: getSignalLogs, addSignalLog: addSignalLog,
    getLastSignals: getLastSignals, setLastSignals: setLastSignals,
    getAlertLogs: getAlertLogs, addAlertLog: addAlertLog,
    getNewsMarks: getNewsMarks, markNewsRead: markNewsRead, isNewsRead: isNewsRead,
    toggleNewsFav: toggleNewsFav, isNewsFav: isNewsFav, getNewsFavs: getNewsFavs,
    getBtSchemes: getBtSchemes, addBtScheme: addBtScheme, removeBtScheme: removeBtScheme, clearBtSchemes: clearBtSchemes,
    getReports: getReports, saveReport: saveReport,
    getReviews: getReviews, saveReviews: saveReviews, getReviewDay: getReviewDay, setReviewItem: setReviewItem,
    saveReviewDay: saveReviewDay, isReviewDayDone: isReviewDayDone, isProvisionalItem: isProvisionalItem,
    settledReviewItems: settledReviewItems, migrateLegacyReviewDays: migrateLegacyReviewDays, storageUsed: storageUsed,
    exportAll: exportAll, clearHistory: clearHistory
  };
})();
