/* trade-cal.js — 交易日历（全应用共用，v1.12.22）
   数据源：ai/trade_calendar.json（scripts/export_trade_calendar.py 导出，覆盖已公布交易日）。
   用途：复盘「下一交易日」校验、市场状态（法定节假日休市）判断、大模型跨交易日沿用。
   口径：日期一律用东八区（北京时间）自然日 'YYYY-MM-DD'；日历覆盖范围内以日历为准，
        范围外（或日历未就绪 / 加载失败）回退到「非周末即交易日」的兜底判断。
   日期运算走 UTC 毫秒，避免设备时区与夏令时干扰。 */
(function (global) {
  'use strict';

  var URL = 'ai/trade_calendar.json';
  var cal = null;          /* { set: { 'YYYY-MM-DD': 1 }, from, to } */
  var done = false;
  var loading = false;
  var waiters = [];

  function pad(n) { return n < 10 ? '0' + n : '' + n; }

  /* 北京时间（东八区）工具：行情/复盘/交易时段一律按北京时间，而非设备本地时区。
     返回的 Date 对象用本地 getter 读取时看到的就是北京时间的「墙上时间」。 */
  function bjNow() {
    var n = new Date();
    return new Date(n.getTime() + (n.getTimezoneOffset() + 480) * 60000);
  }
  function bjDateStr(d) {
    d = d || bjNow();
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
  }
  function bjMinutes(d) {
    d = d || bjNow();
    return d.getHours() * 60 + d.getMinutes();
  }
  function bjDay(d) {
    d = d || bjNow();
    return d.getDay();
  }

  function parseDate(ds) {
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(ds == null ? '' : ds).trim());
    if (!m) return null;
    var y = +m[1], mo = +m[2], da = +m[3];
    var t = Date.UTC(y, mo - 1, da);
    var dt = new Date(t);
    if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== da) return null;
    return t;
  }
  function fmtUTC(t) {
    var d = new Date(t);
    return d.getUTCFullYear() + '-' + pad(d.getUTCMonth() + 1) + '-' + pad(d.getUTCDate());
  }
  function addDays(ds, n) {
    var t = parseDate(ds);
    if (t == null) return '';
    return fmtUTC(t + n * 86400000);
  }
  function inRange(ds) {
    return !!(cal && cal.set && ds >= cal.from && ds <= cal.to);
  }
  function weekday(ds) {
    var t = parseDate(ds);
    if (t == null) return -1;
    return new Date(t).getUTCDay();
  }
  /* 是否交易日：日历覆盖范围内严格按日历；范围外回退到「非周末」 */
  function isTradingDay(ds) {
    ds = String(ds == null ? '' : ds).slice(0, 10);
    if (parseDate(ds) == null) return false;
    if (inRange(ds)) return !!cal.set[ds];
    var w = weekday(ds);
    return w !== 0 && w !== 6;
  }
  /* 严格判定：true / false；日历未就绪或超出覆盖范围时返回 null（无法判定，调用方自行决定兜底） */
  function isTradingDayStrict(ds) {
    ds = String(ds == null ? '' : ds).slice(0, 10);
    if (parseDate(ds) == null) return null;
    if (!inRange(ds)) return null;
    return !!cal.set[ds];
  }
  /* 下一个交易日（严格晚于 ds）；逐日查找，最多 31 天 */
  function nextTradingDay(ds) {
    ds = String(ds == null ? '' : ds).slice(0, 10);
    if (parseDate(ds) == null) return '';
    var cur = ds;
    for (var i = 0; i < 31; i++) {
      cur = addDays(cur, 1);
      if (!cur) return '';
      if (isTradingDay(cur)) return cur;
    }
    return '';
  }
  /* 上一个交易日（严格早于 ds） */
  function prevTradingDay(ds) {
    ds = String(ds == null ? '' : ds).slice(0, 10);
    if (parseDate(ds) == null) return '';
    var cur = ds;
    for (var i = 0; i < 31; i++) {
      cur = addDays(cur, -1);
      if (!cur) return '';
      if (isTradingDay(cur)) return cur;
    }
    return '';
  }

  function adopt(calObj) {
    var c = null;
    if (calObj && calObj.set) {
      c = { set: calObj.set, from: String(calObj.from || '').slice(0, 10), to: String(calObj.to || '').slice(0, 10) };
    }
    cal = c;
    done = true;
    loading = false;
    var ws = waiters; waiters = [];
    ws.forEach(function (f) { try { f(cal); } catch (e) {} });
    if (resolveReady) { var r = resolveReady; resolveReady = null; r(cal); }
  }
  var readyPromise = null, resolveReady = null;
  function preload(fn) {
    fn = fn || function () {};
    if (done) { try { fn(cal); } catch (e) {} return; }
    waiters.push(fn);
    if (loading) return;
    loading = true;
    try {
      if (typeof global.fetch !== 'function') { adopt(null); return; }
      global.fetch(URL, { cache: 'no-cache' }).then(function (r) {
        return r && r.ok ? r.json() : null;
      }).then(function (j) {
        var arr = j && j.dates;
        if (!arr || !arr.length) { adopt(null); return; }
        var set = {};
        arr.forEach(function (d) { set[String(d).slice(0, 10)] = 1; });
        adopt({ set: set, from: String(j.from || arr[0]).slice(0, 10), to: String(j.to || arr[arr.length - 1]).slice(0, 10) });
      }).catch(function () { adopt(null); });
    } catch (e) { adopt(null); }
  }
  /* Promise 形式：无论日历加载成功或失败，都会 resolve（成功得到 {set,from,to}，失败得到 null） */
  function whenReady() {
    if (done) return Promise.resolve(cal);
    if (!readyPromise) {
      readyPromise = new Promise(function (resolve) { resolveReady = resolve; });
      preload();
    }
    return readyPromise;
  }

  global.TradeCal = {
    URL: URL,
    preload: preload,
    whenReady: whenReady,
    /* 测试 / 离线注入：只生效一次，优先于网络加载 */
    adopt: function (calObj) { if (!done) adopt(calObj); },
    isReady: function () { return done; },
    get: function () { return cal; },
    parseDate: parseDate,
    addDays: addDays,
    bjNow: bjNow,
    bjDateStr: bjDateStr,
    bjMinutes: bjMinutes,
    bjDay: bjDay,
    isTradingDay: isTradingDay,
    isTradingDayStrict: isTradingDayStrict,
    nextTradingDay: nextTradingDay,
    prevTradingDay: prevTradingDay
  };
})(typeof window !== 'undefined' ? window : globalThis);
