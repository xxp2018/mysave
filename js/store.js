/* 本地数据存储：自选股、提醒、行情快照、统计报告 */
window.Store = (function () {
  'use strict';

  var PREFIX = 'sdtool_';
  var KEEP_DAYS = 90;
  /* v1.15.19：分时快照按体积裁剪的预算（UTF-16 字符数，约 1.2M / 5.24M 上限）。
     Android WebView（Chromium）的 localStorage 内核配额常量是 10 MiB，但每个字符按
     UTF-16 计 2 字节，实际容量为 5,242,880 个字符（业界通称 5MB）。
     把快照限在 120 万字符，给自选/预警/复盘/配置留出充足余量，避免写满后静默失败。 */
  var SNAP_BUDGET_CHARS = 1200000;
  var _writeErrorHandler = null;
  var _snapCache = null;

  var DEFAULT_WATCH = [
    { secid: '1.600519', code: '600519', name: '贵州茅台', pinned: true, addedAt: Date.now() },
    { secid: '0.000001', code: '000001', name: '平安银行', pinned: false, addedAt: Date.now() },
    { secid: '0.300750', code: '300750', name: '宁德时代', pinned: false, addedAt: Date.now() }
  ];
  var DEFAULT_SETTINGS = { intervalSec: 10, ampThreshold: 3, quickThreshold: 1.2, notify: true, ack: false, theme: 'red', annPush: true, reviewNotify: true, dailyBrief: true };

  function read(key, fallback) {
    try {
      var raw = localStorage.getItem(PREFIX + key);
      return raw ? JSON.parse(raw) : fallback;
    } catch (e) { return fallback; }
  }
  function setWriteErrorHandler(fn) { _writeErrorHandler = fn; }
  function write(key, value) {
    try {
      localStorage.setItem(PREFIX + key, JSON.stringify(value));
      return true;
    } catch (e) {
      if (typeof _writeErrorHandler === 'function') {
        try { _writeErrorHandler(key, e); } catch (ignored) {}
      }
      return false;
    }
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
    /* 写不进去就不能报「添加成功」，否则重启后自选凭空消失 */
    return setWatch(list);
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
    var cfg = getGroupCfg();
    if (cfg.order.indexOf(g) >= 0) {
      cfg.order = cfg.order.filter(function (x) { return x !== g; });
      setGroupOrder(cfg.order);
    }
    return n;
  }
  /* v1.16.0 分组管理：重命名（含目标分组合并）、批量改分组、批量移出自选 */
  function getGroupCfg() {
    var c = read('groupCfg', null);
    return { order: (c && Array.isArray(c.order)) ? c.order.slice() : [] };
  }
  function setGroupOrder(order) {
    var seen = {}, out = [];
    (Array.isArray(order) ? order : []).forEach(function (g) {
      var s = String(g || '').trim().slice(0, 12);
      if (s && !seen[s]) { seen[s] = 1; out.push(s); }
    });
    return write('groupCfg', { order: out });
  }
  function renameWatchGroup(from, to) {
    var oldG = String(from || '').trim();
    var newG = String(to || '').trim().slice(0, 12);
    if (!oldG) return 0;
    var list = getWatch(), n = 0;
    list.forEach(function (s) {
      if (String(s.group || '') === oldG) { n++; if (newG) s.group = newG; else delete s.group; }
    });
    if (n) setWatch(list);
    var cfg = getGroupCfg();
    var idx = cfg.order.indexOf(oldG);
    if (idx >= 0) {
      cfg.order.splice(idx, 1);
      if (newG && cfg.order.indexOf(newG) < 0) cfg.order.push(newG);
      setGroupOrder(cfg.order);
    } else if (newG && cfg.order.indexOf(newG) < 0) {
      cfg.order.push(newG); setGroupOrder(cfg.order);
    }
    return n;
  }
  function setWatchGroupBatch(secids, group) {
    var set = {};
    (Array.isArray(secids) ? secids : []).forEach(function (s) { set[s] = 1; });
    var g = String(group == null ? '' : group).trim().slice(0, 12);
    var list = getWatch(), n = 0;
    list.forEach(function (s) {
      if (!set[s.secid]) return;
      n++;
      if (g) s.group = g; else delete s.group;
    });
    if (n) setWatch(list);
    if (g) {
      var cfg = getGroupCfg();
      if (cfg.order.indexOf(g) < 0) { cfg.order.push(g); setGroupOrder(cfg.order); }
    }
    return n;
  }
  function removeWatch(secid) { return removeWatchBatch([secid]); }
  function removeWatchBatch(secids) {
    var set = {};
    (Array.isArray(secids) ? secids : []).forEach(function (s) { set[s] = 1; });
    var list = getWatch();
    var kept = list.filter(function (s) { return !set[s.secid]; });
    var n = list.length - kept.length;
    if (!n) return 0;
    setWatch(kept);
    setAlerts(getAlerts().filter(function (a) { return !set[a.secid]; }));
    return n;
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

  function getSnapshots() {
    /* 交易时段每 10 秒读写一次，整包 JSON.parse 太重；进程内缓存一份，
       仅在 clearHistory / 导入恢复 / 写入失败时失效。 */
    if (!_snapCache) {
      var v = read('snapshots', null);
      _snapCache = (v && typeof v === 'object' && !Array.isArray(v)) ? v : {};
    }
    return _snapCache;
  }
  function invalidateSnapshots() { _snapCache = null; }
  function getDay(date) {
    var all = getSnapshots();
    return all[date] || { quotes: {} };
  }
  function saveQuotes(quotes) {
    if (!quotes || !quotes.length) return false;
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
    var ok = write('snapshots', all);
    if (!ok) invalidateSnapshots();
    return ok;
  }
  function prune(all) {
    var dates = Object.keys(all).sort();
    while (dates.length > KEEP_DAYS) { delete all[dates.shift()]; }
    /* 按体积从旧到新丢弃，直到低于快照预算；只按天数留 90 天会在
       自选股较多时把 localStorage 撑爆，且写入失败没有任何提示。 */
    var sizes = {}, total = 0;
    function dayChars(d) {
      if (sizes[d] == null) {
        try { sizes[d] = JSON.stringify(all[d]).length; } catch (e) { sizes[d] = 0; }
      }
      return sizes[d];
    }
    dates.forEach(function (d) { total += dayChars(d); });
    while (dates.length > 1 && total > SNAP_BUDGET_CHARS) {
      var old = dates.shift();
      total -= dayChars(old);
      delete all[old];
      delete sizes[old];
    }
  }
  /* 用户主动清理旧快照：保留最近 keepDays 天，返回清理天数与释放字节数 */
  function pruneSnapshotsBefore(keepDays) {
    var all = getSnapshots();
    var cutoff = dateStr(new Date(Date.now() - (keepDays || 30) * 86400000));
    var removed = 0, freed = 0;
    Object.keys(all).sort().forEach(function (d) {
      if (d >= cutoff) return;
      try { freed += JSON.stringify(all[d]).length; } catch (e) {}
      delete all[d];
      removed++;
    });
    if (removed) {
      if (!write('snapshots', all)) invalidateSnapshots();
    }
    return { days: removed, bytes: freed };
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

  /* ---------- 板块订阅（v1.16.0） ---------- */
  function getSectorSubs() {
    var a = read('sectorSubs', []);
    return Array.isArray(a) ? a : [];
  }
  function setSectorSubs(list) {
    return write('sectorSubs', (Array.isArray(list) ? list : []).slice(0, 20));
  }
  function toggleSectorSub(code, name, kind) {
    var c = String(code || '');
    if (!c) return false;
    var list = getSectorSubs();
    var idx = -1;
    list.forEach(function (s, i) { if (s && String(s.code) === c) idx = i; });
    if (idx >= 0) { list.splice(idx, 1); setSectorSubs(list); return false; }
    list.push({ code: c, name: String(name || c), kind: kind || '' });
    setSectorSubs(list);
    return true;
  }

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
      if (!write('snapshots', snaps)) invalidateSnapshots();
      if (write('reviews', all)) return true;
    }
    return false;
  }
  /* 本机已用存储：以 UTF-16 字符数为单位（与 Chromium 的 5,242,880 字符上限同口径，
     显示时 1 MiB = 1,048,576 字符，满额即 5.0 MB）。键名与值都计入。 */
  function storageUsed() { return storageBreakdown().total; }
  function storageBreakdown() {
    var items = [], total = 0;
    try {
      for (var i = 0; i < localStorage.length; i++) {
        var k = localStorage.key(i);
        if (!k || k.indexOf(PREFIX) !== 0) continue;
        var chars = k.length + (localStorage.getItem(k) || '').length;
        items.push({ key: k.slice(PREFIX.length), bytes: chars });
        total += chars;
      }
    } catch (e) {}
    items.sort(function (a, b) { return b.bytes - a.bytes; });
    return { total: total, items: items };
  }

  /* ---------- 备份与恢复（v1.15.19） ----------
     两档导出：lite=全部配置与记录（不含分时快照，几十 KB，换机够用）；
     full=在 lite 基础上附带 snapshots（可能几 MB，适合长期归档）。
     导入一律「合并去重、本地优先」，绝不覆盖现有自选/预警/密钥，避免误导入把数据冲掉。 */
  var DATA_KEYS = [
    'watch', 'alerts', 'settings', 'strategyCfg', 'lowZoneCfg', 'pickCfg',
    'signalSubs', 'signalLogs', 'lastSignals', 'newsMarks', 'btSchemes',
    'alertLogs', 'reports', 'reviews', 'groupCfg', 'sectorSubs'
  ];
  function rawGet(key) {
    try { return localStorage.getItem(PREFIX + key); } catch (e) { return null; }
  }
  function exportAll(mode) {
    var full = mode === 'full';
    var out = {
      app: 'stockpan', schema: 2, mode: full ? 'full' : 'lite',
      exportAt: new Date().toISOString(),
      note: '个人金融数据学习用途，不构成任何投资建议。',
      watch: getWatch(), alerts: getAlerts(), settings: getSettings(),
      strategyCfg: read('strategyCfg', {}), lowZoneCfg: getLowZoneCfg(), pickCfg: getPickCfg(),
      signalSubs: read('signalSubs', {}), signalLogs: getSignalLogs(), lastSignals: getLastSignals(),
      newsMarks: getNewsMarks(), btSchemes: getBtSchemes(),
      alertLogs: getAlertLogs(), reports: getReports(), reviews: getReviews(),
      groupCfg: getGroupCfg(), sectorSubs: getSectorSubs()
    };
    var prov = rawGet('llm_provider');
    if (prov) out.llmProvider = prov;
    var llmCfg = read('llm_cfg', null);
    if (llmCfg) out.llmCfg = llmCfg;
    if (full) out.snapshots = getSnapshots();
    return out;
  }
  function mergeWatch(local, incoming) {
    var out = Array.isArray(local) ? local.slice() : [];
    var have = {};
    out.forEach(function (s) { if (s && s.secid) have[s.secid] = 1; });
    (Array.isArray(incoming) ? incoming : []).forEach(function (s) {
      if (!s || !s.secid || have[s.secid]) return;
      have[s.secid] = 1;
      out.push(s);
    });
    return out;
  }
  function mergeById(local, incoming, max) {
    var seen = {}, out = [];
    function add(list) {
      (Array.isArray(list) ? list : []).forEach(function (it) {
        if (!it || typeof it !== 'object') return;
        var id = String(it.id || it.key || it.ts || JSON.stringify(it).slice(0, 80));
        if (seen[id]) return;
        seen[id] = 1;
        out.push(it);
      });
    }
    add(local); add(incoming);
    if (out.length && out[0].ts != null) {
      out.sort(function (a, b) { return (Number(b.ts) || 0) - (Number(a.ts) || 0); });
    }
    return max ? out.slice(0, max) : out;
  }
  function mergeDateDict(local, incoming, mergeDay) {
    var out = Object.assign({}, local && typeof local === 'object' ? local : {});
    if (!incoming || typeof incoming !== 'object') return out;
    Object.keys(incoming).sort().forEach(function (d) {
      var a = out[d], b = incoming[d];
      if (!a) { out[d] = b; return; }
      if (!b || typeof b !== 'object' || typeof a !== 'object') return;
      out[d] = mergeDay ? mergeDay(a, b) : a;
    });
    return out;
  }
  function importData(data) {
    if (!data || typeof data !== 'object' || Array.isArray(data)) return { ok: false, error: '备份文件格式不正确' };
    var known = DATA_KEYS.filter(function (k) { return data[k] !== undefined; });
    if (known.indexOf('snapshots') < 0 && data.snapshots !== undefined) known.push('snapshots');
    if (data.llmProvider !== undefined) known.push('llmProvider');
    if (data.llmCfg !== undefined) known.push('llmCfg');
    if (!known.length) return { ok: false, error: '未识别到可恢复的数据字段' };
    var failed = [];
    function save(key, value) {
      if (!write(key, value)) failed.push(key);
    }
    if (data.watch !== undefined) save('watch', mergeWatch(getWatch(), data.watch));
    if (data.alerts !== undefined) save('alerts', mergeById(getAlerts(), data.alerts, 2000));
    if (data.settings !== undefined) {
      /* 不能直接拿 getSettings() 兜底：它带默认值，会把备份里的间隔/皮肤等覆盖回默认 */
      var localSettings = read('settings', null);
      if (!localSettings || typeof localSettings !== 'object') localSettings = {};
      save('settings', Object.assign({}, data.settings, localSettings));
    }
    if (data.strategyCfg !== undefined) save('strategyCfg', Object.assign({}, data.strategyCfg, read('strategyCfg', {})));
    if (data.lowZoneCfg !== undefined) save('lowZoneCfg', Object.assign({}, data.lowZoneCfg, getLowZoneCfg()));
    if (data.pickCfg !== undefined) save('pickCfg', Object.assign({}, data.pickCfg, getPickCfg()));
    if (data.signalSubs !== undefined) save('signalSubs', Object.assign({}, data.signalSubs, read('signalSubs', {})));
    if (data.signalLogs !== undefined) save('signalLogs', mergeById(getSignalLogs(), data.signalLogs, 200));
    if (data.lastSignals !== undefined) save('lastSignals', Object.assign({}, data.lastSignals, getLastSignals()));
    if (data.newsMarks !== undefined) {
      var nm = getNewsMarks(), im = data.newsMarks || {};
      save('newsMarks', {
        read: Object.assign({}, im.read || {}, nm.read || {}),
        fav: Object.assign({}, im.fav || {}, nm.fav || {})
      });
    }
    if (data.btSchemes !== undefined) save('btSchemes', mergeById(getBtSchemes(), data.btSchemes, 10));
    if (data.groupCfg !== undefined) {
      var localOrder = getGroupCfg().order;
      var incOrder = (data.groupCfg && Array.isArray(data.groupCfg.order)) ? data.groupCfg.order : [];
      var seenG = {};
      var mergedOrder = localOrder.concat(incOrder).filter(function (g) {
        var k = String(g || '');
        if (!k || seenG[k]) return false;
        seenG[k] = 1; return true;
      });
      save('groupCfg', { order: mergedOrder });
    }
    if (data.sectorSubs !== undefined) {
      var localSubs = getSectorSubs(), seenS = {};
      localSubs.forEach(function (s) { if (s && s.code) seenS[String(s.code)] = 1; });
      (Array.isArray(data.sectorSubs) ? data.sectorSubs : []).forEach(function (s) {
        if (!s || !s.code || seenS[String(s.code)]) return;
        seenS[String(s.code)] = 1;
        localSubs.push(s);
      });
      save('sectorSubs', localSubs.slice(0, 20));
    }
    if (data.alertLogs !== undefined) save('alertLogs', mergeById(getAlertLogs(), data.alertLogs, 400));
    if (data.reports !== undefined) save('reports', mergeDateDict(getReports(), data.reports));
    if (data.reviews !== undefined) {
      save('reviews', mergeDateDict(getReviews(), data.reviews, function (a, b) {
        var items = Object.assign({}, (b && b.items) || {});
        Object.keys((a && a.items) || {}).forEach(function (sid) { items[sid] = a.items[sid]; });
        return Object.assign({}, b, a, { items: items });
      }));
    }
    if (data.snapshots !== undefined) {
      var snaps = mergeDateDict(getSnapshots(), data.snapshots, function (a, b) {
        var q = Object.assign({}, (b && b.quotes) || {});
        Object.keys((a && a.quotes) || {}).forEach(function (sid) { q[sid] = a.quotes[sid]; });
        return Object.assign({}, b, a, { quotes: q });
      });
      prune(snaps);
      save('snapshots', snaps);
      invalidateSnapshots();
    }
    /* LLM 服务方与密钥只在本地尚未设置时补入，绝不覆盖用户当前密钥 */
    if (data.llmProvider !== undefined && !rawGet('llm_provider')) {
      try { localStorage.setItem(PREFIX + 'llm_provider', String(data.llmProvider)); }
      catch (e) { failed.push('llmProvider'); }
    }
    if (data.llmCfg !== undefined && !rawGet('llm_cfg')) save('llm_cfg', data.llmCfg);
    return { ok: failed.length === 0, restored: known.length - failed.length, failed: failed, mode: data.mode || 'legacy' };
  }
  function clearHistory() {
    ['snapshots', 'alertLogs', 'reports', 'signalLogs'].forEach(function (k) { localStorage.removeItem(PREFIX + k); });
    invalidateSnapshots();
  }

  return {
    dateStr: dateStr, clockStr: clockStr,
    getWatch: getWatch, setWatch: setWatch, addWatch: addWatch, setWatchGroup: setWatchGroup, deleteWatchGroup: deleteWatchGroup, removeWatch: removeWatch,
    getGroupCfg: getGroupCfg, setGroupOrder: setGroupOrder, renameWatchGroup: renameWatchGroup,
    setWatchGroupBatch: setWatchGroupBatch, removeWatchBatch: removeWatchBatch,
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
    getSectorSubs: getSectorSubs, setSectorSubs: setSectorSubs, toggleSectorSub: toggleSectorSub,
    getReports: getReports, saveReport: saveReport,
    getReviews: getReviews, saveReviews: saveReviews, getReviewDay: getReviewDay, setReviewItem: setReviewItem,
    saveReviewDay: saveReviewDay, isReviewDayDone: isReviewDayDone, isProvisionalItem: isProvisionalItem,
    settledReviewItems: settledReviewItems, migrateLegacyReviewDays: migrateLegacyReviewDays,
    storageUsed: storageUsed, storageBreakdown: storageBreakdown,
    pruneSnapshotsBefore: pruneSnapshotsBefore, setWriteErrorHandler: setWriteErrorHandler,
    exportAll: exportAll, importData: importData, clearHistory: clearHistory
  };
})();
