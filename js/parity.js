/* ============ parity.js — 蓝/红单双（奇偶）六算法并行推测 ============ */
/*
 * 只做已发生样本的统计归纳。若目标过程为公平独立随机，任何算法都不能提高命中率。
 * 六条链路与 predict.js 一致：N-gram、马尔可夫、序列挖掘、贝叶斯、轻量LSTM、滑动窗口。
 * 序列挖掘一路专门覆盖「长期连双 / 隔期出双 / 隔两期出双 / 交替」等形态。
 * 业务约定：0/2/4/6/8 = 双(even)，1/3/5/7/9 = 单(odd)。
 */
(function (global) {
  'use strict';

  var PAR = ['odd', 'even'];
  var EPS = 0.35;
  var WINDOWS = [10, 20, 50];

  function parityOf(d) { return (d % 2 === 0) ? 'even' : 'odd'; }
  function label(p) { return p === 'even' ? '双' : '单'; }
  function zero() { return { odd: 0, even: 0 }; }

  function norm(d) {
    var s = (d.odd || 0) + (d.even || 0);
    if (s <= 0) return { odd: 0.5, even: 0.5 };
    return { odd: Math.max(0, d.odd || 0) / s, even: Math.max(0, d.even || 0) / s };
  }
  function smooth(c) {
    var t = (c.odd || 0) + (c.even || 0);
    return norm({ odd: ((c.odd || 0) + EPS) / (t + 2 * EPS), even: ((c.even || 0) + EPS) / (t + 2 * EPS) });
  }
  function concentration(d) {
    var s = d.odd * d.odd + d.even * d.even;
    return Math.max(0, Math.min(1, (s - 0.5) / 0.5));
  }
  function out(dist, name, samples, note) {
    var d = norm(dist);
    return {
      name: name, dist: d, top: d.even >= d.odd ? 'even' : 'odd',
      samples: samples || 0, note: note || '', strength: concentration(d)
    };
  }
  function seqOf(records, side) {
    var seq = [];
    (records || []).forEach(function (r) {
      if (!r || r.abnormal || typeof r[side] !== 'number' || r[side] < 0 || r[side] > 9) return;
      seq.push(parityOf(r[side]));
    });
    return seq;
  }

  // 1) N-gram：3/2/1 阶后缀匹配，样本不足回退近 20 期频率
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
        var n = c.odd + c.even;
        if (n >= 2) { counts = c; used = n; order = k; break; }
      }
    }
    if (!used) {
      seq.slice(-20).forEach(function (x) { counts[x]++; });
      return out(smooth(counts), 'N-gram', Math.min(20, seq.length), '回退·近20期');
    }
    return out(smooth(counts), 'N-gram', used, order + ' 阶');
  }

  // 2) 马尔可夫：一阶 + 二阶转移混合
  function markov(seq) {
    var first = { odd: zero(), even: zero() }, second = {}, n1 = 0, n2 = 0;
    for (var i = 1; i < seq.length; i++) { first[seq[i - 1]][seq[i]]++; n1++; }
    for (var j = 2; j < seq.length; j++) {
      var k = seq[j - 2] + seq[j - 1];
      if (!second[k]) second[k] = zero();
      second[k][seq[j]]++; n2++;
    }
    var last = seq.length ? seq[seq.length - 1] : 'odd';
    var d1 = smooth(first[last]);
    var key2 = seq.length > 1 ? seq[seq.length - 2] + seq[seq.length - 1] : '';
    var d2 = second[key2] ? smooth(second[key2]) : d1;
    var mix = zero();
    PAR.forEach(function (p) { mix[p] = 0.45 * d1[p] + 0.55 * d2[p]; });
    return out(mix, '马尔可夫', n1 + n2, '一阶+二阶转移');
  }

  // 3) 序列挖掘：连出 / 隔期 / 隔两期 / 交替形态
  function describePattern(tail, k) {
    if (k >= 3 && tail[0] === tail[1] && tail[1] === tail[2]) return '连出' + k + '期';
    if (k >= 2 && tail[k - 2] === tail[k - 1]) return '连出2期';
    if (k >= 3 && tail[0] === tail[2] && tail[0] !== tail[1]) return '交替形态';
    if (k >= 3) return '隔' + (k - 2) + '期形态';
    return '近期形态';
  }
  function intervalMining(seq) {
    if (seq.length < 4) return out(smooth(zero()), '序列挖掘', 0, '样本不足');
    var counts = zero(), used = 0, kind = '';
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
        var n = c.odd + c.even;
        if (n >= 2) { counts = c; used = n; kind = describePattern(seq.slice(-k).join(''), k); break; }
      }
    }
    if (!used) {
      seq.slice(-25).forEach(function (x) { counts[x]++; });
      used = Math.min(25, seq.length);
      kind = '回退·近25期';
    }
    return out(smooth(counts), '序列挖掘', used, kind);
  }

  // 4) 朴素贝叶斯：前两期单双 → 本期单双
  function bayes(seq) {
    var n = seq.length, prior = zero(), like = { odd: {}, even: {} };
    seq.forEach(function (x) { prior[x]++; });
    for (var i = 2; i < seq.length; i++) {
      var y = seq[i], key = seq[i - 2] + seq[i - 1];
      if (!like[y][key]) like[y][key] = 0;
      like[y][key]++;
    }
    var f1 = seq.length > 1 ? seq[seq.length - 2] : 'odd';
    var f2 = seq.length ? seq[seq.length - 1] : 'odd';
    var key = f1 + f2;
    var post = zero();
    PAR.forEach(function (c) {
      var pc = (prior[c] + EPS) / (n + 2 * EPS);
      var pf = ((like[c][key] || 0) + EPS) / (n + 2 * EPS);
      post[c] = pc * pf;
    });
    return out(post, '贝叶斯', n, '前两期单双→本期');
  }

  // 5) 轻量 LSTM：输入 one-hot(2) → 隐层 4 → softmax(2)，截断 BPTT，16 轮，固定种子
  /* 缓存按序列尾部指纹：训练只吃最后 80 期，结论与历史总长无关；
   * 固定种子 → 确定性，可落 localStorage 复用（红/蓝两侧各占一格，故用多槽）。 */
  var LSTM_MAX = 8;
  var LSTM_KEY = 'datamonitor.lstm.parity.v1';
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
    var H = 4, D = 2, G = 4, seed = 20261215;
    function rnd() { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff * 2 - 1; }
    function mat(r, c) { var a = new Float64Array(r * c); for (var i = 0; i < a.length; i++) a[i] = rnd() * 0.4; return a; }
    var Wx = mat(G * H, D), Wh = mat(G * H, H), b = new Float64Array(G * H);
    var Wy = mat(D, H), by = new Float64Array(D);
    var lr = 0.08, epochs = 16, start = Math.max(0, seq.length - 80), samples = [];
    for (var t = start + 3; t < seq.length; t++) samples.push([seq.slice(t - 3, t), seq[t]]);
    if (!samples.length) return out(smooth(zero()), 'LSTM', 0, '样本不足');
    function onehot(p) { var v = new Float64Array(D); v[PAR.indexOf(p)] = 1; return v; }
    function sig(x) { return 1 / (1 + Math.exp(-x)); }

    function forward(ctx) {
      var h = new Float64Array(H), c = new Float64Array(H);
      var cache = [];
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
        cache.push({ i: i, f: f, o: o, g: gg, nc: nc, hPrev: h.slice(), cPrev: c.slice(), x: x });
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
        for (var d4 = 0; d4 < D; d4++) dy[d4] = y[d4] - (d4 === PAR.indexOf(samples[s][1]) ? 1 : 0);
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
    while (ctx2.length < 3) ctx2.unshift('odd');
    var pred = forward(ctx2).y;
    return out({ odd: pred[0], even: pred[1] }, 'LSTM', samples.length, '隐层4·16轮训练');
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
      PAR.forEach(function (p) { mix[p] += d[p] * weightW; });
      wsum += weightW;
    });
    if (wsum > 0) PAR.forEach(function (p) { mix[p] /= wsum; });
    return out(mix, '滑动窗口', Math.min(seq.length, WINDOWS[WINDOWS.length - 1]), '10/20/50期指数加权');
  }

  /** 连双 / 隔期双 / 隔两期双 / 隔三期双 的历史条件比例 */
  function intervalStats(seq) {
    function rate(gap) {
      var n = 0, hit = 0;
      for (var i = gap; i < seq.length; i++) {
        if (seq[i - gap] === 'even') { n++; if (seq[i] === 'even') hit++; }
      }
      return n ? hit / n : 0;
    }
    var tailRun = 0, maxRun = 0, cur = 0;
    for (var i = 0; i < seq.length; i++) {
      if (seq[i] === 'even') { cur++; if (cur > maxRun) maxRun = cur; } else cur = 0;
    }
    for (var j = seq.length - 1; j >= 0 && seq[j] === 'even'; j--) tailRun++;
    return {
      tailRun: tailRun, maxRun: maxRun,
      gap1: rate(1), gap2: rate(2), gap3: rate(3),
      summary: '连双' + tailRun + '期 · 隔期双' + (rate(1) * 100).toFixed(0) + '% · 隔两期双' + (rate(2) * 100).toFixed(0) + '%'
    };
  }

  function analyzeSide(records, side) {
    var seq = seqOf(records, side);
    var list = [ngram(seq), markov(seq), intervalMining(seq), bayes(seq), lstm(seq), sliding(seq)];
    var weights = list.map(function (m) {
      var sampleScore = Math.log(1 + m.samples) / Math.log(81);
      if (sampleScore > 1) sampleScore = 1;
      return Math.max(0.02, (0.30 + 0.70 * sampleScore) * (0.35 + 0.65 * m.strength));
    });
    var wsum = weights.reduce(function (a, b) { return a + b; }, 0);
    var comb = zero();
    list.forEach(function (m, i) {
      PAR.forEach(function (p) { comb[p] += m.dist[p] * weights[i]; });
    });
    PAR.forEach(function (p) { comb[p] /= wsum; });
    comb = norm(comb);
    var agree = { odd: 0, even: 0 };
    list.forEach(function (m) { agree[m.top]++; });
    var topAgree = Math.max(agree.odd, agree.even);
    var strength = Math.round(100 * (0.55 * concentration(comb) + 0.45 * (topAgree / list.length)));
    var pick = comb.even >= comb.odd ? 'even' : 'odd';
    return {
      side: side, pick: pick, prob: comb[pick], even: comb.even, odd: comb.odd,
      strength: strength, samples: seq.length,
      stats: intervalStats(seq),
      methods: list.map(function (m, i) {
        return { name: m.name, note: m.note, samples: m.samples, top: m.top, prob: m.dist[m.top], weight: weights[i] / wsum };
      })
    };
  }

  /* 结果缓存：单双预测内部要跑两遍六算法（蓝侧 + 红侧），每遍还带 LSTM 训练，
   * 冷启动单次约 13ms。渲染流程会在启动、新数据、切页时多次触发，数据没变时
   * 结论必然相同，按数据指纹缓存即可省掉全部重复计算。 */
  var fcCache = { key: '', result: null };

  function fingerprint(records) {
    var recs = records || [];
    var n = recs.length;
    if (!n) return '0';
    var a = recs[n - 1] || {}, b = recs[n - 2] || {};
    return n + '|' + (a.time || 0) + '|' + a.red + '_' + a.blue + '|' + (b.time || 0);
  }

  function forecast(records) {
    var key = fingerprint(records);
    if (fcCache.key === key && fcCache.result) return fcCache.result;
    var res = { blue: analyzeSide(records, 'blue'), red: analyzeSide(records, 'red') };
    fcCache.key = key;
    fcCache.result = res;
    return res;
  }

  global.Parity = {
    PAR: PAR, parityOf: parityOf, label: label,
    forecast: forecast, analyzeSide: analyzeSide
  };
})(window);
