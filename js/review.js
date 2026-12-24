/* 复盘统计（v1.12.12）：自选股每日预测快照 → 对照 T+1 实际涨跌 → 命中统计
   口径（与用户确认）：
   - 只复盘收盘后保存的预测；只做自选股；选股结果不纳入。
   - 大模型（AI 综合预测）：涨 = 次日涨幅 > 1.5%；跌 = 次日下跌即命中；震荡不参与涨跌命中统计。
   - 端侧模型：只输出「涨超 1.5% 的概率」，方向显示为 偏涨 / 中性 / 偏跌，
     偏涨与偏跌分开统计，不合并为一个命中率。
   - 融合预测（v1.12.15）：与首页同一口径 —— 综合加权评分为主、AI 双模型为辅；
     看涨 = 次日涨幅 > 1.5%；看跌 = 次日下跌即命中；观望不参与统计。
   - 参照线：二分类 h1 样本外基准命中率（次日涨超 1.5% 的自然概率）。 */
window.Review = (function () {
  'use strict';

  var UP_THR = 0.015;          /* 与模型 upThreshold 一致 */
  var DEFAULT_BASE = 0.2372;   /* manifest.binary.oos['1'].baseHit = 0.23722 */

  function num(v) { var n = Number(v); return isFinite(n) ? n : null; }

  /* 按日K推算涨跌幅时，浮点误差会让「恰好 1.5%」在边界上不稳定（如 10.15/10 得 0.0149999…），
     这里统一四舍五入到 6 位小数后再比较，保证边界判断可复现 */
  function round6(v) { return Math.round(v * 1e6) / 1e6; }

  /* T+1 实际涨跌幅（小数）。优先用行情的 pct 字段（百分比）；缺失时用收盘/昨收推算 */
  function pctOf(day) {
    if (!day) return null;
    var p = num(day.pct);
    if (p != null) return round6(p / 100);
    var c = num(day.close), pc = num(day.prevClose);
    if (c != null && pc > 0) return round6((c - pc) / pc);
    return null;
  }

  /* 大模型方向判定：'hit' | 'miss' | 'na'（震荡、或 T+1 无数据） */
  function judgeLlm(direction, pct) {
    if (pct == null) return 'na';
    if (direction === '涨') return pct > UP_THR ? 'hit' : 'miss';
    if (direction === '跌') return pct < 0 ? 'hit' : 'miss';
    return 'na';
  }

  /* 端侧方向判定：偏涨、偏跌分别与同一标准比较，分开统计 */
  function judgeLocal(dir, pct) {
    if (pct == null) return 'na';
    if (dir === '偏涨') return pct > UP_THR ? 'hit' : 'miss';
    if (dir === '偏跌') return pct < 0 ? 'hit' : 'miss';
    return 'na';
  }

  /* 融合预测判定：看涨 / 看跌分别统计，观望不参与 */
  function judgeFuse(state, pct) {
    if (pct == null) return 'na';
    if (state === '看涨') return pct > UP_THR ? 'hit' : 'miss';
    if (state === '看跌') return pct < 0 ? 'hit' : 'miss';
    return 'na';
  }

  function emptyBucket() { return { n: 0, hit: 0 }; }
  function rate(b) { return b.n ? b.hit / b.n : null; }

  /* 汇总一天（或多天合并）的预测。
     items: { secid: { name, code, local:{dir,pUp}, llm:{direction,confidence}, fuse:{state,src} } }
     pctMap: { secid: T+1 涨跌幅(小数) } */
  function summarize(items, pctMap) {
    var r = {
      stocks: 0, judged: 0,
      llm: { up: emptyBucket(), down: emptyBucket(), flat: 0, na: 0 },
      local: { up: emptyBucket(), down: emptyBucket(), flat: 0, na: 0 },
      fuse: { up: emptyBucket(), down: emptyBucket(), flat: 0, na: 0 }
    };
    Object.keys(items || {}).forEach(function (sid) {
      var it = items[sid] || {};
      /* v1.12.22：盘中暂定条目（provisional:true）是未收盘数据，不计入任何统计口径 */
      if (it.provisional) return;
      var pct = pctMap ? num(pctMap[sid]) : null;
      var has = false;
      var l = it.llm;
      if (l && l.direction) {
        has = true;
        if (l.direction === '涨' || l.direction === '跌') {
          var b = l.direction === '涨' ? r.llm.up : r.llm.down;
          var j = judgeLlm(l.direction, pct);
          if (j === 'na') r.llm.na++;
          else { b.n++; if (j === 'hit') b.hit++; }
        } else {
          r.llm.flat++;
        }
      }
      var lo = it.local;
      if (lo && lo.dir) {
        has = true;
        if (lo.dir === '偏涨' || lo.dir === '偏跌') {
          var lb = lo.dir === '偏涨' ? r.local.up : r.local.down;
          var lj = judgeLocal(lo.dir, pct);
          if (lj === 'na') r.local.na++;
          else { lb.n++; if (lj === 'hit') lb.hit++; }
        } else {
          r.local.flat++;
        }
      }
      var fu = it.fuse;
      if (fu && fu.state) {
        has = true;
        if (fu.state === '看涨' || fu.state === '看跌') {
          var fb = fu.state === '看涨' ? r.fuse.up : r.fuse.down;
          var fj = judgeFuse(fu.state, pct);
          if (fj === 'na') r.fuse.na++;
          else { fb.n++; if (fj === 'hit') fb.hit++; }
        } else {
          r.fuse.flat++;
        }
      }
      if (has) r.stocks++;
      if (pct != null && has) r.judged++;
    });
    return r;
  }

  /* 把 summarize 的结果转成页面用的比率结构 */
  function rates(s) {
    return {
      llmUp: rate(s.llm.up), llmDown: rate(s.llm.down),
      localUp: rate(s.local.up), localDown: rate(s.local.down),
      fuseUp: rate(s.fuse.up), fuseDown: rate(s.fuse.down)
    };
  }

  /* 多天合并：把各天的 items 拼起来，pctMap 按天合并（同一股票不同日期用 日期|secid 作键） */
  function summarizeAll(days, pctMaps) {
    var items = {}, pctMap = {};
    (days || []).forEach(function (d) {
      var date = d.date, its = d.items || {};
      var pm = (pctMaps && pctMaps[date]) || {};
      Object.keys(its).forEach(function (sid) {
        var k = date + '|' + sid;
        items[k] = its[sid];
        if (pm[sid] != null) pctMap[k] = pm[sid];
      });
    });
    var s = summarize(items, pctMap);
    return s;
  }

  function baseHitOf(manifest) {
    var o = manifest && manifest.binary && manifest.binary.oos;
    var b = o && o['1'] ? num(o['1'].baseHit) : null;
    return (b != null && b > 0) ? b : DEFAULT_BASE;
  }

  return {
    UP_THR: UP_THR,
    DEFAULT_BASE: DEFAULT_BASE,
    pctOf: pctOf,
    judgeLlm: judgeLlm,
    judgeLocal: judgeLocal,
    judgeFuse: judgeFuse,
    summarize: summarize,
    summarizeAll: summarizeAll,
    rates: rates,
    baseHitOf: baseHitOf
  };
})();
