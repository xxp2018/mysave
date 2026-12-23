/* 选股引擎：全市场粗筛 + 「相对低位与入场信号」精筛 两级漏斗
 *
 * 定位与合规：
 *  - 仅基于日K线与技术指标做历史量价统计筛选，输出「相对低位 + 止跌 + 入场」状态，
 *    不预测涨跌、不预测最低价、不承诺收益、不构成投资建议。
 *  - 选股判定与「相对低位与入场信号」面板共用同一引擎（LowZone.evaluate）与同一套配置
 *    （Store.getLowZoneCfg），保证「选股里显示的结论」与「详情页看到的结论」完全一致。
 *
 * 两级漏斗（原因：全 A 约 5500 只，逐股拉日K不可行）：
 *  1) 粗筛：一次全市场列表请求即可拿到价格/成交额/换手，先按 价格区间 / 排除ST停牌 /
 *     最低成交额 / 股票池 / 排除北交所 过滤，再按成交额倒序取前 maxScan 只；
 *  2) 精筛：对粗筛结果逐股拉日K（≥60 根）跑 LowZone.evaluate，输出五态。
 *
 * 口径说明：
 *  - 价格筛选用「当前价」（盘中变动），低位判定用「日K收盘」，两者口径不同但各自正确，
 *    结果里同时标出价格与数据日期，不做混同。
 *  - 盘中未收盘时沿用与详情页一致的规则：只给「盘中暂定」态，不当作确认信号。
 */
window.StockPick = (function () {
  'use strict';

  var VERSION = '1.0.0';

  /* 默认筛选参数：价格默认 0~20 元（用户指定） */
  var DEFAULTS = {
    priceMin: 0,
    priceMax: 20,
    excludeSt: true,        // 排除 ST / *ST / 退市整理
    excludeSuspended: true, // 排除停牌（无有效现价）
    minAmount: 50000000,    // 最低成交额 5000 万，保证流动性
    pool: 'all',            // all = 全A（排除北交所）；watch = 仅自选股
    maxScan: 300,           // 精筛上限（按成交额倒序取），控制耗时与接口压力
    maxPages: 12,           // 新浪备源翻页数（每页 100）
    showWatch: false,       // 是否把「观察」态一并列出
    skipAmount: false,      // 集合竞价降级口径：当日尚无成交额时跳过成交额门槛与排序
    states: ['candidate', 'confirm']   // 默认输出的状态
  };

  /* ST / 退市 / 风险警示 名称识别。覆盖：ST、*ST、SST、S*ST、退、退市、PT */
  function isRiskName(name) {
    var n = String(name || '').toUpperCase().replace(/\s/g, '');
    if (!n) return false;
    return /^\*?ST/.test(n) || /^S?\*?ST/.test(n) || /退$/.test(n) || /退市/.test(n) || /^PT/.test(n);
  }
  function isBJ(secid, code) {
    var c = String(code || (String(secid || '').split('.')[1]) || '');
    return /^[489]/.test(c) && c.length === 6 && /^(8|4|9)/.test(c) && !/^(60|68|00|30)/.test(c);
  }
  function num(v) { var n = Number(v); return isFinite(n) ? n : 0; }
  function round2(n) { return Math.round(num(n) * 100) / 100; }

  function cfg(patch) {
    var c = {};
    Object.keys(DEFAULTS).forEach(function (k) { c[k] = DEFAULTS[k]; });
    if (patch && typeof patch === 'object') {
      Object.keys(patch).forEach(function (k) {
        if (patch[k] !== undefined && patch[k] !== null) c[k] = patch[k];
      });
    }
    /* 价格区间容错：min > max 时自动交换，避免用户填反得到空结果 */
    c.priceMin = Math.max(0, num(c.priceMin));
    c.priceMax = num(c.priceMax);
    if (c.priceMax > 0 && c.priceMin > c.priceMax) {
      var t = c.priceMin; c.priceMin = c.priceMax; c.priceMax = t;
    }
    c.minAmount = Math.max(0, num(c.minAmount));
    c.maxScan = Math.max(1, Math.min(2000, Math.round(num(c.maxScan)) || 300));
    c.maxPages = Math.max(1, Math.min(60, Math.round(num(c.maxPages)) || 12));
    return c;
  }

  /* ---------------- 一级：粗筛 ----------------
     输入全市场行（含 price/amount/turnover/name），输出候选池。
     返回 { picked, total, dropped } 便于在界面上说明每一步砍掉了多少。 */
  function coarse(rows, opts) {
    var c = cfg(opts);
    var list = Array.isArray(rows) ? rows : [];
    var dropped = { price: 0, risk: 0, suspended: 0, amount: 0, bj: 0, invalid: 0 };
    var picked = [];
    for (var i = 0; i < list.length; i++) {
      var r = list[i];
      if (!r || !r.secid) { dropped.invalid++; continue; }
      if (isBJ(r.secid, r.code)) { dropped.bj++; continue; }
      var price = num(r.price);
      /* 停牌 / 未开盘 / 退市整理：价格为 0 或无有效成交 */
      if (!(price > 0)) { dropped.suspended++; continue; }
      if (c.excludeSt && isRiskName(r.name)) { dropped.risk++; continue; }
      /* 价格区间：priceMax <= 0 视为不设上限 */
      if (price < c.priceMin) { dropped.price++; continue; }
      if (c.priceMax > 0 && price > c.priceMax) { dropped.price++; continue; }
      /* 集合竞价降级口径：当日成交额为 0 时跳过流动性门槛，否则全市场会被一刀切光 */
      if (!c.skipAmount && num(r.amount) < c.minAmount) { dropped.amount++; continue; }
      picked.push(r);
    }
    /* 正常时段按成交额倒序：优先覆盖流动性好的标的，保证「取前 maxScan 只」有意义；
       竞价时段成交额全为 0，排序无意义，改为按代码升序保证稳定截断。 */
    if (c.skipAmount) {
      picked.sort(function (a, b) { return String(a.code || '').localeCompare(String(b.code || '')); });
    } else {
      picked.sort(function (a, b) { return num(b.amount) - num(a.amount); });
    }
    var total = picked.length;
    var capped = picked.slice(0, c.maxScan);
    return {
      picked: capped, total: total, capped: total > capped.length,
      dropped: dropped, cfgUsed: c
    };
  }

  /* 自选股池：把自选列表转成与全市场一致的行结构（价格由行情补全） */
  function watchPool(watch, quotes) {
    var qmap = {};
    (quotes || []).forEach(function (q) { if (q && q.secid) qmap[q.secid] = q; });
    return (watch || []).map(function (w) {
      var q = qmap[w.secid] || {};
      return {
        secid: w.secid, code: (String(w.secid).split('.')[1] || ''), name: w.name || q.name || w.secid,
        price: num(q.price) || num(w.price), pct: num(q.pct), amount: num(q.amount), turnover: num(q.turnover)
      };
    });
  }

  /* ---------------- 二级：精筛 ----------------
     逐股拉日K跑 LowZone.evaluate。并发上限默认 4（避免同时打爆数据源）。
     opts: { ensureKline, isLive, today, cfg, onProgress, shouldAbort }
     返回 Promise<{ items, scanned, failed, aborted, cfgUsed }> */
  function refine(pool, opts) {
    opts = opts || {};
    var c = cfg(opts.cfg);
    var ensure = opts.ensureKline;
    if (typeof ensure !== 'function') return Promise.reject(new Error('缺少日K数据提供器'));
    var list = Array.isArray(pool) ? pool : [];
    var concurrency = Math.max(1, Math.min(8, Math.round(num(opts.concurrency)) || 4));
    var items = [], scanned = 0, failed = 0, aborted = false, idx = 0;

    function one(row) {
      var secid = row.secid;
      return ensure(secid).then(function (rows) {
        /* 数据不足/拉取失败也要留痕：否则「扫描 N 只」与各状态之和会对不上，
           用户会以为所有股票都判过了。这类统一记 state='nodata'。 */
        if (!rows || rows.length < 60) return noData(row, 'K线不足', rows ? rows.length : 0);
        var last = rows[rows.length - 1];
        var lastDate = String((last && last.date) || '');
        /* 盘中未收盘：最后一根是今天且市场在交易中 → 标记暂定 */
        var intraday = !!opts.isLive && lastDate === String(opts.today || '');
        var res = null;
        /* 低位判定配置：与详情页面板共用 Store.getLowZoneCfg()，确保口径完全一致 */
        try { res = window.LowZone.evaluate(rows, { cfg: opts.lzCfg, intraday: intraday }); } catch (e) { res = null; }
        if (!res || !res.ready) return noData(row, '数据不足', rows.length);
        return {
          secid: secid, code: row.code, name: row.name,
          price: num(row.price), pct: num(row.pct), amount: num(row.amount), turnover: num(row.turnover),
          date: res.date, close: res.close,
          state: res.state, stateText: res.stateText, reason: res.reason,
          intraday: !!res.intraday, provisional: !!res.provisional,
          score: (res.low && num(res.low.score)) || 0,
          scoreMin: (res.cfgUsed && num(res.cfgUsed.scoreMin)) || 0,
          isLow: !!(res.low && res.low.isLow),
          stopHits: (res.stop && num(res.stop.hitCount)) || 0,
          stopNeed: Math.max(2, (res.stop && num(res.stop.need)) || 2),
          entryHits: (res.entry && num(res.entry.hitCount)) || 0,
          entryNeed: (res.entry && num(res.entry.need)) || 1,
          vetoed: !!(res.veto && res.veto.vetoed),
          vetoHits: (res.veto && res.veto.hits) || [],
          ind: res.ind || null
        };
      }).catch(function () { failed++; return noData(row, '行情获取失败', 0); });
    }

    /* 无法判定的股票：保留在结果里（排在最后），让统计能对得上 */
    function noData(row, reason, bars) {
      return {
        secid: row.secid, code: row.code, name: row.name,
        price: num(row.price), pct: num(row.pct), amount: num(row.amount), turnover: num(row.turnover),
        date: '', close: num(row.price),
        state: 'nodata', stateText: '数据不足', reason: reason + (bars ? '（' + bars + '根）' : ''),
        intraday: false, provisional: false,
        score: 0, scoreMin: 0, isLow: false,
        stopHits: 0, stopNeed: 2, entryHits: 0, entryNeed: 1,
        vetoed: false, vetoHits: [], ind: null, unsupported: true
      };
    }

    function next() {
      if (aborted) return Promise.resolve();
      if (typeof opts.shouldAbort === 'function' && opts.shouldAbort()) { aborted = true; return Promise.resolve(); }
      if (idx >= list.length) return Promise.resolve();
      var row = list[idx++];
      return one(row).then(function (item) {
        scanned++;
        if (item) items.push(item);
        if (typeof opts.onProgress === 'function') {
          opts.onProgress({ scanned: scanned, total: list.length, found: items.length, name: row.name });
        }
        return next();
      });
    }

    var runners = [];
    for (var k = 0; k < concurrency; k++) runners.push(next());
    return Promise.all(runners).then(function () {
      return { items: items, scanned: scanned, failed: failed, aborted: aborted, cfgUsed: c };
    });
  }

  /* 结果排序：条件成立优先 → 同级按低位分倒序 → 再按成交额倒序（流动性好的靠前）
     风控否决的永远排最后，即使分高也不参与「值得看」的位置；
     数据不足/取数失败的无判定值，排在末尾。 */
  var STATE_RANK = { confirm: 0, candidate: 1, watch: 2, none: 3, veto: 4, nodata: 5 };
  function sortItems(items) {
    return (items || []).slice().sort(function (a, b) {
      if (a.vetoed !== b.vetoed) return a.vetoed ? 1 : -1;
      var ra = STATE_RANK[a.state] === undefined ? 9 : STATE_RANK[a.state];
      var rb = STATE_RANK[b.state] === undefined ? 9 : STATE_RANK[b.state];
      if (ra !== rb) return ra - rb;
      if (num(b.score) !== num(a.score)) return num(b.score) - num(a.score);
      return num(b.amount) - num(a.amount);
    });
  }

  /* 状态过滤：默认只出 候选 + 条件成立；观察/非低位/否决按开关决定。
     数据不足（nodata）只在「同时列出观察」时一并显示——它属于诊断信息，
     不打开开关时不占版面，避免把「筛不到」误当成「扫描失败」。 */
  function filterStates(items, opts) {
    var c = cfg(opts);
    var allow = c.states.slice();
    if (c.showWatch) {
      if (allow.indexOf('watch') < 0) allow.push('watch');
      if (allow.indexOf('nodata') < 0) allow.push('nodata');
    }
    return (items || []).filter(function (it) {
      if (it.vetoed) return allow.indexOf('veto') >= 0;
      return allow.indexOf(it.state) >= 0;
    });
  }

  /* 汇总统计：用于结果页头部（各状态各几只、扫了多少只、失败多少只） */
  function summarize(items) {
    var s = { confirm: 0, candidate: 0, watch: 0, none: 0, veto: 0, nodata: 0, total: 0 };
    (items || []).forEach(function (it) {
      var k = it.vetoed ? 'veto' : (it.state || 'none');
      if (s[k] === undefined) s[k] = 0;
      s[k]++; s.total++;
    });
    return s;
  }

  return {
    VERSION: VERSION,
    DEFAULTS: DEFAULTS,
    cfg: cfg,
    isRiskName: isRiskName,
    isBJ: isBJ,
    coarse: coarse,
    watchPool: watchPool,
    refine: refine,
    sortItems: sortItems,
    filterStates: filterStates,
    summarize: summarize,
    round2: round2
  };
})();
