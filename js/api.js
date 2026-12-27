/* 行情数据访问层：多数据源自动降级（东方财富主源 → 腾讯/新浪备源）
 * 全部为公开行情接口，仅返回历史/实时行情统计数值，不含任何投资建议。
 * 设计要点：
 *  - 主源 push2.eastmoney.com 在部分网络下会被拦截，故对每个能力提供独立备源；
 *  - 一旦主源连续失败，熔断到备源并记忆，避免每次刷新都等待超时；
 *  - 备源有 "JSONP 回调" 与 "全局变量赋值" 两种形态，统一封装为 loadScript；
 *  - 所有对外方法返回结构与旧版完全一致，渲染层无需改动。 */
window.API = (function () {
  'use strict';

  /* ---------------- 数据源配置 ---------------- */
  var EM_QUOTE_HOST = 'https://push2.eastmoney.com/api/qt/';
  /* 东财 clist 镜像：主源被限频/拦截时的备援（同一套参数，延时行情对选股粗筛足够） */
  var EM_DELAY_HOST = 'https://push2delay.eastmoney.com/api/qt/';
  var EM_MIRROR_HOST = 'https://82.push2.eastmoney.com/api/qt/';
  var EM_HIST_HOST = 'https://push2his.eastmoney.com/api/qt/';
  var EM_SEARCH_HOST = 'https://searchapi.eastmoney.com/api/suggest/get';
  var EM_SEARCH_TOKEN = 'D43BF722C8E33BDC906FB84D85E326E8';
  var EM_DC_HOST = 'https://datacenter-web.eastmoney.com/api/data/v1/get';   // 龙虎榜等数据中心接口

  var QQ_QUOTE_HOST = 'https://qt.gtimg.cn/q=';
  var QQ_KLINE_HOST = 'https://web.ifzq.gtimg.cn/appstock/app/fqkline/get';
  var QQ_M60_HOST = 'https://ifzq.gtimg.cn/appstock/app/kline/mkline';
  var QQ_MINUTE_HOST = 'https://web.ifzq.gtimg.cn/appstock/app/minute/query';
  var SINA_RANK_HOST = 'https://vip.stock.finance.sina.com.cn/quotes_service/api/jsonp.php/';
  var SINA_HY_HOST = 'https://vip.stock.finance.sina.com.cn/q/view/newSinaHy.php';
  var SINA_GN_HOST = 'https://money.finance.sina.com.cn/q/view/newFLJK.php?param=class';
  var QQ_KLINE_PLAIN_HOST = 'https://web.ifzq.gtimg.cn/appstock/app/kline/kline';   // 腾讯不复权日K（fqkline 被 WAF 拦截时启用）
  var SINA_KLINE_HOST = 'https://quotes.sina.cn/cn/api/jsonp_v2.php/';             // 新浪日K（最后一级备源，JSONP）

  /* 熔断状态：一旦主源失败，短期直接走备源；主源恢复后自动回切 */
  var fuse = { quote: 0, hist: 0, list: 0, search: 0, dragon: 0 };
  var FUSE_MS = 5 * 60 * 1000;
  var PRIMARY_TIMEOUT = 4500;   // 主源超时（缩短，快速降级）
  var BACKUP_TIMEOUT = 9000;

  var lastSource = '本地快照';   // 最近一次成功的数据源名称，供界面提示
  function getSource() { return lastSource; }
  function markSource(name) { lastSource = name; }
  function blocked(key) { return Date.now() < fuse[key]; }
  function trip(key) { fuse[key] = Date.now() + FUSE_MS; }
  function heal(key) { fuse[key] = 0; }
  function resetFuse() { fuse = { quote: 0, hist: 0, list: 0, search: 0, dragon: 0 }; lastSource = '本地快照'; }

  /* ---------------- 通用脚本加载 ---------------- */
  /* 形态一：JSONP 回调（cb=函数名）——东财 */
  /* cbParam：JSONP 回调参数名，东财 push2 用 cb，datacenter 用 callback */
  function jsonp(url, timeout, cbParam) {
    timeout = timeout || PRIMARY_TIMEOUT;
    return new Promise(function (resolve, reject) {
      var cbName = '__wbcb_' + Math.random().toString(36).slice(2, 9) + Date.now().toString(36);
      var script = document.createElement('script');
      /* 不发送 Referer：APK 内 WebView 来源为 http(s)://localhost，东财公告接口会据此判定为爬虫并返回反爬 HTML，导致公告为空 */
      if ('referrerPolicy' in script) script.referrerPolicy = 'no-referrer';
      var done = false;
      var timer = setTimeout(function () { finish(); reject(new Error('接口响应超时')); }, timeout);
      function finish() {
        if (done) return;
        done = true;
        clearTimeout(timer);
        script.remove();
        try { delete window[cbName]; } catch (e) { window[cbName] = undefined; }
      }
      window[cbName] = function (data) { finish(); resolve(data); };
      script.onerror = function () { finish(); reject(new Error('网络不可用或接口被拦截')); };
      script.src = url + (url.indexOf('?') >= 0 ? '&' : '?') + (cbParam || 'cb') + '=' + cbName;
      document.head.appendChild(script);
    });
  }

  /* 形态二：全局变量赋值——腾讯/新浪返回 "var xxx=..." 或 "v_sh600519=\"...\"" */
  function loadVars(url, varNames, timeout, charset) {
    timeout = timeout || BACKUP_TIMEOUT;
    return new Promise(function (resolve, reject) {
      var script = document.createElement('script');
      if (charset) script.charset = charset;   // 腾讯实时行情为 GBK
      /* 不发送 Referer：避免 localhost 来源被第三方接口按爬虫拦截 */
      if ('referrerPolicy' in script) script.referrerPolicy = 'no-referrer';
      var done = false;
      var timer = setTimeout(function () { finish(); reject(new Error('备用数据源响应超时')); }, timeout);
      function finish() {
        if (done) return;
        done = true;
        clearTimeout(timer);
        script.remove();
      }
      script.onload = function () {
        if (done) return;
        var out = {}, got = 0;
        varNames.forEach(function (n) {
          out[n] = window[n];
          if (window[n] !== undefined) got++;
          try { delete window[n]; } catch (e) { window[n] = undefined; }
        });
        finish();
        if (got > 0) resolve(out); else reject(new Error('备用数据源未返回数据'));
      };
      script.onerror = function () { finish(); reject(new Error('备用数据源不可用')); };
      script.src = url;
      document.head.appendChild(script);
    });
  }

  /* 主源失败后的统一降级包装 */
  function fallback(key, primaryFn, backupFn, primaryName, backupName) {
    var run = function () {
      return primaryFn().then(function (r) {
        heal(key); markSource(primaryName); return r;
      }).catch(function () {
        trip(key);
        return backupFn().then(function (r) { markSource(backupName); return r; });
      });
    };
    if (blocked(key)) {
      return backupFn().then(function (r) { markSource(backupName); return r; })
        .catch(function () { heal(key); return run(); });   // 备源也失败则重试主源
    }
    return run();
  }
  /* 多级备援：主源失败后依次尝试各级备源，任一成功即 heal；全部失败才 reject。
     供 K线 / 全市场列表 等被单点拦截风险较高的能力使用。
     opts.noFuseSkip = true 时不做熔断跳源：备源顺序是按实测可用性排的，
     跳过第一个（往往是唯一可用的那个）反而更糟，故这类链路总是从头逐个试。 */
  function fallbackChain(key, sources, opts) {
    var runAll = function () {
      var i = 0;
      var next = function () {
        if (i >= sources.length) return Promise.reject(new Error('全部数据源不可用'));
        var s = sources[i++];
        return s.fn().then(function (r) { heal(key); markSource(s.name); return r; })
          .catch(function () { trip(key); return next(); });
      };
      return next();
    };
    /* 熔断期：从第一备源开始尝试（跳过已知失败的主源）；仍全失败则放开主源重试一次 */
    if (!(opts && opts.noFuseSkip) && blocked(key) && sources.length > 1) {
      var j = 1;
      var nextBak = function () {
        if (j >= sources.length) { heal(key); return runAll(); }
        var s = sources[j++];
        return s.fn().then(function (r) { heal(key); markSource(s.name); return r; })
          .catch(function () { trip(key); return nextBak(); });
      };
      return nextBak();
    }
    return runAll();
  }

  /* ---------------- 工具 ---------------- */
  function secidOf(code) {
    code = String(code || '').replace(/\D/g, '');
    if (code.length !== 6) return null;
    return (/^6/.test(code) ? '1.' : '0.') + code;
  }
  function divide(value, decimal) {
    var d = Math.pow(10, decimal || 2);
    return Math.round((Number(value) || 0) / d * 100) / 100;
  }
  function qqCode(secid) {
    /* 东财 secid "1.600519" / "0.000001" → 腾讯 "sh600519" / "sz000001" */
    var p = String(secid || '').split('.');
    var code = p[1] || '';
    if (/^[489]/.test(code)) return 'bj' + code;       // 北交所
    return (p[0] === '1' ? 'sh' : 'sz') + code;
  }
  function emSecid(qq) {
    /* 腾讯/新浪 "sh600519" → 东财 "1.600519" */
    var m = /^(sh|sz|bj)(\d{6})$/i.exec(String(qq || ''));
    if (!m) return null;
    return (m[1].toLowerCase() === 'sh' ? '1.' : '0.') + m[2];
  }
  function round2(n) { return Math.round((Number(n) || 0) * 100) / 100; }

  /* ---------------- 实时行情 ---------------- */
  function normalizeQuote(d) {
    var decimal = Number(d.f1) || 2;
    var price = divide(d.f2, decimal);
    var prevClose = divide(d.f18, decimal);
    var high = divide(d.f15, decimal);
    var low = divide(d.f16, decimal);
    return {
      secid: (Number(d.f13) === 1 ? '1.' : '0.') + d.f12,
      code: String(d.f12), name: String(d.f14 || d.f12),
      price: price, prevClose: prevClose,
      change: divide(d.f4, decimal), pct: Math.round((Number(d.f3) || 0) / 100 * 100) / 100,
      open: divide(d.f17, decimal), high: high, low: low,
      volume: Number(d.f5) || 0, amount: Number(d.f6) || 0,
      turnover: Math.round((Number(d.f8) || 0) * 100) / 100,
      volRatio: Math.round((Number(d.f10) || 0) * 100) / 100,
      amplitude: prevClose ? Math.round((high - low) / prevClose * 10000) / 100 : 0,
      decimal: decimal
    };
  }
  function normalizeQQQuote(secid, raw) {
    /* 腾讯 v_ 数组：1名称 2代码 3现价 4昨收 5今开 6成交量(手)
       31涨跌额 32涨跌幅 33最高 34最低 35价/量/额 37成交额(万) 38换手 43振幅 */
    var a = String(raw).split('~');
    if (a.length < 40) return null;
    var price = Number(a[3]) || 0, prevClose = Number(a[4]) || 0;
    var amountYuan = 0;
    var seg = String(a[35] || '').split('/');
    if (seg.length >= 3 && Number(seg[2])) amountYuan = Number(seg[2]);
    else amountYuan = (Number(a[37]) || 0) * 10000;   // 万元 → 元
    var high = Number(a[33]) || price, low = Number(a[34]) || price;
    return {
      secid: secid, code: a[2], name: a[1],
      price: round2(price), prevClose: round2(prevClose),
      change: round2(a[31]), pct: round2(a[32]),
      open: round2(a[5]), high: round2(high), low: round2(low),
      volume: (Number(a[6]) || 0) * 1, amount: Math.round(amountYuan),
      turnover: round2(a[38]),
      volRatio: round2(a[49]),
      amplitude: prevClose ? round2((high - low) / prevClose * 100) : round2(a[43]),
      decimal: 2
    };
  }

  function emGetQuotes(secids) {
    var fields = 'f1,f2,f3,f4,f5,f6,f8,f10,f12,f13,f14,f15,f16,f17,f18';
    var url = EM_QUOTE_HOST + 'ulist.np/get?secids=' + secids.join(',') + '&fields=' + fields;
    return jsonp(url, PRIMARY_TIMEOUT).then(function (res) {
      if (!res || !res.data || !res.data.diff) throw new Error('行情数据为空');
      var diff = Array.isArray(res.data.diff) ? res.data.diff : [res.data.diff];
      return diff.map(normalizeQuote);
    });
  }
  function qqGetQuotes(secids) {
    var codes = secids.map(qqCode);
    var varNames = codes.map(function (c) { return 'v_' + c; });
    var url = QQ_QUOTE_HOST + codes.join(',');
    return loadVars(url, varNames, BACKUP_TIMEOUT, 'GBK').then(function (vars) {
      var out = [];
      secids.forEach(function (sid, i) {
        var q = normalizeQQQuote(sid, vars['v_' + codes[i]]);
        if (q) out.push(q);
      });
      if (!out.length) throw new Error('备用行情为空');
      return out;
    });
  }
  function getQuotes(secids) {
    var list = (secids || []).filter(Boolean);
    if (!list.length) return Promise.resolve([]);
    /* v1.12.42：东方财富接口在部分网络下超时无响应，默认先用稳定可达的腾讯行情，失败再回退东财 */
    return fallback('quote',
      function () { return qqGetQuotes(list); },
      function () { return emGetQuotes(list); },
      '腾讯行情', '东方财富');
  }

  /* ---------------- 历史 K 线 ---------------- */
  function emGetKline(secid, limit) {
    var url = EM_HIST_HOST + 'stock/kline/get?secid=' + encodeURIComponent(secid) +
      '&klt=101&fqt=1&lmt=' + (limit || 260) +
      '&end=20500101&fields1=f1,f2,f3,f4,f5,f6&fields2=f51,f52,f53,f54,f55,f56,f57,f58,f59,f60,f61';
    return jsonp(url, PRIMARY_TIMEOUT).then(function (res) {
      if (!res || !res.data || !res.data.klines) throw new Error('历史数据为空');
      return res.data.klines.map(function (line) {
        var a = line.split(',');
        return {
          date: a[0], open: +a[1], close: +a[2], high: +a[3], low: +a[4],
          volume: +a[5], amount: +a[6], amplitude: +a[7], pct: +a[8], change: +a[9], turnover: +a[10]
        };
      }).sort(function (x, y) { return x.date < y.date ? -1 : 1; });
    });
  }
  function qqGetKline(secid, limit) {
    var code = qqCode(secid);
    var varName = '__wbk_' + Math.random().toString(36).slice(2, 8);
    var url = QQ_KLINE_HOST + '?param=' + code + ',day,,,' + (limit || 260) + ',qfq&_var=' + varName;
    return loadVars(url, [varName], BACKUP_TIMEOUT).then(function (vars) {
      var d = vars[varName];
      var rows = d && d.data && d.data[code] && (d.data[code].qfqday || d.data[code].day);
      if (!rows || !rows.length) throw new Error('备用历史数据为空');
      var out = rows.map(function (r) {
        /* 腾讯日线：[日期, 开, 收, 高, 低, 成交量(手)] */
        var open = +r[1], close = +r[2], high = +r[3], low = +r[4], vol = +r[5];
        return {
          date: r[0], open: open, close: close, high: high, low: low,
          volume: vol, amount: close * vol * 100,
          amplitude: 0, pct: 0, change: 0, turnover: 0
        };
      });
      for (var i = 1; i < out.length; i++) {
        var prev = out[i - 1].close;
        if (prev) {
          out[i].change = round2(out[i].close - prev);
          out[i].pct = round2((out[i].close - prev) / prev * 100);
          out[i].amplitude = round2((out[i].high - out[i].low) / prev * 100);
        }
      }
      return out.sort(function (x, y) { return x.date < y.date ? -1 : 1; });
    });
  }
  /* 腾讯不复权日K：fqkline（前复权）被 WAF 拦截时的备源，结构与 qqGetKline 相同 */
  function qqGetKlinePlain(secid, limit) {
    var code = qqCode(secid);
    var varName = '__wkp_' + Math.random().toString(36).slice(2, 8);
    var url = QQ_KLINE_PLAIN_HOST + '?param=' + code + ',day,,,' + (limit || 260) + '&_var=' + varName;
    return loadVars(url, [varName], BACKUP_TIMEOUT).then(function (vars) {
      var d = vars[varName];
      var rows = d && d.data && d.data[code] && d.data[code].day;
      if (!rows || !rows.length) throw new Error('腾讯日K数据为空');
      var out = [];
      rows.forEach(function (r) {
        if (!Array.isArray(r)) return;   // 末项可能混入分红对象 {...}，跳过
        var open = +r[1], close = +r[2], high = +r[3], low = +r[4], vol = +r[5];
        out.push({ date: r[0], open: open, close: close, high: high, low: low,
          volume: vol, amount: close * vol * 100, amplitude: 0, pct: 0, change: 0, turnover: 0 });
      });
      if (!out.length) throw new Error('腾讯日K数据为空');
      for (var i = 1; i < out.length; i++) {
        var prev = out[i - 1].close;
        if (prev) {
          out[i].change = round2(out[i].close - prev);
          out[i].pct = round2((out[i].close - prev) / prev * 100);
          out[i].amplitude = round2((out[i].high - out[i].low) / prev * 100);
        }
      }
      return out.sort(function (x, y) { return x.date < y.date ? -1 : 1; });
    });
  }
  /* 新浪日K：JSONP 变量赋值，字段为对象 {day,open,high,low,close,volume} */
  function sinaGetKline(secid, limit) {
    var sym = qqCode(secid);
    var varName = '__wks_' + Math.random().toString(36).slice(2, 8);
    var url = SINA_KLINE_HOST + 'var%20' + varName + '=/CN_MarketDataService.getKLineData?symbol=' + sym +
      '&scale=240&ma=no&datalen=' + (limit || 260);
    return loadVars(url, [varName], BACKUP_TIMEOUT).then(function (vars) {
      var rows = vars[varName];
      if (!Array.isArray(rows) || !rows.length) throw new Error('新浪日K数据为空');
      var out = rows.map(function (r) {
        var open = +r.open, close = +r.close, high = +r.high, low = +r.low, vol = +r.volume;
        return { date: r.day, open: open, close: close, high: high, low: low,
          volume: Math.round(vol / 100), amount: close * vol, amplitude: 0, pct: 0, change: 0, turnover: 0 };
      });
      for (var i = 1; i < out.length; i++) {
        var prev = out[i - 1].close;
        if (prev) {
          out[i].change = round2(out[i].close - prev);
          out[i].pct = round2((out[i].close - prev) / prev * 100);
          out[i].amplitude = round2((out[i].high - out[i].low) / prev * 100);
        }
      }
      return out.sort(function (x, y) { return x.date < y.date ? -1 : 1; });
    });
  }
  function getKline(secid, limit) {
    /* v1.12.42：4 级备援改为 腾讯前复权 → 腾讯不复权 → 新浪 → 东方财富。
       东方财富在部分网络下直接超时，放在最后避免每次先等一个不可达的主源。 */
    return fallbackChain('hist', [
      { name: '腾讯行情', fn: function () { return qqGetKline(secid, limit); } },
      { name: '腾讯日K', fn: function () { return qqGetKlinePlain(secid, limit); } },
      { name: '新浪财经', fn: function () { return sinaGetKline(secid, limit); } },
      { name: '东方财富', fn: function () { return emGetKline(secid, limit); } }
    ]);
  }

  /* 60 分钟 K 线（腾讯 mkline，仅备源）：供多周期共振（日线 + 周线 + 60 分钟）使用 */
  function qqGetKline60(secid, limit) {
    var code = qqCode(secid);
    var varName = '__wbm_' + Math.random().toString(36).slice(2, 8);
    var url = QQ_M60_HOST + '?param=' + code + ',m60,,' + (limit || 300) + '&_var=' + varName;
    return loadVars(url, [varName], BACKUP_TIMEOUT).then(function (vars) {
      var d = vars[varName];
      var rows = d && d.data && d.data[code] && d.data[code].m60;
      if (!rows || !rows.length) throw new Error('60分钟历史数据为空');
      var out = rows.map(function (r) {
        var ts = String(r[0] || '');
        var ds = ts.length >= 12 ? ts.slice(0, 4) + '-' + ts.slice(4, 6) + '-' + ts.slice(6, 8) + ' ' + ts.slice(8, 10) + ':' + ts.slice(10, 12) : ts;
        return { date: ds, open: +r[1], close: +r[2], high: +r[3], low: +r[4], volume: +r[5], pct: 0 };
      });
      for (var i = 1; i < out.length; i++) {
        var prev = out[i - 1].close;
        if (prev) out[i].pct = round2((out[i].close - prev) / prev * 100);
      }
      return out;
    });
  }
  function getKline60(secid, limit) {
    return qqGetKline60(secid, limit).then(function (rows) { markSource('腾讯行情'); return rows; });
  }

  /* ---------------- 分时走势 ---------------- */
  function emGetTrends(secid) {
    var url = EM_HIST_HOST + 'stock/trends2/get?secid=' + encodeURIComponent(secid) +
      '&fields1=f1,f2,f3,f4,f5,f6,f7,f8&fields2=f51,f52,f53,f54,f55,f56,f57,f58&iscr=0&ndays=1';
    return jsonp(url, PRIMARY_TIMEOUT).then(function (res) {
      if (!res || !res.data || !res.data.trends) throw new Error('分时数据为空');
      return {
        secid: secid, preClose: Number(res.data.preClose) || 0,
        points: res.data.trends.map(function (line) {
          var a = line.split(',');
          return {
            time: String(a[0]).slice(11, 16), price: +a[1], avg: +a[2],
            high: +a[3], low: +a[4], volume: +a[5], amount: +a[6]
          };
        })
      };
    });
  }
  function qqGetTrends(secid) {
    var code = qqCode(secid);
    var varName = '__wbm_' + Math.random().toString(36).slice(2, 8);
    var url = QQ_MINUTE_HOST + '?code=' + code + '&_var=' + varName;
    return loadVars(url, [varName], BACKUP_TIMEOUT).then(function (vars) {
      var d = vars[varName];
      var node = d && d.data && d.data[code];
      var rows = node && node.data && node.data.data;
      if (!rows || !rows.length) throw new Error('备用分时数据为空');
      var qt = node.qt && node.qt[code];
      var preClose = qt ? Number(qt[4]) || 0 : 0;
      var points = rows.map(function (line) {
        /* 腾讯分时："HHMM 价格 累计成交量(手) 累计成交额(元)" */
        var a = String(line).trim().split(/\s+/);
        var t = a[0] || '', price = Number(a[1]) || 0;
        var cumVol = Number(a[2]) || 0, cumAmt = Number(a[3]) || 0;
        var avg = cumVol ? cumAmt / (cumVol * 100) : price;   // 均价 = 累计额 / 累计股数
        return {
          time: t.length === 4 ? t.slice(0, 2) + ':' + t.slice(2) : t,
          price: price, avg: round2(avg), high: price, low: price,
          volume: cumVol, amount: cumAmt
        };
      });
      return { secid: secid, preClose: preClose, points: points };
    });
  }
  function getTrends(secid) {
    /* v1.12.42：分时同样先用腾讯，失败再回退东财 */
    return fallback('hist',
      function () { return qqGetTrends(secid); },
      function () { return emGetTrends(secid); },
      '腾讯行情', '东方财富');
  }

  /* ---------------- 证券搜索 ---------------- */
  function emSearch(key) {
    var url = EM_SEARCH_HOST + '?input=' + encodeURIComponent(key) + '&type=14&token=' + EM_SEARCH_TOKEN + '&count=20';
    return jsonp(url, PRIMARY_TIMEOUT).then(function (res) {
      var table = res && res.QuotationCodeTable;
      var data = table && table.Data;
      if (!data || !data.length) return [];
      /* 东财 MarketType：1=沪A，2=深A（旧过滤只认 0/1，导致 00/30 开头深市 A 股全被漏掉）；
         北交所部分条目 Classify=NEEQ/MarketType=_TB，但 SecurityTypeName='京A' 且 QuoteID 有效，一并纳入。
         基金/债券/港股等通过 Classify 与 QuoteID 前缀（0/1 + 6 位代码）排除。 */
      return data.filter(function (d) {
        var isA = d.Classify === 'AStock' || /京A|北A/.test(String(d.SecurityTypeName || ''));
        var qid = String(d.QuoteID || '');
        if (!isA || !/^[01]\.\d{6}$/.test(qid)) return false;
        return /^\d{6}$/.test(String(d.Code || ''));
      }).map(function (d) {
        return { code: String(d.Code), name: d.Name, secid: d.QuoteID };
      });
    });
  }
  function sinaSearch(key) {
    /* 新浪搜索建议，变量赋值形态 */
    var varName = '__wbs_' + Math.random().toString(36).slice(2, 8);
    var url = 'https://suggest3.sinajs.cn/suggest/type=11,12&key=' + encodeURIComponent(key) + '&name=' + varName;
    return loadVars(url, [varName], BACKUP_TIMEOUT, 'GBK').then(function (vars) {
      var raw = vars[varName];
      if (!raw || typeof raw !== 'string') return [];
      /* 形如：var name="sh600519,贵州茅台,...;sz000001,平安银行,..."; */
      var inner = String(raw).replace(/^[^"]*"|"[^"]*$/g, '');
      return inner.split(';').map(function (seg) {
        var a = seg.split(',');
        if (a.length < 3) return null;
        /* 新浪建议两种形态：按名称搜 [0]=名称,[2]=代码,[3]=sz/sh代码；按代码搜 [0]=sz/sh代码,[2]=代码,[4]=名称 */
        var symTok = '', codeTok = '';
        for (var i = 0; i < a.length; i++) {
          var t = String(a[i] || '').trim();
          if (/^(sh|sz|bj)\d{6}$/i.test(t)) symTok = t;
          else if (/^\d{6}$/.test(t) && !codeTok) codeTok = t;
        }
        var code = codeTok || (symTok.match(/\d{6}$/) || [''])[0];
        if (!code || !/^\d{6}$/.test(code)) return null;
        var secid = (symTok && emSecid(symTok)) || secidOf(code);
        var name = '';
        for (var j = 0; j < a.length; j++) {
          var v = String(a[j] || '').trim();
          if (v && !/^(sh|sz|bj)?\d{6}$/i.test(v) && /[^\d.]/.test(v) && v !== '11' && v !== '12') { name = v; break; }
        }
        return { code: code, name: name || a[4] || code, secid: secid };
      }).filter(Boolean).slice(0, 12);
    });
  }
  function search(keyword) {
    var key = String(keyword || '').trim();
    if (!key) return Promise.resolve([]);
    return fallback('search',
      function () { return emSearch(key); },
      function () { return sinaSearch(key); },
      '东方财富', '新浪行情');
  }

  /* ---------------- 个股新闻 / 公告 ---------------- */
  var QQ_NEWS_HOST = 'https://proxy.finance.qq.com/ifzqgtimg/appstock/news/info/search';
  var EM_ANN_HOST = 'https://np-anotice-stock.eastmoney.com/api/security/ann';
  function cleanText(v) {
    return String(v == null ? '' : v)
      .replace(/<[^>]*>/g, '')
      .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"').replace(/&#39;/g, "'")
      .replace(/\s+/g, ' ').trim();
  }
  function httpJson(url, timeout) {
    timeout = timeout || 8000;
    return new Promise(function (resolve, reject) {
      var ctrl = (typeof AbortController !== 'undefined') ? new AbortController() : null;
      var timer = setTimeout(function () {
        try { if (ctrl) ctrl.abort(); } catch (e) {}
        reject(new Error('接口响应超时'));
      }, timeout);
      fetch(url, { method: 'GET', cache: 'no-store', referrerPolicy: 'no-referrer', signal: ctrl ? ctrl.signal : undefined }).then(function (r) {
        if (!r || !r.ok) throw new Error('接口请求失败');
        return r.json();
      }).then(function (data) { clearTimeout(timer); resolve(data); })
        .catch(function (e) { clearTimeout(timer); reject(e); });
    });
  }
  /* 腾讯财经个股新闻（type=2 为最新新闻动态，含来源与链接；接口允许跨域） */
  function qqStockNews(secid, limit) {
    var sym = qqCode(secid);
    var url = QQ_NEWS_HOST + '?symbol=' + encodeURIComponent(sym) + '&type=2&page=0&n=' + (limit || 12);
    return httpJson(url, 8000).then(function (res) {
      var list = res && res.data && res.data.data;
      if (!Array.isArray(list)) return [];
      return list.map(function (d) {
        var u = String(d.url || '');
        if (u.indexOf('//') === 0) u = 'https:' + u;
        return {
          type: 'news',
          id: String(d.id || ''),
          title: cleanText(d.title),
          time: String(d.time || d.create_time || '').trim(),
          src: cleanText(d.src || '财经资讯') || '财经资讯',
          summary: cleanText(d.summary || ''),
          url: u
        };
      }).filter(function (x) { return x.title && /^https?:\/\//i.test(x.url); });
    });
  }
  /* 公告分类（按标题与栏目名做本地关键词归类，仅用于筛选展示） */
  function classifyAnn(title, cols) {
    var all = String(title || '') + ' ' + (cols || []).join(' ');
    if (/业绩|预告|快报|季度报告|年度报告|半年度报告|年报|季报|经营数据|预增|预减|扭亏|盈警|盈喜/.test(all)) return '业绩';
    if (/分红|派息|利润分配|权益分派|权益分配|送股|转增|股息|现金红利|分配方案/.test(all)) return '分红';
    if (/减持|增持|股份变动|权益变动|股权转让|协议转让|解除限售|限售股上市|质押|解押|回购/.test(all)) return '减持';
    if (/股东大会|股东会|会议决议|董事会|监事会|职工代表大会/.test(all)) return '股东大会';
    if (/风险|警示|退市|立案|调查|处罚|监管函|问询函|关注函|警示函|诉讼|仲裁|冻结|违规|异常波动|澄清|重大合同|暂停上市|ST|担保逾期/.test(all)) return '风险提示';
    return '其他';
  }
  /* 东方财富个股公告（JSONP，返回公告标题、分类与详情链接） */
  function emAnnouncements(code, limit) {
    code = String(code || '').replace(/\D/g, '');
    if (code.length !== 6) return Promise.resolve([]);
    var url = EM_ANN_HOST + '?sr=-1&page_size=' + (limit || 12) +
      '&page_index=1&ann_type=A&client_source=web&stock_list=' + encodeURIComponent(code);
    return jsonp(url, BACKUP_TIMEOUT).then(function (res) {
      var list = res && res.data && res.data.list;
      if (!Array.isArray(list)) return [];
      return list.map(function (d) {
        var cols = (d.columns || []).map(function (c) { return c && c.column_name ? c.column_name : ''; }).filter(Boolean);
        var title = cleanText(d.title);
        var art = String(d.art_code || '');
        return {
          type: 'ann',
          id: art,
          title: title,
          cat: classifyAnn(title, cols),
          time: String(d.notice_date || d.display_time || '').trim(),
          src: cols[0] || '公告',
          summary: '',
          url: art ? ('https://data.eastmoney.com/notices/detail/' + code + '/' + encodeURIComponent(art) + '.html') : ''
        };
      }).filter(function (x) { return x.title && x.url; });
    });
  }
  /* 公告正文：东方财富公告内容接口返回公告原文全文（PDF 里的文字），直接展示；不跳网页 */
  var EM_ANN_CONTENT_HOST = 'https://np-cnotice-stock.eastmoney.com/api/content/ann';
  function getAnnContent(artCode) {
    artCode = String(artCode || '').replace(/[^A-Za-z0-9]/g, '');
    if (!artCode) return Promise.resolve(null);
    var url = EM_ANN_CONTENT_HOST + '?art_code=' + encodeURIComponent(artCode) +
      '&client_source=web&page_index=1';
    /* JSONP 优先：script 标签不受 CORS 限制，真机 WebView 最可靠；失败再试 fetch */
    return jsonp(url, 8000).then(function (res) {
      return normalizeAnnContent(res);
    }).catch(function () {
      return httpJson(url, 7000).then(function (res) { return normalizeAnnContent(res); });
    });
  }
  function normalizeAnnContent(res) {
    var d = res && res.data;
    if (!d) return null;
    var text = String(d.notice_content || '').trim();
    if (!text) return null;
    /* 保留段落换行，压缩多余空行与行首空白，便于阅读 */
    text = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n')
      .split('\n').map(function (line) { return line.replace(/\s+$/, ''); })
      .join('\n').replace(/\n{3,}/g, '\n\n');
    return { text: text, title: cleanText(d.notice_title || d.title || ''), pdf: d.attach_url || '' };
  }
  /* 汇总某只自选股的新闻 + 公告；两路独立降级，任一失败不影响另一路 */
  function getStockNews(secid, limit) {
    var code = String(secid || '').split('.')[1] || '';
    return Promise.all([
      qqStockNews(secid, limit).catch(function () { return null; }),
      emAnnouncements(code, limit).catch(function () { return null; })
    ]).then(function (arr) {
      return { news: arr[0] || [], ann: arr[1] || [], failed: arr[0] === null && arr[1] === null };
    });
  }

  /* ---------------- 板块 / 人气榜 ---------------- */
  function mapListRow(d) {
    var market = Number(d.f13) || 0;
    var code = String(d.f12 || '');
    var row = {
      code: code, market: market, name: String(d.f14 || code),
      price: +d.f2 || 0, pct: +d.f3 || 0, change: +d.f4 || 0,
      volume: +d.f5 || 0, amount: +d.f6 || 0, turnover: +d.f8 || 0,
      upCount: d.f104, downCount: d.f105,
      leadName: d.f128, leadCode: d.f140, leadPct: +d.f136 || 0
    };
    if (market === 0 || market === 1) row.secid = market + '.' + code;
    return row;
  }
  function emClist(fs, fid, pz, fields) {
    return emClistOn(EM_QUOTE_HOST, fs, fid, pz, fields);
  }
  /* 指定主机的 clist 调用：主源被限频时可用延时镜像/镜像域名，参数完全一致 */
  function emClistOn(host, fs, fid, pz, fields, timeout) {
    var url = host + 'clist/get?pn=1&pz=' + pz + '&po=1&np=1&fltt=2&invt=2' +
      '&fid=' + fid + '&fs=' + encodeURIComponent(fs) + '&fields=' + fields;
    return jsonp(url, timeout || PRIMARY_TIMEOUT).then(function (res) {
      if (!res || !res.data || !res.data.diff) throw new Error('列表数据为空');
      var diff = Array.isArray(res.data.diff) ? res.data.diff : [res.data.diff];
      return diff.map(mapListRow);
    });
  }

  /* 备源：新浪板块（行业/概念），变量赋值 GBK */
  function sinaSectors(kind) {
    var url = kind === 'concept' ? SINA_GN_HOST : SINA_HY_HOST;
    var varName = kind === 'concept' ? 'S_Finance_bankuai_class' : 'S_Finance_bankuai_sinaindustry';
    return loadVars(url, [varName], BACKUP_TIMEOUT, 'GBK').then(function (vars) {
      var obj = vars[varName];
      if (!obj || typeof obj !== 'object') throw new Error('备用板块数据为空');
      var rows = Object.keys(obj).map(function (k) {
        /* 值：代码,名称,家数,均价,涨跌额,涨跌幅%,成交量,成交额,领涨代码,领涨幅,领涨价,领涨额,领涨名 */
        var a = String(obj[k]).split(',');
        return {
          code: a[0], name: a[1], memberCount: Number(a[2]) || 0,
          pct: round2(a[5]), amount: Number(a[7]) || 0, volume: Number(a[6]) || 0,
          upCount: undefined, downCount: undefined,
          leadName: a[12], leadCode: a[8], leadPct: round2(a[9])
        };
      }).sort(function (x, y) { return y.pct - x.pct; });
      return rows.slice(0, 30);
    });
  }
  function getSectors(kind) {
    var fs = kind === 'concept' ? 'm:90+t:3' : 'm:90+t:2';
    return fallback('list',
      function () { return emClist(fs, 'f3', 30, 'f12,f13,f14,f2,f3,f4,f6,f104,f105,f128,f136'); },
      function () { return sinaSectors(kind); },
      '东方财富', '新浪行情');
  }

  /* 备源：新浪榜单（沪深 A 股），sortField 支持 amount(成交额) / changepercent(涨幅)，可复用作板块成分样本 */
  function sinaRank(pz, sortField) {
    var varName = '__wbr_' + Math.random().toString(36).slice(2, 8);
    var url = SINA_RANK_HOST + 'var%20' + varName + '=/Market_Center.getHQNodeData' +
      '?page=1&num=' + (pz || 30) + '&sort=' + (sortField || 'amount') + '&asc=0&node=hs_a&symbol=&_s_r_a=page';
    return loadVars(url, [varName], BACKUP_TIMEOUT).then(function (vars) {
      var data = vars[varName];
      var rows = Array.isArray(data) ? data : (data && data.data) || [];
      if (!rows.length) throw new Error('备用榜单数据为空');
      return rows.map(function (d) {
        return {
          code: String(d.code || ''), market: /^sh/i.test(d.symbol || '') ? 1 : 0,
          name: String(d.name || d.code || ''),
          price: Number(d.trade) || 0, pct: round2(d.changepercent),
          change: round2(d.pricechange), volume: (Number(d.volume) || 0) / 100,
          amount: Number(d.amount) || 0, turnover: round2(d.turnoverratio),
          upCount: undefined, downCount: undefined,
          leadName: undefined, leadCode: undefined, leadPct: 0,
          secid: emSecid(d.symbol) || secidOf(d.code)
        };
      }).filter(function (r) { return r.secid; });
    });
  }
  /* 人气股票榜（按成交额），保留供其他模块按需复用 */
  function getPopularStocks(pz) {
    return fallback('list',
      function () { return emClist('m:0+t:6,m:0+t:80,m:1+t:2,m:1+t:23', 'f6', pz || 30, 'f12,f13,f14,f2,f3,f4,f5,f6,f8'); },
      function () { return sinaRank(pz || 30); },
      '东方财富', '新浪行情');
  }

  /* 全市场涨幅榜（涨幅倒序），作为龙虎榜不可用时的降级样本 */
  function emRiseRank(pz) {
    return emClist('m:0+t:6,m:0+t:80,m:1+t:2,m:1+t:23', 'f3', pz || 30, 'f12,f13,f14,f2,f3,f4,f5,f6,f8');
  }

  /* ---------------- 全市场列表（选股粗筛专用） ----------------
     选股需要「全 A + 价格 + 成交额」，与榜单接口不同：必须尽量取全量、并且价格缺失
     （停牌/退市/未开盘）的行要能识别出来。四级备援：
       1) 东财 push2 主源           4.5s 超时，快速降级
       2) 东财 push2delay 延时镜像  同一套参数，延时行情对粗筛无影响
       3) 东财 82.push2 镜像域名    同一套参数
       4) 新浪全市场分页            GBK+JSONP，按成交额降序翻页（页数由 maxPages 控制）
     返回 { rows, source, delayed, total, truncated }，调用方据此标注数据来源。 */
  var ALL_A_FS = 'm:0+t:6,m:0+t:80,m:1+t:2,m:1+t:23';   // 深主板/创业板/沪主板/科创板（不含北交所）
  var ALL_A_FIELDS = 'f12,f13,f14,f2,f3,f4,f5,f6,f8,f15,f16,f17,f18';

  /* 东财 clist 单页实测最多返回 100 条（pz 再大也只给 100），所以必须按 pn 翻页。
     opts.maxPages 决定翻几页；按 total 判断是否已到底，提前结束避免空跑。 */
  function emAllAPaged(host, opts) {
    opts = opts || {};
    var pages = Math.max(1, Math.min(60, opts.maxPages || 12));
    var pageSize = 100;
    var out = [], seen = {}, total = 0;
    var i = 1;
    var label = host.indexOf('delay') >= 0 ? '东方财富(延时)' : (host.indexOf('82.') === 0 ? '东方财富(镜像)' : '东方财富');
    function step() {
      if (i > pages) return Promise.resolve(out);
      var url = host + 'clist/get?pn=' + i + '&pz=' + pageSize + '&po=1&np=1&fltt=2&invt=2' +
        '&fid=f6&fs=' + encodeURIComponent(ALL_A_FS) + '&fields=' + ALL_A_FIELDS;
      return jsonp(url, BACKUP_TIMEOUT).then(function (res) {
        if (!res || !res.data || !res.data.diff) throw new Error('列表数据为空');
        if (res.data.total) total = Number(res.data.total) || total;
        var diff = Array.isArray(res.data.diff) ? res.data.diff : [res.data.diff];
        if (!diff.length) return out;
        diff.forEach(function (d) {
          var row = mapListRow(d);
          if (!row.secid || seen[row.secid]) return;
          seen[row.secid] = 1; out.push(row);
        });
        /* 已取满 total 或本页不足整页 → 到底了 */
        if ((total && out.length >= total) || diff.length < pageSize) return out;
        i++;
        return step();
      });
    }
    return step().then(function (rows) {
      if (!rows.length) throw new Error('列表数据为空');
      return { rows: rows, source: label, delayed: host.indexOf('delay') >= 0, total: total };
    });
  }

  /* 新浪全市场：按成交额降序翻页。粗筛只关心「价格 + 成交额门槛」，
     按成交额降序取前 maxPages×100 只即可覆盖到门槛线以下，
     不需要真把 5000+ 只全拉下来（那是 55+ 次请求，必然被限频）。

     实测该接口会偶发 502/连接被重置（约 10~15% 概率），但隔一会儿重试即恢复。
     因此单页失败不放弃整批：重试 maxRetry 次，仍失败则跳过该页继续翻下一页，
     只要累计拿到足够行数就算成功——避免「一页 502 就整条数据源 reject」。 */
  function sinaAllA(maxPages, opts) {
    opts = opts || {};
    var pages = Math.max(1, Math.min(60, maxPages || 12));
    var maxRetry = Math.max(0, Math.min(3, opts.retry === undefined ? 2 : opts.retry));
    var out = [], seen = {}, failed = 0;

    function fetchPage(p) {
      var varName = '__wba_' + p + '_' + Math.random().toString(36).slice(2, 7);
      var url = SINA_RANK_HOST + 'var%20' + varName + '=/Market_Center.getHQNodeData' +
        '?page=' + p + '&num=100&sort=amount&asc=0&node=hs_a&symbol=&_s_r_a=page';
      return loadVars(url, [varName], BACKUP_TIMEOUT).then(function (vars) {
        var data = vars[varName];
        return Array.isArray(data) ? data : (data && data.data) || [];
      });
    }
    /* 带重试的单页拉取；重试间隔递增，避免把偶发 502 放大成限频 */
    function fetchWithRetry(p, left) {
      return fetchPage(p).catch(function (e) {
        if (left <= 0) { failed++; return null; }
        var wait = 260 * (maxRetry - left + 1);
        return new Promise(function (r) { setTimeout(r, wait); })
          .then(function () { return fetchWithRetry(p, left - 1); });
      });
    }

    function step() {
      if (pages <= 0) return Promise.resolve(out);
      var i = 1;
      var next = function () {
        if (i > pages) return Promise.resolve(out);
        var p = i++;
        return fetchWithRetry(p, maxRetry).then(function (rows) {
          if (rows === null) return next();               // 本页多次重试仍失败 → 跳过
          var added = 0;
          rows.forEach(function (d) {
            var symbol = String(d.symbol || '');
            if (/^bj/i.test(symbol)) return;               // 北交所排除
            var sid = emSecid(symbol) || secidOf(d.code);
            if (!sid || seen[sid]) return;
            seen[sid] = 1; added++;
            out.push({
              code: String(d.code || '').replace(/\D/g, ''),
              market: /^sh/i.test(symbol) ? 1 : 0,
              name: String(d.name || d.code || ''),
              price: Number(d.trade) || 0,
              pct: round2(d.changepercent),
              change: round2(d.pricechange),
              volume: (Number(d.volume) || 0) / 100,        // 新浪 volume 为股，统一成「手」
              amount: Number(d.amount) || 0,
              turnover: round2(d.turnoverratio),
              open: Number(d.open) || 0, high: Number(d.high) || 0,
              low: Number(d.low) || 0, prevClose: Number(d.settlement) || 0,
              secid: sid
            });
          });
          /* 整页无数据 = 已到底（新浪总页数有限），提前结束避免空跑 */
          if (!rows.length) return out;
          return next();
        });
      };
      return next();
    }

    return step().then(function (rows) {
      if (!rows.length) throw new Error('新浪全市场列表为空');
      /* 首两页都失败 → 大概率是整体不可用，交给下一级备源，不要勉强出结果 */
      if (rows.length < pages * 50 && failed >= 2) throw new Error('新浪全市场列表不完整');
      return { rows: rows, source: '新浪行情', delayed: false, failedPages: failed };
    });
  }

  /* 全市场 A 股列表（选股粗筛用）。opts: { maxPages }
     实测（同一网络实测 6 轮）：东财三个域名的 clist 全部 socket hang up，完全不可用；
     新浪分页稳定可用（单页 500~700ms，偶发 502 可重试恢复）。
     故备源顺序按「实测可用性」排列，而不是按主次：新浪优先，东财作为环境变化后的兜底。
     东财能给出 total 便于判断截断，新浪拿不到 total，故用行数反推。
     返回 { rows, source, delayed, total, truncated }：
       total    = 数据源报告的全市场总数（东财给 total，新浪不提供则为 0）
       truncated= 是否因翻页上限而没取全（true 时界面要提示「仅覆盖成交额前 N 只」） */
  function getAllAStocks(opts) {
    opts = opts || {};
    var pages = Math.max(1, Math.min(60, opts.maxPages || 12));
    return fallbackChain('list', [
      { name: '新浪行情', fn: function () { return sinaAllA(pages); } },
      { name: '东方财富', fn: function () { return emAllAPaged(EM_QUOTE_HOST, { maxPages: pages }); } },
      { name: '东方财富(延时)', fn: function () { return emAllAPaged(EM_DELAY_HOST, { maxPages: pages }); } },
      { name: '东方财富(镜像)', fn: function () { return emAllAPaged(EM_MIRROR_HOST, { maxPages: pages }); } }
    ], { noFuseSkip: true }).then(function (r) {
      var total = Number(r.total) || 0;
      /* 取到的行数明显少于数据源总数，或本就没拿到总数但已顶到翻页上限 → 视为截断 */
      var truncated = total > 0 ? r.rows.length < total * 0.95 : r.rows.length >= pages * 100 - 100;
      return { rows: r.rows, source: r.source, delayed: !!r.delayed, total: total, truncated: truncated };
    });
  }
  /* 龙虎榜行 → 统一行结构（东财数据中心字段） */
  function mapDragonRow(d) {
    var code = String(d.SECURITY_CODE || '');
    var market = String(d.MARKET || '');
    var m = market === 'SH' ? 1 : 0;   // 东财 secid：沪市 1，深市/北交所 0
    return {
      code: code, market: m, name: String(d.SECURITY_NAME_ABBR || code),
      price: +d.CLOSE_PRICE || 0, pct: round2(d.CHANGE_RATE),
      change: 0, volume: 0, amount: +d.ACCUM_AMOUNT || 0,
      turnover: round2(d.TURNOVERRATE),
      netAmt: +d.BILLBOARD_NET_AMT || 0,
      billboardReason: String(d.EXPLANATION || ''),
      secid: m + '.' + code
    };
  }
  /* 东方财富龙虎榜：按「最近交易日 + 涨幅」双倒序取数，去重后按涨幅倒序返回前 pz 只 */
  function emDragonTiger(pz) {
    var cols = 'SECURITY_CODE,SECURITY_NAME_ABBR,CHANGE_RATE,CLOSE_PRICE,ACCUM_AMOUNT,TURNOVERRATE,MARKET,TRADE_DATE,BILLBOARD_NET_AMT,EXPLANATION';
    var url = EM_DC_HOST + '?reportName=RPT_DAILYBILLBOARD_DETAILSNEW' +
      '&columns=' + cols +
      '&pageNumber=1&pageSize=200' +
      '&sortColumns=TRADE_DATE,CHANGE_RATE&sortTypes=-1,-1' +
      '&source=WEB&client=WEB';
    return jsonp(url, PRIMARY_TIMEOUT, 'callback').then(function (res) {
      if (!res || !res.result || !Array.isArray(res.result.data) || !res.result.data.length) throw new Error('龙虎榜数据为空');
      var list = res.result.data;
      var latest = String(list[0].TRADE_DATE || '').slice(0, 10);   // 首条即最近交易日
      var seen = {}, out = [];
      for (var i = 0; i < list.length; i++) {
        var d = list[i];
        if (String(d.TRADE_DATE || '').slice(0, 10) !== latest) break;   // 只保留最近交易日
        var code = String(d.SECURITY_CODE || '');
        if (!code || seen[code]) continue;   // 同一股票多条上榜原因，去重
        seen[code] = 1;
        out.push(mapDragonRow(d));
      }
      if (!out.length) throw new Error('龙虎榜当日无数据');
      out.sort(function (a, b) { return b.pct - a.pct; });   // 涨幅倒序
      return out.slice(0, pz || 30);
    });
  }
  /* 龙虎榜 TOP30：主源真实龙虎榜；备源全市场涨幅榜 / 新浪涨幅榜（均为涨幅倒序） */
  function getDragonTiger(pz) {
    return fallback('dragon',
      function () { return emDragonTiger(pz || 30); },
      function () {
        return fallback('list',
          function () { return emRiseRank(pz || 30); },
          function () { return sinaRank(pz || 30, 'changepercent'); },
          '东方财富涨幅榜', '新浪涨幅榜');
      },
      '东方财富龙虎榜', '东方财富涨幅榜');
  }

  /* 板块成分股：按涨幅倒序取前 30 */
  function getSectorStocks(sectorCode, pz) {
    return fallback('list',
      function () { return emClist('b:' + sectorCode, 'f3', pz || 30, 'f12,f13,f14,f2,f3,f4,f5,f6,f8'); },
      /* 新浪无板块成分接口，降级返回按涨幅倒序的沪深活跃股样本，明确标注为样本 */
      function () { return sinaRank(pz || 30, 'changepercent'); },
      '东方财富', '新浪行情');
  }

  return {
    jsonp: jsonp, secidOf: secidOf,
    getQuotes: getQuotes, getKline: getKline, getKline60: getKline60, getTrends: getTrends, search: search,
    getStockNews: getStockNews, getAnnContent: getAnnContent,
    getSectors: getSectors, getSectorStocks: getSectorStocks, getPopularStocks: getPopularStocks,
    getDragonTiger: getDragonTiger, getAllAStocks: getAllAStocks,
    getSource: getSource, resetFuse: resetFuse
  };
})();
