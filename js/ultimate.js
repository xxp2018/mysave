/* ============ ultimate.js — 终极6 六算法 + 红号规律推测 ============ */
/*
 * 终极6 业务定义：红 > 蓝 且 红 = 6（即红 6、蓝 0~5）。
 * 六条链路与 predict.js 一致：N-gram、马尔可夫、序列挖掘、贝叶斯、轻量LSTM、滑动窗口；
 * 另加一路「红号规律」：统计前两位红号组合（如 996/976/456/886）与隔期形态（如 6?6）
 * 历史上落到终极6 的比例。所有结论仅为历史样本归纳，不保证未来。
 */
(function (global) {
  'use strict';

  var CLS = ['no', 'yes'];
  var EPS = 0.18;                 // 终极6 稀疏，平滑比主预测更轻
  var WINDOWS = [10, 20, 50];

  function zero() { return { no: 0, yes: 0 }; }
  function isU6(r) { return !!(r && !r.abnormal && r.result === 'ultimate6'); }

  function norm(d) {
    var s = (d.no || 0) + (d.yes || 0);
    if (s <= 0) return { no: 0.5, yes: 0.5 };
    return { no: Math.max(0, d.no || 0) / s, yes: Math.max(0, d.yes || 0) / s };
  }
  function smooth(c) {
    var t = (c.no || 0) + (c.yes || 0);
    return norm({ no: ((c.no || 0) + EPS) / (t + 2 * EPS), yes: ((c.yes || 0) + EPS) / (t + 2 * EPS) });
  }
  function concentration(d) {
    var s = d.no * d.no + d.yes * d.yes;
    return Math.max(0, Math.min(1, (s - 0.5) / 0.5));
  }
  function out(dist, name, samples, note) {
    var d = norm(dist);
    return { name: name, dist: d, top: d.yes >= d.no ? 'yes' : 'no', samples: samples || 0, note: note || '', strength: concentration(d) };
  }
  function validRecs(records) {
    return (records || []).filter(function (r) {
      return r && !r.abnormal && typeof r.red === 'number' && typeof r.blue === 'number' &&
        r.red >= 0 && r.red <= 9 && r.blue >= 0 && r.blue <= 9;
    });
  }
  function seqOf(records) {
    return validRecs(records).map(function (r) { return isU6(r) ? 'yes' : 'no'; });
  }

  // 1) N-gram：3/2/1 阶后缀
  function ngram(seq) {
    var counts = zero(), used = 0, order = 0;
    for (var k = 3; k >= 1; k--) {
      if (seq.length <= k + 1) continue;
      var m = {};
      for (var i = k; i < seq.length; i++) {
        var key = seq.slice(i - k, i).join('');
        if (!m[key]) m[key] = zero();
        m[key][seq[i]]++;
      }
      var c = m[seq.slice(-k).join('')];
      if (c) {
        var n = c.no + c.yes;
        if (n >= 2) { counts = c; used = n; order = k; break; }
      }
    }
    if (!used) {
      seq.slice(-20).forEach(function (x) { counts[x]++; });
      return out(smooth(counts), 'N-gram', Math.min(20, seq.length), '回退·近20期');
    }
    return out(smooth(counts), 'N-gram', used, order + ' 阶');
  }

  // 2) 马尔可夫：一阶 + 二阶
  function markov(seq) {
    var first = { no: zero(), yes: zero() }, second = {}, n1 = 0, n2 = 0;
    for (var i = 1; i < seq.length; i++) { first[seq[i - 1]][seq[i]]++; n1++; }
    for (var j = 2; j < seq.length; j++) {
      var k = seq[j - 2] + seq[j - 1];
      if (!second[k]) second[k] = zero();
      second[k][seq[j]]++; n2++;
    }
    var last = seq.length ? seq[seq.length - 1] : 'no';
    var d1 = smooth(first[last]);
    var key2 = seq.length > 1 ? seq[seq.length - 2] + seq[seq.length - 1] : '';
    var d2 = second[key2] ? smooth(second[key2]) : d1;
    var mix = zero();
    CLS.forEach(function (p) { mix[p] = 0.45 * d1[p] + 0.55 * d2[p]; });
    return out(mix, '马尔可夫', n1 + n2, '一阶+二阶转移');
  }

  // 3) 红号规律：前两位红号组合 / 隔期终极6 / 隔两期终极6
  function patternEvidence(records) {
    var recs = validRecs(records);
    var cons = {}, gap = {}, gap2 = {};
    var n = recs.length, count = 0;
    for (var i = 0; i < n; i++) if (isU6(recs[i])) count++;
    var base = n ? count / n : 0;

    for (var a = 2; a < n; a++) {
      var key = recs[a - 2].red + ',' + recs[a - 1].red;
      if (!cons[key]) cons[key] = { n: 0, u: 0 };
      cons[key].n++;
      if (isU6(recs[a])) cons[key].u++;
    }
    for (var b = 2; b < n; b++) {
      var gk = isU6(recs[b - 2]) ? 'yes' : 'no';
      if (!gap[gk]) gap[gk] = { n: 0, u: 0 };
      gap[gk].n++;
      if (isU6(recs[b])) gap[gk].u++;
    }
    for (var c = 3; c < n; c++) {
      var g2k = isU6(recs[c - 3]) ? 'yes' : 'no';
      if (!gap2[g2k]) gap2[g2k] = { n: 0, u: 0 };
      gap2[g2k].n++;
      if (isU6(recs[c])) gap2[g2k].u++;
    }

    var candidates = [];
    if (n >= 2) {
      var ck = recs[n - 2].red + ',' + recs[n - 1].red;
      var cs = cons[ck];
      if (cs && cs.n >= 2) {
        candidates.push({ type: 'cons', code: ck.replace(',', '') + '6', label: '红号 ' + ck.replace(',', '') + '→6', n: cs.n, rate: cs.u / cs.n });
      }
      var gs = gap[isU6(recs[n - 2]) ? 'yes' : 'no'];
      if (gs && gs.n >= 2) {
        candidates.push({ type: 'gap', code: '隔期6?6', label: '隔期终极6', n: gs.n, rate: gs.u / gs.n });
      }
    }
    if (n >= 3) {
      var g2s = gap2[isU6(recs[n - 3]) ? 'yes' : 'no'];
      if (g2s && g2s.n >= 2) {
        candidates.push({ type: 'gap2', code: '隔两期6??6', label: '隔两期终极6', n: g2s.n, rate: g2s.u / g2s.n });
      }
    }
    candidates.sort(function (x, y) {
      var sx = x.n >= 3 ? x.rate * Math.log(1 + x.n) : 0;
      var sy = y.n >= 3 ? y.rate * Math.log(1 + y.n) : 0;
      return sy - sx;
    });
    var best = candidates[0] && candidates[0].n >= 3 && candidates[0].rate >= 0.5 ? candidates[0] : null;

    var patterns = Object.keys(cons).map(function (k) {
      var o = cons[k];
      return { code: k.replace(',', '') + '6', n: o.n, u: o.u, rate: o.n ? o.u / o.n : 0 };
    }).filter(function (p) { return p.u > 0; });
    patterns.sort(function (x, y) { return (y.u - x.u) || (y.rate - x.rate); });

    return {
      base: base, count: count, samples: n, best: best,
      patterns: patterns.slice(0, 3)
    };
  }

  // 4) 朴素贝叶斯：上期红/蓝数值 → 本期是否终极6
  function bayes(records) {
    var recs = validRecs(records);
    var n = recs.length;
    if (!n) return out(smooth(zero()), '贝叶斯', 0, '样本不足');
    var prior = zero(), likeR = { no: {}, yes: {} }, likeB = { no: {}, yes: {} };
    recs.forEach(function (r) {
      var y = isU6(r) ? 'yes' : 'no';
      prior[y]++;
      likeR[y][r.red] = (likeR[y][r.red] || 0) + 1;
      likeB[y][r.blue] = (likeB[y][r.blue] || 0) + 1;
    });
    var last = recs[n - 1], post = zero();
    CLS.forEach(function (c) {
      var pc = (prior[c] + EPS) / (n + 2 * EPS);
      var pr = ((likeR[c][last.red] || 0) + EPS) / (prior[c] + 10 * EPS);
      var pb = ((likeB[c][last.blue] || 0) + EPS) / (prior[c] + 10 * EPS);
      post[c] = pc * pr * pb;
    });
    return out(post, '贝叶斯', n, '上期红蓝数值→终极6');
  }

  // 5) 轻量 LSTM：输入 one-hot(2) → 隐层 4 → softmax(2)
  /* 缓存按序列尾部指纹：训练只吃最后 80 期，结论与历史总长无关；
   * 固定种子 → 确定性，可落 localStorage 复用。 */
  var LSTM_MAX = 8;
  var LSTM_KEY = 'datamonitor.lstm.ultimate.v1';
  var lstmMap = null;

  function lstmSeqKey(seq) {
    var n = seq.length, start = Math.max(0, n - 80), s = '';
    for (var i = start; i < n; i++) s += seq[i].charAt(0);
    return n + ':' + s;
  }

  function lstmCacheGet(ck) {
    if (!lstmMap) {
      try {
        var raw = global.localStorage && global.localStorage.getItem(LSTM_KEY);
        lstmMap = raw ? JSON.parse(raw) : {};
      } catch (e) { lstmMap = {}; }
      if (!lstmMap || typeof lstmMap !== 'object') lstmMap = {};
    }
    return lstmMap[ck] || null;
  }

  function lstmCachePut(ck, res) {
    if (!lstmMap) lstmMap = {};
    lstmMap[ck] = res;
    var ks = Object.keys(lstmMap);
    while (ks.length > LSTM_MAX) delete lstmMap[ks.shift()];
    try {
      if (global.localStorage) global.localStorage.setItem(LSTM_KEY, JSON.stringify(lstmMap));
    } catch (e) { /* 配额满就只在内存里缓存 */ }
  }

  function lstm(seq) {
    if (seq.length < 12) return out(smooth(zero()), 'LSTM', 0, '样本不足12期');
    var ck = lstmSeqKey(seq);
    var hit = lstmCacheGet(ck);
    if (hit) return hit;
    var res = lstmTrain(seq);
    lstmCachePut(ck, res);
    return res;
  }

  function lstmTrain(seq) {
    var H = 4, D = 2, G = 4, seed = 20261216;
    function rnd() { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff * 2 - 1; }
    function mat(r, c) { var a = new Float64Array(r * c); for (var i = 0; i < a.length; i++) a[i] = rnd() * 0.4; return a; }
    var Wx = mat(G * H, D), Wh = mat(G * H, H), b = new Float64Array(G * H);
    var Wy = mat(D, H), by = new Float64Array(D);
    var lr = 0.08, epochs = 16, start = Math.max(0, seq.length - 80), samples = [];
    for (var t = start + 3; t < seq.length; t++) samples.push([seq.slice(t - 3, t), seq[t]]);
    if (!samples.length) return out(smooth(zero()), 'LSTM', 0, '样本不足');
    function onehot(p) { var v = new Float64Array(D); v[CLS.indexOf(p)] = 1; return v; }
    function sig(x) { return 1 / (1 + Math.exp(-x)); }

    function forward(ctx) {
      var h = new Float64Array(H), c = new Float64Array(H), cache = [];
      for (var st = 0; st < ctx.length; st++) {
        var x = onehot(ctx[st]), gate = new Float64Array(G * H);
        for (var g = 0; g < G; g++) {
          for (var u = 0; u < H; u++) {
            var z = b[g * H + u];
            for (var di = 0; di < D; di++) z += Wx[(g * H + u) * D + di] * x[di];
            for (var hj = 0; hj < H; hj++) z += Wh[(g * H + u) * H + hj] * h[hj];
            gate[g * H + u] = z;
          }
        }
        var i = new Float64Array(H), f = new Float64Array(H), o = new Float64Array(H), gg = new Float64Array(H);
        for (var u2 = 0; u2 < H; u2++) {
          i[u2] = sig(gate[u2]); f[u2] = sig(gate[H + u2]);
          o[u2] = sig(gate[2 * H + u2]); gg[u2] = Math.tanh(gate[3 * H + u2]);
        }
        var nc = new Float64Array(H), nh = new Float64Array(H);
        for (var u3 = 0; u3 < H; u3++) {
          nc[u3] = f[u3] * c[u3] + i[u3] * gg[u3];
          nh[u3] = o[u3] * Math.tanh(nc[u3]);
        }
        cache.push({ i: i, o: o, g: gg, nc: nc, hPrev: h.slice(), cPrev: c.slice(), x: x });
        c = nc; h = nh;
      }
      var y = new Float64Array(D);
      for (var d = 0; d < D; d++) {
        var z2 = by[d];
        for (var u4 = 0; u4 < H; u4++) z2 += Wy[d * H + u4] * h[u4];
        y[d] = z2;
      }
      var mx = Math.max(y[0], y[1]), es = 0;
      for (var d2 = 0; d2 < D; d2++) { y[d2] = Math.exp(y[d2] - mx); es += y[d2]; }
      for (var d3 = 0; d3 < D; d3++) y[d3] /= es;
      return { y: y, cache: cache };
    }

    for (var ep = 0; ep < epochs; ep++) {
      for (var s = 0; s < samples.length; s++) {
        var fr = forward(samples[s][0]), y = fr.y, last = fr.cache[fr.cache.length - 1];
        var dy = new Float64Array(D);
        for (var d4 = 0; d4 < D; d4++) dy[d4] = y[d4] - (d4 === CLS.indexOf(samples[s][1]) ? 1 : 0);
        var dh = new Float64Array(H), dc = new Float64Array(H);
        for (var u5 = 0; u5 < H; u5++) {
          for (var d5 = 0; d5 < D; d5++) dh[u5] += Wy[d5 * H + u5] * dy[d5];
          var th = Math.tanh(last.nc[u5]);
          dc[u5] = dh[u5] * last.o[u5] * (1 - th * th);
          var dI = dc[u5] * last.g[u5], dF = dc[u5] * last.cPrev[u5];
          var dO = dh[u5] * th, dG = dc[u5] * last.i[u5];
          b[u5] -= lr * dI; b[H + u5] -= lr * dF; b[2 * H + u5] -= lr * dO; b[3 * H + u5] -= lr * dG;
          for (var di2 = 0; di2 < D; di2++) {
            Wx[u5 * D + di2] -= lr * dI * last.x[di2];
            Wx[(H + u5) * D + di2] -= lr * dF * last.x[di2];
            Wx[(2 * H + u5) * D + di2] -= lr * dO * last.x[di2];
            Wx[(3 * H + u5) * D + di2] -= lr * dG * last.x[di2];
          }
          for (var hj2 = 0; hj2 < H; hj2++) {
            Wh[u5 * H + hj2] -= lr * dI * last.hPrev[hj2];
            Wh[(H + u5) * H + hj2] -= lr * dF * last.hPrev[hj2];
            Wh[(2 * H + u5) * H + hj2] -= lr * dO * last.hPrev[hj2];
            Wh[(3 * H + u5) * H + hj2] -= lr * dG * last.hPrev[hj2];
          }
        }
        for (var d6 = 0; d6 < D; d6++) {
          by[d6] -= lr * dy[d6];
          for (var u6 = 0; u6 < H; u6++) Wy[d6 * H + u6] -= lr * dy[d6] * last.hPrev[u6];
        }
      }
    }
    var ctx2 = seq.slice(-3);
    while (ctx2.length < 3) ctx2.unshift('no');
    var pred = forward(ctx2).y;
    return out({ no: pred[0], yes: pred[1] }, 'LSTM', samples.length, '隐层4·16轮训练');
  }

  // 6) 滑动窗口：10/20/50 期指数加权
  function sliding(seq) {
    var mix = zero(), wsum = 0;
    WINDOWS.forEach(function (w) {
      var sub = seq.slice(-w);
      if (!sub.length) return;
      var c = zero();
      sub.forEach(function (x, i) { c[x] += Math.pow(1.06, i - sub.length + 1); });
      var d = smooth(c), weightW = 1 / w;
      CLS.forEach(function (p) { mix[p] += d[p] * weightW; });
      wsum += weightW;
    });
    if (wsum > 0) CLS.forEach(function (p) { mix[p] /= wsum; });
    return out(mix, '滑动窗口', Math.min(seq.length, WINDOWS[WINDOWS.length - 1]), '10/20/50期指数加权');
  }

  /**
   * 关注模式（规律页手动添加的模式码，如 996）对终极6 的加权。
   *
   * 口径与规律页一致：三位码，前两位是「倒数第二期 / 倒数第一期各自红蓝中至少出现的数字」，
   * 末位是这条规律押的数值。只有末位是 6 的模式才对终极6 生效（终极6 要求红号就是 6）。
   * 命中后连续加权 2 期：本期 + 下一期（left 记录还剩几期，交给 predict.js 存进 state）。
   */
  function hasDigit(r, d) { return !!r && (r.red === d || r.blue === d); }

  function customBoost(records, opts) {
    var rules = (opts && opts.customRules) || [];
    var left = (opts && opts.boostLeft) || 0;
    var recs = validRecs(records);
    if (recs.length >= 2) {
      var p2 = recs[recs.length - 2], p1 = recs[recs.length - 1];
      for (var k = 0; k < rules.length; k++) {
        var code = String(rules[k] || '');
        if (!/^\d{3}$/.test(code)) continue;
        var a = +code.charAt(0), b = +code.charAt(1), t = +code.charAt(2);
        if (t !== 6) continue;                    // 只服务终极6
        if (!hasDigit(p2, a) || !hasDigit(p1, b)) continue;
        // 这条模式在历史上的表现：同样两位条件之后，终极6 出现过几次
        var n = 0, u6 = 0;
        for (var i = 2; i < recs.length; i++) {
          if (!hasDigit(recs[i - 2], a) || !hasDigit(recs[i - 1], b)) continue;
          n++;
          if (isU6(recs[i])) u6++;
        }
        return { code: code, digit: t, left: 2, n: n, u6: u6, rate: n ? u6 / n : 0, fresh: true };
      }
    }
    if (left > 0) {
      // 延续上一期：把第一次命中时算出的历史样本一起带过来，第二期仍能显示「同形态历史 n 次」
      return {
        code: (opts && opts.boostCode) || '关注模式', digit: 6, left: left,
        n: (opts && opts.boostN) || 0, u6: (opts && opts.boostU6) || 0,
        rate: (opts && opts.boostRate) || 0, fresh: false
      };
    }
    return null;
  }

  /* 结果缓存：数据没变、关注模式状态没变时结论必然相同，直接复用。
   * 内部含 LSTM 训练与多次全量扫描，冷启动单次约 7ms，渲染流程会多次触发。 */
  var fcCache = { key: '', result: null };

  function fingerprint(records, opts) {
    var recs = records || [];
    var n = recs.length;
    var a = n ? recs[n - 1] : {}, b = n > 1 ? recs[n - 2] : {};
    var rules = ((opts && opts.customRules) || []).join(',');
    var boost = (opts && opts.boostLeft) || 0;
    // possibleDigits 是「可能出现的数字」影响 patternEvidence 之外的候选，不参与缓存键；
    // 关注模式码与剩余加权期数必须进键，否则命中后第二期会拿到旧的加权结果。
    return n + '|' + (a.time || 0) + '|' + a.red + '_' + a.blue + '|' +
      (b.time || 0) + '|' + rules + '|' + boost;
  }

  function forecast(records, opts) {
    var key = fingerprint(records, opts);
    if (fcCache.key === key && fcCache.result) return fcCache.result;
    var res = forecastInner(records, opts);
    fcCache.key = key;
    fcCache.result = res;
    return res;
  }

  function forecastInner(records, opts) {
    var seq = seqOf(records);
    var pe = patternEvidence(records);
    var list = [ngram(seq), markov(seq), bayes(records), lstm(seq), sliding(seq)];
    // 红号规律单独成路（第 6 路），样本不足时给基础频率
    list.push(out({ yes: pe.best ? pe.best.rate : pe.base, no: 1 - (pe.best ? pe.best.rate : pe.base) },
      '红号规律', pe.best ? pe.best.n : pe.samples, pe.best ? pe.best.label : '暂无匹配·基础频率'));

    var weights = list.map(function (m) {
      var sampleScore = Math.log(1 + m.samples) / Math.log(81);
      if (sampleScore > 1) sampleScore = 1;
      return Math.max(0.02, (0.30 + 0.70 * sampleScore) * (0.35 + 0.65 * m.strength));
    });
    var wsum = weights.reduce(function (a, b) { return a + b; }, 0);
    var comb = zero();
    list.forEach(function (m, i) { CLS.forEach(function (p) { comb[p] += m.dist[p] * weights[i]; }); });
    CLS.forEach(function (p) { comb[p] /= wsum; });
    comb = norm(comb);

    var pAlgo = comb.yes;
    var pPattern = pe.best ? pe.best.rate : pe.base;
    var custom = customBoost(records, opts);

    var prob, mode;
    if (custom) {
      // 关注模式命中：规律 50% + 其余六路算法 50%（规律侧按「断言会出终极6」计满）
      prob = 0.5 * pAlgo + 0.5;
      mode = 'custom';
    } else if (pe.best) {
      // 命中有样本支撑的强规律时，让规律占更大权重，才可能越过 50%
      prob = 0.45 * pAlgo + 0.55 * pPattern;
      mode = 'pattern';
    } else {
      prob = pAlgo;
      mode = 'algo';
    }
    prob = Math.max(0.001, Math.min(0.99, prob));

    return {
      prob: prob, hot: prob > 0.5, mode: mode,
      pAlgo: pAlgo, pPattern: pPattern,
      base: pe.base, count: pe.count, samples: pe.samples,
      patterns: pe.patterns, best: pe.best,
      custom: custom,
      boostNext: custom
        ? { left: custom.left - 1, code: custom.code, n: custom.n, u6: custom.u6, rate: custom.rate }
        : { left: 0, code: '' },
      methods: list.map(function (m, i) {
        return { name: m.name, note: m.note, samples: m.samples, prob: m.dist.yes, weight: weights[i] / wsum };
      })
    };
  }

  global.Ultimate = {
    forecast: forecast,
    isU6: isU6,
    patternEvidence: patternEvidence
  };
})(window);
