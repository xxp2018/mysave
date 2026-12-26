/* 复盘统计（v1.12.27）：自选股每日预测快照 → 对照 T+1 实际涨跌 → 命中统计
   口径（v1.12.27 起改为对称方向命中）：
   - 只复盘收盘后保存的预测；只做自选股；选股结果不纳入。
   - 对称口径：涨 / 偏涨 / 看涨 = 次日涨幅 > 0；跌 / 偏跌 / 看跌 = 次日跌幅 < 0；
     持平（0%）不计命中；震荡 / 中性 / 观望不参与涨跌命中统计。
   - 大模型、本地模型、融合三路分开统计各自的涨/跌命中率，不合并为一个命中率。
   - 注：本地二分类 h1 模型本身仍以「次日涨超 1.5%」为标签与概率输出，
     该口径仅用于详情页概率解读，不用于复盘的方向命中判定。
   - 融合看涨命中率 = 预测「看涨」且下一交易日收盘涨幅 > 0 的条数 ÷ 有下一交易日收盘数据的看涨条数；
     看跌命中率同理（< 0）；观望 / 震荡 / 中性不参与统计。 */
window.Review = (function () {
  'use strict';

  var UP_THR = 0;              /* 对称口径：上涨即命中（> 0），与看跌 < 0 对称 */
  var DEFAULT_BASE = 0.2372;   /* 保留：二分类 h1 次日涨超 1.5% 的自然基准，仅作兼容导出 */

  function num(v) { var n = Number(v); return isFinite(n) ? n : null; }

  /* 按日K推算涨跌幅时，浮点误差会让「恰好持平」在 0 边界上不稳定，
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

  /* 本地模型方向判定：看涨、看跌分别与同一标准比较，分开统计；
     兼容旧快照里的「偏涨 / 偏跌 / 中性」标签（v1.12.40 前记录）。 */
  function localDirKind(dir) {
    if (dir === '看涨' || dir === '偏涨') return 'up';
    if (dir === '看跌' || dir === '偏跌') return 'down';
    return '';
  }
  function judgeLocal(dir, pct) {
    if (pct == null) return 'na';
    var k = localDirKind(dir);
    if (k === 'up') return pct > UP_THR ? 'hit' : 'miss';
    if (k === 'down') return pct < 0 ? 'hit' : 'miss';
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
        var lk = localDirKind(lo.dir);
        if (lk) {
          var lb = lk === 'up' ? r.local.up : r.local.down;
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

  /* 兼容导出：二分类 h1「次日涨超 1.5%」的样本外自然基准，不用于复盘命中率参照线 */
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
