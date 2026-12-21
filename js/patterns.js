/* ============ patterns.js — 数字序列模式挖掘（隔期 / 连续 / 交替） ============ */
/*
 * 在「每期红蓝数字的并集」序列上挖掘三类模式——和原「996」模式码口径一致：
 *   每期可能出现的数字集合 appear[i] = {red_i, blue_i}，模式码描述"某期出现过哪些数字"。
 *
 * 三类模式：
 *   1) 隔期 gap：AA 连续两期出现后，隔 1~2 期随机数字，再出现目标 T（如 9,9,0,6 => "99 隔1期 → 6"）。
 *   2) 连续 run：连续 3~4 期出现递增/递减数字串（如 4,5,6,7）或连续相同时，预测延续。
 *   3) 交替 alt：A,B,A,B 交替出现（如 4,5,4,5），预测继续交替。
 *
 * 所有规则都只是对已发生样本的回顾归纳；若目标过程为公平独立随机，不提高未来命中率。
 */
(function (global) {
  'use strict';

  var CLS = ['redBig', 'blueBig', 'tie', 'ultimate6'];
  var MAX_GAP = 2;

  function valid(r) {
    return r && !r.abnormal && typeof r.red === 'number' && typeof r.blue === 'number' &&
      r.red >= 0 && r.red <= 9 && r.blue >= 0 && r.blue <= 9 && CLS.indexOf(r.result) >= 0;
  }
  function has(set, d) { return set[0] === d || set[1] === d; }
  function zeroDist() { return { redBig: 0, blueBig: 0, tie: 0, ultimate6: 0 }; }
  function normDist(d) {
    var s = 0; CLS.forEach(function (k) { s += Math.max(0, d[k] || 0); });
    var o = zeroDist();
    if (s <= 0) { CLS.forEach(function (k) { o[k] = 0.25; }); return o; }
    CLS.forEach(function (k) { o[k] = Math.max(0, d[k] || 0) / s; });
    return o;
  }

  function items(records) {
    return (records || []).filter(valid).map(function (r) {
      return { set: [r.red, r.blue], result: r.result, time: r.time || 0 };
    });
  }

  /* ---------- 1) 隔期模式：AA 后隔 gap 期出现 T ---------- */
  function gapRules(list) {
    var map = {};
    for (var t = 0; t < list.length; t++) {
      for (var gap = 0; gap <= MAX_GAP; gap++) {
        var i1 = t - gap - 2, i2 = t - gap - 1;
        if (i1 < 0 || i2 < 0 || i2 >= t) continue;
        var p1 = list[i1].set, p2 = list[i2].set, tgt = list[t].set;
        for (var a = 0; a < 2; a++) {
          var A = p1[a];
          if (!has(p2, A)) continue;
          for (var b = 0; b < 2; b++) {
            var T = tgt[b];
            var key = A + '|' + gap + '|' + T;
            if (!map[key]) map[key] = { A: A, gap: gap, T: T, count: 0, lastTime: 0 };
            map[key].count++;
            if (list[t].time > map[key].lastTime) map[key].lastTime = list[t].time;
          }
        }
      }
    }
    var out = [];
    Object.keys(map).forEach(function (k) {
      var r = map[k];
      if (r.gap === 0) return; // gap=0 与原有「前两期组合」重复，这里只留隔期
      out.push({
        type: 'gap', A: r.A, gap: r.gap, T: r.T, count: r.count, lastTime: r.lastTime,
        desc: '' + r.A + r.A + ' 隔' + r.gap + '期 → ' + r.T,
        code: '' + r.A + r.A + '?' + r.T
      });
    });
    return out.sort(function (x, y) { return y.count - x.count || x.gap - y.gap; });
  }

  /* ---------- 2) 连续数字模式：递增/递减/连续相同 ---------- */
  function runRules(list) {
    var map = {};
    for (var t = 0; t < list.length; t++) {
      for (var len = 3; len <= 4; len++) {
        if (t - len + 1 < 0) continue;
        for (var step = -1; step <= 1; step++) {
          if (step === 0) continue; // 连续相同下面单独处理
          var s0 = null, ok = true;
          for (var j = 0; j < len; j++) {
            var want = s0 === null ? null : s0 + step * j;
            var set = list[t - len + 1 + j].set;
            if (want === null) {
              // 起点：取该期同时满足"能延续 len 步不越界"的数字
              var cand = -1;
              for (var q = 0; q < 2; q++) {
                var v = set[q];
                if (v + step * (len - 1) >= 0 && v + step * (len - 1) <= 9) { cand = v; break; }
              }
              if (cand < 0) { ok = false; break; }
              s0 = cand;
              if (!has(set, s0)) { ok = false; break; }
            } else {
              if (!has(set, want)) { ok = false; break; }
            }
          }
          if (!ok) continue;
          var next = s0 + step * len;
          if (next < 0 || next > 9) continue;
          var key = step + '|' + len + '|' + s0 + '|' + next;
          if (!map[key]) map[key] = { step: step, len: len, start: s0, next: next, count: 0, lastTime: 0 };
          map[key].count++;
          if (list[t].time > map[key].lastTime) map[key].lastTime = list[t].time;
        }
      }
    }
    var out = [];
    Object.keys(map).forEach(function (k) {
      var r = map[k];
      var seq = [];
      for (var j = 0; j < r.len; j++) seq.push(r.start + r.step * j);
      out.push({
        type: 'run', step: r.step, len: r.len, start: r.start, next: r.next,
        count: r.count, lastTime: r.lastTime,
        desc: seq.join('→') + ' 连续' + (r.step > 0 ? '递增' : '递减') + ' → ' + r.next,
        code: seq.join('')
      });
    });
    return out.sort(function (x, y) { return y.count - x.count || y.len - x.len; });
  }

  /* ---------- 3) 交替模式：A B A B ---------- */
  function altRules(list) {
    var map = {};
    for (var t = 3; t < list.length; t++) {
      var s3 = list[t - 3].set, s2 = list[t - 2].set, s1 = list[t - 1].set, s0 = list[t].set;
      for (var a = 0; a < 2; a++) {
        var A = s3[a];
        for (var b = 0; b < 2; b++) {
          var B = s2[b];
          if (A === B) continue;
          if (!has(s1, A) || !has(s0, B)) continue;
          // A B A B 成立，下一期倾向 A（继续交替）
          var key = A + '|' + B;
          if (!map[key]) map[key] = { A: A, B: B, count: 0, lastTime: 0 };
          map[key].count++;
          if (list[t].time > map[key].lastTime) map[key].lastTime = list[t].time;
        }
      }
    }
    var out = [];
    Object.keys(map).forEach(function (k) {
      var r = map[k];
      out.push({
        type: 'alt', A: r.A, B: r.B, count: r.count, lastTime: r.lastTime,
        desc: '' + r.A + r.B + r.A + r.B + ' 交替 → ' + r.A,
        code: '' + r.A + r.B + r.A + r.B
      });
    });
    return out.sort(function (x, y) { return y.count - x.count; });
  }

  /** 某数字出现时，历史上各结果类别的比例（把"数字倾向"翻译成"结果分布"的桥） */
  function digitToDist(list, d) {
    var c = zeroDist(), n = 0;
    list.forEach(function (it) {
      if (has(it.set, d)) { c[it.result]++; n++; }
    });
    if (!n) return null;
    var o = zeroDist();
    CLS.forEach(function (k) { o[k] = c[k] / n; });
    return o;
  }

  /**
   * 挖掘三类模式（供规律页展示）
   * 返回 { gap:[...], run:[...], alt:[...] }，各按历史次数降序，最多取 limit 条。
   */
  function mine(records, limit) {
    limit = limit || 8;
    var list = items(records);
    return {
      gap: gapRules(list).slice(0, limit),
      run: runRules(list).slice(0, limit),
      alt: altRules(list).slice(0, limit)
    };
  }

  /**
   * 基于三类模式给出下一期的数字倾向与四类结果分布（供预测模块作为一路算法）。
   * 只看"最近序列命中了哪些模式前缀"，再把它们的历史目标数字折算成结果分布。
   */
  function forecast(records) {
    return forecastItems(items(records));
  }

  /** forecast 的内部实现：直接吃已清洗好的序列，便于回测时复用，避免重复建表 */
  function forecastItems(list) {
    var bias = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0]; // 0..9 的目标数字倾向
    var hits = [];
    var n = list.length;
    if (n < 3) return emptyForecast('样本不足');

    // 隔期：最近序列里 AA 后隔 gap 期的模式前缀 → 目标 T
    for (var gap = 1; gap <= MAX_GAP; gap++) {
      var i1 = n - gap - 2, i2 = n - gap - 1;
      if (i1 < 0 || i2 < 0) continue;
      var p1 = list[i1].set, p2 = list[i2].set;
      for (var a = 0; a < 2; a++) {
        var A = p1[a];
        if (!has(p2, A)) continue;
        // 用全局规则统计：A 后隔 gap 期出现各 T 的次数
        var tally = [0,0,0,0,0,0,0,0,0,0];
        for (var t = gap + 2; t < n; t++) {
          var q1 = list[t - gap - 2].set, q2 = list[t - gap - 1].set;
          if (!has(q1, A) || !has(q2, A)) continue;
          for (var b = 0; b < 2; b++) tally[list[t].set[b]]++;
        }
        var sum = tally.reduce(function (x, y) { return x + y; }, 0);
        if (sum >= 2) {
          for (var d = 0; d <= 9; d++) bias[d] += tally[d] / sum;
          hits.push('' + A + A + '隔' + gap + '期(' + sum + '次)');
        }
      }
    }

    // 连续递增/递减：最近 3~4 期是否形成连续串 → 下一期延续
    for (var len = 3; len <= 4; len++) {
      if (n - len < 0) continue;
      for (var step = -1; step <= 1; step += 2) {
        var s0 = null, ok = true;
        for (var j = 0; j < len; j++) {
          var set = list[n - len + j].set;
          if (s0 === null) {
            var cand = -1;
            for (var q = 0; q < 2; q++) {
              var v = set[q];
              if (v + step * (len - 1) >= 0 && v + step * (len - 1) <= 9) { cand = v; break; }
            }
            if (cand < 0) { ok = false; break; }
            s0 = cand;
          } else if (!has(set, s0 + step * j)) { ok = false; break; }
        }
        if (!ok || s0 === null) continue;
        var next = s0 + step * len;
        if (next < 0 || next > 9) continue;
        bias[next] += 1.0;
        hits.push('连续' + (step > 0 ? '递增' : '递减') + len + '期→' + next);
      }
    }

    // 交替：最近 4 期 A B A B → 下一期 A
    if (n >= 4) {
      var s3 = list[n - 4].set, s2 = list[n - 3].set, s1 = list[n - 2].set, s0 = list[n - 1].set;
      for (var aa = 0; aa < 2; aa++) {
        var A2 = s3[aa];
        for (var bb = 0; bb < 2; bb++) {
          var B2 = s2[bb];
          if (A2 === B2 || !has(s1, A2) || !has(s0, B2)) continue;
          bias[A2] += 1.0;
          hits.push('交替' + A2 + B2 + A2 + B2 + '→' + A2);
        }
      }
    }

    var bsum = bias.reduce(function (x, y) { return x + y; }, 0);
    if (bsum <= 0) return emptyForecast('近期无匹配模式');

    // 数字倾向 → 结果分布
    var dist = zeroDist();
    for (var d2 = 0; d2 <= 9; d2++) {
      if (bias[d2] <= 0) continue;
      var dd = digitToDist(list, d2);
      if (!dd) continue;
      CLS.forEach(function (k) { dist[k] += (bias[d2] / bsum) * dd[k]; });
    }
    var samples = hits.length ? Math.round(bsum) : 0;
    return {
      dist: normDist(dist),
      bias: bias,
      hits: hits,
      samples: samples,
      note: hits.length ? hits.slice(0, 3).join(' / ') : '近期无匹配模式'
    };
  }

  function emptyForecast(note) {
    return { dist: normDist(zeroDist()), bias: [0,0,0,0,0,0,0,0,0,0], hits: [], samples: 0, note: note };
  }

  /* ==================== 样本外验证（决定这一路信号是否可信） ==================== */
  /*
   * 背景：上面的 forecast 是「先看最近命中哪些模式前缀，再把历史目标数字折算成分布」。
   * 这类启发式规则在有限样本里必然能找出看着很准的，但未经样本外检验就拿来加权，
   * 等于把噪声当信号送进综合概率。因此这里加一道门槛：
   *   逐期滚动回放——第 t 期只用 [0, t) 建规则并预测，再与该期真实结果核对；
   *   与零假设基线（恒猜同一侧的自然命中率）做单侧二项检验；
   *   只有样本外命中率显著高于基线，才判为可信，否则调用方把这一路权重归零。
   * 纯统计计算，无外部依赖。
   */

  var VERIFY_MIN_HISTORY = 80;   // 首折最少历史期数，太少时规则表本身不稳
  var VERIFY_MIN_SAMPLES = 40;   // 至少这么多期有模式信号，才谈得上检验
  var VERIFY_ALPHA = 0.05;       // 显著性水平（单侧，只关心「是否优于随机」）
  var VERIFY_MIN_EDGE = 0.01;    // 除显著外还要高出至少 1pp，避免大样本下微小差异被当增益

  /** 标准正态下侧尾概率（Abramowitz-Stegun 26.2.17，误差 < 1.5e-7） */
  function normSf(z) {
    var x = Math.abs(z), t = 1 / (1 + 0.2316419 * x);
    var poly = t * (0.319381530 + t * (-0.356563782 + t * (1.781477937 +
      t * (-1.821255978 + t * 1.330274429))));
    var cdf = 1 - 0.3989422804014327 * Math.exp(-x * x / 2) * poly;
    return z >= 0 ? 1 - cdf : cdf;
  }

  /**
   * 逐期滚动回放。判定口径与预测侧完全一致：红蓝二分类，ultimate6 计入红侧，
   * 和局期不参与判定（既不算命中也不算未中）。
   * 零假设基线：模型倾向哪一侧，就用历史该侧的实际占比作为无信息时的期望命中率 ——
   * 这才是「什么都没学到、只是跟着先验走」能达到的水平。
   */
  function verifyItems(list) {
    var hit = 0, total = 0, skipped = 0, baseSum = 0;
    var redSeen = 0, validSeen = 0;   // 历史里红侧出现次数 / 有效期数，用于滚动先验
    for (var t = 0; t < list.length; t++) {
      var cur = list[t];
      if (t >= VERIFY_MIN_HISTORY && cur.result !== 'tie') {
        var pf = forecastItems(list.slice(0, t));
        if (pf && pf.samples > 0) {
          var pick = (pf.dist.redBig + pf.dist.ultimate6) >= pf.dist.blueBig ? 'red' : 'blue';
          var actual = cur.result === 'blueBig' ? 'blue' : 'red';
          var redRate = validSeen > 0 ? redSeen / validSeen : 0.5;
          total++;
          if (pick === actual) hit++;
          // 倾向红侧时基线是 P(红)，倾向蓝侧时基线是 P(蓝)
          baseSum += pick === 'red' ? redRate : (1 - redRate);
        } else {
          skipped++;
        }
      }
      if (cur.result !== 'tie') {
        validSeen++;
        if (cur.result !== 'blueBig') redSeen++;
      }
    }
    if (!total) {
      return {
        samples: 0, hit: 0, rate: 0, baseRate: 0, edge: 0, p: 1, passed: false,
        verdict: '样本不足', note: '可验证期数不足', skipped: skipped
      };
    }
    var rate = hit / total;
    var baseRate = baseSum / total;
    var edge = rate - baseRate;
    var se = Math.sqrt(Math.max(baseRate * (1 - baseRate), 1e-6) / total);
    var p = se > 0 ? normSf((rate - baseRate) / se) : 1;
    var passed = total >= VERIFY_MIN_SAMPLES && p < VERIFY_ALPHA && edge >= VERIFY_MIN_EDGE;
    var verdict, note, hint;
    if (total < VERIFY_MIN_SAMPLES) {
      verdict = '样本不足';
      note = '样本外仅 ' + total + ' 期可验证，需 ' + VERIFY_MIN_SAMPLES + ' 期以上';
      hint = '暂不参与综合概率';
    } else if (passed) {
      verdict = '已通过验证';
      note = '样本外命中 ' + (rate * 100).toFixed(1) + '%，高于基线 ' +
        (edge * 100).toFixed(1) + 'pp（p=' + p.toFixed(4) + '）';
      hint = '已参与综合加权';
    } else {
      verdict = '未通过验证';
      note = '样本外命中 ' + (rate * 100).toFixed(1) + '%，基线 ' +
        (baseRate * 100).toFixed(1) + '%，差 ' + (edge >= 0 ? '+' : '') +
        (edge * 100).toFixed(1) + 'pp（p=' + p.toFixed(3) + '）';
      hint = '权重已归零，不参与综合概率';
    }
    return {
      samples: total, hit: hit, rate: rate, baseRate: baseRate, edge: edge, p: p,
      passed: passed, verdict: verdict, note: note, hint: hint, skipped: skipped
    };
  }

  /**
   * 带缓存的验证入口：序列长度或末尾两期时间变化时才重算。
   * 一次完整回放是 O(n²) 级（1200 期约百万次比较），手机上不宜每帧跑，
   * 故按「数据指纹」缓存，同一天的数据只算一次。
   */
  var cache = { key: '', result: null };
  function verify(records) {
    var list = items(records);
    var n = list.length;
    var key = n + '|' + (n ? list[n - 1].time : 0) + '|' + (n > 1 ? list[n - 2].time : 0);
    if (cache.key === key && cache.result) return cache.result;
    var res = verifyItems(list);
    cache.key = key;
    cache.result = res;
    return res;
  }

  global.Patterns = {
    CLS: CLS,
    mine: mine,
    forecast: forecast,
    /** 样本外验证结果；passed=false 时调用方必须把这一路权重归零 */
    verify: verify
  };
})(window);
