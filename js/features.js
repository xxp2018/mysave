/* features.js — 与 AI_Stock/training/feature_engine.py 严格对齐的端侧特征计算。
   仅使用 t 日及之前数据，输出 37 个无量纲特征，顺序固定。 */
(function (global) {
  'use strict';

  var FEATURE_NAMES = [
    'MA5', 'MA10', 'MA20', 'MA30', 'MA60', 'MA120',
    'MACD', 'DIF', 'DEA', 'EMA', 'ADX',
    'RSI6', 'RSI12', 'RSI24', 'KDJ', 'CCI', 'ROC', 'MOM',
    'BOLL', 'ATR', 'HIST_VOL', 'AMPLITUDE', 'RET_STD',
    'VOL_MA5', 'VOL_MA10', 'VOL_MA20', 'VOL_CHANGE', 'AMOUNT_CHANGE', 'VR', 'OBV', 'TURNOVER_CHANGE',
    'SH_INDEX_RET', 'SZ_INDEX_RET', 'CYB_INDEX_RET', 'MARKET_VOL', 'INDUSTRY_INDEX_RET', 'STOCK_REL_INDUSTRY'
  ];

  function num(v) { var n = Number(v); return isFinite(n) ? n : NaN; }
  function div(a, b) { return (isFinite(b) && b !== 0) ? a / b : NaN; }
  function pct(cur, prev) {
    if (!isFinite(prev) || prev === 0) return NaN;
    return cur / prev - 1;
  }

  function rollingMean(arr, n) {
    var out = new Array(arr.length).fill(NaN), sum = 0;
    for (var i = 0; i < arr.length; i++) {
      sum += isFinite(arr[i]) ? arr[i] : 0;
      if (i >= n) sum -= isFinite(arr[i - n]) ? arr[i - n] : 0;
      if (i >= n - 1) out[i] = sum / n;
    }
    return out;
  }

  function rollingStd(arr, n) {
    var out = new Array(arr.length).fill(NaN);
    for (var i = n - 1; i < arr.length; i++) {
      var vals = [], sum = 0;
      for (var j = i - n + 1; j <= i; j++) {
        if (!isFinite(arr[j])) { vals = []; break; }
        vals.push(arr[j]); sum += arr[j];
      }
      if (vals.length === n) {
        var mean = sum / n, ss = 0;
        for (var k = 0; k < n; k++) ss += Math.pow(vals[k] - mean, 2);
        out[i] = Math.sqrt(ss / (n - 1));
      }
    }
    return out;
  }

  function rollingMin(arr, n) {
    var out = new Array(arr.length).fill(NaN);
    for (var i = n - 1; i < arr.length; i++) {
      var m = Infinity, ok = true;
      for (var j = i - n + 1; j <= i; j++) {
        if (!isFinite(arr[j])) { ok = false; break; }
        if (arr[j] < m) m = arr[j];
      }
      if (ok) out[i] = m;
    }
    return out;
  }

  function rollingMax(arr, n) {
    var out = new Array(arr.length).fill(NaN);
    for (var i = n - 1; i < arr.length; i++) {
      var m = -Infinity, ok = true;
      for (var j = i - n + 1; j <= i; j++) {
        if (!isFinite(arr[j])) { ok = false; break; }
        if (arr[j] > m) m = arr[j];
      }
      if (ok) out[i] = m;
    }
    return out;
  }

  function ema(arr, span) {
    var alpha = 2 / (span + 1), out = new Array(arr.length).fill(NaN), prev = NaN;
    for (var i = 0; i < arr.length; i++) {
      if (!isFinite(arr[i])) continue;
      prev = isFinite(prev) ? alpha * arr[i] + (1 - alpha) * prev : arr[i];
      out[i] = prev;
    }
    return out;
  }

  function wilder(arr, n) {
    var alpha = 1 / n, out = new Array(arr.length).fill(NaN), prev = NaN;
    for (var i = 0; i < arr.length; i++) {
      if (!isFinite(arr[i])) continue;
      prev = isFinite(prev) ? alpha * arr[i] + (1 - alpha) * prev : arr[i];
      out[i] = prev;
    }
    return out;
  }

  function pctChange(arr, periods) {
    periods = periods || 1;
    var out = new Array(arr.length).fill(NaN);
    for (var i = periods; i < arr.length; i++) out[i] = pct(arr[i], arr[i - periods]);
    return out;
  }

  function shift(arr, k) {
    var out = new Array(arr.length).fill(NaN);
    for (var i = k; i < arr.length; i++) out[i] = arr[i - k];
    return out;
  }

  function indexReturnMap(series) {
    var map = {};
    (series || []).forEach(function (row, i) {
      var close = num(row.close);
      map[row.date] = i ? pct(close, num(series[i - 1].close)) : NaN;
    });
    return map;
  }

  /* 行业收益查表：快照 market.dates + market.industryRet[industryCode]（与 dates 对齐，缺失为 null）
     与训练侧一致：有行业映射且行业收益有效则用行业收益，否则退回上证指数收益。
     dateIndex 为 dates 的日期→下标映射（由 computeFeatures 预建后传入）。 */
  function industryReturnAt(market, code, date, shRet, dateIndex) {
    if (!market || code == null || code === '' || !market.stockIndustry || !market.industryRet) return shRet;
    var ic = market.stockIndustry[String(code)];
    var arr = ic ? market.industryRet[ic] : null;
    if (!arr) return shRet;
    var idx = dateIndex ? dateIndex[date] : null;
    if (idx == null) return shRet;
    var raw = arr[idx];
    if (raw == null) return shRet; // JSON null 表示该日行业收益缺失，不能当 0
    var v = Number(raw);
    return isFinite(v) ? v : shRet;
  }

  /* market.SH/SZ/CYB 为 [{date, close}]；可选 market.dates / industryRet / stockIndustry（行业指数收益快照）。
     未提供时对应特征为 NaN（模型走缺失分支）；code 为 6 位股票代码，用于匹配行业归属。 */
  function computeFeatures(rows, market, code) {
    if (!Array.isArray(rows) || rows.length < 20) throw new Error('K 线数据不足 20 根');
    market = market || {};
    var n = rows.length;
    var date = rows.map(function (r) { return String(r.date || ''); });
    var close = rows.map(function (r) { return num(r.close); });
    var high = rows.map(function (r) { return num(r.high); });
    var low = rows.map(function (r) { return num(r.low); });
    var open = rows.map(function (r) { return num(r.open); });
    var vol = rows.map(function (r) { return num(r.volume); });
    var amt = rows.map(function (r) { return num(r.amount); });
    var turn = rows.map(function (r) { return isFinite(num(r.turnover)) ? num(r.turnover) : NaN; });
    var ret = pctChange(close, 1);
    var out = {};
    var i, p;

    // 1. 均线乖离
    [5, 10, 20, 30, 60, 120].forEach(function (p) {
      var ma = rollingMean(close, p);
      out['MA' + p] = div(close[n - 1], ma[n - 1]) - 1;
    });

    // 2. 趋势
    var ema12 = ema(close, 12), ema26 = ema(close, 26);
    var dif = close.map(function (v, idx) { return ema12[idx] - ema26[idx]; });
    var dea = ema(dif, 9);
    out.DIF = div(dif[n - 1], close[n - 1]);
    out.DEA = div(dea[n - 1], close[n - 1]);
    out.MACD = div(2 * (dif[n - 1] - dea[n - 1]), close[n - 1]);
    out.EMA = div(close[n - 1], ema(close, 20)[n - 1]) - 1;

    var prevClose = shift(close, 1);
    var tr = close.map(function (_, idx) {
      var a = high[idx] - low[idx];
      var b = isFinite(prevClose[idx]) ? Math.abs(high[idx] - prevClose[idx]) : a;
      var c = isFinite(prevClose[idx]) ? Math.abs(low[idx] - prevClose[idx]) : a;
      return Math.max(a, b, c);
    });
    var prevHigh = shift(high, 1), prevLow = shift(low, 1);
    var up = close.map(function (_, idx) { return high[idx] - prevHigh[idx]; });
    var dn = close.map(function (_, idx) { return -(low[idx] - prevLow[idx]); });
    var plusDm = up.map(function (v, idx) { return (v > dn[idx] && v > 0) ? v : 0; });
    var minusDm = dn.map(function (v, idx) { return (v > up[idx] && v > 0) ? v : 0; });
    var atr14 = wilder(tr, 14);
    var plusDi = plusDm.map(function (v, idx) { return 100 * div(wilder(plusDm, 14)[idx], atr14[idx]); });
    var minusDi = minusDm.map(function (v, idx) { return 100 * div(wilder(minusDm, 14)[idx], atr14[idx]); });
    var dx = plusDi.map(function (v, idx) {
      var denom = plusDi[idx] + minusDi[idx];
      return denom === 0 ? NaN : 100 * Math.abs(v - minusDi[idx]) / denom;
    });
    out.ADX = wilder(dx, 14)[n - 1];

    // 3. 动量
    var delta = close.map(function (v, idx) { return idx ? v - close[idx - 1] : NaN; });
    var gain = delta.map(function (v) { return isFinite(v) ? Math.max(v, 0) : NaN; });
    var loss = delta.map(function (v) { return isFinite(v) ? Math.max(-v, 0) : NaN; });
    [6, 12, 24].forEach(function (p) {
      var ag = wilder(gain, p)[n - 1], al = wilder(loss, p)[n - 1];
      var rs = div(ag, al);
      out['RSI' + p] = isFinite(rs) ? 100 - 100 / (1 + rs) : NaN;
    });
    var low9 = rollingMin(low, 9), high9 = rollingMax(high, 9);
    var rsv = low9.map(function (v, idx) { return div(close[idx] - v, high9[idx] - v) * 100; });
    out.KDJ = ema(rsv, 3)[n - 1];
    var tp = close.map(function (_, idx) { return (high[idx] + low[idx] + close[idx]) / 3; });
    var maTp = rollingMean(tp, 14);
    var md = new Array(n).fill(NaN);
    for (i = 13; i < n; i++) {
      var s = 0, ok = true;
      for (var j = i - 13; j <= i; j++) {
        if (!isFinite(tp[j]) || !isFinite(maTp[j])) { ok = false; break; }
        s += Math.abs(tp[j] - maTp[j]);
      }
      if (ok) md[i] = s / 14;
    }
    out.CCI = div(tp[n - 1] - maTp[n - 1], 0.015 * md[n - 1]);
    out.ROC = pct(close[n - 1], close[n - 13]);
    out.MOM = pct(close[n - 1], close[n - 11]);

    // 4. 波动
    var ma20 = rollingMean(close, 20), std20 = rollingStd(close, 20);
    out.BOLL = div(close[n - 1] - ma20[n - 1], 2 * std20[n - 1]);
    out.ATR = div(atr14[n - 1], close[n - 1]);
    out.HIST_VOL = rollingStd(ret, 20)[n - 1] * Math.sqrt(252);
    out.AMPLITUDE = div(high[n - 1] - low[n - 1], prevClose[n - 1]);
    out.RET_STD = std20 ? rollingStd(ret, 20)[n - 1] : NaN;

    // 5. 量价
    [5, 10, 20].forEach(function (p) {
      var vm = rollingMean(vol, p)[n - 1];
      out['VOL_MA' + p] = div(vol[n - 1], vm) - 1;
    });
    out.VOL_CHANGE = pct(vol[n - 1], vol[n - 2]);
    out.AMOUNT_CHANGE = pct(amt[n - 1], amt[n - 2]);
    var prevVolMa5 = rollingMean(shift(vol, 1), 5)[n - 1];
    out.VR = div(vol[n - 1], prevVolMa5);
    var direction = delta.map(function (v) { return isFinite(v) ? (v > 0 ? 1 : (v < 0 ? -1 : 0)) : 0; });
    var obv = [], acc = 0;
    for (i = 0; i < n; i++) { acc += direction[i] * (isFinite(vol[i]) ? vol[i] : 0); obv[i] = acc; }
    out.OBV = pct(obv[n - 1], obv[n - 6]);
    out.TURNOVER_CHANGE = pct(turn[n - 1], turn[n - 2]);

    // 6. 市场环境
    var shMap = indexReturnMap(market.SH), szMap = indexReturnMap(market.SZ), cybMap = indexReturnMap(market.CYB);
    var d = date[n - 1];
    var shRet = isFinite(shMap[d]) ? shMap[d] : NaN;
    var szRet = isFinite(szMap[d]) ? szMap[d] : NaN;
    var cybRet = isFinite(cybMap[d]) ? cybMap[d] : NaN;
    var marketSeries = (market.SH || []).map(function (row, idx) {
      if (!idx || !isFinite(shMap[row.date])) return { date: row.date, ret: NaN };
      var sz = isFinite(szMap[row.date]) ? szMap[row.date] : shMap[row.date];
      return { date: row.date, ret: (shMap[row.date] + sz) / 2 };
    });
    var mktVolMap = {};
    var marketRets = marketSeries.map(function (r) { return r.ret; });
    var mktStd = rollingStd(marketRets, 20);
    marketSeries.forEach(function (r, idx) { mktVolMap[r.date] = mktStd[idx] * Math.sqrt(252); });

    /* 行业收益：优先行业指数（与训练特征口径一致），无映射/行业数据缺失时退回上证收益 */
    var dateIndex = null;
    if (market.dates && market.industryRet) {
      dateIndex = {};
      for (i = 0; i < market.dates.length; i++) dateIndex[market.dates[i]] = i;
    }
    var indRet = industryReturnAt(market, code, d, isFinite(shMap[d]) ? shMap[d] : NaN, dateIndex);
    if (!isFinite(indRet)) indRet = isFinite(shMap[d]) ? shMap[d] : NaN;
    out.SH_INDEX_RET = shRet;
    out.SZ_INDEX_RET = szRet;
    out.CYB_INDEX_RET = cybRet;
    out.MARKET_VOL = isFinite(mktVolMap[d]) ? mktVolMap[d] : NaN;
    out.INDUSTRY_INDEX_RET = indRet;
    out.STOCK_REL_INDUSTRY = ret[n - 1] - indRet;

    // 固定顺序，缺失值保留 NaN 交给树模型走 missing 分支
    var ordered = {};
    FEATURE_NAMES.forEach(function (name) { ordered[name] = out[name]; });
    return ordered;
  }

  /* 供训练导出脚本/校验脚本复用的特征计算入口 */
  global.FeatureEngine = { FEATURE_NAMES: FEATURE_NAMES, computeFeatures: computeFeatures, industryReturnAt: industryReturnAt };
  if (typeof module !== 'undefined' && module.exports) module.exports = global.FeatureEngine;
})(typeof window !== 'undefined' ? window : globalThis);
