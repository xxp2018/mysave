/* ============ lanes.js — 6 路算法的样本外实测命中率 ============ */
/*
 * 目的：让首页显示的每个概率都配一个「它历史上到底准不准」。
 *
 * 做法：
 *   构建时用 build-temp/gen-lane-baseline.js 把截至某个期号的完整逐期回放
 *   结果预置进 window.LANE_BASELINE（js/lane-baseline.js）。
 *   运行时只用「预置末期之后」的新增数据做增量回放，每新增 1 期约 1 次 analyze，
 *   几十毫秒，可以接受。数据条数与预置记录不一致时（用户换机、清过数据）
 *   自动退回「从当前数据里取最后 N 期现算」。
 *
 * 口径：
 *   - 每路按自己首位类别换红/蓝侧重，首位是和局则当次不参与二分类统计；
 *   - 和局期不参与判定（与命中校验一致）；
 *   - 基线用 50%（两侧等概率时的无信息水平），并同时给出「恒猜多数侧」对照。
 */
(function (global) {
  'use strict';

  var MIN_HISTORY = 100;    // 首折最少历史期数
  var INCREMENTAL_CAP = 120; // 增量回放最多补这么多次 analyze，超出改为分段

  function normSf(z) {
    var x = Math.abs(z), t = 1 / (1 + 0.2316419 * x);
    var poly = t * (0.319381530 + t * (-0.356563782 + t * (1.781477937 +
      t * (-1.821255978 + t * 1.330274429))));
    var cdf = 1 - 0.3989422804014327 * Math.exp(-x * x / 2) * poly;
    return z >= 0 ? 1 - cdf : cdf;
  }

  function wilson(k, n, z) {
    z = z || 1.96;
    if (!n) return [0, 0];
    var p = k / n, den = 1 + z * z / n;
    var c = p + z * z / (2 * n);
    var m = z * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n));
    return [Math.max(0, (c - m) / den), Math.min(1, (c + m) / den)];
  }

  function valid(r) {
    return r && !r.abnormal && typeof r.red === 'number' && typeof r.blue === 'number' &&
      r.red >= 0 && r.red <= 9 && r.blue >= 0 && r.blue <= 9;
  }

  function sideOfTop(top) {
    if (top === 'blueBig') return 'blue';
    if (top === 'redBig' || top === 'ultimate6') return 'red';
    return null;
  }

  /**
   * 回放序列下标区间 [from, to)，把结果累加进 acc。
   * acc: { lanes: {name: {hit,n}}, combo: {hit,n}, prior: {hit,n}, redSide, validSide }
   *
   * 口径：validSide 只统计「非和局期」。和局既不算红也不算蓝，若把它计进 validSide
   * 又会同时计进 redSide，会让「红占比」和「恒猜多数侧」双双向红偏移。
   */
  function replay(records, from, to, acc, onProgress) {
    for (var t = from; t < to; t++) {
      var cur = records[t];
      if (!valid(cur)) continue;
      // 和局：不参与二分类统计，也不进有效期数
      if (cur.result === 'tie') continue;
      var actual = cur.result === 'blueBig' ? 'blue' : 'red';
      var redRate = acc.validSide > 0 ? acc.redSide / acc.validSide : 0.5;
      var majSide = redRate >= 0.5 ? 'red' : 'blue';

      acc.prior.n++;
      if (majSide === actual) acc.prior.hit++;

      var r = null;
      try { r = global.Predict.analyze(records.slice(0, t)); } catch (e) { r = null; }
      if (r && r.methods) {
        for (var i = 0; i < r.methods.length; i++) {
          var m = r.methods[i];
          var side = sideOfTop(m.top);
          if (!side) continue;
          if (!acc.lanes[m.name]) acc.lanes[m.name] = { hit: 0, n: 0 };
          acc.lanes[m.name].n++;
          if (side === actual) acc.lanes[m.name].hit++;
        }
        acc.combo.n++;
        if (r.pick === actual) acc.combo.hit++;
      }

      acc.validSide++;
      if (actual === 'red') acc.redSide++;
      if (onProgress && (t - from) % 20 === 0) onProgress(t - from, to - from);
    }
    return acc;
  }

  function emptyAcc(redSide, validSide) {
    return { lanes: {}, combo: { hit: 0, n: 0 }, prior: { hit: 0, n: 0 },
             redSide: redSide || 0, validSide: validSide || 0 };
  }

  // 结果缓存：数据指纹变化才重算
  var cache = { key: '', result: null };

  function fingerprint(records) {
    var n = records.length;
    if (!n) return '0';
    var a = records[n - 1] || {}, b = records[n - 2] || {};
    return n + '|' + (a.time || 0) + '|' + (a.red) + '_' + (a.blue) + '|' + (b.time || 0);
  }

  /**
   * 计算各路实测命中率。
   * 返回 { lanes:[{name,hit,n,rate,lo,hi,p,verdict}], combo:{...}, prior:{...}, mode, replayN }
   */
  function compute(records) {
    var recs = (records || []).filter(valid).slice()
      .sort(function (a, b) { return (a.time || 0) - (b.time || 0); });
    var key = fingerprint(recs);
    if (cache.key === key && cache.result) return cache.result;

    var base = global.LANE_BASELINE;
    var acc, mode, replayN = 0;

    if (base && recs.length >= base.records) {
      // 用预置结果做起点，只补预置末期之后的新增期
      acc = emptyAcc(base.redSide, base.validSide);
      (base.lanes || []).forEach(function (L) {
        acc.lanes[L.name] = { hit: L.hit, n: L.n };
      });
      acc.combo = { hit: base.combo.hit, n: base.combo.n };
      // prior 不必逐期存明细：「恒猜多数侧」的命中率等于 max(红, 蓝) / 有效期数，
      // 由 redSide / validSide 直接推出，预置模式下也能给出这个对照。
      acc.prior = { hit: 0, n: 0, unavailable: true };

      // 找到预置末期在数组里的位置（按 time 对齐，防止期号跳变）
      var start = -1;
      for (var i = recs.length - 1; i >= 0; i--) {
        if ((recs[i].time || 0) === base.throughTime) { start = i + 1; break; }
      }
      if (start < 0) start = base.records; // 找不到就按条数对齐
      mode = 'baseline+incremental';
      if (start < recs.length) {
        var to = Math.min(recs.length, start + INCREMENTAL_CAP);
        replay(recs, Math.max(start, MIN_HISTORY), to, acc);
        replayN = Math.max(0, to - Math.max(start, MIN_HISTORY));
      }
      acc.redSide = base.redSide;
      acc.validSide = base.validSide;
      // 增量期同步补先验计数（和局同样不计入，口径与 replay 一致）
      for (var j = start; j < recs.length && j < start + INCREMENTAL_CAP; j++) {
        if (recs[j].result === 'tie') continue;
        acc.validSide++;
        if (recs[j].result === 'redBig' || recs[j].result === 'ultimate6') acc.redSide++;
      }
    } else {
      // 没有预置或数据对不上：现算最后 N 期
      mode = 'live';
      if (recs.length <= MIN_HISTORY) {
        // 数据太少，无可验证期：返回空统计，界面显示「样本不足」
        var emptyRes = {
          lanes: [], combo: { hit: 0, n: 0, rate: 0, lo: 0, hi: 0, p: 1, verdict: '样本不足' },
          prior: { hit: 0, n: 0, rate: null }, randomBase: 0.5,
          mode: 'live', replayN: 0, through: recs.length, passedCount: 0
        };
        cache.key = key; cache.result = emptyRes;
        return emptyRes;
      }
      var take = Math.min(recs.length, 260);
      var from = Math.max(MIN_HISTORY, recs.length - take);
      acc = emptyAcc(0, 0);
      for (var k = 0; k < from; k++) {
        if (recs[k].result === 'tie') continue;
        acc.validSide++;
        if (recs[k].result === 'redBig' || recs[k].result === 'ultimate6') acc.redSide++;
      }
      replay(recs, from, recs.length, acc);
      replayN = recs.length - from;
    }

    // 汇总成对外结构
    var lanes = Object.keys(acc.lanes).map(function (name) {
      var L = acc.lanes[name];
      var rate = L.n ? L.hit / L.n : 0;
      var ci = wilson(L.hit, L.n);
      var se = Math.sqrt(0.25 / Math.max(L.n, 1));
      var p = L.n ? normSf((rate - 0.5) / se) : 1;
      var verdict;
      if (L.n < 100) verdict = '样本不足';
      else if (p < 0.05 && rate > 0.5) verdict = '显著优于随机';
      else if (rate > 0.5) verdict = '略高但不显著';
      else verdict = '低于随机';
      return { name: name, hit: L.hit, n: L.n, rate: rate, lo: ci[0], hi: ci[1],
               p: p, verdict: verdict, passed: L.n >= 100 && p < 0.05 && rate > 0.5 };
    }).sort(function (a, b) { return b.rate - a.rate; });

    var cRate = acc.combo.n ? acc.combo.hit / acc.combo.n : 0;
    var cCi = wilson(acc.combo.hit, acc.combo.n);
    var cP = acc.combo.n ? normSf((cRate - 0.5) / Math.sqrt(0.25 / acc.combo.n)) : 1;

    var priorRate = acc.prior.n
      ? acc.prior.hit / acc.prior.n
      : (acc.validSide > 0 ? Math.max(acc.redSide, acc.validSide - acc.redSide) / acc.validSide : null);

    var result = {
      lanes: lanes,
      combo: { hit: acc.combo.hit, n: acc.combo.n, rate: cRate, lo: cCi[0], hi: cCi[1], p: cP,
               verdict: cP < 0.05 && cRate > 0.5 ? '显著优于随机' : (cRate > 0.5 ? '略高但不显著' : '低于随机') },
      prior: { hit: acc.prior.hit, n: acc.prior.n, rate: priorRate },
      randomBase: 0.5,
      mode: mode,
      replayN: replayN,
      through: recs.length,
      passedCount: lanes.filter(function (l) { return l.passed; }).length
    };
    cache.key = key;
    cache.result = result;
    return result;
  }

  global.Lanes = {
    compute: compute,
    MIN_HISTORY: MIN_HISTORY
  };
})(window);
