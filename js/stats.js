/* ============ stats.js — 判定 / 统计 / 概率 / 历史模式挖掘 ============ */
(function (global) {
  'use strict';

  var RESULT = {
    redBig:    { label: '红大', cls: 'redBig' },
    blueBig:   { label: '蓝大', cls: 'blueBig' },
    tie:       { label: '和局', cls: 'tie' },
    ultimate6: { label: '终极6', cls: 'ultimate6' }
  };

  /** 结果判定：终极6为红大的特殊标记，优先判定 */
  function judge(red, blue) {
    if (red === blue) return 'tie';
    if (blue < red && red === 6) return 'ultimate6';
    if (red > blue) return 'redBig';
    return 'blueBig';
  }

  /** 取某个区间内的样本 */
  function sliceRange(records, range) {
    if (!records.length) return [];
    if (range === 'today') {
      var today = new Date(); today.setHours(0, 0, 0, 0);
      var t = today.getTime();
      return records.filter(function (r) { return r.time >= t; });
    }
    var n = parseInt(range, 10);
    if (isNaN(n) || n <= 0) return records.slice();
    return records.slice(-n);
  }

  /**
   * 统计四项概率与高频数值。
   * 口径统一：异常期（识别失败 / 画面模糊）不计入任何统计 —— 既不算命中也不算和局，
   * 不进入概率分母，也不进入高频数值。与预测结算 settle() 的排除规则保持一致。
   * rawTotal 保留原始记录数，供历史汇总展示"共 N 期 · 异常 M 期"。
   */
  function computeStats(records) {
    var counts = { redBig: 0, blueBig: 0, tie: 0, ultimate6: 0 };
    var redFreq = {}, blueFreq = {};
    var skipped = 0;
    (records || []).forEach(function (r) {
      if (!r || r.abnormal) { skipped++; return; }
      if (counts[r.result] !== undefined) counts[r.result]++;
      if (typeof r.red === 'number') redFreq[r.red] = (redFreq[r.red] || 0) + 1;
      if (typeof r.blue === 'number') blueFreq[r.blue] = (blueFreq[r.blue] || 0) + 1;
    });
    var total = counts.redBig + counts.blueBig + counts.tie + counts.ultimate6;
    var prob = {};
    Object.keys(counts).forEach(function (k) {
      prob[k] = total ? counts[k] / total : 0;
    });
    return {
      total: total,
      rawTotal: (records || []).length,
      skipped: skipped,
      counts: counts,
      prob: prob,
      topRed: topN(redFreq, 1),
      topBlue: topN(blueFreq, 1)
    };
  }

  function topN(freq, n) {
    var arr = Object.keys(freq).map(function (k) {
      return { value: parseInt(k, 10), count: freq[k] };
    });
    arr.sort(function (a, b) { return b.count - a.count || a.value - b.value; });
    return arr.slice(0, n);
  }

  /**
   * 历史高频模式挖掘：遍历已发生的序列，统计"前两期特征组合 → 随后一期实际数值"的共现频次。
   * 模式码 = d2 d1 value。仅当同一 (d2,d1,value) 在历史中出现次数 >= minCount 才收录。
   * 这是对已采集数据的回顾归纳，不预测未来。
   */
  function mineRules(records, minCount) {
    minCount = minCount || 3;
    var combos = {}; // key: d2_d1_target -> {count, lastTime}
    var seqs = {};
    for (var i = 2; i < records.length; i++) {
      var r2 = records[i - 2], r1 = records[i - 1], cur = records[i];
      if ([r2, r1, cur].some(function (r) { return r.abnormal || typeof r.red !== 'number' || typeof r.blue !== 'number'; })) continue;
      var set2 = [r2.red, r2.blue];
      var set1 = [r1.red, r1.blue];
      var targets = [cur.red, cur.blue];
      for (var a = 0; a < set2.length; a++) {
        for (var b = 0; b < set1.length; b++) {
          for (var t = 0; t < targets.length; t++) {
            var d2 = set2[a], d1 = set1[b], tg = targets[t];
            if (![d2, d1, tg].every(function (v) { return v >= 0 && v <= 9; })) continue;
            var code = '' + d2 + d1 + tg;
            if (!combos[code]) combos[code] = { count: 0, lastTime: 0 };
            combos[code].count++;
            if (cur.time > combos[code].lastTime) combos[code].lastTime = cur.time;
          }
        }
      }
    }

    // 频次门槛，按 code 归并（同一前两期组合可能对应多个 target，选最高频）
    var byPrefix = {};
    Object.keys(combos).forEach(function (code) {
      var prefix = code.slice(0, 2);
      if (!byPrefix[prefix]) byPrefix[prefix] = [];
      byPrefix[prefix].push({ code: code, count: combos[code].count, lastTime: combos[code].lastTime });
    });

    var mined = [];
    Object.keys(byPrefix).forEach(function (prefix) {
      var list = byPrefix[prefix].sort(function (x, y) { return y.count - x.count; });
      // 该组合总样本数 = 所有 target 计数之和
      var sum = list.reduce(function (s, x) { return s + x.count; }, 0);
      list.slice(0, 1).forEach(function (x) {
        if (x.count >= minCount) {
          mined.push({
            code: x.code,
            count: x.count,
            ratio: sum ? x.count / sum : 0,
            lastTime: x.lastTime
          });
        }
      });
    });

    mined.sort(function (a, b) { return b.count - a.count; });
    return mined.slice(0, 30);
  }

  /** 对比新旧规律，得出新增/移除/频次变化 */
  function diffMined(oldList, newList) {
    var oldMap = {}, newMap = {};
    (oldList || []).forEach(function (r) { oldMap[r.code] = r; });
    (newList || []).forEach(function (r) { newMap[r.code] = r; });
    var added = [], removed = [], changed = 0;
    newList.forEach(function (r) {
      if (!oldMap[r.code]) added.push(r.code);
      else if (oldMap[r.code].count !== r.count) changed++;
    });
    oldList.forEach(function (r) {
      if (!newMap[r.code]) removed.push(r.code);
    });
    return { added: added, removed: removed, changed: changed };
  }

  global.Stats = {
    RESULT: RESULT,
    judge: judge,
    sliceRange: sliceRange,
    computeStats: computeStats,
    mineRules: mineRules,
    diffMined: diffMined
  };
})(window);
