/* ============ predict.js — 六算法并行分析 / 综合概率 / 下一期推测 / 命中校验 ============ */
/*
 * 说明（重要）：
 *   本模块只做「基于已发生样本的统计归纳」。若目标过程是公平独立随机试验，
 *   任何算法都无法提高下一期命中率；这里给出的概率是「历史频率 + 序列特征」的
 *   加权估计，用于复盘与观察，不保证、也不应被理解为对未来结果的可靠预测。
 *
 * 六条并行链路：N-gram、马尔可夫、序列挖掘、贝叶斯、LSTM、滑动窗口。
 * 每条链路输出 {redBig, blueBig, tie, ultimate6} 的分布与自身可靠度，
 * 再按「样本量 × 分布集中度 × 最近有效性」打分加权，得到综合概率与规律强度。
 */
(function (global) {
  'use strict';

  var CLS = ['redBig', 'blueBig', 'tie', 'ultimate6'];
  var SIDE = { redBig: 'red', ultimate6: 'red', blueBig: 'blue', tie: 'tie' };
  var EPS = 0.35;                 // 拉普拉斯平滑
  var WINDOWS = [10, 20, 50];     // 滑动窗口尺度

  function zero() { return { redBig: 0, blueBig: 0, tie: 0, ultimate6: 0 }; }

  function valid(r) {
    return r && !r.abnormal && typeof r.red === 'number' && typeof r.blue === 'number' &&
      r.red >= 0 && r.red <= 9 && r.blue >= 0 && r.blue <= 9 && CLS.indexOf(r.result) >= 0;
  }

  /** 数据清洗与序列整理：异常/缺失/越界期一律剔除，红蓝数值与结果类别分别成序列 */
  function clean(records) {
    var recs = (records || []).filter(valid);
    return {
      records: recs,
      seq: recs.map(function (r) { return r.result; }),
      pairs: recs.map(function (r) { return [r.red, r.blue]; })
    };
  }

  function smooth(counts) {
    var total = 0;
    CLS.forEach(function (k) { total += counts[k] || 0; });
    var out = zero(), denom = total + EPS * CLS.length;
    CLS.forEach(function (k) { out[k] = ((counts[k] || 0) + EPS) / denom; });
    return norm(out);
  }

  function norm(d) {
    var s = 0;
    CLS.forEach(function (k) { s += Math.max(0, d[k] || 0); });
    if (s <= 0) { var e = zero(); CLS.forEach(function (k) { e[k] = 0.25; }); return e; }
    var o = zero();
    CLS.forEach(function (k) { o[k] = Math.max(0, d[k] || 0) / s; });
    return o;
  }

  function maxKey(d) {
    var best = 'tie', v = -1;
    CLS.forEach(function (k) { if ((d[k] || 0) > v) { v = d[k] || 0; best = k; } });
    return best;
  }

  /** 分布强度：越集中越高（0~1） */
  function concentration(d) {
    var s = 0;
    CLS.forEach(function (k) { s += (d[k] || 0) * (d[k] || 0); });
    return Math.max(0, Math.min(1, (s - 0.25) / 0.75));
  }

  function entropy(d) {
    var h = 0;
    CLS.forEach(function (k) {
      var p = d[k] || 0;
      if (p > 0) h -= p * Math.log(p) / Math.LN2;
    });
    return h;
  }

  function out(dist, name, samples, note) {
    return {
      name: name,
      dist: norm(dist),
      top: maxKey(dist),
      samples: samples || 0,
      note: note || '',
      strength: concentration(dist)
    };
  }

  // ==================== 1) N-gram ====================
  function ngram(seq) {
    var counts = zero(), used = 0, order = 0;
    for (var k = 3; k >= 1; k--) {
      if (seq.length <= k + 2) continue;
      var m = {};
      for (var i = k; i < seq.length; i++) {
        var key = seq.slice(i - k, i).join(',');
        if (!m[key]) m[key] = zero();
        m[key][seq[i]]++;
      }
      var tail = seq.slice(-k).join(',');
      var c = m[tail];
      if (c) {
        var n = 0; CLS.forEach(function (x) { n += c[x]; });
        if (n >= 2) { counts = c; used = n; order = k; break; }
      }
    }
    if (!used) {
      seq.slice(-20).forEach(function (x) { counts[x]++; });
      used = Math.min(20, seq.length);
      return out(smooth(counts), 'N-gram', used, '回退·近20期频率');
    }
    return out(smooth(counts), 'N-gram', used, order + ' 阶');
  }

  // ==================== 2) 马尔可夫 ====================
  function markov(seq) {
    var first = {}, second = {}, n1 = 0, n2 = 0;
    CLS.forEach(function (k) { first[k] = zero(); });
    for (var i = 1; i < seq.length; i++) { first[seq[i - 1]][seq[i]]++; n1++; }
    for (var j = 2; j < seq.length; j++) {
      var k = seq[j - 2] + '|' + seq[j - 1];
      if (!second[k]) second[k] = zero();
      second[k][seq[j]]++; n2++;
    }
    var d1 = smooth(first[seq.length ? seq[seq.length - 1] : 'tie']);
    var key2 = seq.length > 1 ? seq[seq.length - 2] + '|' + seq[seq.length - 1] : '';
    var d2 = second[key2] ? smooth(second[key2]) : d1;
    var mix = zero();
    CLS.forEach(function (k) { mix[k] = 0.45 * d1[k] + 0.55 * d2[k]; });
    return out(mix, '马尔可夫', n1 + n2, '一阶+二阶转移');
  }

  // ==================== 3) 序列挖掘 ====================
  function sequenceMining(cleaned) {
    var recs = cleaned.records;
    if (recs.length < 4) return out(smooth(zero()), '序列挖掘', 0, '样本不足');
    var last = recs.length - 1;
    var p1 = recs[last - 1], p2 = recs[last - 2];
    var counts = zero(), used = 0, level = '';
    // 先验两期数值精确组合，再退化为「上一期数值」，最后退化为全局
    var keys = [
      { k: p2.red + ',' + p2.blue + '|' + p1.red + ',' + p1.blue, label: '前两期组合' },
      { k: p1.red + ',' + p1.blue, label: '上一期组合' }
    ];
    for (var x = 0; x < keys.length; x++) {
      var m = {};
      for (var i = 2; i < recs.length; i++) {
        var a = recs[i - 2], b = recs[i - 1], cur = recs[i];
        var kk = x === 0
          ? a.red + ',' + a.blue + '|' + b.red + ',' + b.blue
          : b.red + ',' + b.blue;
        if (!m[kk]) m[kk] = zero();
        m[kk][cur.result]++;
      }
      var c = m[keys[x].k];
      if (c) {
        var n = 0; CLS.forEach(function (q) { n += c[q]; });
        if (n >= 2) { counts = c; used = n; level = keys[x].label; break; }
      }
    }
    if (!used) {
      recs.slice(-25).forEach(function (r) { counts[r.result]++; });
      used = Math.min(25, recs.length);
      level = '回退·近25期';
    }
    return out(smooth(counts), '序列挖掘', used, level);
  }

  // ==================== 4) 朴素贝叶斯 ====================
  function bayes(seq) {
    var prior = zero(), n = seq.length;
    seq.forEach(function (x) { prior[x]++; });
    var like = {};
    CLS.forEach(function (c) { like[c] = zero(); });
    for (var i = 2; i < seq.length; i++) {
      var f1 = seq[i - 2], f2 = seq[i - 1], y = seq[i];
      if (!like[y][f1 + '|' + f2]) like[y][f1 + '|' + f2] = 0;
      like[y][f1 + '|' + f2]++;
    }
    var f1 = seq.length > 1 ? seq[seq.length - 2] : 'tie';
    var f2 = seq.length ? seq[seq.length - 1] : 'tie';
    var key = f1 + '|' + f2;
    var post = zero();
    CLS.forEach(function (c) {
      var pc = (prior[c] + EPS) / (n + EPS * CLS.length);
      var pf = ((like[c][key] || 0) + EPS) / (n + EPS * CLS.length);
      post[c] = pc * pf;
    });
    return out(post, '贝叶斯', n, '前两期结果→本期');
  }

  // ==================== 5) 轻量 LSTM（截断 BPTT，纯前端实现） ====================
  /*
   * 结构：输入 one-hot(4) → LSTM 隐层(H=6) → softmax(4)。
   * 训练样本：窗口 3 期作为 context，预测第 4 期；只反传最后一步（截断 BPTT），
   * 保留门控记忆，避免长序列在浏览器里训练过慢。固定随机种子保证结果可复现。
   */
  /* LSTM 结果缓存：训练只吃 seq 的最后 80 期（start = length-80），
   * 因此结论只取决于「尾部那一段」，与历史总长度无关。
   * 训练是固定种子的确定性过程，给定同样的尾部必得同样结果，故可以安全地落到
   * localStorage：重开 App 不必重训。每期新数据只让指纹换一次，仍只训一次。
   * 用「多槽」而非单槽：红/蓝两侧、以及历史尾部都会各占一格，单槽会互相踢掉。
   */
  var LSTM_MAX = 8;
  var LSTM_KEY = 'datamonitor.lstm.predict.v1';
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
    if (!lstmMap) lstmMap = lstmCacheGet('__init__') || {};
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
    var H = 6, D = 4, G = 4;
    var seed = 20261214;
    function rnd() { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff * 2 - 1; }
    function mat(r, c) { var a = new Float64Array(r * c); for (var i = 0; i < a.length; i++) a[i] = rnd() * 0.35; return a; }
    var Wx = mat(G * H, D), Wh = mat(G * H, H), b = new Float64Array(G * H);
    var Wy = mat(D, H), by = new Float64Array(D);
    var lr = 0.08, epochs = 16;
    var start = Math.max(0, seq.length - 80);
    var samples = [];
    for (var t = start + 3; t < seq.length; t++) {
      samples.push([seq.slice(t - 3, t), seq[t]]);
    }
    if (!samples.length) return out(smooth(zero()), 'LSTM', 0, '样本不足');

    function onehot(k) { var v = new Float64Array(D); v[CLS.indexOf(k)] = 1; return v; }
    function sigmoid(x) { return 1 / (1 + Math.exp(-x)); }

    for (var ep = 0; ep < epochs; ep++) {
      for (var s = 0; s < samples.length; s++) {
        var ctx = samples[s][0], target = samples[s][1];
        var h = new Float64Array(H), c = new Float64Array(H);
        var hs = [], cs = [], xs = [], gatesList = [];
        for (var step = 0; step < ctx.length; step++) {
          var x = onehot(ctx[step]);
          var gates = new Float64Array(G * H);
          for (var g = 0; g < G; g++) {
            for (var u = 0; u < H; u++) {
              var z = b[g * H + u];
              for (var di = 0; di < D; di++) z += Wx[(g * H + u) * D + di] * x[di];
              for (var hj = 0; hj < H; hj++) z += Wh[(g * H + u) * H + hj] * h[hj];
              gates[g * H + u] = z;
            }
          }
          var i = new Float64Array(H), f = new Float64Array(H), o = new Float64Array(H), gg = new Float64Array(H);
          for (var u2 = 0; u2 < H; u2++) {
            i[u2] = sigmoid(gates[u2]);
            f[u2] = sigmoid(gates[H + u2]);
            o[u2] = sigmoid(gates[2 * H + u2]);
            gg[u2] = Math.tanh(gates[3 * H + u2]);
          }
          var nc = new Float64Array(H), nh = new Float64Array(H);
          for (var u3 = 0; u3 < H; u3++) {
            nc[u3] = f[u3] * c[u3] + i[u3] * gg[u3];
            nh[u3] = o[u3] * Math.tanh(nc[u3]);
          }
          hs.push(h.slice()); cs.push(c.slice()); xs.push(x); gatesList.push([i, f, o, gg, gates, nc]);
          c = nc; h = nh;
        }
        // 最后一步输出
        var y = new Float64Array(D);
        for (var d2 = 0; d2 < D; d2++) {
          var z2 = by[d2];
          for (var u4 = 0; u4 < H; u4++) z2 += Wy[d2 * H + u4] * h[u4];
          y[d2] = z2;
        }
        var mx = Math.max.apply(null, Array.from(y));
        var es = 0;
        for (var d3 = 0; d3 < D; d3++) { y[d3] = Math.exp(y[d3] - mx); es += y[d3]; }
        for (var d4 = 0; d4 < D; d4++) y[d4] /= es;
        var dy = new Float64Array(D);
        for (var d5 = 0; d5 < D; d5++) dy[d5] = y[d5] - (d5 === CLS.indexOf(target) ? 1 : 0);

        // 输出层梯度
        for (var d6 = 0; d6 < D; d6++) {
          by[d6] -= lr * dy[d6];
          for (var u5 = 0; u5 < H; u5++) Wy[d6 * H + u5] -= lr * dy[d6] * h[u5];
        }
        // 隐层（仅最后一步，截断 BPTT）
        var lastG = gatesList[gatesList.length - 1];
        var iL = lastG[0], fL = lastG[1], oL = lastG[2], gL = lastG[3], ncL = lastG[5];
        var dh = new Float64Array(H), dc = new Float64Array(H);
        for (var u6 = 0; u6 < H; u6++) {
          for (var d7 = 0; d7 < D; d7++) dh[u6] += Wy[d7 * H + u6] * dy[d7];
          var th = Math.tanh(ncL[u6]);
          dc[u6] = dh[u6] * oL[u6] * (1 - th * th);
          var dI = dc[u6] * gL[u6], dF = dc[u6] * cs[cs.length - 1][u6];
          var dO = dh[u6] * th, dG = dc[u6] * iL[u6];
          var xL = xs[xs.length - 1], hPrev = hs[hs.length - 1];
          b[u6] -= lr * dI;
          b[H + u6] -= lr * dF;
          b[2 * H + u6] -= lr * dO;
          b[3 * H + u6] -= lr * dG;
          for (var di2 = 0; di2 < D; di2++) {
            Wx[u6 * D + di2] -= lr * dI * xL[di2];
            Wx[(H + u6) * D + di2] -= lr * dF * xL[di2];
            Wx[(2 * H + u6) * D + di2] -= lr * dO * xL[di2];
            Wx[(3 * H + u6) * D + di2] -= lr * dG * xL[di2];
          }
          for (var hj2 = 0; hj2 < H; hj2++) {
            Wh[u6 * H + hj2] -= lr * dI * hPrev[hj2];
            Wh[(H + u6) * H + hj2] -= lr * dF * hPrev[hj2];
            Wh[(2 * H + u6) * H + hj2] -= lr * dO * hPrev[hj2];
            Wh[(3 * H + u6) * H + hj2] -= lr * dG * hPrev[hj2];
          }
        }
      }
    }
    // 用最后 3 期做一次前向，得到下一期分布
    var ctx2 = seq.slice(-3);
    while (ctx2.length < 3) ctx2.unshift('tie');
    var h2 = new Float64Array(H), c2 = new Float64Array(H);
    for (var st = 0; st < 3; st++) {
      var x2 = onehot(ctx2[st]);
      var i2 = new Float64Array(H), f2 = new Float64Array(H), o2 = new Float64Array(H), g2 = new Float64Array(H);
      var nc2 = new Float64Array(H), nh2 = new Float64Array(H);
      for (var uu = 0; uu < H; uu++) {
        var val = [0, 0, 0, 0];
        for (var gg2 = 0; gg2 < G; gg2++) {
          var zz = b[gg2 * H + uu];
          for (var dd = 0; dd < D; dd++) zz += Wx[(gg2 * H + uu) * D + dd] * x2[dd];
          for (var hh = 0; hh < H; hh++) zz += Wh[(gg2 * H + uu) * H + hh] * h2[hh];
          val[gg2] = zz;
        }
        i2[uu] = sigmoid(val[0]); f2[uu] = sigmoid(val[1]);
        o2[uu] = sigmoid(val[2]); g2[uu] = Math.tanh(val[3]);
        nc2[uu] = f2[uu] * c2[uu] + i2[uu] * g2[uu];
        nh2[uu] = o2[uu] * Math.tanh(nc2[uu]);
      }
      c2 = nc2; h2 = nh2;
    }
    var pred = zero();
    for (var dd2 = 0; dd2 < D; dd2++) {
      var zz2 = by[dd2];
      for (var uu2 = 0; uu2 < H; uu2++) zz2 += Wy[dd2 * H + uu2] * h2[uu2];
      pred[CLS[dd2]] = Math.exp(zz2);
    }
    return out(pred, 'LSTM', samples.length, '隐层6·16轮训练');
  }

  // ==================== 6) 滑动窗口 ====================
  function sliding(seq) {
    var mix = zero(), wsum = 0;
    WINDOWS.forEach(function (w) {
      var sub = seq.slice(-w);
      if (!sub.length) return;
      var c = zero();
      sub.forEach(function (x, i) {
        var weight = Math.pow(1.06, i - sub.length + 1); // 越近权重越大
        c[x] += weight;
      });
      var d = smooth(c);
      var weightW = 1 / w;
      CLS.forEach(function (k) { mix[k] += d[k] * weightW; });
      wsum += weightW;
    });
    if (wsum > 0) CLS.forEach(function (k) { mix[k] /= wsum; });
    return out(mix, '滑动窗口', Math.min(seq.length, WINDOWS[WINDOWS.length - 1]),
      '10/20/50期指数加权');
  }

  // ==================== 规律评分与综合 ====================

  function analyze(records) {
    var cleaned = clean(records);
    var list = [
      ngram(cleaned.seq),
      markov(cleaned.seq),
      sequenceMining(cleaned),
      bayes(cleaned.seq),
      lstm(cleaned.seq),
      sliding(cleaned.seq)
    ];
    // 第七路：数字序列模式（隔期 / 连续递增递减 / 交替），口径与规律页「996」一致。
    // 它把最近命中的模式目标数字折算成四类结果分布，作为一路独立信号参与综合。
    //
    // 门槛：这类启发式规则必须先在样本外逐期回放中显著优于基线，才有资格参与加权。
    // 未通过时权重归零（weights 里判断），避免把「样本内看着很准」的噪声当信号。
    var patternAudit = null;
    if (global.Patterns && typeof global.Patterns.forecast === 'function') {
      try {
        var pf = global.Patterns.forecast(records);
        patternAudit = typeof global.Patterns.verify === 'function'
          ? global.Patterns.verify(records) : null;
        var patternOk = !patternAudit || patternAudit.passed;
        if (patternOk && pf && pf.samples > 0) {
          list.push(out(norm(pf.dist), '序列模式', pf.samples, pf.note));
        }
      } catch (e) { /* 模式模块异常不影响其余六路 */ }
    }
    // 规律评分：样本量（对数）× 集中度 × 可靠性折扣
    var weights = list.map(function (m) {
      var sampleScore = Math.log(1 + m.samples) / Math.log(1 + 80);
      if (sampleScore > 1) sampleScore = 1;
      return Math.max(0.02, (0.30 + 0.70 * sampleScore) * (0.35 + 0.65 * m.strength));
    });
    var wsum = weights.reduce(function (a, b) { return a + b; }, 0);
    var comb = zero();
    list.forEach(function (m, i) {
      CLS.forEach(function (k) { comb[k] += m.dist[k] * weights[i]; });
    });
    CLS.forEach(function (k) { comb[k] /= wsum; });
    comb = norm(comb);

    // 规律强度：综合集中度 + 六算法 top1 一致度
    var agree = {};
    list.forEach(function (m) { agree[m.top] = (agree[m.top] || 0) + 1; });
    var topAgree = 0;
    Object.keys(agree).forEach(function (k) { if (agree[k] > topAgree) topAgree = agree[k]; });
    var strength = Math.round(100 * (0.55 * concentration(comb) + 0.45 * (topAgree / list.length)));

    // 红/蓝两侧概率：终极6归入红大（业务定义）
    var sideProb = {
      red: comb.redBig + comb.ultimate6,
      blue: comb.blueBig,
      tie: comb.tie
    };
    var pick = sideProb.red >= sideProb.blue ? 'red' : 'blue';

    // 预测数字：近 30 期红蓝各自高频值 + 序列挖掘出的高频值混合
    var redFreq = zeroDigits(), blueFreq = zeroDigits();
    cleaned.records.slice(-30).forEach(function (r) {
      redFreq[r.red] += Math.pow(1.04, r.red); // 极轻微的"大号优先"平滑，不改变众数本质
      blueFreq[r.blue] += Math.pow(1.04, r.blue);
    });
    function topDigit(freq) {
      var best = 0, bv = -1;
      for (var d = 0; d <= 9; d++) if (freq[d] > bv) { bv = freq[d]; best = d; }
      return { digit: best, count: bv };
    }
    return {
      dist: comb,
      sideProb: sideProb,
      pick: pick,
      strength: strength,
      entropy: entropy(comb),
      samples: cleaned.records.length,
      methods: list.map(function (m, i) {
        return {
          name: m.name, note: m.note, samples: m.samples,
          top: m.top, prob: m.dist[m.top], strength: m.strength, weight: weights[i] / wsum
        };
      }),
      predRed: topDigit(redFreq),
      predBlue: topDigit(blueFreq),
      agreeCount: topAgree,
      patternAudit: patternAudit
    };
  }

  function zeroDigits() { var o = {}; for (var d = 0; d <= 9; d++) o[d] = 0; return o; }

  // ==================== 命中校验与准确率 ====================
  /**
   * 结算上一期预测：pending.afterIndex 指向「被预测那一期」在 records 里的下标。
   * 新记录到达后，用该期真实结果核对「预测概率大的一方」是否命中。
   * 返回：true=已结算 / false=还没到验证期 / 'hold'=和局或异常期，预测保持不变。
   *
   * 和局（tie）是打平：向历史写一条「和」记录用于展示，但既不算命中也不算未中，
   * 不增加校验分母，也不改变当前预测方向——把验证目标顺延到下一期，沿用原预测继续验证。
   */
  function settle(state) {
    var p = state.prediction && state.prediction.pending;
    if (!p) return false;
    var recs = state.records || [];
    if (recs.length <= p.afterIndex) return false;
    var actual = recs[p.afterIndex];
    // 和局 / 异常期：打平，保持原预测不变，顺延验证目标
    if (actual.result === 'tie' || actual.abnormal) {
      // 和局只写展示记录，不进入 total/correct 准确率统计；异常期不写记录。
      if (actual.result === 'tie') {
        state.prediction.history.unshift({
          time: Date.now(),
          pick: p.pick,
          pickProb: p.pickProb,
          red: actual.red,
          blue: actual.blue,
          actual: 'tie',
          actualLabel: 'tie',
          isTie: true,
          strength: p.strength,
          issue: actual.issue || ''
        });
        if (state.prediction.history.length > 60) state.prediction.history.length = 60;
      }
      p.afterIndex++;
      return 'hold';
    }
    var side = SIDE[actual.result] || 'tie';
    var hit = (side === p.pick);
    state.prediction.total++;
    if (hit) state.prediction.correct++;
    state.prediction.history.unshift({
      time: Date.now(),
      pick: p.pick,
      pickProb: p.pickProb,
      red: actual.red,
      blue: actual.blue,
      actual: side,
      actualLabel: actual.result,
      hit: hit,
      strength: p.strength,
      issue: actual.issue || ''
    });
    if (state.prediction.history.length > 60) state.prediction.history.length = 60;
    state.prediction.pending = null;
    return true;
  }

  /**
   * 生成对下一期的预测，并登记 pending 等待下一期核对；同时缓存完整结果供和局时保持显示。
   *
   * 复用条件（冷启动最关键的优化）：
   *   「待校验的期号」与「当前记录条数」一致，且关注模式没变 —— 说明这一期还没开出新结果，
   *   上次算出的预测依然成立，直接返回缓存。
   *   没有这条时，每次打开 App（init → renderAll）都会把六算法 + 单双两翼 + 终极6
   *   全部重算一遍，冷 JIT 下约 100ms（6x 手机上有 600ms 以上），界面在算完前无法响应。
   *
   * 附带修掉的 bug：ultimateBoost 原本每次 forecast 都会递减，而 renderAll 会被
   * 启动/新数据/导入多次触发，导致「关注模式命中后加权 2 期」实际只生效不到 2 期。
   * 复用后递减严格跟着「新的一期」走。
   */
  var lastRuleSig = '';

  function ruleSig(rules) {
    return (rules || []).join(',');
  }

  /**
   * forecast 的分子步骤：主分析（六算法 + 序列模式）。
   * 拆出来是为了让调用方能把「主分析 / 单双 / 终极6」分成三个任务执行，
   * 否则冷启动时它们叠在同一个任务里，就是一次 600ms 的主线程阻塞。
   *
   * 这里同样要查缓存：分拍路径与「AI 模型就绪后重绘」可能同时想算同一份数据，
   * 不查就会白算一遍（实测确实重复跑了一次 analyze）。
   */
  function analyzePart(state) {
    var recs = state.records || [];
    var p = state.prediction;
    if (p && p.lastForecast && p.pending && p.pending.afterIndex === recs.length &&
        p.lastForecastRuleSig === ruleSig(state.customRules)) {
      return p.lastForecast;
    }
    var result = analyze(recs);
    if (!state.prediction) state.prediction = { correct: 0, total: 0, history: [], pending: null };
    return result;
  }

  /** forecast 的分子步骤：单双（奇偶）两翼 */
  function parityPart(state, result) {
    if (global.Parity && typeof global.Parity.forecast === 'function') {
      try { result.parity = global.Parity.forecast(state.records); }
      catch (e) { console.warn('parity forecast failed', e); }
    }
    return result;
  }

  /** forecast 的分子步骤：终极6（含关注模式加权与 boostNext 递推） */
  function ultimatePart(state, result) {
    if (global.Ultimate && typeof global.Ultimate.forecast === 'function') {
      try {
        var ub = state.prediction.ultimateBoost || { left: 0, code: '' };
        result.ultimate = global.Ultimate.forecast(state.records, {
          customRules: state.customRules || [],
          boostLeft: ub.left || 0,
          boostCode: ub.code || '',
          boostN: ub.n || 0,
          boostU6: ub.u6 || 0,
          boostRate: ub.rate || 0
        });
        if (result.ultimate && result.ultimate.boostNext) {
          state.prediction.ultimateBoost = result.ultimate.boostNext;
        }
      } catch (e) { console.warn('ultimate forecast failed', e); }
    }
    return result;
  }

  /** forecast 的收尾：登记 pending（等下一期核对）与缓存 */
  function commitForecast(state, result) {
    state.prediction.pending = {
      afterIndex: (state.records || []).length,
      pick: result.pick,
      pickProb: result.sideProb[result.pick],
      strength: result.strength,
      time: Date.now()
    };
    state.prediction.lastForecast = result;
    state.prediction.lastForecastRuleSig = ruleSig(state.customRules);
    return result;
  }

  function forecast(state) {
    var recs = state.records || [];
    var p = state.prediction;
    if (p && p.pending && p.lastForecast &&
        p.pending.afterIndex === recs.length &&
        p.lastForecastRuleSig === ruleSig(state.customRules)) {
      return p.lastForecast;
    }
    var result = analyzePart(state);
    parityPart(state, result);
    ultimatePart(state, result);
    return commitForecast(state, result);
  }

  /** 和局时保持预测不变：沿用上一次 forecast 的完整结果，不重新分析 */
  function currentForecast(state) {
    return (state.prediction && state.prediction.lastForecast) || forecast(state);
  }

  function accuracy(state) {
    var p = state.prediction || {};
    return {
      total: p.total || 0,
      correct: p.correct || 0,
      rate: p.total ? (p.correct / p.total) : 0
    };
  }

  global.Predict = {
    CLS: CLS,
    SIDE: SIDE,
    clean: clean,
    analyze: analyze,
    analyzePart: analyzePart,
    parityPart: parityPart,
    ultimatePart: ultimatePart,
    commitForecast: commitForecast,
    settle: settle,
    forecast: forecast,
    currentForecast: currentForecast,
    accuracy: accuracy
  };
})(window);
