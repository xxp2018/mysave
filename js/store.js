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
    list.push({ secid: stock.secid, code: stock.code, name: stock.name, pinned: false, addedAt: Date.now() });
    setWatch(list);
    return true;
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

  /* ---------- 复盘：每日预测快照（v1.12.12） ----------
     结构 { 交易日: { done: 是否已保存当日快照, savedAt, items: { secid: 预测记录 } } }
     预测记录只保留复盘需要的字段；实际涨跌到复盘时再按日K回查，不在这里冗余。 */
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
  /* 写入/覆盖某交易日的某只股票预测记录 */
  function setReviewItem(date, secid, item) {
    var all = getReviews();
    var day = all[date] || { items: {}, savedAt: 0 };
    if (!day.items || typeof day.items !== 'object') day.items = {};
    day.items[secid] = Object.assign({}, day.items[secid] || {}, item, { secid: secid });
    all[date] = day;
    saveReviews(all);
    return day;
  }

  function exportAll() {
    return {
      exportAt: new Date().toISOString(),
      note: '个人金融数据学习用途，不构成任何投资建议。',
      watch: getWatch(), alerts: getAlerts(), settings: getSettings(),
      snapshots: getSnapshots(), alertLogs: getAlertLogs(), reports: getReports()
    };
  }
  function clearHistory() {
    ['snapshots', 'alertLogs', 'reports'].forEach(function (k) { localStorage.removeItem(PREFIX + k); });
  }

  return {
    dateStr: dateStr, clockStr: clockStr,
    getWatch: getWatch, setWatch: setWatch, addWatch: addWatch, removeWatch: removeWatch,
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
    exportAll: exportAll, clearHistory: clearHistory
  };
})();
