/* 相对低位识别与候选入场信号（v1.8.9）
 *
 * 定位：把「猜最低价」换成「识别相对低位区域 + 确认止跌/入场」，输出可解释、可回测、可风控的四态结论。
 * 合规：仅作统计学习与历史复盘，不构成投资建议，不承诺最低价、不承诺收益。
 *
 * 六层流水线（顺序不可颠倒）：
 *   1 指标准备  —— 复用 Stats.calcIndicators（MA/MACD/RSI/KDJ/BOLL/VOL/ATR）
 *   2 低位评分  —— 五项加权 0~100，分数越高越接近相对低位；不足阈值直接「非低位」
 *   3 止跌确认  —— 不创新低 / 缩量止跌 / 底背离 / KDJ 低位金叉 / 低位放量
 *   4 入场确认  —— 收盘站上关键位 / MACD 金叉翻红 / 突破下降趋势
 *   5 风控否决  —— 一票否决，优先于一切信号（含高位放量派发）
 *   6 结论输出  —— 观察 / 候选 / 确认 / 否决，附命中项、未命中项、历史表现
 *
 * 关键约束：
 * - 日K信号一律以「收盘」判定。盘中只出「暂定」，收盘后才转确认。不读取当日未收盘的未来数据。
 * - 不含未来函数：任意第 i 根只用 [0..i] 的数据；回测里判断第 i 根时绝不看 i+1 之后的价格。
 * - 「长期无量后突然放量」必须过两道闸：位置过滤（低位才加分、高位否决）+ 持续性检验（后续不跌破实体）。
 */
window.LowZone = (function () {

  var VERSION = 'lowzone-v1';

  /* ---------------- 参数默认值（全部可配置） ---------------- */
  var DEFAULTS = {
    window: 250,          // 低位判定回看窗口（交易日）
    scoreMin: 60,         // 低位分达标线
    // 五项权重，和为 1
    weights: { pctRank: 0.30, drawdown: 0.25, maBias: 0.20, bollPos: 0.15, oversold: 0.10 },
    // 各分项的「完全计满分」基准
    pctRankFull: 0.10,    // 区间分位 ≤10% 记满分
    pctRankHit: 0.25,     // 区间分位 <25% 视为命中
    drawdownFull: -40,    // 距高点回撤 ≥40% 记满分
    drawdownHit: -22,     // 回撤 ≤-22% 视为命中
    maBiasFull: -25,      // MA60 乖离 ≤-25% 记满分
    maBiasHit: -10,       // 乖离 ≤-10% 视为命中
    bollFull: 0.05,       // BOLL %B ≤0.05 记满分
    bollHit: 0.20,        // %B <0.20 视为命中
    rsiOversold: 30,      // RSI6 超卖线
    jOversold: 20,        // KDJ 的 J 超卖线
    // 止跌确认
    stopDropDays: 20,     // 「不创新低」观察窗
    shrinkRatio: 0.7,     // 缩量：当日量 / 60日量能基线 < 0.7
    volBaseline: 60,      // 量能基线窗口（用中位数，抗异常放量污染）
    volSurge: 2.0,        // 放量：量比 ≥ 2
    volPersistBars: 2,    // 放量持续性检验：后续几根内不跌破放量日实体下沿
    // 入场确认
    entryMa: 10,          // 收盘站上 MA(n)
    // 风控否决
    highZonePct: 0.85,    // 区间分位 ≥85% 视为高位区
    crashPct: -7,         // 单日跌幅 ≤-7% 视为破位加速
    atrSpikeRatio: 2.0,   // ATR 占价比 > 60日均值 2 倍视为波动失控
    // 回测
    btHorizons: [5, 10, 20]
  };

  function cfg(patch) {
    var p = (window.Store && Store.getLowZoneCfg) ? Store.getLowZoneCfg() : {};
    var out = {
      window: num(p.window, DEFAULTS.window, 60, 500),
      scoreMin: num(p.scoreMin, DEFAULTS.scoreMin, 30, 95),
      weights: Object.assign({}, DEFAULTS.weights, p.weights || {}),
      pctRankFull: num(p.pctRankFull, DEFAULTS.pctRankFull, 0, 1),
      pctRankHit: num(p.pctRankHit, DEFAULTS.pctRankHit, 0, 1),
      drawdownFull: num(p.drawdownFull, DEFAULTS.drawdownFull, -90, 0),
      drawdownHit: num(p.drawdownHit, DEFAULTS.drawdownHit, -90, 0),
      maBiasFull: num(p.maBiasFull, DEFAULTS.maBiasFull, -60, 0),
      maBiasHit: num(p.maBiasHit, DEFAULTS.maBiasHit, -60, 0),
      bollFull: num(p.bollFull, DEFAULTS.bollFull, 0, 1),
      bollHit: num(p.bollHit, DEFAULTS.bollHit, 0, 1),
      rsiOversold: num(p.rsiOversold, DEFAULTS.rsiOversold, 10, 50),
      jOversold: num(p.jOversold, DEFAULTS.jOversold, 0, 50),
      stopDropDays: num(p.stopDropDays, DEFAULTS.stopDropDays, 5, 60),
      shrinkRatio: num(p.shrinkRatio, DEFAULTS.shrinkRatio, 0.2, 1),
      volBaseline: num(p.volBaseline, DEFAULTS.volBaseline, 20, 120),
      volSurge: num(p.volSurge, DEFAULTS.volSurge, 1.2, 6),
      volPersistBars: num(p.volPersistBars, DEFAULTS.volPersistBars, 1, 5),
      entryMa: num(p.entryMa, DEFAULTS.entryMa, 5, 60),
      highZonePct: num(p.highZonePct, DEFAULTS.highZonePct, 0.5, 1),
      crashPct: num(p.crashPct, DEFAULTS.crashPct, -15, -3),
      atrSpikeRatio: num(p.atrSpikeRatio, DEFAULTS.atrSpikeRatio, 1.2, 5),
      btHorizons: Array.isArray(p.btHorizons) && p.btHorizons.length ? p.btHorizons : DEFAULTS.btHorizons.slice()
    };
    if (patch) Object.assign(out, patch);
    /* 权重归一化，避免用户改出个和不为 1 */
    var w = out.weights, sum = (w.pctRank || 0) + (w.drawdown || 0) + (w.maBias || 0) + (w.bollPos || 0) + (w.oversold || 0);
    if (sum > 0) Object.keys(w).forEach(function (k) { w[k] = (w[k] || 0) / sum; });
    return out;
  }
  function num(v, dft, lo, hi) {
    var n = Number(v);
    if (!isFinite(n)) n = dft;
    if (lo != null) n = Math.max(lo, n);
    if (hi != null) n = Math.min(hi, n);
    return n;
  }
  function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }
  function round(v, d) { if (v == null || !isFinite(v)) return null; var m = Math.pow(10, d == null ? 2 : d); return Math.round(v * m) / m; }

  /* ---------------- 量能基线：60 日中位数（抗异常放量污染） ----------------
     为什么不用 5 日均量：长期无量后突然放量，5 日均量会被前几天的偶然放量拉高，
     导致「突然」判不出来；中位数对离群值不敏感，才代表「长期常态量」。 */
  function volBaselineAt(vols, i, win) {
    win = win || DEFAULTS.volBaseline;
    var from = Math.max(0, i - win + 1), arr = [];
    for (var k = from; k <= i; k++) { if (isFinite(vols[k]) && vols[k] > 0) arr.push(vols[k]); }
    if (arr.length < 10) return null;
    arr.sort(function (a, b) { return a - b; });
    var mid = Math.floor(arr.length / 2);
    return arr.length % 2 ? arr[mid] : (arr[mid - 1] + arr[mid]) / 2;
  }

  /* ---------------- 2 低位评分 ----------------
     五项各自算 0~1 的达成度，加权成 0~100。
     每项同时给「实际值 / 阈值 / 是否命中」，用于面板上的可解释清单。 */
  function scoreLow(list, inds, i, c) {
    var kl = list[i], ind = inds[i] || {};
    var close = +kl.close || 0;

    /* ① 区间分位：现价在近 N 日高低区间的位置（0=最低，1=最高） */
    var from = Math.max(0, i - c.window + 1);
    var hi = -Infinity, lo = Infinity;
    for (var k = from; k <= i; k++) {
      var h = +list[k].high, l = +list[k].low;
      if (isFinite(h) && h > hi) hi = h;
      if (isFinite(l) && l < lo) lo = l;
    }
    var pctRank = (hi > lo) ? clamp((close - lo) / (hi - lo), 0, 1) : 0.5;
    /* 越低越好：pctRank ≤ pctRankFull 记满分，≥ pctRankHit 记 0 */
    var pctRankScore = scoreLowerIsBetter(pctRank, c.pctRankFull, c.pctRankHit);

    /* ② 距窗口最高点回撤（负数） */
    var drawdown = hi > 0 ? (close / hi - 1) * 100 : null;
    var drawdownScore = drawdown == null ? 0 : scoreLowerIsBetter(drawdown, c.drawdownFull, c.drawdownHit);

    /* ③ MA60 乖离（负数说明在均线下方） */
    var ma60 = ind.ma60;
    var maBias = (ma60 && isFinite(ma60)) ? (close / ma60 - 1) * 100 : null;
    var maBiasScore = maBias == null ? 0 : scoreLowerIsBetter(maBias, c.maBiasFull, c.maBiasHit);

    /* ④ BOLL %B：0=贴下轨，1=贴上轨 */
    var pctB = ind.bollPctB;
    var bollPos = (pctB == null || !isFinite(pctB)) ? 0.5 : pctB;
    var bollScore = scoreLowerIsBetter(bollPos, c.bollFull, c.bollHit);

    /* ⑤ 超卖：RSI6 或 J 任一达标即算达成，两者都达标给满 */
    var rsi6 = ind.rsi6, jv = ind.j;
    var rsiHit = rsi6 != null && rsi6 < c.rsiOversold;
    var jHit = jv != null && jv < c.jOversold;
    var oversoldScore = (rsiHit && jHit) ? 1 : ((rsiHit || jHit) ? 0.6 : 0);

    var w = c.weights;
    /* 评分分两类，不能混为一谈：
       - 位置类（区间分位 + 距高点回撤）回答「是不是便宜」，是低位的**资格判据**；
       - 择时类（MA60 乖离 + 布林 + 超卖）回答「是不是超跌」，是**加分项**。
       原因：长期横盘磨底时现价就贴着均线、布林在中轨、RSI 在 50 附近，
       择时类天然中性。若五项等权相加，最典型的低位形态反而只有 30 多分，
       会把真正的磨底股判成「非低位」，与需求相反。
       因此位置分决定资格，择时分只做加成与排序。 */
    var wPos = (w.pctRank || 0) + (w.drawdown || 0);
    var wTim = (w.maBias || 0) + (w.bollPos || 0) + (w.oversold || 0);
    var positionScore = wPos > 0
      ? 100 * (w.pctRank * pctRankScore + w.drawdown * drawdownScore) / wPos
      : 0;
    var timingScore = wTim > 0
      ? 100 * (w.maBias * maBiasScore + w.bollPos * bollScore + w.oversold * oversoldScore) / wTim
      : 0;
    /* 综合分：位置 7 成、择时 3 成，仅用于展示与排序 */
    var score = positionScore * 0.7 + timingScore * 0.3;

    var items = [
      {
        key: 'pctRank', name: '区间分位', weight: w.pctRank,
        value: round(pctRank * 100, 1), unit: '%',
        threshold: c.pctRankHit * 100, cmp: '<', score: pctRankScore,
        hit: pctRank < c.pctRankHit,
        text: '近 ' + c.window + ' 日价格分位 ' + round(pctRank * 100, 1) + '%（低于 ' + round(c.pctRankHit * 100, 0) + '% 算低位）'
      },
      {
        key: 'drawdown', name: '距高点回撤', weight: w.drawdown,
        value: drawdown == null ? null : round(drawdown, 1), unit: '%',
        threshold: c.drawdownHit, cmp: '≤', score: drawdownScore,
        hit: drawdown != null && drawdown <= c.drawdownHit,
        text: drawdown == null ? '回撤数据不足' : '距窗口高点回撤 ' + round(drawdown, 1) + '%（≤' + c.drawdownHit + '% 算低位）'
      },
      {
        key: 'maBias', name: 'MA60 乖离', weight: w.maBias,
        value: maBias == null ? null : round(maBias, 1), unit: '%',
        threshold: c.maBiasHit, cmp: '≤', score: maBiasScore,
        hit: maBias != null && maBias <= c.maBiasHit,
        text: maBias == null ? '均线数据不足' : '现价相对 MA60 乖离 ' + round(maBias, 1) + '%（≤' + c.maBiasHit + '% 算低位）'
      },
      {
        key: 'bollPos', name: '布林位置', weight: w.bollPos,
        value: round(bollPos, 2), unit: '',
        threshold: c.bollHit, cmp: '<', score: bollScore,
        hit: bollPos < c.bollHit,
        text: '布林 %B ' + round(bollPos, 2) + '（低于 ' + c.bollHit + ' 算贴近下轨）'
      },
      {
        key: 'oversold', name: '超卖指标', weight: w.oversold,
        value: rsi6 == null ? null : round(rsi6, 1), unit: '',
        threshold: c.rsiOversold, cmp: '<', score: oversoldScore,
        hit: rsiHit || jHit,
        text: 'RSI6 ' + (rsi6 == null ? '--' : round(rsi6, 1)) + ' / KDJ 的 J ' + (jv == null ? '--' : round(jv, 1)) +
          '（RSI6<' + c.rsiOversold + ' 或 J<' + c.jOversold + ' 算超卖）'
      }
    ];

    return {
      score: round(score, 1),
      positionScore: round(positionScore, 1),
      timingScore: round(timingScore, 1),
      /* 低位资格 = 位置类命中 + 位置分达标。
         不看综合分，因为择时类（乖离/布林/超卖）在长期横盘磨底时天然中性，
         把它计入资格线会把最典型的磨底形态误杀。
         单边上涨时分位 0.98、回撤≈0，位置分接近 0，依然判非低位。 */
      isLow: (pctRank < c.pctRankHit || (drawdown != null && drawdown <= c.drawdownHit)) && positionScore >= c.scoreMin,
      pctRank: pctRank,
      hi: hi, lo: lo,
      items: items,
      hitCount: items.filter(function (x) { return x.hit; }).length
    };
  }
  /* v 越小越好，分三段（比纯线性更贴合直觉）：
     - v ≤ full：满分
     - ≤ 中点：0.75~1.0 渐进（已经很便宜，接近满分）
     - 到 hit：0.5~0.75 渐进（进入低位区，仍给较高分）
     - ≥ hit：0 分
     纯线性会让「分位 15%」只得 0.68，把明显低位的股票压成低分，故用分段。 */
  function scoreLowerIsBetter(v, full, hit) {
    if (v == null || !isFinite(v)) return 0;
    if (v <= full) return 1;
    if (v >= hit) return 0;
    var span = hit - full;
    if (span <= 0) return 0;
    var t = (v - full) / span;          // 0 在 full，1 在 hit
    var mid = 0.5;
    if (t <= mid) return 1 - 0.25 * (t / mid);            // 1.00 → 0.75
    return 0.75 - 0.25 * ((t - mid) / (1 - mid));         // 0.75 → 0.50
  }

  /* ---------------- 3 止跌确认 ----------------
     返回命中项清单。低位只是「便宜」，止跌才是「可能不再跌」。 */
  function confirmStop(list, inds, i, c) {
    var items = [], kl = list[i], ind = inds[i] || {};
    var close = +kl.close || 0;

    /* ① 不创新低：近 stopDropDays 日最低价未跌破更早的低点 */
    var from = Math.max(0, i - c.stopDropDays + 1);
    var recentLow = Infinity, priorLow = Infinity;
    for (var k = from; k <= i; k++) { var lv = +list[k].low; if (isFinite(lv) && lv < recentLow) recentLow = lv; }
    for (var k2 = Math.max(0, from - c.stopDropDays); k2 < from; k2++) {
      var lv2 = +list[k2].low; if (isFinite(lv2) && lv2 < priorLow) priorLow = lv2;
    }
    var noNewLow = isFinite(priorLow) ? recentLow >= priorLow : false;
    items.push({
      key: 'noNewLow', name: '不创新低', hit: noNewLow,
      text: noNewLow
        ? '近 ' + c.stopDropDays + ' 日最低 ' + round(recentLow, 2) + ' 未跌破前 ' + c.stopDropDays + ' 日低点 ' + round(priorLow, 2)
        : (isFinite(priorLow) ? '仍在创新低（近 ' + c.stopDropDays + ' 日最低 ' + round(recentLow, 2) + ' < 前低 ' + round(priorLow, 2) + '）' : '历史数据不足')
    });

    /* ② 缩量止跌：当日量能明显萎缩 */
    var vols = list.map(function (d) { return +d.volume || 0; });
    var base = volBaselineAt(vols, i, c.volBaseline);
    var volRatio = base ? vols[i] / base : null;
    var shrink = volRatio != null && volRatio < c.shrinkRatio;
    items.push({
      key: 'shrink', name: '缩量止跌', hit: shrink,
      text: volRatio == null ? '量能数据不足'
        : '当日量能为 ' + c.volBaseline + ' 日常态量的 ' + round(volRatio, 2) + ' 倍（<' + c.shrinkRatio + ' 算缩量）'
    });

    /* ③ MACD 底背离 */
    var div = macdBottomDivergence(list, inds, i, 30);
    items.push({
      key: 'divergence', name: 'MACD 底背离', hit: !!div,
      text: div ? '价格创新低而 MACD 未创新低，形成底背离' : '未出现底背离'
    });

    /* ④ KDJ 低位金叉 */
    var prev = inds[i - 1] || {};
    var kdjCross = prev.k != null && ind.k != null && prev.k <= prev.d && ind.k > ind.d && (ind.j < 40 || ind.k < 40);
    items.push({
      key: 'kdjCross', name: 'KDJ 低位金叉', hit: !!kdjCross,
      text: kdjCross ? 'K 上穿 D 且处于低位（K ' + round(ind.k, 1) + ' / D ' + round(ind.d, 1) + ' / J ' + round(ind.j, 1) + '）'
        : 'KDJ 未出现低位金叉'
    });

    /* ⑤ 低位放量：必须同时满足位置在低位 + 量比达标 + 收盘在当日上半区 */
    var surge = volRatio != null && volRatio >= c.volSurge;
    var dayRange = (+kl.high || 0) - (+kl.low || 0);
    var closeStrong = dayRange > 0 ? (close - (+kl.low || 0)) / dayRange >= 0.5 : false;
    var bullBar = close >= (+kl.open || close);
    var lowSurge = surge && bullBar && closeStrong;
    /* 持续性检验交给风控层统一判定，这里只记录原始放量事实 */
    items.push({
      key: 'lowSurge', name: '低位放量', hit: lowSurge,
      text: volRatio == null ? '量能数据不足'
        : (surge
          ? ('量比 ' + round(volRatio, 2) + ' 倍' + (bullBar ? '，收阳' : '，收阴') +
             (closeStrong ? '且收在当日上半区 → 资金进场迹象' : '但收在当日下半区，方向存疑'))
          : ('量比仅 ' + round(volRatio, 2) + ' 倍，未达放量线 ' + c.volSurge))
    });

    /* ⑥ 已回升：近 3 日重心抬高且收盘站上 MA10
       前面 5 项都偏向「跌势末端刚止跌」，会漏掉「已经悄悄涨起来」的情况：
       磨底后温和上行时既不放量、也没有背离/金叉，但仍属有效止跌回升。 */
    var ma10 = ind.ma10;
    var last3 = [list[i - 2], list[i - 1], list[i]].filter(Boolean);
    var rising = last3.length === 3
      && (+last3[2].close || 0) > (+last3[1].close || 0)
      && (+last3[1].close || 0) > (+last3[0].close || 0);
    var aboveMa10 = ma10 != null && isFinite(ma10) && close > ma10;
    var rebound = rising && aboveMa10;
    items.push({
      key: 'rebound', name: '重心已回升', hit: rebound,
      text: rebound
        ? '连续 3 日收盘抬高且站上 MA10（' + round(ma10, 2) + '），底部重心已上移'
        : (ma10 == null ? '均线数据不足' : '尚未形成连续 3 日抬高并站上 MA10 的回升结构')
    });

    var hitCount = items.filter(function (x) { return x.hit; }).length;
    return { items: items, hitCount: hitCount, volRatio: volRatio, base: base, surge: surge };
  }

  /* MACD 底背离：近 look 日内的显著低点对比，价格更低但 DIF 更高 */
  function macdBottomDivergence(list, inds, i, look) {
    look = look || 30;
    if (i < look) return false;
    var curLow = +list[i].low, curDif = inds[i] && inds[i].dif;
    if (curDif == null || !isFinite(curDif)) return false;
    /* 找窗口内除今天之外的最低点 */
    var best = -1, bestLow = Infinity;
    for (var k = i - look; k < i; k++) {
      var lv = +list[k].low;
      if (isFinite(lv) && lv < bestLow) { bestLow = lv; best = k; }
    }
    if (best < 0) return false;
    var prevDif = inds[best] && inds[best].dif;
    if (prevDif == null || !isFinite(prevDif)) return false;
    /* 价格不高于前低、DIF 反而更高 → 底背离。要求今日确实是窗口内的新低 */
    return curLow <= bestLow && curDif > prevDif;
  }

  /* ---------------- 4 入场确认 ----------------
     止跌之后还要「走出来」，否则只是横着磨。 */
  function confirmEntry(list, inds, i, c) {
    var items = [], kl = list[i], ind = inds[i] || {};
    var close = +kl.close || 0;

    /* ① 收盘站上 MA(n) */
    var maKey = 'ma' + c.entryMa;
    var ma = ind[maKey];
    if (ma == null) { ma = ind.ma10; maKey = 'ma10'; }
    var aboveMa = ma != null && isFinite(ma) && close > ma;
    items.push({
      key: 'aboveMa', name: '收盘站上 MA' + String(maKey).replace('ma', ''), hit: aboveMa,
      text: ma == null ? '均线数据不足'
        : '收盘 ' + round(close, 2) + (aboveMa ? ' 已站上 ' : ' 仍低于 ') + 'MA' + String(maKey).replace('ma', '') + ' ' + round(ma, 2)
    });

    /* ② MACD 金叉或红柱放大 */
    var prev = inds[i - 1] || {};
    var golden = prev.dif != null && ind.dif != null && prev.dif <= prev.dea && ind.dif > ind.dea;
    var redGrow = ind.macd != null && prev.macd != null && ind.macd > 0 && ind.macd > prev.macd;
    items.push({
      key: 'macdTurn', name: 'MACD 转强', hit: !!(golden || redGrow),
      text: golden ? 'DIF 上穿 DEA 金叉' : (redGrow ? '红柱较前一日放大' : 'MACD 未转强')
    });

    /* ③ 收盘价高于近 5 日最高收盘（短期突破） */
    var n5 = Math.max(0, i - 5);
    var maxClose5 = -Infinity;
    for (var k = n5; k < i; k++) { var cv = +list[k].close; if (isFinite(cv) && cv > maxClose5) maxClose5 = cv; }
    var breakout5 = isFinite(maxClose5) && close > maxClose5;
    items.push({
      key: 'breakout5', name: '突破近 5 日高点', hit: breakout5,
      text: breakout5 ? '收盘 ' + round(close, 2) + ' 突破前 5 日最高收盘 ' + round(maxClose5, 2)
        : '收盘未突破前 5 日最高收盘 ' + (isFinite(maxClose5) ? round(maxClose5, 2) : '--')
    });

    var hitCount = items.filter(function (x) { return x.hit; }).length;
    return { items: items, hitCount: hitCount, need: 1 };
  }

  /* ---------------- 5 风控否决（一票否决） ----------------
     优先级最高：只要命中任何一条，无论低位分多高都不出候选/确认。 */
  function riskVeto(list, inds, i, c, lowInfo, stopInfo) {
    var hits = [], kl = list[i], ind = inds[i] || {};
    var close = +kl.close || 0;
    var vols = list.map(function (d) { return +d.volume || 0; });
    var base = volBaselineAt(vols, i, c.volBaseline);
    var volRatio = base ? vols[i] / base : null;
    var dayRange = (+kl.high || 0) - (+kl.low || 0);
    var upperShadow = dayRange > 0 ? ((+kl.high || 0) - Math.max(close, +kl.open || close)) / dayRange : 0;

    /* ① 高位放量派发：位置在高位区 + 放量 + 长上影或滞涨 */
    var isHighZone = lowInfo.pctRank >= c.highZonePct;
    var surge = volRatio != null && volRatio >= c.volSurge;
    var stall = upperShadow >= 0.4 || (close < (+kl.open || close));
    if (isHighZone && surge && stall) {
      hits.push({
        key: 'highSurgeDistribute', name: '高位放量派发',
        text: '价格处于近 ' + c.window + ' 日 ' + round(lowInfo.pctRank * 100, 0) + '% 分位（高位区）却放量 ' +
          round(volRatio, 2) + ' 倍，且' + (upperShadow >= 0.4 ? '留下长上影' : '收阴滞涨') + '，派发嫌疑'
      });
    }

    /* ② 跌破前低且放量：破位加速 */
    var from = Math.max(0, i - c.stopDropDays + 1);
    var priorLow = Infinity;
    for (var k = Math.max(0, from - c.stopDropDays); k < from; k++) {
      var lv = +list[k].low; if (isFinite(lv) && lv < priorLow) priorLow = lv;
    }
    if (isFinite(priorLow) && (+kl.low || 0) < priorLow && volRatio != null && volRatio >= c.volSurge) {
      hits.push({
        key: 'breakdownSurge', name: '放量破前低',
        text: '最低 ' + round(+kl.low || 0, 2) + ' 跌破前低 ' + round(priorLow, 2) + '，同时放量 ' + round(volRatio, 2) + ' 倍，属破位加速'
      });
    }

    /* ③ 单日大跌破位 */
    var pct = kl.pct != null ? +kl.pct : (i > 0 ? (close / (+list[i - 1].close) - 1) * 100 : 0);
    if (isFinite(pct) && pct <= c.crashPct) {
      hits.push({
        key: 'crash', name: '单日破位',
        text: '当日跌幅 ' + round(pct, 2) + '%，跌破风控线 ' + c.crashPct + '%，短期风险不可控'
      });
    }

    /* ④ ATR 波动失控 */
    var atrPct = ind.atrPct;
    if (atrPct != null) {
      var arr = [];
      for (var a = Math.max(0, i - 60 + 1); a <= i; a++) {
        var v = inds[a] && inds[a].atrPct;
        if (v != null && isFinite(v)) arr.push(v);
      }
      if (arr.length >= 20) {
        var avg = arr.reduce(function (s, x) { return s + x; }, 0) / arr.length;
        if (avg > 0 && atrPct > avg * c.atrSpikeRatio) {
          hits.push({
            key: 'atrSpike', name: '波动失控',
            text: 'ATR 占收盘价 ' + round(atrPct, 2) + '%，为近 60 日均值 ' + round(avg, 2) + '% 的 ' +
              round(atrPct / avg, 2) + ' 倍，波动异常放大'
          });
        }
      }
    }

    /* ⑤ 放量后一日游：前 volPersistBars 根内曾放量，但已跌破该放量日实体下沿 */
    var fake = fakeSurgeBreak(list, inds, i, c, volRatio);
    if (fake) {
      hits.push({
        key: 'fakeSurge', name: '放量失效',
        text: '此前放量日（' + fake.date + '）的量能未能延续，随后跌破其实体下沿 ' + round(fake.bodyLow, 2) + '，判定一日游'
      });
    }

    return { vetoed: hits.length > 0, hits: hits };
  }

  /* 持续性检验：往前找最近一次放量日，若之后已跌破其实体下沿 → 假突破 */
  function fakeSurgeBreak(list, inds, i, c, curVolRatio) {
    var vols = list.map(function (d) { return +d.volume || 0; });
    for (var k = i - 1; k >= Math.max(0, i - c.volPersistBars - 2); k--) {
      var b = volBaselineAt(vols, k, c.volBaseline);
      if (!b) continue;
      var r = vols[k] / b;
      if (r < c.volSurge) continue;
      var bodyLow = Math.min(+list[k].open || 0, +list[k].close || 0);
      var broke = false;
      for (var j = k + 1; j <= i; j++) {
        if ((+list[j].close || 0) < bodyLow) { broke = true; break; }
      }
      if (broke) return { date: list[k].date, bodyLow: bodyLow };
      return null;   // 只检查最近一次放量
    }
    return null;
  }

  /* ---------------- 主入口：评估最新一根 ---------------- */
  function evaluate(klines, opts) {
    opts = opts || {};
    var c = cfg(opts.cfg);
    var list = Array.isArray(klines) ? klines : [];
    if (!window.Stats || !Stats.calcIndicators) return null;
    if (list.length < 60) return { ready: false, reason: '日K数据不足 60 根，无法判定相对低位' };

    var inds = Stats.calcIndicators(list, opts.params);
    var i = list.length - 1;
    var kl = list[i];

    /* 盘中判定：当日未收盘时只出暂定态 */
    var intraday = !!opts.intraday;

    var lowInfo = scoreLow(list, inds, i, c);
    var stopInfo = confirmStop(list, inds, i, c);
    var entryInfo = confirmEntry(list, inds, i, c);
    var vetoInfo = riskVeto(list, inds, i, c, lowInfo, stopInfo);

    /* 四态判定：风控优先 → 低位 → 止跌 → 入场 */
    var state, stateText, reason;
    if (vetoInfo.vetoed) {
      state = 'veto'; stateText = '否决';
      reason = '风控条件命中，否决全部入场信号';
    } else if (!lowInfo.isLow) {
      state = 'none'; stateText = '非低位';
      reason = '低位分 ' + lowInfo.score + ' 未达 ' + c.scoreMin + '，不构成相对低位';
    } else if (stopInfo.hitCount < 2) {
      state = 'watch'; stateText = '观察';
      reason = '已进入相对低位，但止跌确认仅 ' + stopInfo.hitCount + ' 项（需 ≥2 项）';
    } else if (entryInfo.hitCount < entryInfo.need) {
      state = 'candidate'; stateText = '候选';
      reason = '低位 + 止跌成立，等待收盘站上关键位';
    } else {
      state = 'confirm'; stateText = '条件成立';
      reason = '低位 + 止跌 + 入场确认同时成立（收盘判定）';
    }

    /* 「暂时」后缀：盘中未收盘，一切结论都可能变化 */
    var provisional = intraday && state !== 'none' && state !== 'veto';

    return {
      ready: true,
      version: VERSION,
      date: kl.date,
      close: round(+kl.close || 0, 2),
      intraday: intraday,
      provisional: provisional,
      state: state,
      stateText: provisional ? stateText + '（盘中暂定）' : stateText,
      reason: reason,
      low: lowInfo,
      stop: stopInfo,
      entry: entryInfo,
      veto: vetoInfo,
      cfgUsed: c,
      ind: {
        rsi6: round(inds[i].rsi6, 1), j: round(inds[i].j, 1),
        ma60: round(inds[i].ma60, 2), atrPct: round(inds[i].atrPct, 2),
        volRatio: round(stopInfo.volRatio, 2)
      }
    };
  }

  /* ---------------- 回测：该股该信号的历史表现 ----------------
     规则（严禁未来函数）：
     - 在第 i 根收盘后判定状态；只有 state=confirm 才记一次「条件成立」样本。
     - 入场价取第 i 根收盘价；持有 N 日后（i+N）的收盘价计算收益。
     - i+N 超出数据末尾的样本不计入，避免用「还没发生」的行情凑数。
     - 同一段连续 confirm 只记首次，避免连涨时重复计数。 */
  function backtest(klines, opts) {
    opts = opts || {};
    var c = cfg(opts.cfg);
    var list = Array.isArray(klines) ? klines : [];
    if (!window.Stats || !Stats.calcIndicators) return null;
    if (list.length < 120) return { ok: false, reason: '样本不足 120 根，无法回测' };

    var inds = Stats.calcIndicators(list, opts.params);
    var horizons = (opts.horizons || c.btHorizons).slice().sort(function (a, b) { return a - b; });
    var maxH = Math.max.apply(null, horizons);
    var warmup = Math.min(list.length - 2, Math.max(60, c.window));

    var samples = [];
    var prevState = null;
    for (var i = warmup; i < list.length - 1; i++) {
      /* 用 [0..i] 的前缀做判定，绝不把 i 之后的数据喂进去 */
      var prefix = list.slice(0, i + 1);
      var preInds = inds.slice(0, i + 1);
      var lowInfo = scoreLow(prefix, preInds, i, c);
      var stopInfo = confirmStop(prefix, preInds, i, c);
      var entryInfo = confirmEntry(prefix, preInds, i, c);
      var vetoInfo = riskVeto(prefix, preInds, i, c, lowInfo, stopInfo);
      var st = vetoInfo.vetoed ? 'veto'
        : (!lowInfo.isLow ? 'none'
          : (stopInfo.hitCount < 2 ? 'watch'
            : (entryInfo.hitCount < entryInfo.need ? 'candidate' : 'confirm')));
      /* 连续 confirm 只记首次 */
      if (st === 'confirm' && prevState !== 'confirm') {
        samples.push({ i: i, date: list[i].date, price: +list[i].close || 0 });
      }
      prevState = st;
    }

    if (!samples.length) {
      return { ok: true, total: 0, horizons: {}, note: '区间内未出现过「条件成立」信号' };
    }

    var out = { ok: true, total: samples.length, horizons: {}, maxHoldDays: maxH, samples: samples.slice(-40) };
    horizons.forEach(function (h) {
      var rets = [], skipped = 0;
      samples.forEach(function (s) {
        var j = s.i + h;
        if (j > list.length - 1) { skipped++; return; }
        var p0 = s.price, p1 = +list[j].close || 0;
        if (!p0 || !p1) return;
        rets.push((p1 / p0 - 1) * 100);
      });
      if (!rets.length) { out.horizons[h] = { n: 0, skipped: skipped, note: '持有期超出现有数据范围' }; return; }
      var win = rets.filter(function (r) { return r > 0; }).length;
      var avg = rets.reduce(function (a, b) { return a + b; }, 0) / rets.length;
      var sorted = rets.slice().sort(function (a, b) { return a - b; });
      var median = sorted.length % 2 ? sorted[(sorted.length - 1) / 2]
        : (sorted[sorted.length / 2 - 1] + sorted[sorted.length / 2]) / 2;
      out.horizons[h] = {
        n: rets.length, skipped: skipped,
        winRate: round(win / rets.length * 100, 1),
        avg: round(avg, 2),
        median: round(median, 2),
        best: round(sorted[sorted.length - 1], 2),
        worst: round(sorted[0], 2),
        maxDD: round(maxDrawdownPct(list, samples, h), 2)
      };
    });
    return out;
  }

  /* 该信号在所有持有期上的最大回撤（按等权组合口径近似：每期样本等权持有 h 日） */
  function maxDrawdownPct(list, samples, h) {
    var usable = samples.filter(function (s) { return s.i + h <= list.length - 1; });
    if (!usable.length) return 0;
    /* 逐日计算等权组合净值，取峰值回撤 */
    var minIdx = Math.min.apply(null, usable.map(function (s) { return s.i; }));
    var maxIdx = Math.max.apply(null, usable.map(function (s) { return s.i + h; }));
    var equity = [], prev = 1;
    for (var d = minIdx; d <= maxIdx; d++) {
      var rets = [];
      usable.forEach(function (s) {
        if (d - 1 >= s.i && d <= s.i + h) {
          var p0 = +list[d - 1].close || 0, p1 = +list[d].close || 0;
          if (p0 && p1) rets.push(p1 / p0 - 1);
        }
      });
      var r = rets.length ? rets.reduce(function (a, b) { return a + b; }, 0) / rets.length : 0;
      prev = prev * (1 + r);
      equity.push(prev);
    }
    var peak = equity[0] || 1, maxDD = 0;
    equity.forEach(function (v) {
      if (v > peak) peak = v;
      var dd = peak ? (v / peak - 1) * 100 : 0;
      if (dd < maxDD) maxDD = dd;
    });
    return maxDD;
  }

  /* ---------------- K 线标注点：把历史上每个四态起点标出来 ---------------- */
  function markers(klines, opts) {
    opts = opts || {};
    var c = cfg(opts.cfg);
    var list = Array.isArray(klines) ? klines : [];
    if (!window.Stats || !Stats.calcIndicators) return [];
    if (list.length < 70) return [];
    var inds = Stats.calcIndicators(list, opts.params);
    var out = [];
    var prev = null;
    var warmup = Math.min(list.length - 2, Math.max(60, c.window));
    for (var i = warmup; i < list.length; i++) {
      var prefix = list.slice(0, i + 1), preInds = inds.slice(0, i + 1);
      var lowInfo = scoreLow(prefix, preInds, i, c);
      var stopInfo = confirmStop(prefix, preInds, i, c);
      var entryInfo = confirmEntry(prefix, preInds, i, c);
      var vetoInfo = riskVeto(prefix, preInds, i, c, lowInfo, stopInfo);
      var st = vetoInfo.vetoed ? 'veto'
        : (!lowInfo.isLow ? 'none'
          : (stopInfo.hitCount < 2 ? 'watch'
            : (entryInfo.hitCount < entryInfo.need ? 'candidate' : 'confirm')));
      /* 只在状态跃迁时标注，避免连续几十天都打点 */
      if (st !== prev && st !== 'none') {
        out.push({ i: i, state: st, dir: st === 'veto' ? 'bear' : (st === 'confirm' ? 'bull' : 'neutral') });
      }
      prev = st;
    }
    return out;
  }

  return {
    VERSION: VERSION,
    DEFAULTS: DEFAULTS,
    cfg: cfg,
    evaluate: evaluate,
    backtest: backtest,
    markers: markers,
    scoreLow: scoreLow,
    confirmStop: confirmStop,
    confirmEntry: confirmEntry,
    riskVeto: riskVeto,
    volBaselineAt: volBaselineAt,
    fakeSurgeBreak: fakeSurgeBreak,
    macdBottomDivergence: macdBottomDivergence
  };
})();
