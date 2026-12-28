/* llm-judge.js — AI 综合预测（可切换大模型服务方，内置配置随包分发，1.8.0）
   职责：内置多服务方配置（密钥/模型/端点/maxTokens/思考控制/价格，页面不提供设置入口）、
        6 段缓存键与缓存读写、每日次数与月度 token 预算、结构化摘要 → 提示词构造、接口响应与结构化结论解析。
   APK 内网络请求由原生插件 LlmJudge 在后台线程完成（离开页面/切后台也会继续，完成后系统通知）；
   浏览器 / PWA 走 fetch 直连（可能受跨域限制，失败时降级展示端侧基准信号）。 */
(function (global) {
  'use strict';

  /* 打包内置配置：来自 js/llm-builtin.js（仅随安装包分发，不纳入 Git）。
     支持 providers 多服务方 + active 切换；同时兼容旧版顶层 apiKey/model/apiBase 单服务方结构。 */
  var BUILTIN = (global && global.LLM_BUILTIN_CFG) || {};
  var FALLBACK_MODEL = 'deepseek-flash';
  var FALLBACK_API_BASE = 'https://api.deepseek.com';

  function providerCfg(name) {
    var provs = BUILTIN.providers || {};
    var p = name ? provs[name] : null;
    if (!p) return null;
    return {
      name: name,
      apiKey: String(p.apiKey || '').trim(),
      model: String(p.model || '').trim(),
      apiBase: String(p.apiBase || '').trim(),
      maxTokens: Number(p.maxTokens) || 400,
      thinkingMode: String(p.thinkingMode || '').trim(),
      retries: p.retries == null ? 0 : Math.max(0, Math.min(4, Number(p.retries) || 0)),
      fallback: String(p.fallback || '').trim(),
      price: p.price || null,
      switchable: !!provs
    };
  }
  function builtin() {
    var provs = BUILTIN.providers || null;
    var chosen = '';
    try { chosen = String(global.localStorage.getItem('sdtool_llm_provider') || '').trim(); } catch (e) {}
    var name = chosen || String(BUILTIN.active || '').trim();
    var p = (provs && name) ? providerCfg(name) : null;
    if (!p && provs) {
      var keys = Object.keys(provs);
      if (keys.length) { name = keys[0]; p = providerCfg(name); }
    }
    if (!p) {
      /* 兼容旧版顶层单服务方结构 */
      p = {
        name: name || 'default',
        apiKey: String(BUILTIN.apiKey || '').trim(),
        model: String(BUILTIN.model || '').trim(),
        apiBase: String(BUILTIN.apiBase || '').trim(),
        maxTokens: Number(BUILTIN.maxTokens) || 400,
        thinkingMode: String(BUILTIN.thinkingMode || '').trim(),
        retries: 0, fallback: '', price: BUILTIN.price || null, switchable: !!provs
      };
    }
    return p;
  }
  function listProviders() {
    var provs = BUILTIN.providers || {};
    return Object.keys(provs).map(function (k) {
      var p = provs[k] || {};
      return {
        name: k, label: String(p.label || ''),
        model: String(p.model || ''), apiBase: String(p.apiBase || ''),
        configured: !!(p.apiKey && p.apiBase && p.model)
      };
    });
  }
  /* 运行时切换服务方：写本机偏好并清除旧服务方的配置覆盖；缓存键含模型名，不会串台 */
  function setActiveProvider(name) {
    var provs = BUILTIN.providers || {};
    if (!provs[name]) return false;
    try {
      global.localStorage.setItem('sdtool_llm_provider', name);
      global.localStorage.removeItem('sdtool_llm_cfg');
    } catch (e) {}
    return true;
  }
  function resetProvider() {
    try { global.localStorage.removeItem('sdtool_llm_provider'); } catch (e) {}
  }

  var INITIAL = builtin();
  var BUILTIN_API_KEY = INITIAL.apiKey;
  var BUILTIN_MODEL = INITIAL.model;
  var BUILTIN_API_BASE = INITIAL.apiBase;

  var PROMPT_VERSION = 'llm-judge-v5';
  var DEFAULT_MODEL = BUILTIN_MODEL || FALLBACK_MODEL;
  var API_BASE = BUILTIN_API_BASE || FALLBACK_API_BASE;
  var DAILY_LIMIT = 50;          // 每设备每日付费调用次数上限（缓存命中、免费模型不计；重新生成计 1 次）
  var MONTHLY_BUDGET = 100;      // 每月 token 预算（元人民币，按 token 估算累加，免费模型不计；超限停止付费调用）
  var CACHE_KEEP_DAYS = 90;      // 缓存保留天数
  var CACHE_MAX = 200;           // 缓存条数上限
  var CARRYOVER_DAYS = 1;        // 结果跨交易日沿用：生成当天 + 之后 1 个交易日仍展示，再下一个交易日需重新生成
  var REQ_TIMEOUT_MS = 60000;

  /* 保守按峰时价估算（元 / 百万 tokens），仅用于月度预算硬上限；当前服务方可在内置配置中覆盖 price */
  var PRICES = {
    'deepseek-flash': { in: 2.2, out: 8.8 },
    'deepseek-v4-pro': { in: 7.3, out: 29.0 },
    'deepseek-v4-1-flash-261214': { in: 2.2, out: 8.8 },
    'qwen4-max': { in: 20, out: 80 },
    /* v1.12.45：Numes 网关免费模型；v1.12.48 起免费模型（单价 0）调用不计次数、不计入月度估算 */
    'deepseek/deepseek-v4.1-flash:free': { in: 0, out: 0 }
  };
  var FALLBACK_PRICE = PRICES['deepseek-v4-pro'];

  var fetchImpl = null; // 测试可注入

  function read(key, fallback) {
    try {
      var raw = global.localStorage.getItem('sdtool_' + key);
      return raw ? JSON.parse(raw) : fallback;
    } catch (e) { return fallback; }
  }
  function write(key, value) {
    try { global.localStorage.setItem('sdtool_' + key, JSON.stringify(value)); return true; } catch (e) { return false; }
  }
  function pad(n) { return n < 10 ? '0' + n : '' + n; }
  function dayStr(d) { d = d || new Date(); return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); }
  function monthStr(d) { d = d || new Date(); return d.getFullYear() + '-' + pad(d.getMonth() + 1); }

  /* ---------- 配置：打包内置（页面无设置入口；localStorage 仅作测试/调试覆盖，不进入 exportAll） ---------- */
  function getConfig() {
    var b = builtin();
    var c = read('llm_cfg', {}) || {};
    /* 本机调试覆盖若属于旧服务方（如内置默认已切换到新服务方），视为过期忽略，避免拿旧 base/key/model 串台 */
    if (c.provider && String(c.provider) !== String(b.name)) c = {};
    var key = String(c.apiKey || '').trim() || b.apiKey;
    var model = String(c.model || '').trim() || b.model || DEFAULT_MODEL;
    var base = String(c.apiBase || '').trim() || b.apiBase || API_BASE;
    return { apiKey: key, model: model, apiBase: base, provider: b.name };
  }
  function setConfig(patch) {
    var cur = getConfig();
    var next = Object.assign({}, cur, patch || {});
    next.apiKey = String(next.apiKey || '').trim();
    next.model = String(next.model || DEFAULT_MODEL).trim() || DEFAULT_MODEL;
    next.apiBase = String(next.apiBase || API_BASE).trim() || API_BASE;
    return write('llm_cfg', next);
  }
  function resetConfig() {
    try { global.localStorage.removeItem('sdtool_llm_cfg'); return true; } catch (e) { return false; }
  }

  function priceOf(model) { return PRICES[model] || builtin().price || FALLBACK_PRICE; }
  function estimateCost(model, inTok, outTok) {
    var p = priceOf(model);
    return (Number(inTok) || 0) / 1e6 * p.in + (Number(outTok) || 0) / 1e6 * p.out;
  }
  /* v1.12.48：免费模型判定（单价 in/out 均为 0）——免费模型调用「不算次数、不计入估算」，也不受次数/预算上限阻断。
     判定来源优先级：PRICES 价格表 → 当前服务方内置 price（仅同名模型）→ 模型名以 :free 结尾（网关免费档命名约定）。 */
  function isFreeModel(model) {
    var m = String(model || getConfig().model || '').trim();
    if (!m) return false;
    var p = PRICES[m];
    if (p) return !(Number(p.in) > 0) && !(Number(p.out) > 0);
    var b = builtin();
    if (b && b.model && m === b.model && b.price) return !(Number(b.price.in) > 0) && !(Number(b.price.out) > 0);
    return /:free$/i.test(m);
  }

  /* ---------- 每日次数 / 月度预算（仅对付费模型生效） ---------- */
  function usage() {
    var u = read('llm_usage', {}) || {};
    var today = dayStr(), mon = monthStr();
    if (u.day !== today) { u.day = today; u.dayUsed = 0; }
    if (u.month !== mon) { u.month = mon; u.monthIn = 0; u.monthOut = 0; u.monthCost = 0; }
    u.dayUsed = Math.max(0, Number(u.dayUsed) || 0);
    u.monthIn = Math.max(0, Number(u.monthIn) || 0);
    u.monthOut = Math.max(0, Number(u.monthOut) || 0);
    u.monthCost = Math.max(0, Number(u.monthCost) || 0);
    u.calls = Math.max(0, Number(u.calls) || 0);
    return u;
  }
  function saveUsage(u) { write('llm_usage', u); return u; }

  function quota(model) {
    var u = usage();
    var free = isFreeModel(model);
    var dayBlocked = u.dayUsed >= DAILY_LIMIT;
    var budgetBlocked = u.monthCost >= MONTHLY_BUDGET;
    return {
      day: u.day, dayUsed: u.dayUsed, dayLimit: DAILY_LIMIT, dayLeft: Math.max(0, DAILY_LIMIT - u.dayUsed),
      month: u.month, monthIn: u.monthIn, monthOut: u.monthOut, monthCost: u.monthCost, monthBudget: MONTHLY_BUDGET,
      monthLeft: Math.max(0, MONTHLY_BUDGET - u.monthCost), calls: u.calls,
      freeModel: free, blocked: free ? '' : (dayBlocked ? 'day' : (budgetBlocked ? 'budget' : ''))
    };
  }
  /* 预占：免费模型不占次数（counted=false，也不受上限阻断）；付费模型按旧规则占 1 次 */
  function reserve(model) {
    var m = String(model || getConfig().model || '').trim();
    var free = isFreeModel(m);
    var q = quota(m);
    if (q.blocked) return { ok: false, reason: q.blocked, free: free, counted: false, quota: q };
    if (!free) {
      var u = usage();
      u.dayUsed += 1;
      u.calls += 1;
      saveUsage(u);
    }
    return { ok: true, free: free, counted: !free, quota: quota(m) };
  }
  /* 退回：仅当本次确实预占过付费次数（counted !== false）才扣回 */
  function refund(counted) {
    if (counted === false) return quota();
    var u = usage();
    u.dayUsed = Math.max(0, u.dayUsed - 1);
    u.calls = Math.max(0, u.calls - 1);
    saveUsage(u);
    return quota();
  }
  /* 结算：免费模型直接跳过（不计次数、不计 token 估算）。
     付费模型：alreadyCounted=true 表示 reserve 时已占 1 次（只累加 token 与估算）；否则补扣 1 次（如免费主源失败切到付费备用源成功）。 */
  function settle(model, usageObj, alreadyCounted) {
    if (isFreeModel(model)) return 0;
    var u = usage();
    var changed = false;
    if (!alreadyCounted) { u.dayUsed += 1; u.calls += 1; changed = true; }
    var cost = 0;
    if (usageObj) {
      var inTok = Number(usageObj.prompt_tokens || usageObj.input_tokens || 0) || 0;
      var outTok = Number(usageObj.completion_tokens || usageObj.output_tokens || 0) || 0;
      if (inTok || outTok) {
        cost = estimateCost(model, inTok, outTok);
        u.monthIn += inTok;
        u.monthOut += outTok;
        u.monthCost = Number((u.monthCost + cost).toFixed(6));
        changed = true;
      }
    }
    if (changed) saveUsage(u);
    return cost;
  }

  /* ---------- 缓存：键 = 代码 | 交易日 | 盘中/收盘 | 大模型名 | prompt 版本 | 端侧模型版本 ---------- */
  function cacheKey(parts) {
    parts = parts || {};
    return [
      String(parts.secid || ''),
      String(parts.date || ''),
      parts.intraday ? '盘中' : '收盘',
      String(parts.model || getConfig().model || DEFAULT_MODEL),
      String(parts.promptVersion || PROMPT_VERSION),
      String(parts.modelVersion == null ? '' : parts.modelVersion)
    ].join('|');
  }
  function pruneCache(cache) {
    var now = Date.now(), cutoff = now - CACHE_KEEP_DAYS * 86400000;
    var keys = Object.keys(cache);
    keys.forEach(function (k) {
      var e = cache[k];
      if (!e || !e.ts || e.ts < cutoff) delete cache[k];
    });
    keys = Object.keys(cache);
    if (keys.length > CACHE_MAX) {
      keys.sort(function (a, b) { return (cache[a].ts || 0) - (cache[b].ts || 0); });
      keys.slice(0, keys.length - CACHE_MAX).forEach(function (k) { delete cache[k]; });
    }
  }
  function getCache(key) {
    if (!key) return null;
    var cache = read('llm_cache', {}) || {};
    var e = cache[key];
    if (!e || !e.ts || Date.now() - e.ts > CACHE_KEEP_DAYS * 86400000) return null;
    return e;
  }
  function setCache(key, entry) {
    if (!key) return false;
    var cache = read('llm_cache', {}) || {};
    cache[key] = entry;
    pruneCache(cache);
    return write('llm_cache', cache);
  }
  function clearCache() { return write('llm_cache', {}); }

  /* ---------- 跨交易日沿用：交易日变化后仍沿用上一次结果 ----------
     精确键含交易日，下一个交易日一来就查不到。沿用按「交易日」而非自然日判定：
     周末与法定节假日不产生新交易日，所以周五生成的结果到下周一仍然有效。
     生成当天与之后 1 个交易日（diff ≤ CARRYOVER_DAYS）可沿用，再下一个交易日需重新生成。
     仅沿用同一只股票 + 同一套口径（模型 / 提示词版本 / 端侧模型版本），避免跨模型串用。 */
  /* v1.12.22：日历加载与读写统一收归 js/trade-cal.js（全应用共用一份），
     这里只保留「是否就绪」状态供沿用/缓存判定；加载仍由 preloadTradeCalendar 触发。 */
  var TRADE_CAL_URL = 'ai/trade_calendar.json';
  var tradeCalDone = false;
  function tc() { return global.TradeCal || null; }
  function calOf() {
    var t = tc();
    return (t && t.isReady()) ? t.get() : null;
  }

  /* 只真正加载一次：成功后直接回调日历；失败过也直接回调 null，
     由 tradingDaysBetween 内部回退到「非周末」口径，不重复请求。 */
  function onTradeCalReady(fn) {
    fn = fn || function () {};
    if (tradeCalDone) { try { fn(calOf()); } catch (e) {} return; }
    var t = tc();
    if (!t) { tradeCalDone = true; try { fn(null); } catch (e) {} return; }
    try {
      t.preload(function (cal) {
        tradeCalDone = true;
        try { fn(cal); } catch (e) {}
      });
    } catch (e) { tradeCalDone = true; try { fn(null); } catch (e) {} }
  }

  function dateStrOf(d) { return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); }
  /* 某一天是否交易日：日历覆盖范围内以日历为准，范围外回退到「非周末」判断 */
  function isTradingDay(d) {
    var dt = (d instanceof Date) ? d : new Date(d);
    if (isNaN(dt.getTime())) return false;
    var ds = dateStrOf(dt);
    var t = tc();
    if (t) return t.isTradingDay(ds);
    var cal = calOf();
    if (cal && cal.set && ds >= cal.from && ds <= cal.to) return !!cal.set[ds];
    return dt.getDay() !== 0 && dt.getDay() !== 6;
  }
  function dayIndexOf(ts) {
    var d = new Date(ts || 0);
    if (isNaN(d.getTime())) return null;
    return Math.floor(new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime() / 86400000);
  }
  /* 自然日差：日历不可用时的兜底口径 */
  function daysBetween(ts, nowTs) {
    var a = dayIndexOf(ts);
    if (a == null) return null;
    var now = new Date(nowTs == null ? Date.now() : nowTs);
    if (isNaN(now.getTime())) now = new Date();
    return Math.floor(new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime() / 86400000) - a;
  }
  /* 交易日差：从生成日到今天的交易日个数（不含生成日当天）。
     周五→周一 = 1（周末不计），周一→周二 = 1，周一→周三 = 2。
     nowTs 仅测试注入用，正常运行传空取当前时间。

     返回值 null 表示「无法可靠判定」：日历未就绪，或查询区间超出日历覆盖范围。
     此时调用方（carryCache）必须拒绝沿用——因为「非周末」回退会把春节/国庆等
     工作日休市误判为交易日，可能把早已过期的旧结果错误地当成上一交易日沿用。
     日历已覆盖到已公布的最后一年（见 scripts/export_trade_calendar.py），
     正常情况下不会超范围；此处是日历过期/加载失败时的保守兜底。 */
  function tradingDaysBetween(ts, nowTs) {
    var from = new Date(ts || 0);
    if (isNaN(from.getTime())) return null;
    var start = new Date(from.getFullYear(), from.getMonth(), from.getDate());
    var now = new Date(nowTs == null ? Date.now() : nowTs);
    if (isNaN(now.getTime())) now = new Date();
    var end = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    if (end < start) return -1;
    var cal = calOf();
    if (!cal || !cal.set) return null;
    var dsStart = dateStrOf(start), dsEnd = dateStrOf(end);
    if (dsStart < cal.from || dsEnd > cal.to) return null;
    var n = 0;
    var cur = new Date(start.getTime());
    while (true) {
      cur.setDate(cur.getDate() + 1);
      if (cur > end) break;
      if (cal.set[dateStrOf(cur)]) n++;
    }
    return n;
  }
  function carryCache(parts) {
    parts = parts || {};
    if (!parts.secid) return null;
    var cache = read('llm_cache', {}) || {};
    var wantModel = String(parts.model || getConfig().model || DEFAULT_MODEL);
    var wantPrompt = String(parts.promptVersion || PROMPT_VERSION);
    var wantMv = String(parts.modelVersion == null ? '' : parts.modelVersion);
    var best = null, bestTs = 0;
    Object.keys(cache).forEach(function (k) {
      var e = cache[k];
      if (!e || !e.ts || !e.result) return;
      /* 口径从键里解析（键格式：secid|date|盘中/收盘|model|promptVersion|modelVersion），
         这样对历史缓存同样生效，不依赖 entry 是否冗余存了这些字段 */
      var seg = String(k).split('|');
      if (seg.length < 6) return;
      if (seg[0] !== String(parts.secid)) return;
      if (seg[3] !== wantModel || seg[4] !== wantPrompt || seg[5] !== wantMv) return;
      if (String(e.secid || '') && String(e.secid) !== String(parts.secid)) return;
      var diff = tradingDaysBetween(e.ts);
      if (diff == null || diff < 0 || diff > CARRYOVER_DAYS) return;
      if (e.ts > bestTs) { bestTs = e.ts; best = e; }
    });
    return best;
  }

  /* ---------- 提示词 ---------- */
  var SYSTEM_PROMPT = [
    '你是A股短线统计复盘研究助手，仅基于给定的结构化摘要做历史量价与资讯的归纳分析，不提供买卖建议、目标价或仓位建议，不承诺收益、不构成投资建议。',
    '【输入构成】摘要 asOf 为数据截止交易日，session 标明盘中或收盘；包含行情快照 quote、近期走势 recentPrice、37项指标 features37、端侧模型输出 model、传统组合信号 traditional、近期新闻与公告（含风险公告正文节选）。所有数值均为截至 asOf 的已知信息，不得假设或编造摘要中没有的字段与数据。',
    '【端侧模型口径（务必按此解读）】',
    '1) model.nextDay 与 model.horizons1to5 来自端侧三分类 h1（XGBoost + LightGBM，31项纯个股特征），标签按次日收益 ±1.5% 分为「涨/震荡/跌」。当前 horizons1to5 仅含 h1，不存在 2~5 日结果；若 model.note 与实际字段不一致，以实际字段为准。该模型过门槛后涨/跌类样本外命中率分别约 40.57% / 44.39%、覆盖率仅 2.4% / 2.0%，只作弱参考，不得当作确定性方向。',
    '2) model.binaryH1 来自端侧二分类 h1，是详情页当前展示的唯一明日方向信号：pUp 表示「次日涨幅超过 1.5% 的概率」（已按训练先验校正为真实命中率口径），同期基准约 23.72%（不是 50%），样本外 AUC 约 0.6162、顶部信号真涨率约 32.64%。看涨/看跌/震荡按 pUp 相对基准的偏离映射（>=1.25 倍看涨、<=0.75 倍看跌、其余震荡），仅表达统计相对强弱，非绝对涨跌断言：看跌仅表示大涨概率低于同期基准，并非预测股价下跌；即使最高档 pUp 也只有 0.30~0.40，并不代表必然上涨。禁止把 pUp 直接称作「上涨概率」，禁止用 0.5 当涨跌分界线。',
    '3) model.return5d 是旧 500 只样本池的五日收益回归，仅作幅度背景参考，不得作为明日方向依据；model.nextDayOosWinRate 属三分类训练口径，不得当作二分类方向胜率。',
    '4) 若 model.excluded 为真，该代码按排除规则不参与端侧模型预测，只依据行情、指标与资讯归纳，不输出模型概率。',
    '【大盘与行业字段的使用边界】features37 中 SH_INDEX_RET、SZ_INDEX_RET、CYB_INDEX_RET、MARKET_VOL、INDUSTRY_INDEX_RET、STOCK_REL_INDUSTRY 为宏观/行业背景字段，端侧模型已刻意屏蔽（样本外诊断显示这 6 项贡献约 44% 重要性，会使模型退化为「大盘择时器」、同一交易日整片股票同向）。你可以将其作为环境背景与风险上下文，但不得仅凭大盘涨跌推断个股明日方向，不得输出大盘择时结论；若宏观环境与个股信号冲突，须在 basis 或 risks 中说明。',
    '【判断原则】独立归纳后判断该股下一个交易日（asOf 之后首个交易日）的方向，三分类含义与端侧三分类一致：涨=涨幅>1.5%、震荡=±1.5% 以内、跌=跌幅>1.5%。请按证据独立权衡后给出最可能的方向：先逐项列出支持上涨与支持下跌的证据并比较强弱，再对照三分类阈值（±1.5%）判定；只有当证据确实指向小幅波动、涨跌两侧都缺乏足够动能时才判「震荡」。方向不确定时用 confidence（高/中/低）表达，不要用「震荡」代替「不确定」——三个方向概率接近时，confidence 给「低」即可，direction 仍须取证据相对最强的一侧。若你的判断与 model.binaryH1 的偏涨/偏跌方向相反，须在 basis 中给出依据；若判「震荡」，须在 basis 中说明为何涨跌两侧的证据都不足以突破 ±1.5%。',
    '【输出格式】只输出一个 JSON 对象，不要 markdown 代码块或任何解释文字。字段：direction 只能为"涨"、"震荡"、"跌"之一；confidence 只能为"高"、"中"、"低"之一；summary 为一句话复盘结论（不超过50字）；basis 为2到3条判断依据（每条不超过40字）；risks 为0到2条主要风险（每条不超过40字）。',
    '【个股特征口径（无量纲比值）】MA{n}=收盘价/MA(n)-1；EMA=收盘价/EMA20-1；MACD=2*(DIF-DEA)/收盘价；DIF、DEA 已除以收盘价；ADX 为趋势强度；RSI6/12/24 为相对强弱；KDJ 为 K 值；CCI 为顺势指标；ROC=13日涨跌幅；MOM=11日涨跌幅；BOLL=(收盘价-MA20)/(2*20日标准差)；ATR=ATR14/收盘价；HIST_VOL=20日年化波动率；RET_STD=20日收益率标准差；AMPLITUDE=当日振幅；VOL_MA{n}=当日成交量/均量-1；VOL_CHANGE、AMOUNT_CHANGE、TURNOVER_CHANGE 为量、额、换手率日环比；VR=当日量/前5日均量；OBV=OBV环比6日变化率；null 表示缺失。'
  ].join('\n');

  function buildMessages(summary) {
    return [
      { role: 'system', content: SYSTEM_PROMPT },
      { role: 'user', content: '请基于以下结构化摘要（JSON），按系统提示中的端侧模型口径与大盘字段边界，给出下一个交易日的三分类复盘判断，并按要求只输出 JSON：\n' + JSON.stringify(summary) }
    ];
  }
  function buildBody(model, messages, providerName) {
    var b = providerName ? (providerCfg(providerName) || builtin()) : builtin();
    var m = String(model || b.model || getConfig().model || DEFAULT_MODEL);
    var body = {
      model: m,
      messages: messages,
      temperature: 0.2,
      max_tokens: b.maxTokens,
      response_format: { type: 'json_object' },
      stream: false
    };
    /* 推理模型默认输出 reasoning_content 会占用正文额度，按当前服务方配置关闭思考。
       v1.12.46：Numes 网关免费 DeepSeek 只认 reasoning:{enabled:false}（实测 thinking:{type:'disabled'}
       与不传参数都会继续思考 900+ tokens，正文被挤空 → 网关 502 provider response invalid）。 */
    if (b.thinkingMode === 'thinking_disabled') body.thinking = { type: 'disabled' };
    else if (b.thinkingMode === 'reasoning_off') body.reasoning = { enabled: false };
    else if (b.thinkingMode === 'enable_thinking') body.enable_thinking = false;
    else if (/^deepseek/i.test(m)) body.thinking = { type: 'disabled' }; // 兼容旧单服务方配置
    return body;
  }

  /* ---------- 响应与结论解析 ---------- */
  function parseApiResponse(json) {
    if (!json || typeof json !== 'object') throw new Error('接口返回为空');
    if (json.error) throw new Error('大模型接口错误：' + String((json.error && json.error.message) || 'unknown').slice(0, 120));
    var ch = json.choices && json.choices[0];
    var content = ch && ch.message ? ch.message.content : '';
    if (content == null) content = '';
    return { content: String(content), usage: json.usage || null, finishReason: ch ? ch.finish_reason : '' };
  }

  function normalizeDirection(v) {
    var s = String(v == null ? '' : v).trim();
    if (!s) return '';
    if (/震荡|盘整|横盘|中性|持平|平稳/.test(s)) return '震荡';
    if (/涨|多|上行|走高|反弹/.test(s)) return '涨';
    if (/跌|空|下行|走低|回调/.test(s)) return '跌';
    return '';
  }
  function normalizeConfidence(v) {
    var s = String(v == null ? '' : v).trim();
    if (!s) return '';
    if (/高/.test(s)) return '高';
    if (/中/.test(s)) return '中';
    if (/低/.test(s)) return '低';
    return '';
  }
  function cleanStr(v, max) {
    var s = String(v == null ? '' : v).replace(/\s+/g, ' ').trim();
    return s.length > max ? s.slice(0, max) : s;
  }
  function toList(v, max, maxLen) {
    var arr = [];
    if (Array.isArray(v)) arr = v.map(function (x) { return cleanStr(typeof x === 'object' && x ? (x.text || x.title || JSON.stringify(x)) : x, maxLen); });
    else if (typeof v === 'string') arr = v.split(/[；;\n]+/).map(function (x) { return cleanStr(x.replace(/^[\s\-•·\d.、)]+/, ''), maxLen); });
    return arr.filter(Boolean).slice(0, max);
  }

  /* 解析并校验大模型输出：direction ∈ 涨/震荡/跌、confidence ∈ 高/中/低、summary 非空 */
  function parseResult(content) {
    var text = String(content == null ? '' : content).trim();
    if (!text) return null;
    text = text.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '').trim();
    var a = text.indexOf('{'), b = text.lastIndexOf('}');
    if (a < 0 || b <= a) return null;
    var obj;
    try { obj = JSON.parse(text.slice(a, b + 1)); } catch (e) { return null; }
    /* 部分服务方即便要求 json_object 仍返回单元素数组，取首个对象兼容 */
    if (Array.isArray(obj)) obj = obj[0];
    if (!obj || typeof obj !== 'object') return null;
    var dir = normalizeDirection(obj.direction);
    var conf = normalizeConfidence(obj.confidence);
    if (!dir || !conf) return null;
    var summary = cleanStr(obj.summary, 120);
    if (!summary) return null;
    return {
      direction: dir,
      confidence: conf,
      summary: summary,
      basis: toList(obj.basis, 3, 60),
      risks: toList(obj.risks, 2, 60)
    };
  }

  /* 浏览器 / PWA 直连（APK 内走原生后台插件，不经过这里） */
  function httpChat(cfg, body) {
    var f = fetchImpl || global.fetch;
    if (!f) return Promise.reject(new Error('当前环境不支持网络请求'));
    var ctrl = (typeof AbortController !== 'undefined') ? new AbortController() : null;
    var timer = ctrl ? setTimeout(function () { try { ctrl.abort(); } catch (e) {} }, REQ_TIMEOUT_MS) : null;
    var base = String(cfg.apiBase || builtin().apiBase || API_BASE).replace(/\/+$/, '');
    var url = base + '/chat/completions';
    var headers = { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + cfg.apiKey };
    var clear = function () { if (timer) { clearTimeout(timer); timer = null; } };
    return f(url, {
      method: 'POST',
      headers: headers,
      body: JSON.stringify(body),
      signal: ctrl ? ctrl.signal : undefined
    }).then(function (res) {
      return res.text().then(function (txt) {
        var json = null;
        try { json = txt ? JSON.parse(txt) : null; } catch (e) {}
        if (!res.ok) {
          var m = json && json.error && json.error.message ? json.error.message : ('HTTP ' + res.status);
          throw new Error('大模型接口错误：' + String(m).slice(0, 120));
        }
        return parseApiResponse(json);
      });
    }).catch(function (err) {
      if (err && err.name === 'AbortError') throw new Error('请求超时（' + Math.round(REQ_TIMEOUT_MS / 1000) + ' 秒）');
      if (err && /Failed to fetch|NetworkError|Load failed/i.test(String(err.message || ''))) {
        throw new Error('网络请求失败（浏览器环境可能受跨域限制，建议在 App 内使用）');
      }
      throw err;
    }).then(function (r) { clear(); return r; }, function (e) { clear(); throw e; });
  }

  function setFetch(fn) { fetchImpl = (typeof fn === 'function') ? fn : null; }

  global.LlmJudge = {
    PROMPT_VERSION: PROMPT_VERSION, DEFAULT_MODEL: DEFAULT_MODEL, API_BASE: API_BASE,
    BUILTIN_CONFIGURED: !!(BUILTIN_API_KEY && BUILTIN_MODEL && BUILTIN_API_BASE),
    BUILTIN_MODEL: BUILTIN_MODEL,
    ACTIVE_PROVIDER: function () { return builtin().name; },
    PROVIDERS: listProviders, builtinConfig: builtin, providerCfg: providerCfg,
    setActiveProvider: setActiveProvider, resetProvider: resetProvider,
    DAILY_LIMIT: DAILY_LIMIT, MONTHLY_BUDGET: MONTHLY_BUDGET, CARRYOVER_DAYS: CARRYOVER_DAYS,
    REQ_TIMEOUT_MS: REQ_TIMEOUT_MS,
    getConfig: getConfig, setConfig: setConfig, resetConfig: resetConfig,
    priceOf: priceOf, estimateCost: estimateCost, isFreeModel: isFreeModel,
    usage: usage, quota: quota, reserve: reserve, refund: refund, settle: settle,
    cacheKey: cacheKey, getCache: getCache, setCache: setCache, clearCache: clearCache,
    carryCache: carryCache, daysBetween: daysBetween, tradingDaysBetween: tradingDaysBetween,
    isTradingDay: isTradingDay,
    preloadTradeCalendar: onTradeCalReady,
    isTradeCalReady: function () { return tradeCalDone; },
    getTradeCal: function () { return calOf(); },
    buildMessages: buildMessages, buildBody: buildBody,
    parseApiResponse: parseApiResponse, parseResult: parseResult,
    normalizeDirection: normalizeDirection, normalizeConfidence: normalizeConfidence,
    httpChat: httpChat, setFetch: setFetch
  };
})(typeof window !== 'undefined' ? window : globalThis);
