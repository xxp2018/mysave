/* 统计引擎：全部为历史数据频率统计，不含任何预测模型或投资建议 */
window.Stats = (function () {
  'use strict';

  var BUCKETS = ['大涨', '小涨', '横盘', '小跌', '大跌'];
  var COLORS = { '大涨': '#b91c1c', '小涨': '#ef4444', '横盘': '#94a3b8', '小跌': '#10b981', '大跌': '#047857' };
  var DEFS = {
    '大涨': '日收益率 ≥ 3%', '小涨': '0.5% ≤ 日收益率 < 3%',
    '横盘': '-0.5% < 日收益率 < 0.5%', '小跌': '-3% < 日收益率 ≤ -0.5%',
    '大跌': '日收益率 ≤ -3%'
  };

  function bucket(pct) {
    if (pct >= 3) return '大涨';
    if (pct >= 0.5) return '小涨';
    if (pct > -0.5) return '横盘';
    if (pct > -3) return '小跌';
    return '大跌';
  }
  function sign(pct) { return pct > 0.5 ? 'up' : (pct < -0.5 ? 'down' : 'flat'); }
  function round(n, d) { var p = Math.pow(10, d || 2); return Math.round(n * p) / p; }
  function pctOf(part, total) { return total ? round(part / total * 100, 1) : 0; }

  function toReturns(klines) {
    var out = [];
    for (var i = 1; i < klines.length; i++) {
      var prev = klines[i - 1].close;
      if (!prev) continue;
      out.push({
        date: klines[i].date,
        pct: round((klines[i].close - prev) / prev * 100, 3),
        volume: klines[i].volume,
        close: klines[i].close
      });
    }
    return out;
  }

  function analyzeKline(klines) {
    var list = Array.isArray(klines) ? klines : [];
    var rets = toReturns(list);
    var counts = {}; BUCKETS.forEach(function (b) { counts[b] = 0; });
    var sumUp = 0, sumDown = 0, cntUp = 0, cntDown = 0;
    rets.forEach(function (r) {
      counts[bucket(r.pct)]++;
      if (r.pct > 0.5) { sumUp += r.pct; cntUp++; }
      if (r.pct < -0.5) { sumDown += r.pct; cntDown++; }
    });

    var transitions = {};
    BUCKETS.forEach(function (b) { transitions[b] = {}; BUCKETS.forEach(function (n) { transitions[b][n] = 0; }); });
    for (var i = 0; i < rets.length - 1; i++) {
      transitions[bucket(rets[i].pct)][bucket(rets[i + 1].pct)]++;
    }

    var latestBucket = rets.length ? bucket(rets[rets.length - 1].pct) : '横盘';
    var conditional = {};
    BUCKETS.forEach(function (b) {
      var total = 0; BUCKETS.forEach(function (n) { total += transitions[latestBucket][n]; });
      conditional[b] = { count: transitions[latestBucket][b], prob: pctOf(transitions[latestBucket][b], total) };
    });
    var sampleN = 0; BUCKETS.forEach(function (n) { sampleN += transitions[latestBucket][n]; });

    // 连涨 / 连跌节奏
    var runs = { up: [], down: [] }, curType = 'flat', curLen = 0;
    rets.forEach(function (r) {
      var s = sign(r.pct);
      if (s === 'flat') {
        if (curType !== 'flat' && curLen) runs[curType].push(curLen);
        curType = 'flat'; curLen = 0;
      } else if (s === curType) { curLen++; }
      else {
        if (curType !== 'flat' && curLen) runs[curType].push(curLen);
        curType = s; curLen = 1;
      }
    });
    if (curType !== 'flat' && curLen) runs[curType].push(curLen);
    var maxRun = function (a) { return a.length ? Math.max.apply(null, a) : 0; };
    var avgRun = function (a) { return a.length ? round(a.reduce(function (x, y) { return x + y; }, 0) / a.length, 1) : 0; };

    // 量能规律：以之前 20 日均量为基准，避免未来数据参与统计
    var volStat = { '放量': { total: 0, up: 0, down: 0 }, '常态': { total: 0, up: 0, down: 0 }, '缩量': { total: 0, up: 0, down: 0 } };
    for (var j = 20; j < rets.length; j++) {
      var sum = 0;
      for (var k = j - 20; k < j; k++) sum += rets[k].volume || 0;
      var ma = sum / 20;
      if (!ma) continue;
      var ratio = rets[j].volume / ma;
      var cls = ratio > 1.5 ? '放量' : (ratio < 0.7 ? '缩量' : '常态');
      volStat[cls].total++;
      if (rets[j].pct > 0.5) volStat[cls].up++;
      else if (rets[j].pct < -0.5) volStat[cls].down++;
    }

    var upN = counts['大涨'] + counts['小涨'];
    var downN = counts['大跌'] + counts['小跌'];
    var flatN = counts['横盘'];
    return {
      sampleSize: rets.length,
      startDate: list.length ? list[0].date : '',
      endDate: list.length ? list[list.length - 1].date : '',
      latestClose: list.length ? list[list.length - 1].close : 0,
      latestDate: list.length ? list[list.length - 1].date : '',
      latestPct: rets.length ? rets[rets.length - 1].pct : 0,
      latestBucket: latestBucket,
      counts: counts,
      buckets: BUCKETS.map(function (b) { return { name: b, count: counts[b], prob: pctOf(counts[b], rets.length), color: COLORS[b], def: DEFS[b] }; }),
      upProb: pctOf(upN, rets.length), downProb: pctOf(downN, rets.length), flatProb: pctOf(flatN, rets.length),
      avgUp: cntUp ? round(sumUp / cntUp, 2) : 0,
      avgDown: cntDown ? round(sumDown / cntDown, 2) : 0,
      streak: {
        maxUp: maxRun(runs.up), maxDown: maxRun(runs.down),
        avgUp: avgRun(runs.up), avgDown: avgRun(runs.down),
        upRuns: runs.up.length, downRuns: runs.down.length
      },
      volume: volStat,
      conditional: conditional,
      conditionalSample: sampleN
    };
  }

  var SEGMENTS = ['09:30-10:00', '10:00-10:30', '10:30-11:00', '11:00-11:30', '13:00-13:30', '13:30-14:00', '14:00-14:30', '14:30-15:00'];
  function segmentOf(hm) {
    var h = parseInt(hm.slice(0, 2), 10), m = parseInt(hm.slice(3, 5), 10);
    var t = h * 60 + m;
    if (t < 600) return 0;
    if (t < 630) return 1;
    if (t < 660) return 2;
    if (t < 690) return 3;
    if (t < 810) return 4;
    if (t < 840) return 5;
    if (t < 870) return 6;
    return 7;
  }
  function intradayPattern(snapshots, secid, limitDays) {
    var dates = Object.keys(snapshots).sort().reverse().slice(0, limitDays || 30);
    var high = [0, 0, 0, 0, 0, 0, 0, 0];
    var low = [0, 0, 0, 0, 0, 0, 0, 0];
    var used = 0;
    dates.forEach(function (d) {
      var rec = snapshots[d] && snapshots[d].quotes && snapshots[d].quotes[secid];
      var pts = rec && rec.points;
      if (!pts || pts.length < 10) return;
      used++;
      var hi = pts[0], lo = pts[0];
      pts.forEach(function (p) { if (p[1] > hi[1]) hi = p; if (p[1] < lo[1]) lo = p; });
      high[segmentOf(hi[0])]++;
      low[segmentOf(lo[0])]++;
    });
    return { segments: SEGMENTS, high: high, low: low, sampleDays: used };
  }

  /* ================= PRD 指标库 + 八大组合策略引擎 =================
     指标库：MA(5/10/20/60)、EMA(12/26)、MACD(12/26/9)、KDJ(9/3/3)、
     RSI(6/12/24)、VOL(5/10 日均量)、OBV、BOLL(20,2)、ATR(14)。
     所有指标在任意第 i 根仅使用 [0..i] 的数据，不含未来函数。 */
  var IND_DEFAULTS = {
    ma: [5, 10, 20, 60], ema: [12, 26], macd: [12, 26, 9], kdj: [9, 3, 3],
    rsi: [6, 12, 24], vol: [5, 10], bollN: 20, bollK: 2, atrN: 14
  };
  function ema(arr, n) {
    if (!arr.length) return [];
    var k = 2 / (n + 1), out = [arr[0]], i;
    for (i = 1; i < arr.length; i++) out.push(arr[i] * k + out[i - 1] * (1 - k));
    return out;
  }
  function smaAt(arr, i, n) {
    if (i < n - 1) return null;
    var s = 0, k;
    for (k = i - n + 1; k <= i; k++) s += arr[k];
    return s / n;
  }
  /* ATR：真实波幅 TR 的 Wilder 平滑，口径与 js/features.js 的 ATR 计算保持一致
     （TR = max(H-L, |H-PC|, |L-PC|)，alpha = 1/n，首值取首个有效 TR） */
  function atrSeries(highs, lows, closes, n) {
    n = n || 14;
    var tr = [], i, out = [];
    for (i = 0; i < closes.length; i++) {
      var a = highs[i] - lows[i];
      if (i === 0) tr.push(a);
      else {
        var pc = closes[i - 1];
        tr.push(Math.max(a, Math.abs(highs[i] - pc), Math.abs(lows[i] - pc)));
      }
    }
    var alpha = 1 / n, prev = null;
    for (i = 0; i < tr.length; i++) {
      if (!isFinite(tr[i])) { out.push(null); continue; }
      prev = prev == null ? tr[i] : alpha * tr[i] + (1 - alpha) * prev;
      out.push(prev);
    }
    return out;
  }
  function rsiSeries(closes, n) {
    var out = [null], i, gains = 0, losses = 0, avgG = 0, avgL = 0;
    for (i = 1; i < closes.length; i++) {
      var ch = closes[i] - closes[i - 1], g = ch > 0 ? ch : 0, l = ch < 0 ? -ch : 0;
      if (i <= n) {
        gains += g; losses += l;
        if (i === n) { avgG = gains / n; avgL = losses / n; out.push(avgL === 0 ? 100 : 100 - 100 / (1 + avgG / avgL)); }
        else out.push(null);
      } else {
        avgG = (avgG * (n - 1) + g) / n; avgL = (avgL * (n - 1) + l) / n;
        out.push(avgL === 0 ? 100 : 100 - 100 / (1 + avgG / avgL));
      }
    }
    return out;
  }

  /* 返回与 klines 等长的完整指标数组 */
  function calcIndicators(klines, params) {
    var list = Array.isArray(klines) ? klines : [];
    var p = IND_DEFAULTS;
    if (params) {
      p = {
        ma: params.ma || IND_DEFAULTS.ma, ema: params.ema || IND_DEFAULTS.ema,
        macd: params.macd || IND_DEFAULTS.macd, kdj: params.kdj || IND_DEFAULTS.kdj,
        rsi: params.rsi || IND_DEFAULTS.rsi, vol: params.vol || IND_DEFAULTS.vol,
        bollN: params.bollN || IND_DEFAULTS.bollN, bollK: params.bollK || IND_DEFAULTS.bollK,
        atrN: params.atrN || IND_DEFAULTS.atrN
      };
    }
    var closes = list.map(function (d) { return +d.close || 0; });
    var vols = list.map(function (d) { return +d.volume || 0; });
    var highs = list.map(function (d) { return +d.high || 0; });
    var lows = list.map(function (d) { return +d.low || 0; });
    var e1 = ema(closes, p.ema[0]), e2 = ema(closes, p.ema[1]);
    var dif = closes.map(function (_, i) { return e1[i] - e2[i]; });
    var dea = ema(dif, p.macd[2]);
    var rsiA = rsiSeries(closes, p.rsi[0]), rsiB = rsiSeries(closes, p.rsi[1]), rsiC = rsiSeries(closes, p.rsi[2]);
    var atrA = atrSeries(highs, lows, closes, p.atrN);
    var obv = [], acc = 0;
    for (var oi = 0; oi < list.length; oi++) {
      if (oi === 0) acc = vols[0] || 0;
      else if (closes[oi] > closes[oi - 1]) acc += vols[oi] || 0;
      else if (closes[oi] < closes[oi - 1]) acc -= vols[oi] || 0;
      obv.push(acc);
    }
    var out = [], K = 50, D = 50, i, k;
    for (i = 0; i < list.length; i++) {
      /* KDJ(p.kdj[0]) */
      var lo = Infinity, hi = -Infinity;
      for (k = Math.max(0, i - (p.kdj[0] - 1)); k <= i; k++) {
        if (lows[k] < lo) lo = lows[k];
        if (highs[k] > hi) hi = highs[k];
      }
      var rsv = hi > lo ? (closes[i] - lo) / (hi - lo) * 100 : 50;
      K = (2 * K + rsv) / 3; D = (2 * D + K) / 3;
      var J = 3 * K - 2 * D;
      /* BOLL(p.bollN, p.bollK) */
      var bollN = p.bollN;
      var bollMid = i >= bollN - 1 ? smaAt(closes, i, bollN) : null;
      var bollUp = null, bollLo = null, bollWidth = null, bollPctB = null;
      if (bollMid != null) {
        var sumSq = 0, cnt = 0;
        for (k = i - bollN + 1; k <= i; k++) { var dd = closes[k] - bollMid; sumSq += dd * dd; cnt++; }
        var std = Math.sqrt(sumSq / cnt);
        bollUp = bollMid + p.bollK * std;
        bollLo = bollMid - p.bollK * std;
        bollWidth = bollMid ? (bollUp - bollLo) / bollMid * 100 : 0;
        bollPctB = (bollUp - bollLo) ? (closes[i] - bollLo) / (bollUp - bollLo) : 0.5;
      }
      /* 量能：相对前 20 日均量（保留旧字段）及前 5 / 10 日均量 */
      var prevVolMa = i >= 20 ? smaAt(vols, i - 1, 20) : null;
      var volRatio = prevVolMa ? vols[i] / prevVolMa : null;
      var pv5 = i >= 5 ? smaAt(vols, i - 1, 5) : null;
      var pv10 = i >= 10 ? smaAt(vols, i - 1, 10) : null;
      out.push({
        date: list[i].date,
        ma5: smaAt(closes, i, p.ma[0]), ma10: smaAt(closes, i, p.ma[1]),
        ma20: smaAt(closes, i, p.ma[2]), ma60: smaAt(closes, i, p.ma[3] || 60),
        ema12: e1[i], ema26: e2[i],
        dif: dif[i], dea: dea[i], macd: 2 * (dif[i] - dea[i]),
        k: K, d: D, j: J,
        rsi6: rsiA[i], rsi12: rsiB[i], rsi24: rsiC[i],
        volMa5: smaAt(vols, i, p.vol[0]), volMa10: smaAt(vols, i, p.vol[1]),
        volRatio: volRatio,
        volRatio5: pv5 ? vols[i] / pv5 : null,
        volRatio10: pv10 ? vols[i] / pv10 : null,
        obv: obv[i],
        bollMid: bollMid, bollUp: bollUp, bollLo: bollLo,
        bollWidth: bollWidth, bollPctB: bollPctB,
        atr14: atrA[i],
        /* ATR 占收盘价的比例：跨股票可比的无量纲波动率 */
        atrPct: atrA[i] != null && closes[i] ? atrA[i] / closes[i] * 100 : null
      });
    }
    return out;
  }

  /* ---------------- 通用数学 / 形态辅助 ---------------- */
  function round1(v) { return Math.round(v * 10) / 10; }
  function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }
  function f2(v) { return v == null || !isFinite(v) ? '--' : Number(v).toFixed(2); }
  function pctAt(list, i) {
    if (i <= 0) return 0;
    var prev = +list[i - 1].close || 0, cur = +list[i].close || 0;
    return prev ? (cur - prev) / prev * 100 : 0;
  }
  /* 价格创新高/新低而指标未同步 → 顶/底背离；look 默认 20 日 */
  function divergenceOf(list, series, i, look) {
    look = look || 20;
    if (i < look + 2) return '';
    var c = +list[i].close, cur = series[i];
    if (cur == null || !isFinite(cur)) return '';
    var hi = -Infinity, lo = Infinity, hiIdx = -1, loIdx = -1, k;
    for (k = i - look; k < i; k++) {
      var v = +list[k].close;
      if (v > hi) { hi = v; hiIdx = k; }
      if (v < lo) { lo = v; loIdx = k; }
    }
    if (c > hi && hiIdx >= 0 && series[hiIdx] != null && cur < series[hiIdx]) return '顶背离';
    if (c < lo && loIdx >= 0 && series[loIdx] != null && cur > series[loIdx]) return '底背离';
    return '';
  }
  /* 多周期重采样：截至第 i 根的已完成区块收盘价 + 当前未完成区块现价 */
  function blockCloses(closes, i, size) {
    var arr = [], b;
    for (b = 0; (b + 1) * size - 1 < i; b++) arr.push(closes[(b + 1) * size - 1]);
    arr.push(closes[i]);
    return arr;
  }
  function trendOfSeq(seq, nShort, nLong) {
    var len = seq.length;
    if (len < nShort) return null;
    var last = seq[len - 1], s = 0, k;
    for (k = len - nShort; k < len; k++) s += seq[k];
    var maS = s / nShort, maL = null;
    if (len >= nLong) {
      var t = 0;
      for (k = len - nLong; k < len; k++) t += seq[k];
      maL = t / nLong;
    }
    if (last > maS && (maL == null || maS >= maL)) return 1;
    if (last < maS && (maL == null || maS <= maL)) return -1;
    return 0;
  }
  function dirLabel(v) { return v == null ? '数据不足' : (v > 0 ? '向上' : (v < 0 ? '向下' : '走平')); }

  /* 构建逐日上下文（含周线/月线重采样缓存、60 分钟趋势） */
  function buildCtx(list, inds, opts) {
    opts = opts || {};
    var n = list.length, closes = list.map(function (d) { return +d.close || 0; }), i;
    var ctx = {
      n: n, closes: closes, pct: [],
      macd: inds.map(function (x) { return x.macd; }),
      dif: inds.map(function (x) { return x.dif; }),
      k: inds.map(function (x) { return x.k; }),
      rsi6: inds.map(function (x) { return x.rsi6; }),
      rsi12: inds.map(function (x) { return x.rsi12; }),
      obv: inds.map(function (x) { return x.obv; }),
      weekCache: {}, monthCache: {},
      weekTrendAt: function (idx) {
        if (ctx.weekCache[idx] !== undefined) return ctx.weekCache[idx];
        var t = trendOfSeq(blockCloses(closes, idx, 5), 5, 10);
        ctx.weekCache[idx] = t; return t;
      },
      monthTrendAt: function (idx) {
        if (ctx.monthCache[idx] !== undefined) return ctx.monthCache[idx];
        var t = trendOfSeq(blockCloses(closes, idx, 20), 3, 5);
        ctx.monthCache[idx] = t; return t;
      },
      m60Trend: null, m60Ready: false
    };
    for (i = 0; i < n; i++) ctx.pct.push(pctAt(list, i));
    if (opts.m60 && opts.m60.length >= 30) {
      var m6 = calcIndicators(opts.m60);
      var last = m6[m6.length - 1];
      if (last && last.ma20 != null && last.dif != null) {
        var c6 = +opts.m60[opts.m60.length - 1].close || 0;
        if (c6 > last.ma20 && last.dif > last.dea) ctx.m60Trend = 1;
        else if (c6 < last.ma20 && last.dif < last.dea) ctx.m60Trend = -1;
        else if (c6 > last.ma20) ctx.m60Trend = 0.5;
        else if (c6 < last.ma20) ctx.m60Trend = -0.5;
        else ctx.m60Trend = 0;
        ctx.m60Ready = true;
      }
    }
    return ctx;
  }

  /* ---------------- 指标评分（综合加权 / 自建组合共用） ---------------- */
  var IND_LABELS = { ma: 'MA 均线', ema: 'EMA 均线', macd: 'MACD', kdj: 'KDJ', rsi: 'RSI', vol: 'VOL 成交量', obv: 'OBV 能量潮', boll: 'BOLL 布林带' };
  var IND_ORDER = ['ma', 'ema', 'macd', 'kdj', 'rsi', 'vol', 'obv', 'boll'];
  var DEFAULT_WEIGHTS = { ma: 20, ema: 10, macd: 18, kdj: 10, rsi: 10, vol: 12, obv: 8, boll: 12 };

  function indicatorScores(list, inds, i, ctx) {
    var ind = inds[i], prev = inds[i - 1] || {}, kl = list[i], close = +kl.close || 0;
    var pct = ctx.pct[i] || 0, vol = +kl.volume || 0;
    var out = {};

    /* MA */
    var maScore = 0, maNotes = [];
    if (ind.ma20 != null) { if (close > ind.ma20) { maScore += 35; maNotes.push('站上MA20'); } else { maScore -= 35; maNotes.push('跌破MA20'); } }
    if (ind.ma5 != null && ind.ma10 != null) { if (ind.ma5 > ind.ma10) { maScore += 20; maNotes.push('MA5>MA10'); } else { maScore -= 20; maNotes.push('MA5<MA10'); } }
    if (ind.ma20 != null && ind.ma10 != null) { if (ind.ma10 > ind.ma20) { maScore += 15; maNotes.push('中期均线多头'); } else { maScore -= 15; maNotes.push('中期均线空头'); } }
    if (ind.ma60 != null) { if (close > ind.ma60) { maScore += 30; maNotes.push('站上MA60'); } else { maScore -= 30; maNotes.push('跌破MA60'); } }
    out.ma = { score: clamp(maScore, -100, 100), text: 'MA5 ' + f2(ind.ma5) + ' / MA20 ' + f2(ind.ma20) + (ind.ma60 != null ? ' / MA60 ' + f2(ind.ma60) : ''), notes: maNotes };

    /* EMA */
    var emaScore = 0;
    if (ind.ema12 != null && ind.ema26 != null && ind.ema26) {
      var ed = (ind.ema12 - ind.ema26) / ind.ema26 * 100;
      emaScore = clamp(ed * 30, -100, 100);
    }
    out.ema = { score: emaScore, text: 'EMA12 ' + f2(ind.ema12) + ' / EMA26 ' + f2(ind.ema26), notes: [emaScore >= 0 ? '快线在慢线上' : '快线在慢线下'] };

    /* MACD */
    var macdScore = 0, macdNotes = [];
    if (ind.dif != null && ind.dea != null) {
      if (ind.dif > ind.dea) { macdScore += 35; macdNotes.push('DIF>DEA'); } else { macdScore -= 35; macdNotes.push('DIF<DEA'); }
      if (ind.macd != null && ind.macd > 0) { macdScore += 25; macdNotes.push('红柱'); } else if (ind.macd != null) { macdScore -= 25; macdNotes.push('绿柱'); }
      if (ind.dif > 0) { macdScore += 25; macdNotes.push('零轴上'); } else { macdScore -= 25; macdNotes.push('零轴下'); }
      if (prev.dif != null && prev.dif <= prev.dea && ind.dif > ind.dea) { macdScore += 15; macdNotes.push('金叉'); }
      if (prev.dif != null && prev.dif >= prev.dea && ind.dif < ind.dea) { macdScore -= 15; macdNotes.push('死叉'); }
    }
    out.macd = { score: clamp(macdScore, -100, 100), text: 'DIF ' + f2(ind.dif) + ' / DEA ' + f2(ind.dea) + ' / 柱 ' + f2(ind.macd), notes: macdNotes };

    /* KDJ */
    var kdjScore = 0, kdjNotes = [];
    if (ind.k != null && ind.d != null) {
      if (ind.k > ind.d) { kdjScore += 35; kdjNotes.push('K>D'); } else { kdjScore -= 35; kdjNotes.push('K<D'); }
      if (ind.j < 20) { kdjScore += 20; kdjNotes.push('J超卖'); } else if (ind.j > 80) { kdjScore -= 20; kdjNotes.push('J超买'); }
      if (prev.k != null && prev.k <= prev.d && ind.k > ind.d && ind.k < 40) { kdjScore += 25; kdjNotes.push('低位金叉'); }
      if (prev.k != null && prev.k >= prev.d && ind.k < ind.d && ind.k > 60) { kdjScore -= 25; kdjNotes.push('高位死叉'); }
      if (ind.k >= 45 && ind.k <= 55 && Math.abs(ind.k - ind.d) < 3) { kdjScore = 0; kdjNotes.push('50附近震荡'); }
    }
    out.kdj = { score: clamp(kdjScore, -100, 100), text: 'K ' + f2(ind.k) + ' / D ' + f2(ind.d) + ' / J ' + f2(ind.j), notes: kdjNotes };

    /* RSI */
    var rsiScore = 0, rsiNotes = [];
    if (ind.rsi6 != null) {
      if (ind.rsi6 > 80) { rsiScore += 5; rsiNotes.push('超买区'); }
      else if (ind.rsi6 >= 50) { rsiScore += 45; rsiNotes.push('强势区'); }
      else if (ind.rsi6 >= 30) { rsiScore -= 35; rsiNotes.push('弱势区'); }
      else { rsiScore -= 10; rsiNotes.push('超卖区'); }
      if (ind.rsi12 != null) {
        if (ind.rsi6 > ind.rsi12) { rsiScore += 25; rsiNotes.push('快线在慢线上'); }
        else if (ind.rsi6 < ind.rsi12) { rsiScore -= 25; rsiNotes.push('快线在慢线下'); }
      }
      if (prev.rsi6 != null) { if (ind.rsi6 > prev.rsi6) rsiScore += 10; else if (ind.rsi6 < prev.rsi6) rsiScore -= 10; }
    }
    out.rsi = { score: clamp(rsiScore, -100, 100), text: 'RSI6 ' + f2(ind.rsi6) + ' / RSI12 ' + f2(ind.rsi12), notes: rsiNotes };

    /* VOL 量价 */
    var volScore = 0, volNotes = [];
    var volUp = ind.volMa5 != null && vol > ind.volMa5 && (ind.volMa10 == null || ind.volMa5 >= ind.volMa10);
    var volShrink = ind.volMa5 != null && vol < ind.volMa5 && (ind.volMa10 == null || ind.volMa5 <= ind.volMa10);
    if (pct > 0.2) {
      if (volUp) { volScore += 70; volNotes.push('价涨量增'); }
      else if (volShrink) { volScore -= 45; volNotes.push('价涨量缩'); }
      else { volScore += 15; volNotes.push('价涨量平'); }
    } else if (pct < -0.2) {
      if (volUp) { volScore -= 70; volNotes.push('价跌量增'); }
      else if (volShrink) { volScore -= 15; volNotes.push('价跌量缩'); }
      else { volScore -= 20; volNotes.push('价跌量平'); }
    } else {
      volNotes.push('价格横盘');
      if (volUp) volScore += 10; else if (volShrink) volScore -= 10;
    }
    out.vol = { score: clamp(volScore, -100, 100), text: '量 ' + f2(ind.volRatio5) + ' 倍5日均量 / ' + f2(ind.volRatio10) + ' 倍10日均量', notes: volNotes };

    /* OBV */
    var obvScore = 0, obvNotes = [];
    if (ind.obv != null && prev.obv != null) {
      if (ind.obv > prev.obv) { obvScore += 45; obvNotes.push('OBV上行'); } else if (ind.obv < prev.obv) { obvScore -= 45; obvNotes.push('OBV下行'); }
      if (i >= 5 && ctx.obv[i - 5] != null) {
        if (ind.obv > ctx.obv[i - 5]) { obvScore += 35; obvNotes.push('5日OBV走高'); }
        else if (ind.obv < ctx.obv[i - 5]) { obvScore -= 35; obvNotes.push('5日OBV走低'); }
      }
    }
    out.obv = { score: clamp(obvScore, -100, 100), text: 'OBV ' + (ind.obv != null ? Math.round(ind.obv) : '--'), notes: obvNotes };

    /* BOLL */
    var bollScore = 0, bollNotes = [];
    if (ind.bollMid != null && ind.bollUp != null) {
      if (close > ind.bollUp) { bollScore += 60; bollNotes.push('站上上轨'); }
      else if (close > ind.bollMid) { bollScore += 30; bollNotes.push('中轨上方'); }
      else if (close < ind.bollLo) { bollScore -= 60; bollNotes.push('跌破下轨'); }
      else { bollScore -= 30; bollNotes.push('中轨下方'); }
      if (prev.bollWidth != null && ind.bollWidth > prev.bollWidth) {
        if (bollScore > 0) { bollScore += 25; bollNotes.push('开口放大'); }
        else if (bollScore < 0) { bollScore -= 25; bollNotes.push('开口向下'); }
      }
      if (ind.bollWidth != null && ind.bollWidth < 6) bollNotes.push('轨道收口');
    }
    out.boll = { score: clamp(bollScore, -100, 100), text: '上 ' + f2(ind.bollUp) + ' / 中 ' + f2(ind.bollMid) + ' / 下 ' + f2(ind.bollLo), notes: bollNotes };

    return out;
  }

  /* ---------------- 八大组合策略元数据 ---------------- */
  var STRATEGIES = [
    {
      id: 'maMacd', name: '均线 + MACD', short: '趋势动量', type: 'preset', cycle: '波段',
      compose: 'MA(5/20/60) + MACD(12/26/9)',
      cond: {
        long: '价格站上 MA20 与 MA60，均线多头排列；MACD 在零轴上方（或上穿零轴），DIF 上穿 DEA 金叉，红柱放大。',
        short: '价格跌破 MA20 与 MA60，均线空头排列；MACD 在零轴下方，DIF 下穿 DEA 死叉，绿柱放大。',
        watch: '均线方向不明或 MACD 与均线方向冲突时输出观望。',
        div: '价格创新高而 MACD 未创新高为顶背离；价格创新低而 MACD 未创新低为底背离。'
      },
      scene: '判断中期趋势方向与趋势延续，适合波段持仓。'
    },
    {
      id: 'maKdj', name: '均线 + KDJ', short: '趋势 + 超买超卖', type: 'preset', cycle: '短线',
      compose: 'MA(20/60) + KDJ(9/3/3)',
      cond: {
        long: '价格在 MA20 上方运行；KDJ 处于 20 以下超卖区，K 上穿 D 金叉，J 值由低位回升。',
        short: '价格在 MA20 下方运行；KDJ 处于 80 以上超买区，K 下穿 D 死叉，J 值由高位回落。',
        watch: 'KDJ 在 50 附近震荡时信号容易失效，组合降为观望。',
        div: '价格与 KDJ 形成顶/底背离时提示趋势可能反转。'
      },
      scene: '短线择时，在趋势方向上寻找低吸与高抛点位。'
    },
    {
      id: 'maRsi', name: '均线 + RSI', short: '趋势 + 强弱', type: 'preset', cycle: '短中线',
      compose: 'MA(20/60) + RSI(6/12/24)',
      cond: {
        long: '价格站在均线上方；RSI 处于 20 以下超卖区后由下向上回升，或快线 RSI6 上穿慢线 RSI12。',
        short: '价格处于均线下方；RSI 处于 80 以上超买区后由上向下回落，或快线 RSI6 下穿慢线 RSI12。',
        watch: 'RSI 位于 50 附近区间震荡、方向不明时观望。',
        div: 'RSI 与价格形成顶/底背离时，标记趋势可能反转。'
      },
      scene: '判断上涨或下跌力量是否透支，辅助判断回调与反弹。'
    },
    {
      id: 'volPrice', name: '量价配合', short: 'VOL/OBV + 均线', type: 'preset', cycle: '短中线',
      compose: 'VOL(5/10 日均量) + OBV + MA(20/60)',
      cond: {
        long: '价涨量增，价格站上均线，成交量放大并突破 5/10 日均量线；OBV 同步上行，资金流入。',
        short: '价跌量增，或价涨量缩（上涨缺乏量能支持）；OBV 下行，量价背离。',
        watch: '成交量长期低迷、量价关系不明确时不输出方向信号。',
        div: '价格与 OBV 形成顶/底背离为量价背离提示。'
      },
      scene: '验证趋势是否有资金配合，识别放量突破与缩量虚涨。'
    },
    {
      id: 'boll', name: '布林带突破', short: 'BOLL + K线 + VOL', type: 'preset', cycle: '短线 / 震荡',
      compose: 'BOLL(20,2) + K 线 + VOL',
      cond: {
        long: 'K 线放量突破布林带上轨，轨道开口向上放大；或价格在中轨获得支撑后向上运行。',
        short: 'K 线跌破布林带下轨，轨道开口向下；或价格触及上轨后缩量回落。',
        watch: '轨道收口、方向待选择时观望。边界说明：触及上下轨不等于必然反转，需结合成交量与轨道开口确认。',
        div: '突破上轨但 RSI 超买 / 跌破下轨但 RSI 超卖时提示背离风险。'
      },
      scene: '判断波动区间与突破方向，适合震荡市与突破行情。'
    },
    {
      id: 'resonance', name: '多指标共振', short: 'MACD+KDJ+RSI+MA', type: 'preset', cycle: '波段',
      compose: 'MACD + KDJ + RSI + MA 四类指标同时判定',
      cond: {
        long: '四类指标方向一致向上：均线多头、MACD 金叉/零轴上、KDJ 低位金叉、RSI 回升走强，满足项数越多信号越强。',
        short: '四类指标方向一致向下：均线空头、MACD 死叉/零轴下、KDJ 高位死叉、RSI 回落走弱。',
        watch: '指标方向互相矛盾（部分看涨、部分看跌）时输出观望，不强行给方向。',
        div: '任一核心指标出现顶/底背离时给出背离提示。'
      },
      scene: '要求较高确定性的信号筛选，用多指标交叉验证降低误判。'
    },
    {
      id: 'multiPeriod', name: '多周期共振', short: '日线 + 周线 + 60分钟', type: 'preset', cycle: '中长线辅助短线',
      compose: 'MA + MACD 在日线、周线、60 分钟三周期分别计算',
      cond: {
        long: '大周期（周线、日线）趋势向上，小周期（60 分钟）回调结束转强，多周期方向共振向上。',
        short: '大周期趋势向下，小周期反弹结束转弱，多周期方向共振向下。',
        watch: '大小周期方向不一致时标记周期背离，输出观望。',
        div: '日线 / 周线与 60 分钟方向相反即周期背离提示。'
      },
      scene: '过滤单一周期噪声，判断大趋势下的节奏。'
    },
    {
      id: 'weighted', name: '综合加权评分', short: '多指标打分排序', type: 'weighted', cycle: '全周期',
      compose: 'MA / EMA / MACD / KDJ / RSI / VOL / OBV / BOLL 全部纳入按权重打分',
      cond: {
        long: '加权总分达到看涨阈值（默认 ≥ +20）。',
        short: '加权总分达到看跌阈值（默认 ≤ -20）。',
        watch: '总分位于阈值之间输出观望。',
        div: '综合评分附带各指标得分明细与背离提示，可查看分数由哪些指标贡献。'
      },
      scene: '作为默认综合策略，给自选股批量打分排序。'
    }
  ];
  var STRATEGY_BY_ID = {};
  STRATEGIES.forEach(function (s) { STRATEGY_BY_ID[s.id] = s; });

  function mkResult(meta, state, strength, score, divergence, evidence, details) {
    return {
      id: meta.id, name: meta.name, short: meta.short || '', type: meta.type || 'preset',
      state: state, strength: strength || '—', score: clamp(Math.round(score), -100, 100),
      divergence: divergence || '', evidence: evidence || [], details: details || [],
      compose: meta.compose || '', cond: meta.cond || null, scene: meta.scene || '', cycle: meta.cycle || ''
    };
  }
  function autoStrength(state, score) {
    if (state === '观望') return '—';
    var a = Math.abs(score);
    return a >= 65 ? '强' : (a >= 35 ? '中' : '弱');
  }

  /* ---------------- 组合 1：均线 + MACD ---------------- */
  function evalMaMacd(list, inds, i, ctx, meta) {
    var ind = inds[i], prev = inds[i - 1] || {}, close = +list[i].close || 0;
    var ev = [], details = [];
    var has60 = ind.ma60 != null;
    var above20 = ind.ma20 != null && close > ind.ma20;
    var above60 = !has60 || close > ind.ma60;
    var bullArr = ind.ma5 != null && ind.ma20 != null && ind.ma5 > ind.ma20 && (!has60 || ind.ma20 > ind.ma60);
    var bearArr = ind.ma5 != null && ind.ma20 != null && ind.ma5 < ind.ma20 && (!has60 || ind.ma20 < ind.ma60);
    var macdBull = ind.dif != null && ind.dea != null && ind.dif > ind.dea;
    var macdBear = ind.dif != null && ind.dea != null && ind.dif < ind.dea;
    var macdZeroUp = ind.dif != null && ind.dif > 0;
    var macdRed = ind.macd != null && ind.macd > 0;
    var golden = prev.dif != null && prev.dif <= prev.dea && ind.dif > ind.dea;
    var death = prev.dif != null && prev.dif >= prev.dea && ind.dif < ind.dea;
    var redGrow = prev.macd != null && ind.macd > prev.macd && ind.macd > 0;
    var div = divergenceOf(list, ctx.macd, i, 20);

    var maScore = 0;
    if (above20 && above60) { maScore += 30; ev.push('价格站上 MA20' + (has60 ? ' / MA60' : '')); }
    else if (!above20 && !above60) { maScore -= 30; ev.push('价格跌破 MA20' + (has60 ? ' / MA60' : '')); }
    if (bullArr) { maScore += 35; ev.push('均线多头排列（MA5>MA20' + (has60 ? '>MA60' : '') + '）'); }
    else if (bearArr) { maScore -= 35; ev.push('均线空头排列'); }
    else ev.push('均线方向未形成排列');

    var macdScore = 0;
    if (macdBull) { macdScore += 35; ev.push('MACD ' + (golden ? '金叉（DIF 上穿 DEA）' : 'DIF 位于 DEA 上方')); }
    else if (macdBear) { macdScore -= 35; ev.push('MACD ' + (death ? '死叉（DIF 下穿 DEA）' : 'DIF 位于 DEA 下方')); }
    if (macdZeroUp) { macdScore += 15; ev.push('MACD 在零轴上方'); }
    else if (ind.dif != null) { macdScore -= 15; ev.push('MACD 在零轴下方'); }
    if (macdRed) { macdScore += 15; ev.push(redGrow ? '红柱放大' : '红柱'); }
    else if (ind.macd != null) { macdScore -= 15; ev.push('绿柱'); }
    if (golden) macdScore += 10;
    if (death) macdScore -= 10;

    var score = clamp(maScore + macdScore, -100, 100);
    var longSig = above20 && above60 && bullArr && macdBull && macdRed && (macdZeroUp || golden);
    var shortSig = !above20 && !above60 && bearArr && macdBear && ind.macd != null && ind.macd < 0 && (!macdZeroUp || death);
    var state = '观望';
    if (longSig || (score >= 35 && above20 && macdBull)) state = '看涨';
    else if (shortSig || (score <= -35 && !above20 && macdBear)) state = '看跌';
    if (div) {
      ev.push('背离提示：价格与 MACD 形成' + div + (div === '顶背离' ? '，警惕回落' : '，警惕反弹'));
      if ((div === '顶背离' && state === '看涨') || (div === '底背离' && state === '看跌')) {
        state = '观望'; ev.push('背离与当前方向冲突，降为观望');
      }
    }
    var strength = autoStrength(state, score);
    if (state === '看涨' && longSig && (golden || macdZeroUp)) strength = '强';
    if (state === '看跌' && shortSig && (death || (ind.dif != null && ind.dif < 0))) strength = '强';
    if (div && state !== '观望' && strength === '强') strength = '中';
    details = [
      { label: 'MA 均线', value: 'MA5 ' + f2(ind.ma5) + ' / MA20 ' + f2(ind.ma20) + (has60 ? ' / MA60 ' + f2(ind.ma60) : ''), note: bullArr ? '多头排列' : (bearArr ? '空头排列' : '方向不明'), score: Math.round(maScore) },
      { label: 'MACD', value: 'DIF ' + f2(ind.dif) + ' / DEA ' + f2(ind.dea) + ' / 柱 ' + f2(ind.macd), note: macdBull ? (golden ? '金叉' : 'DIF>DEA') : (death ? '死叉' : 'DIF<DEA'), score: Math.round(macdScore) }
    ];
    return mkResult(meta, state, strength, score, div, ev, details);
  }

  /* ---------------- 组合 2：均线 + KDJ ---------------- */
  function evalMaKdj(list, inds, i, ctx, meta) {
    var ind = inds[i], prev = inds[i - 1] || {}, close = +list[i].close || 0;
    var ev = [], details = [];
    var has60 = ind.ma60 != null;
    var above20 = ind.ma20 != null && close > ind.ma20;
    var below20 = ind.ma20 != null && close < ind.ma20;
    var above60 = !has60 || close > ind.ma60;
    var below60 = has60 && close < ind.ma60;
    var K = ind.k, D = ind.d, J = ind.j, pK = prev.k, pD = prev.d, pJ = prev.j;
    var gold = pK != null && pD != null && pK <= pD && K > D;
    var dead = pK != null && pD != null && pK >= pD && K < D;
    var oversold = J != null && (J <= 20 || K <= 20);
    var overbought = J != null && (J >= 80 || K >= 80);
    var jUp = pJ != null && J > pJ, jDown = pJ != null && J < pJ;
    var flat = K != null && Math.abs(K - D) < 3 && K >= 40 && K <= 60;

    var maScore = 0;
    if (above20) { maScore += 25; ev.push('价格运行于 MA20 上方'); }
    else if (below20) { maScore -= 25; ev.push('价格运行于 MA20 下方'); }
    if (has60) { if (above60) { maScore += 25; ev.push('站上 MA60'); } else { maScore -= 25; ev.push('跌破 MA60'); } }

    var kdjScore = 0;
    if (K != null) {
      if (K > D) kdjScore += 25; else kdjScore -= 25;
      if (oversold) { kdjScore += 25; ev.push('KDJ 超卖区（J≤20 / K≤20）'); }
      else if (overbought) { kdjScore -= 25; ev.push('KDJ 超买区（J≥80 / K≥80）'); }
      if (gold) { kdjScore += 25; ev.push('KDJ ' + (oversold ? '低位' : '') + '金叉（K 上穿 D）'); }
      if (dead) { kdjScore -= 25; ev.push('KDJ ' + (overbought ? '高位' : '') + '死叉（K 下穿 D）'); }
      if (jUp) { kdjScore += 10; ev.push('J 值由低位回升'); }
      else if (jDown) { kdjScore -= 10; ev.push('J 值由高位回落'); }
    }
    var score = clamp(maScore + kdjScore, -100, 100);
    var longSig = above20 && above60 && ((oversold && K > D && jUp) || (gold && K < 50));
    var shortSig = below20 && (below60 || !has60) && ((overbought && K < D && jDown) || (dead && K > 50));
    var state = '观望';
    if (longSig) state = '看涨';
    else if (shortSig) state = '看跌';
    else if (!flat && score >= 45 && K > D && jUp) state = '看涨';
    else if (!flat && score <= -45 && K < D && jDown) state = '看跌';
    if (flat) { ev.push('KDJ 在 50 附近震荡，组合信号容易失效'); state = '观望'; }
    var div = divergenceOf(list, ctx.k, i, 20);
    if (div) {
      ev.push('背离提示：价格与 KDJ 形成' + div + '，注意趋势可能反转');
      if ((div === '顶背离' && state === '看涨') || (div === '底背离' && state === '看跌')) {
        state = '观望'; ev.push('背离与当前方向冲突，降为观望');
      }
    }
    var strength = autoStrength(state, score);
    if (state === '看涨' && longSig && oversold && gold && jUp) strength = '强';
    if (state === '看跌' && shortSig && overbought && dead && jDown) strength = '强';
    details = [
      { label: 'MA 均线', value: 'MA20 ' + f2(ind.ma20) + (has60 ? ' / MA60 ' + f2(ind.ma60) : ''), note: above20 ? '价格在 MA20 上方' : (below20 ? '价格在 MA20 下方' : '方向不明'), score: Math.round(maScore) },
      { label: 'KDJ', value: 'K ' + f2(K) + ' / D ' + f2(D) + ' / J ' + f2(J), note: gold ? '金叉' : (dead ? '死叉' : (oversold ? '超卖' : (overbought ? '超买' : '中性'))), score: Math.round(kdjScore) }
    ];
    return mkResult(meta, state, strength, score, div, ev, details);
  }

  /* ---------------- 组合 3：均线 + RSI ---------------- */
  function evalMaRsi(list, inds, i, ctx, meta) {
    var ind = inds[i], prev = inds[i - 1] || {}, close = +list[i].close || 0;
    var ev = [], details = [];
    var has60 = ind.ma60 != null;
    var above20 = ind.ma20 != null && close > ind.ma20;
    var below20 = ind.ma20 != null && close < ind.ma20;
    var above60 = !has60 || close > ind.ma60;
    var below60 = has60 && close < ind.ma60;
    var r6 = ind.rsi6, r12 = ind.rsi12, p6 = prev.rsi6, p12 = prev.rsi12;
    var crossUp = p6 != null && p12 != null && p6 <= p12 && r6 > r12;
    var crossDown = p6 != null && p12 != null && p6 >= p12 && r6 < r12;
    var oversoldRebound = p6 != null && p6 < 20 && r6 > p6;
    var overboughtFall = p6 != null && p6 > 80 && r6 < p6;

    var maScore = 0;
    if (above20) { maScore += 30; ev.push('价格站在 MA20 上方'); }
    else if (below20) { maScore -= 30; ev.push('价格处于 MA20 下方'); }
    if (has60) { if (above60) { maScore += 20; ev.push('站上 MA60'); } else { maScore -= 20; ev.push('跌破 MA60'); } }

    var rsiScore = 0;
    if (r6 != null) {
      if (r6 < 20) { rsiScore -= 10; ev.push('RSI 进入超卖区（<20）'); }
      else if (r6 > 80) { rsiScore += 10; ev.push('RSI 进入超买区（>80）'); }
      else if (r6 >= 50) { rsiScore += 30; ev.push('RSI 处于 50–80 偏强区'); }
      else { rsiScore -= 25; ev.push('RSI 处于 20–50 偏弱区'); }
      if (crossUp) { rsiScore += 30; ev.push('快线 RSI6 上穿慢线 RSI12'); }
      else if (crossDown) { rsiScore -= 30; ev.push('快线 RSI6 下穿慢线 RSI12'); }
      if (oversoldRebound) { rsiScore += 30; ev.push('RSI 在 20 以下超卖区后由下向上回升'); }
      if (overboughtFall) { rsiScore -= 30; ev.push('RSI 在 80 以上超买区后由上向下回落'); }
      if (p6 != null) { if (r6 > p6) rsiScore += 8; else if (r6 < p6) rsiScore -= 8; }
    }
    var score = clamp(maScore + rsiScore, -100, 100);
    var bullSig = above20 && above60 && (oversoldRebound || crossUp);
    var bearSig = below20 && (below60 || !has60) && (overboughtFall || crossDown);
    var state = '观望';
    if (bullSig) state = '看涨';
    else if (bearSig) state = '看跌';
    else if (score >= 42 && r6 != null && r12 != null && r6 > r12 && above20) state = '看涨';
    else if (score <= -42 && r6 != null && r12 != null && r6 < r12 && below20) state = '看跌';
    var div = divergenceOf(list, ctx.rsi6, i, 20);
    if (div) {
      ev.push('背离提示：RSI 与价格形成' + div + '，注意趋势可能反转');
      if ((div === '顶背离' && state === '看涨') || (div === '底背离' && state === '看跌')) {
        state = '观望'; ev.push('背离与当前方向冲突，降为观望');
      }
    }
    var strength = autoStrength(state, score);
    if (state === '看涨' && bullSig && oversoldRebound && crossUp) strength = '强';
    if (state === '看跌' && bearSig && overboughtFall && crossDown) strength = '强';
    details = [
      { label: 'MA 均线', value: 'MA20 ' + f2(ind.ma20) + (has60 ? ' / MA60 ' + f2(ind.ma60) : ''), note: above20 ? '价格在 MA20 上方' : (below20 ? '价格在 MA20 下方' : '方向不明'), score: Math.round(maScore) },
      { label: 'RSI', value: 'RSI6 ' + f2(r6) + ' / RSI12 ' + f2(r12), note: crossUp ? '快线上穿慢线' : (crossDown ? '快线下穿慢线' : (oversoldRebound ? '超卖回升' : (overboughtFall ? '超买回落' : '区间运行'))), score: Math.round(rsiScore) }
    ];
    return mkResult(meta, state, strength, score, div, ev, details);
  }

  /* ---------------- 组合 4：量价配合 ---------------- */
  function evalVolPrice(list, inds, i, ctx, meta) {
    var ind = inds[i], prev = inds[i - 1] || {}, kl = list[i], close = +kl.close || 0;
    var pct = ctx.pct[i] || 0, vol = +kl.volume || 0;
    var ev = [], details = [];
    var vma5 = ind.volMa5, vma10 = ind.volMa10;
    var volUp = vma5 != null && vol > vma5 && (vma10 == null || vma5 >= vma10);
    var volShrink = vma5 != null && vol < vma5 && (vma10 == null || vma5 <= vma10);
    var lowVol = vma10 != null && vol < vma10 * 0.7;
    var up = pct > 0.2, down = pct < -0.2;
    var above20 = ind.ma20 != null && close > ind.ma20;
    var above60 = ind.ma60 == null || close > ind.ma60;
    var obvRise = ind.obv != null && prev.obv != null && ind.obv > prev.obv && (i < 5 || ctx.obv[i - 5] == null || ind.obv > ctx.obv[i - 5]);
    var obvFall = ind.obv != null && prev.obv != null && ind.obv < prev.obv && (i < 5 || ctx.obv[i - 5] == null || ind.obv < ctx.obv[i - 5]);
    var div = divergenceOf(list, ctx.obv, i, 20);

    var vpScore = 0;
    if (up) {
      if (volUp) { vpScore += 45; ev.push('价涨量增，成交量放大并突破 5/10 日均量线'); }
      else if (volShrink) { vpScore -= 45; ev.push('价涨量缩，上涨缺乏量能支持'); }
      else { vpScore += 10; ev.push('价涨量平'); }
    } else if (down) {
      if (volUp) { vpScore -= 45; ev.push('价跌量增，抛压放大'); }
      else if (volShrink) { vpScore -= 10; ev.push('价跌量缩'); }
      else { vpScore -= 20; ev.push('价跌量平'); }
    } else {
      ev.push('价格窄幅波动，量价关系不明确');
      if (volUp) vpScore += 10; else if (volShrink) vpScore -= 10;
    }
    var maScore = 0;
    if (above20) { maScore += 20; ev.push('价格站上 MA20'); }
    else { maScore -= 20; ev.push('价格位于 MA20 下方'); }
    if (ind.ma60 != null) { if (above60) { maScore += 15; ev.push('站上 MA60'); } else { maScore -= 15; ev.push('跌破 MA60'); } }
    var obvScore = 0;
    if (obvRise) { obvScore += 25; ev.push('OBV 能量潮上行，资金流入'); }
    else if (obvFall) { obvScore -= 25; ev.push('OBV 能量潮下行，资金流出'); }
    var score = clamp(vpScore + maScore + obvScore, -100, 100);
    var longSig = up && volUp && above20 && above60 && obvRise;
    var shortSig = (down && volUp) || (up && volShrink && obvFall) || (down && !above20 && obvFall);
    var state = '观望';
    if (lowVol) { ev.push('成交量长期低迷，暂不输出方向信号'); state = '观望'; }
    else if (longSig) state = '看涨';
    else if (shortSig && (score <= -35 || (up && volShrink) || (down && volUp))) state = '看跌';
    else if (score >= 40 && above20 && volUp) state = '看涨';
    else if (score <= -40 && !above20) state = '看跌';
    if (div) {
      ev.push('背离提示：价格与 OBV 形成' + div + '（量价背离）');
      if (div === '顶背离' && state === '看涨') { state = '观望'; ev.push('量价顶背离，降为观望'); }
      if (div === '底背离' && state === '看跌') { state = '观望'; ev.push('量价底背离，降为观望'); }
    }
    var strength = autoStrength(state, score);
    if (state === '看涨' && longSig && volUp && obvRise) strength = '强';
    if (state === '看跌' && shortSig && score <= -65) strength = '强';
    details = [
      { label: 'VOL 成交量', value: '量 ' + f2(ind.volRatio5) + ' 倍5日均量 / ' + f2(ind.volRatio10) + ' 倍10日均量', note: volUp ? '放量' : (volShrink ? '缩量' : '量能平稳'), score: Math.round(vpScore) },
      { label: 'OBV 能量潮', value: ind.obv != null ? String(Math.round(ind.obv)) : '--', note: obvRise ? '上行' : (obvFall ? '下行' : '走平'), score: Math.round(obvScore) },
      { label: 'MA 均线', value: 'MA20 ' + f2(ind.ma20), note: above20 ? '价格站上' : '价格跌破', score: Math.round(maScore) }
    ];
    return mkResult(meta, state, strength, score, div, ev, details);
  }

  /* ---------------- 组合 5：布林带突破 ---------------- */
  function evalBoll(list, inds, i, ctx, meta) {
    var ind = inds[i], prev = inds[i - 1] || {}, kl = list[i], close = +kl.close || 0;
    var pct = ctx.pct[i] || 0, ev = [], details = [];
    if (ind.bollUp == null || ind.bollLo == null) return mkResult(meta, '观望', '—', 0, '', ['BOLL 数据不足，至少需要 20 个交易日'], []);
    var prevClose = i > 0 ? +list[i - 1].close || 0 : close;
    var widthUp = prev.bollWidth != null && ind.bollWidth > prev.bollWidth;
    var widthNarrow = prev.bollWidth != null && ind.bollWidth < prev.bollWidth;
    var volUp = ind.volMa5 != null && (+kl.volume || 0) > ind.volMa5;
    var breakUp = prev.bollUp != null && prevClose <= prev.bollUp && close > ind.bollUp;
    var breakDown = prev.bollLo != null && prevClose >= prev.bollLo && close < ind.bollLo;
    var aboveUp = close > ind.bollUp;
    var belowLo = close < ind.bollLo;
    var midSupport = (+kl.low || close) <= ind.bollMid * 1.005 && close > ind.bollMid && close > (+kl.open || close) && pct > 0;
    var touchUpperFall = (+kl.high || close) >= ind.bollUp && close < ind.bollUp && pct < 0;
    var squeeze = ind.bollWidth != null && ind.bollWidth < 6 && !widthUp;

    var score = 0;
    if (breakUp) { score += 45; ev.push('K 线突破布林带上轨'); }
    else if (aboveUp) { score += 30; ev.push('K 线运行于布林带上轨上方'); }
    else if (close > ind.bollMid) { score += 20; ev.push('价格运行于中轨上方'); }
    if (midSupport) { score += 20; ev.push('价格在中轨获得支撑后向上运行'); }
    if (breakDown) { score -= 45; ev.push('K 线跌破布林带下轨'); }
    else if (belowLo) { score -= 30; ev.push('K 线运行于布林带下轨下方'); }
    else if (close < ind.bollMid) { score -= 20; ev.push('价格运行于中轨下方'); }
    if (touchUpperFall) { score -= 20; ev.push('触及上轨后回落（缩量回落观察）'); }
    if (widthUp) {
      if (score >= 0) { score += 20; ev.push('轨道开口向上放大'); }
      else { score -= 20; ev.push('轨道开口向下放大'); }
    }
    if (squeeze) ev.push('布林带轨道收口，方向待选择');
    if (breakUp && volUp) { score += 15; ev.push('突破伴随放量确认'); }
    if (breakUp && !volUp) { score -= 10; ev.push('突破量能不足，谨慎确认'); }
    if (breakDown && volUp) { score -= 10; ev.push('跌破伴随放量，卖压较强'); }
    score = clamp(score, -100, 100);

    var longSig = (breakUp && (volUp || widthUp)) || (midSupport && close > ind.bollMid);
    var shortSig = breakDown || touchUpperFall;
    var state = '观望';
    if (longSig) state = '看涨';
    else if (shortSig) state = '看跌';
    else if (!squeeze && score >= 35 && close > ind.bollMid) state = '看涨';
    else if (!squeeze && score <= -35 && close < ind.bollMid) state = '看跌';
    if (squeeze) state = '观望';

    var div = '';
    if (aboveUp && ind.rsi6 != null && ind.rsi6 > 80) div = '顶背离';
    else if (belowLo && ind.rsi6 != null && ind.rsi6 < 25) div = '底背离';
    if (div) ev.push('背离提示：' + (div === '顶背离' ? '突破上轨但 RSI 超买，警惕假突破回落' : '跌破下轨但 RSI 超卖，警惕超跌反弹'));
    var strength = autoStrength(state, score);
    if (state === '看涨' && breakUp && volUp && widthUp) strength = '强';
    if (state === '看跌' && breakDown && widthUp) strength = '强';
    details = [
      { label: 'BOLL 布林带', value: '上轨 ' + f2(ind.bollUp) + ' / 中轨 ' + f2(ind.bollMid) + ' / 下轨 ' + f2(ind.bollLo), note: '%B ' + (ind.bollPctB != null ? ind.bollPctB.toFixed(2) : '--') + '（触及轨道不等于必然反转）', score: Math.round(score) },
      { label: '轨道开口', value: '带宽 ' + f2(ind.bollWidth) + '%', note: widthUp ? '开口放大' : (widthNarrow ? '开口收窄' : '持平'), score: widthUp ? 20 : (widthNarrow ? -10 : 0) },
      { label: 'VOL 成交量', value: f2(ind.volRatio5) + ' 倍5日均量', note: volUp ? '放量' : '量能一般', score: volUp ? 15 : 0 }
    ];
    return mkResult(meta, state, strength, score, div, ev, details);
  }

  /* ---------------- 组合 6：多指标共振 ---------------- */
  function evalResonance(list, inds, i, ctx, meta) {
    var ind = inds[i], close = +list[i].close || 0;
    var ev = [], details = [];
    var maBull = ind.ma20 != null && close > ind.ma20 && (ind.ma5 == null || ind.ma10 == null || ind.ma5 > ind.ma10);
    var maBear = ind.ma20 != null && close < ind.ma20 && (ind.ma5 == null || ind.ma10 == null || ind.ma5 < ind.ma10);
    var mBull = ind.dif != null && ind.dea != null && ind.dif > ind.dea && ind.macd > 0;
    var mBear = ind.dif != null && ind.dea != null && ind.dif < ind.dea && ind.macd < 0;
    var kBull = ind.k != null && ind.k > ind.d && ind.k < 80;
    var kBear = ind.k != null && ind.k < ind.d && ind.k > 20;
    var rBull = ind.rsi6 != null && ind.rsi12 != null && ind.rsi6 > ind.rsi12 && ind.rsi6 > 50;
    var rBear = ind.rsi6 != null && ind.rsi12 != null && ind.rsi6 < ind.rsi12 && ind.rsi6 < 50;
    var bullN = (maBull ? 1 : 0) + (mBull ? 1 : 0) + (kBull ? 1 : 0) + (rBull ? 1 : 0);
    var bearN = (maBear ? 1 : 0) + (mBear ? 1 : 0) + (kBear ? 1 : 0) + (rBear ? 1 : 0);
    var state = '观望', strength = '—';
    if (bullN >= 3 && bearN === 0) { state = '看涨'; strength = bullN === 4 ? '强' : '中'; }
    else if (bearN >= 3 && bullN === 0) { state = '看跌'; strength = bearN === 4 ? '强' : '中'; }
    var score = clamp((bullN - bearN) * 22, -100, 100);
    ev.push('MA ' + (maBull ? '多头' : (maBear ? '空头' : '中性')) + ' · MACD ' + (mBull ? '多头' : (mBear ? '空头' : '中性')) +
      ' · KDJ ' + (kBull ? '多头' : (kBear ? '空头' : '中性')) + ' · RSI ' + (rBull ? '多头' : (rBear ? '空头' : '中性')));
    if (state === '看涨') ev.push('四类指标中 ' + bullN + '/4 同向看涨共振' + (bullN === 4 ? '（全部满足）' : ''));
    else if (state === '看跌') ev.push('四类指标中 ' + bearN + '/4 同向看跌共振' + (bearN === 4 ? '（全部满足）' : ''));
    else ev.push('指标方向互相矛盾（看涨 ' + bullN + ' 项 / 看跌 ' + bearN + ' 项），输出观望');
    var div = divergenceOf(list, ctx.macd, i, 20) || divergenceOf(list, ctx.k, i, 20) || divergenceOf(list, ctx.rsi6, i, 20);
    if (div) ev.push('背离提示：出现' + div + '，注意趋势反转');
    details = [
      { label: 'MA', value: '收盘 ' + f2(close) + ' / MA20 ' + f2(ind.ma20), note: maBull ? '多头' : (maBear ? '空头' : '中性'), score: maBull ? 100 : (maBear ? -100 : 0) },
      { label: 'MACD', value: 'DIF ' + f2(ind.dif) + ' / DEA ' + f2(ind.dea), note: mBull ? '多头' : (mBear ? '空头' : '中性'), score: mBull ? 100 : (mBear ? -100 : 0) },
      { label: 'KDJ', value: 'K ' + f2(ind.k) + ' / D ' + f2(ind.d), note: kBull ? '多头' : (kBear ? '空头' : '中性'), score: kBull ? 100 : (kBear ? -100 : 0) },
      { label: 'RSI', value: 'RSI6 ' + f2(ind.rsi6) + ' / RSI12 ' + f2(ind.rsi12), note: rBull ? '多头' : (rBear ? '空头' : '中性'), score: rBull ? 100 : (rBear ? -100 : 0) }
    ];
    return mkResult(meta, state, strength, score, div, ev, details);
  }

  /* ---------------- 组合 7：多周期共振（日线 + 周线 + 60 分钟） ---------------- */
  function evalMultiPeriod(list, inds, i, ctx, meta) {
    var ind = inds[i], close = +list[i].close || 0;
    var ev = [], details = [];
    var dDir = (ind.ma20 != null && ind.dif != null) ?
      (close > ind.ma20 && ind.dif > ind.dea ? 1 : (close < ind.ma20 && ind.dif < ind.dea ? -1 : (close > ind.ma20 ? 0.5 : (close < ind.ma20 ? -0.5 : 0)))) : null;
    var wDir = ctx.weekTrendAt(i);
    var isLiveM60 = ctx.m60Ready && i === ctx.n - 1;
    var thirdDir = isLiveM60 ? ctx.m60Trend : ctx.monthTrendAt(i);
    var thirdLabel = isLiveM60 ? '60分钟' : '月线';
    var parts = [['日线', dDir], ['周线', wDir], [thirdLabel, thirdDir]];
    ev.push(parts.map(function (p) { return p[0] + ' ' + dirLabel(p[1]); }).join(' · '));
    var allAvail = dDir != null && wDir != null && thirdDir != null;
    if (!allAvail) {
      ev.push('周期数据不足（需约 100 个交易日历史与足够的 60 分钟数据）');
      details = parts.map(function (p) {
        return { label: p[0], value: dirLabel(p[1]), note: p[1] == null ? '数据不足' : '趋势判断', score: p[1] == null ? 0 : Math.round(p[1] * 60) };
      });
      return mkResult(meta, '观望', '—', 0, '', ev, details);
    }
    var signs = [dDir, wDir, thirdDir];
    var allUp = signs.every(function (v) { return v > 0; });
    var allDown = signs.every(function (v) { return v < 0; });
    var posN = signs.filter(function (v) { return v > 0; }).length;
    var negN = signs.filter(function (v) { return v < 0; }).length;
    var state = '观望', strength = '—', score = 0, div = '';
    if (allUp) {
      state = '看涨'; strength = '强'; score = 80;
      ev.push('日线、周线、' + thirdLabel + '三周期同向向上共振');
    } else if (allDown) {
      state = '看跌'; strength = '强'; score = -80;
      ev.push('日线、周线、' + thirdLabel + '三周期同向向下共振');
    } else if ((posN >= 1 && negN >= 1)) {
      state = '观望'; score = posN > negN ? 15 : -15; div = '周期背离';
      ev.push('大小周期方向不一致（周期背离），输出观望');
    } else {
      ev.push('周期方向不明，输出观望');
    }
    if (!isLiveM60) ev.push('提示：60 分钟数据未加载，第三周期以月线替代');
    details = parts.map(function (p) {
      return { label: p[0], value: dirLabel(p[1]), note: p[1] == null ? '数据不足' : (p[1] > 0 ? '趋势向上' : (p[1] < 0 ? '趋势向下' : '趋势走平')), score: p[1] == null ? 0 : Math.round(p[1] * 100) };
    });
    return mkResult(meta, state, strength, score, div, ev, details);
  }

  /* ---------------- 组合 8 / 自建组合：综合加权评分 ---------------- */
  function evalWeighted(list, inds, i, ctx, config) {
    var weights = config.weights || DEFAULT_WEIGHTS;
    var longT = config.longThreshold != null ? Number(config.longThreshold) : 20;
    var shortT = config.shortThreshold != null ? Number(config.shortThreshold) : -20;
    var scores = indicatorScores(list, inds, i, ctx);
    var totalW = 0, sum = 0, details = [], alignedBull = 0, alignedBear = 0, included = 0;
    IND_ORDER.forEach(function (key) {
      var w = weights[key] == null ? 0 : Number(weights[key]);
      if (!w || w <= 0) return;
      var sc = scores[key] || { score: 0, text: '--', notes: [] };
      totalW += w; sum += sc.score * w; included++;
      if (sc.score >= 20) alignedBull++;
      else if (sc.score <= -20) alignedBear++;
      details.push({
        key: key, label: IND_LABELS[key] || key, value: sc.text, note: (sc.notes || []).join(' · '),
        score: Math.round(sc.score), weight: w, contribution: round1(w ? sc.score * w / 100 : 0)
      });
    });
    var score = totalW ? clamp(Math.round(sum / totalW), -100, 100) : 0;
    var state = score >= longT ? '看涨' : (score <= shortT ? '看跌' : '观望');
    var strength = state === '观望' ? '—' : (Math.abs(score) >= 55 ? '强' : (Math.abs(score) >= 30 ? '中' : '弱'));
    var div = divergenceOf(list, ctx.macd, i, 20);
    var ev = [];
    if (state === '看涨') ev.push('加权评分 +' + score + '（' + alignedBull + '/' + included + ' 项指标偏多）');
    else if (state === '看跌') ev.push('加权评分 ' + score + '（' + alignedBear + '/' + included + ' 项指标偏空）');
    else ev.push('加权评分 ' + (score > 0 ? '+' : '') + score + '，处于阈值区间（看涨 ≥ ' + longT + '，看跌 ≤ ' + shortT + '）');
    details.slice().sort(function (a, b) { return Math.abs(b.contribution) - Math.abs(a.contribution); }).slice(0, 3).forEach(function (d) {
      if (d.score !== 0) ev.push(d.label + '：' + (d.note || (d.score > 0 ? '偏多' : '偏空')) + '（' + (d.score > 0 ? '+' : '') + d.score + '）');
    });
    if (div) ev.push('背离提示：MACD ' + div + '，注意趋势反转风险');
    return {
      id: config.id || 'weighted', name: config.name || '综合加权评分', short: config.short || '多指标打分排序',
      type: config.type || 'weighted', state: state, strength: strength, score: score, divergence: div,
      evidence: ev, details: details,
      compose: config.compose || 'MA / EMA / MACD / KDJ / RSI / VOL / OBV / BOLL 全部纳入按权重打分',
      cond: config.cond || (STRATEGY_BY_ID.weighted && STRATEGY_BY_ID.weighted.cond) || null,
      scene: config.scene || '作为默认综合策略，给自选股批量打分排序。',
      cycle: config.cycle || '全周期'
    };
  }

  /* ---------------- 统一评估入口 ---------------- */
  function evaluateAt(config, list, inds, i, ctx) {
    if (typeof config === 'string') config = STRATEGY_BY_ID[config];
    if (!config) return null;
    if (config.type === 'weighted' || config.type === 'custom' || config.id === 'weighted') {
      return evalWeighted(list, inds, i, ctx, config.id === 'weighted' && config.type === 'weighted' && !config.weights ? STRATEGY_BY_ID.weighted : config);
    }
    switch (config.id) {
      case 'maMacd': return evalMaMacd(list, inds, i, ctx, config);
      case 'maKdj': return evalMaKdj(list, inds, i, ctx, config);
      case 'maRsi': return evalMaRsi(list, inds, i, ctx, config);
      case 'volPrice': return evalVolPrice(list, inds, i, ctx, config);
      case 'boll': return evalBoll(list, inds, i, ctx, config);
      case 'resonance': return evalResonance(list, inds, i, ctx, config);
      case 'multiPeriod': return evalMultiPeriod(list, inds, i, ctx, config);
      default: return null;
    }
  }

  /* 评估当前最新一根：返回 8 大组合 + 综合加权（支持自定义权重/阈值） */
  function evaluateAll(klines, opts) {
    opts = opts || {};
    var list = Array.isArray(klines) ? klines : [];
    if (!list.length) return null;
    var inds = calcIndicators(list, opts.params);
    var ctx = buildCtx(list, inds, opts);
    var i = list.length - 1;
    var strategies = STRATEGIES.map(function (cfg) {
      if (cfg.id === 'weighted' && (opts.weights || opts.longThreshold != null || opts.shortThreshold != null)) {
        cfg = Object.assign({}, cfg, { weights: opts.weights || DEFAULT_WEIGHTS, longThreshold: opts.longThreshold, shortThreshold: opts.shortThreshold });
      }
      return evaluateAt(cfg, list, inds, i, ctx);
    });
    var byId = {};
    strategies.forEach(function (r) { if (r) byId[r.id] = r; });
    var last = list[i];
    return {
      date: last.date, price: +last.close || 0, pct: last.pct != null ? +last.pct : pctAt(list, i),
      ind: inds[i], inds: inds, strategies: strategies, byId: byId, m60Used: ctx.m60Ready,
      intraday: !!opts.intraday
    };
  }

  function evalStrategy(klines, config, opts) {
    opts = opts || {};
    var list = Array.isArray(klines) ? klines : [];
    if (!list.length) return null;
    var inds = calcIndicators(list, opts.params);
    var ctx = buildCtx(list, inds, opts);
    return evaluateAt(config, list, inds, list.length - 1, ctx);
  }

  /* ---------------- 历史回测：区间 / 交易成本 / 净值曲线 / 最大回撤 / 波动率 ----------------
   * 规则：某日收盘出现看涨信号即视为持有至信号不再看涨（看跌/观望即空仓）；
   * 每次由空仓转持有或由持有转空仓，按「手续费率 + 滑点」单边扣减成本（%). */
  function backtest(klines, config, opts) {
    opts = opts || {};
    var list = Array.isArray(klines) ? klines : [];
    if (list.length < 70) return null;
    if (typeof config === 'string') config = STRATEGY_BY_ID[config];
    if (!config) return null;
    var inds = calcIndicators(list, opts.params);
    var ctx = buildCtx(list, inds, null);   // 回测只用日/周/月重采样，避免引入未来 60 分钟数据
    var warmup = Math.min(list.length - 2, 60);
    var startIdx = warmup, endIdx = list.length - 1;
    if (opts.startDate) {
      var foundS = -1;
      for (var s = warmup; s < list.length; s++) {
        if (String(list[s].date) >= String(opts.startDate)) { foundS = s; break; }
      }
      if (foundS < 0) return null;
      startIdx = foundS;
    }
    if (opts.endDate) {
      var foundE = -1;
      for (var e = startIdx; e < list.length; e++) {
        if (String(list[e].date) <= String(opts.endDate)) foundE = e; else break;
      }
      if (foundE < 0) return null;
      endIdx = foundE;
    }
    if (endIdx < startIdx) return null;

    var feePct = opts.fee != null && isFinite(Number(opts.fee)) ? Math.max(0, Number(opts.fee)) : 0.03;
    var slipPct = opts.slip != null && isFinite(Number(opts.slip)) ? Math.max(0, Number(opts.slip)) : 0.02;
    var cost = (feePct + slipPct) / 100;   // 单边成本比例（含滑点）
    var res = {
      strategy: config.name || config.id, strategyId: config.id,
      startDate: list[startIdx].date, endDate: list[endIdx].date,
      totalDays: 0, signalCount: 0, longN: 0, shortN: 0, watchN: 0, strongN: 0,
      win1: 0, valid1: 0, win5: 0, valid5: 0, sum1: 0, sum5: 0, signals: [],
      feePct: feePct, slipPct: slipPct,
      equity: [], buys: 0, sells: 0
    };
    var nav = 1, prevNav = 1, peak = 1, maxDD = 0, hold = false, prevClose = 0;
    var firstClose = +list[startIdx].close || 0;
    var rets = [];
    for (var i = startIdx; i <= endIdx; i++) {
      var base = +list[i].close || 0;
      var r = evaluateAt(config, list, inds, i, ctx);
      if (r) {
        res.totalDays++;
        if (r.state === '观望') res.watchN++;
        else {
          res.signalCount++;
          if (r.state === '看涨') res.longN++; else res.shortN++;
          if (r.strength === '强') res.strongN++;
          var sign = r.state === '看涨' ? 1 : -1;
          var ret1 = null, ret5 = null;
          if (i + 1 <= endIdx && base) {
            ret1 = (list[i + 1].close - base) / base * 100;
            if (ret1 * sign > 0) res.win1++;
            res.valid1++; res.sum1 += ret1 * sign;
          }
          if (i + 5 <= endIdx && base) {
            ret5 = (list[i + 5].close - base) / base * 100;
            if (ret5 * sign > 0) res.win5++;
            res.valid5++; res.sum5 += ret5 * sign;
          }
          res.signals.push({ date: list[i].date, state: r.state, strength: r.strength, divergence: r.divergence || '', price: base, ret1: ret1, ret5: ret5 });
        }
      }
      /* 净值曲线：先结算昨日持仓的当日涨跌，再按今日信号调仓并扣成本 */
      if (hold && i > startIdx && prevClose) nav *= base / prevClose;
      var wantHold = !!(r && r.state === '看涨');
      if (wantHold && !hold) { nav *= (1 - cost); hold = true; res.buys++; }
      else if (!wantHold && hold) { nav *= (1 - cost); hold = false; res.sells++; }
      if (nav > peak) peak = nav;
      var dd = peak > 0 ? (nav - peak) / peak * 100 : 0;
      if (dd < maxDD) maxDD = dd;
      res.equity.push({
        date: list[i].date, nav: round(nav, 4),
        bench: firstClose ? round(base / firstClose, 4) : 0
      });
      if (i > startIdx) rets.push(prevNav > 0 ? (nav / prevNav - 1) : 0);
      prevNav = nav; prevClose = base;
    }
    res.winRate1 = res.valid1 ? round1(res.win1 / res.valid1 * 100) : 0;
    res.winRate5 = res.valid5 ? round1(res.win5 / res.valid5 * 100) : 0;
    res.avg1 = res.valid1 ? Math.round(res.sum1 / res.valid1 * 100) / 100 : 0;
    res.avg5 = res.valid5 ? Math.round(res.sum5 / res.valid5 * 100) / 100 : 0;
    res.totalReturn = Math.round((nav - 1) * 100 * 100) / 100;
    res.benchReturn = firstClose ? Math.round((+list[endIdx].close / firstClose - 1) * 100 * 100) / 100 : 0;
    res.maxDrawdown = Math.round(Math.abs(maxDD) * 100) / 100;
    /* 年化波动率（策略日净值收益率标准差 × √252） */
    var vol = 0;
    if (rets.length > 1) {
      var mean = rets.reduce(function (a, b) { return a + b; }, 0) / rets.length;
      var variance = rets.reduce(function (a, b) { return a + (b - mean) * (b - mean); }, 0) / (rets.length - 1);
      vol = Math.sqrt(variance) * Math.sqrt(252) * 100;
    }
    res.volatility = Math.round(vol * 100) / 100;
    res.closedTrades = res.sells;
    return res;
  }

  /* ---------------- K 线信号事件：金叉/死叉/突破/背离 ---------------- */
  function signalEvents(klines, opts) {
    var list = Array.isArray(klines) ? klines : [];
    var inds = calcIndicators(list, opts && opts.params);
    var ctx = buildCtx(list, inds, null);
    var events = [];
    for (var i = 1; i < list.length; i++) {
      var ind = inds[i], prev = inds[i - 1], kl = list[i];
      if (prev.dif != null && ind.dif != null) {
        if (prev.dif <= prev.dea && ind.dif > ind.dea) events.push({ i: i, type: 'golden', label: '金叉', sub: 'MACD金叉', dir: 'bull' });
        if (prev.dif >= prev.dea && ind.dif < ind.dea) events.push({ i: i, type: 'death', label: '死叉', sub: 'MACD死叉', dir: 'bear' });
      }
      if (prev.k != null && ind.k != null) {
        if (prev.k <= prev.d && ind.k > ind.d && (ind.j < 40 || ind.k < 40)) events.push({ i: i, type: 'golden', label: '金叉', sub: 'KDJ低位金叉', dir: 'bull' });
        if (prev.k >= prev.d && ind.k < ind.d && (ind.j > 60 || ind.k > 60)) events.push({ i: i, type: 'death', label: '死叉', sub: 'KDJ高位死叉', dir: 'bear' });
      }
      if (ind.bollUp != null && prev.bollUp != null) {
        var close = +kl.close || 0, prevClose = +list[i - 1].close || 0;
        if (prevClose <= prev.bollUp && close > ind.bollUp) events.push({ i: i, type: 'breakout', label: '突破', sub: '突破布林上轨', dir: 'bull' });
        if (prevClose >= prev.bollLo && close < ind.bollLo) events.push({ i: i, type: 'breakout', label: '突破', sub: '跌破布林下轨', dir: 'bear' });
      }
      var dv = divergenceOf(list, ctx.macd, i, 20);
      if (dv) events.push({ i: i, type: 'divergence', label: dv === '顶背离' ? '顶背' : '底背', sub: 'MACD' + dv, dir: dv === '顶背离' ? 'bear' : 'bull' });
    }
    return events;
  }

  /* ---------------- 兼容旧接口：组合信号与历史频次 ---------------- */
  var STATES = ['偏多', '中性震荡', '偏空'];
  function signalAt(list, ind, i) {
    if (!Array.isArray(list) || !ind || i < 0 || i >= list.length) return null;
    var kl = list[i];
    var price = +kl.close || 0, votes = [], tags = [];
    if (ind.ma5 != null && ind.ma10 != null && ind.ma20 != null) {
      if (price > ind.ma5 && ind.ma5 > ind.ma10 && ind.ma10 > ind.ma20) { votes.push(1); tags.push('均线多头排列'); }
      else if (price < ind.ma5 && ind.ma5 < ind.ma10 && ind.ma10 < ind.ma20) { votes.push(-1); tags.push('均线空头排列'); }
      else votes.push(0);
    }
    if (ind.dif != null && ind.dea != null) {
      if (ind.dif > ind.dea && ind.macd > 0) { votes.push(1); tags.push('MACD 零轴上偏强'); }
      else if (ind.dif < ind.dea && ind.macd < 0) { votes.push(-1); tags.push('MACD 偏弱'); }
      else votes.push(0);
    }
    if (ind.k != null) {
      if (ind.j > 100) { votes.push(-1); tags.push('KDJ 高位'); }
      else if (ind.j < 0) { votes.push(1); tags.push('KDJ 低位'); }
      else if (ind.k > ind.d) { votes.push(1); tags.push('KDJ K>D'); }
      else if (ind.k < ind.d) { votes.push(-1); tags.push('KDJ K<D'); }
      else votes.push(0);
    }
    if (ind.rsi6 != null) {
      if (ind.rsi6 > 75) { votes.push(-1); tags.push('RSI 偏高'); }
      else if (ind.rsi6 < 25) { votes.push(1); tags.push('RSI 偏低'); }
      else votes.push(0);
    }
    if (ind.volRatio != null) {
      var prevClose = i > 0 ? (+list[i - 1].close || price) : price;
      var pct = prevClose ? (price - prevClose) / prevClose * 100 : 0;
      if (ind.volRatio >= 1.5 && pct > 0) { votes.push(1); tags.push('放量上行'); }
      else if (ind.volRatio >= 1.5 && pct < 0) { votes.push(-1); tags.push('放量下行'); }
      else votes.push(0);
    }
    var score = votes.reduce(function (a, b) { return a + b; }, 0);
    var state = score >= 2 ? '偏多' : (score <= -2 ? '偏空' : '中性震荡');
    return { score: score, state: state, tags: tags, votes: votes };
  }
  function comboHistory(klines) {
    var list = Array.isArray(klines) ? klines : [];
    var inds = calcIndicators(list);
    var warmup = 25;
    var by = {};
    STATES.forEach(function (s) { by[s] = { count: 0, next1: { up: 0, flat: 0, down: 0 }, next5: { up: 0, flat: 0, down: 0 }, buckets5: {} }; BUCKETS.forEach(function (b) { by[s].buckets5[b] = 0; }); });
    var i, lastSig = null;
    for (i = warmup; i < list.length; i++) {
      var sig = signalAt(list, inds[i], i);
      if (!sig) continue;
      if (i === list.length - 1) lastSig = sig;
      if (i + 1 >= list.length) continue;
      var base = +list[i].close || 0;
      if (!base) continue;
      var rec = by[sig.state]; rec.count++;
      var r1 = ((+list[i + 1].close || 0) - base) / base * 100;
      rec.next1[r1 > 0.5 ? 'up' : (r1 < -0.5 ? 'down' : 'flat')]++;
      if (i + 5 < list.length) {
        var r5 = ((+list[i + 5].close || 0) - base) / base * 100;
        rec.next5[r5 > 0.5 ? 'up' : (r5 < -0.5 ? 'down' : 'flat')]++;
        rec.buckets5[bucket(r5)]++;
      }
    }
    var total = 0; STATES.forEach(function (s) { total += by[s].count; });
    STATES.forEach(function (s) {
      var r = by[s];
      r.next1Prob = r.count ? round((r.next1.up / r.count) * 100, 1) : 0;
      r.next5Prob = (r.next1.up + r.next5.up) ? round(r.next5.up / Math.max(1, r.next5.up + r.next5.down + r.next5.flat) * 100, 1) : 0;
    });
    var latest = list.length ? signalAt(list, inds[inds.length - 1], list.length - 1) : null;
    var latestInd = inds.length ? inds[inds.length - 1] : null;
    return {
      by: by, total: total, warmup: warmup,
      latest: latest, latestInd: latestInd,
      latestClose: list.length ? +list[list.length - 1].close || 0 : 0,
      startDate: list.length ? list[warmup] ? list[warmup].date : list[0].date : '',
      endDate: list.length ? list[list.length - 1].date : ''
    };
  }
  function comboPredict(klines) {
    var h = comboHistory(klines);
    if (!h.latest || !h.total) return null;
    var st = h.latest.state;
    var r = h.by[st] || { count: 0, next1: { up: 0, flat: 0, down: 0 }, next5: { up: 0, flat: 0, down: 0 }, buckets5: {} };
    var n1 = r.next1.up + r.next1.flat + r.next1.down;
    var n5 = r.next5.up + r.next5.flat + r.next5.down;
    var up1 = n1 ? r.next1.up / n1 * 100 : 0;
    var down1 = n1 ? r.next1.down / n1 * 100 : 0;
    var flat1 = n1 ? r.next1.flat / n1 * 100 : 0;
    var up5 = n5 ? r.next5.up / n5 * 100 : 0;
    var down5 = n5 ? r.next5.down / n5 * 100 : 0;
    var score = up1 * 0.4 + up5 * 0.6;
    var direction = score >= 55 ? '看涨' : (score <= 42 ? '看跌' : '震荡');
    if (st === '偏多' && direction === '震荡') direction = '看涨';
    if (st === '偏空' && direction === '震荡') direction = '看跌';
    var strength = Math.max(up1, down1, flat1);
    var conf = r.count >= 60 ? '高' : (r.count >= 30 ? '中' : '低');
    var band1 = up1 >= down1 && up1 >= flat1 ? '偏强（上涨方向占优）' : (down1 >= flat1 ? '偏弱（下跌方向占优）' : '区间震荡');
    return {
      state: st, direction: direction, confidence: conf, sample: r.count,
      up1: round(up1, 1), down1: round(down1, 1), flat1: round(flat1, 1),
      up5: round(up5, 1), down5: round(down5, 1), strength: round(strength, 1),
      band1: band1, latestClose: h.latestClose, endDate: h.endDate,
      tags: h.latest.tags || [], ind: h.latestInd || {}, history: h
    };
  }

  return {
    BUCKETS: BUCKETS, COLORS: COLORS, DEFS: DEFS, STATES: STATES,
    IND_DEFAULTS: IND_DEFAULTS, IND_LABELS: IND_LABELS, IND_ORDER: IND_ORDER,
    DEFAULT_WEIGHTS: DEFAULT_WEIGHTS, STRATEGIES: STRATEGIES, STRATEGY_BY_ID: STRATEGY_BY_ID,
    bucket: bucket, analyzeKline: analyzeKline, intradayPattern: intradayPattern,
    calcIndicators: calcIndicators,
    evaluateAll: evaluateAll, evalStrategy: evalStrategy, backtest: backtest,
    signalEvents: signalEvents, indicatorScores: indicatorScores,
    signalAt: signalAt, comboHistory: comboHistory, comboPredict: comboPredict,
    round1: round1
  };
})();
