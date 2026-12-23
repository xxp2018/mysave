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

  function builtin() {
    var provs = BUILTIN.providers || null;
    var chosen = '';
    try { chosen = String(global.localStorage.getItem('sdtool_llm_provider') || '').trim(); } catch (e) {}
    var name = chosen || String(BUILTIN.active || '').trim();
    var p = (provs && name) ? provs[name] : null;
    if (!p && provs) {
      var keys = Object.keys(provs);
      if (keys.length) { name = keys[0]; p = provs[name]; }
    }
    if (!p) { name = name || 'default'; p = BUILTIN; }
    return {
      name: name,
      apiKey: String(p.apiKey || '').trim(),
      model: String(p.model || '').trim(),
      apiBase: String(p.apiBase || '').trim(),
      maxTokens: Number(p.maxTokens) || 400,
      thinkingMode: String(p.thinkingMode || '').trim(),
      price: p.price || null,
      switchable: !!provs
    };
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

  var PROMPT_VERSION = 'llm-judge-v2';
  var DEFAULT_MODEL = BUILTIN_MODEL || FALLBACK_MODEL;
  var API_BASE = BUILTIN_API_BASE || FALLBACK_API_BASE;
  var DAILY_LIMIT = 20;          // 每设备每日调用次数上限（缓存命中不计；重新生成计 1 次）
  var MONTHLY_BUDGET = 100;      // 每月 token 预算（元人民币，按 token 估算累加，超限停止调用）
  var CACHE_KEEP_DAYS = 90;      // 缓存保留天数
  var CACHE_MAX = 200;           // 缓存条数上限
  var CARRYOVER_DAYS = 1;        // 结果跨交易日沿用：生成当天 + 之后 1 个交易日仍展示，再下一个交易日需重新生成
  var REQ_TIMEOUT_MS = 45000;

  /* 保守按峰时价估算（元 / 百万 tokens），仅用于月度预算硬上限；当前服务方可在内置配置中覆盖 price */
  var PRICES = {
    'deepseek-flash': { in: 2.2, out: 8.8 },
    'deepseek-v4-pro': { in: 7.3, out: 29.0 },
    'deepseek-v4-1-flash-261214': { in: 2.2, out: 8.8 },
    'qwen4-max': { in: 20, out: 80 }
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
    var c = read('llm_cfg', {}) || {};
    var b = builtin();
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

  /* ---------- 每日次数 / 月度预算 ---------- */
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

  function quota() {
    var u = usage();
    var dayBlocked = u.dayUsed >= DAILY_LIMIT;
    var budgetBlocked = u.monthCost >= MONTHLY_BUDGET;
    return {
      day: u.day, dayUsed: u.dayUsed, dayLimit: DAILY_LIMIT, dayLeft: Math.max(0, DAILY_LIMIT - u.dayUsed),
      month: u.month, monthIn: u.monthIn, monthOut: u.monthOut, monthCost: u.monthCost, monthBudget: MONTHLY_BUDGET,
      monthLeft: Math.max(0, MONTHLY_BUDGET - u.monthCost), calls: u.calls,
      blocked: dayBlocked ? 'day' : (budgetBlocked ? 'budget' : '')
    };
  }
  function reserve() {
    var q = quota();
    if (q.blocked) return { ok: false, reason: q.blocked, quota: q };
    var u = usage();
    u.dayUsed += 1;
    u.calls += 1;
    saveUsage(u);
    return { ok: true, quota: quota() };
  }
  function refund() {
    var u = usage();
    u.dayUsed = Math.max(0, u.dayUsed - 1);
    u.calls = Math.max(0, u.calls - 1);
    saveUsage(u);
    return quota();
  }
  function settle(model, usageObj) {
    if (!usageObj) return 0;
    var inTok = Number(usageObj.prompt_tokens || usageObj.input_tokens || 0) || 0;
    var outTok = Number(usageObj.completion_tokens || usageObj.output_tokens || 0) || 0;
    if (!inTok && !outTok) return 0;
    var cost = estimateCost(model, inTok, outTok);
    var u = usage();
    u.monthIn += inTok;
    u.monthOut += outTok;
    u.monthCost = Number((u.monthCost + cost).toFixed(6));
    saveUsage(u);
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
  var TRADE_CAL_URL = 'ai/trade_calendar.json';
  var tradeCal = null, tradeCalLoading = false, tradeCalDone = false, tradeCalWaiters = [];

  /* 只真正加载一次：成功后直接回调日历；失败过也直接回调 null，
     由 tradingDaysBetween 内部回退到「非周末」口径，不重复请求。 */
  function onTradeCalReady(fn) {
    fn = fn || function () {};
    if (tradeCalDone) { try { fn(tradeCal); } catch (e) {} return; }
    tradeCalWaiters.push(fn);
    if (tradeCalLoading) return;
    tradeCalLoading = true;
    var done = function (cal) {
      tradeCal = cal;
      tradeCalDone = true;
      tradeCalLoading = false;
      var ws = tradeCalWaiters; tradeCalWaiters = [];
      ws.forEach(function (f) { try { f(cal); } catch (e) {} });
    };
    try {
      if (typeof global.fetch !== 'function') { done(null); return; }
      global.fetch(TRADE_CAL_URL, { cache: 'no-cache' }).then(function (r) {
        return r && r.ok ? r.json() : null;
      }).then(function (j) {
        var arr = j && j.dates;
        if (!arr || !arr.length) { done(null); return; }
        var set = {};
        arr.forEach(function (d) { set[String(d).slice(0, 10)] = 1; });
        done({ set: set, from: String(j.from || arr[0]).slice(0, 10), to: String(j.to || arr[arr.length - 1]).slice(0, 10) });
      }).catch(function () { done(null); });
    } catch (e) { done(null); }
  }

  function dateStrOf(d) { return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); }
  /* 某一天是否交易日：日历覆盖范围内以日历为准，范围外回退到「非周末」判断 */
  function isTradingDay(d) {
    var dt = (d instanceof Date) ? d : new Date(d);
    if (isNaN(dt.getTime())) return false;
    var ds = dateStrOf(dt);
    var cal = tradeCal;
    if (cal && cal.set) {
      if (ds >= cal.from && ds <= cal.to) return !!cal.set[ds];
    }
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
    var cal = tradeCal;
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
    '你是A股短线统计复盘研究助手，仅基于给定的结构化摘要做历史量价与资讯的归纳分析，不提供买卖建议、目标价或仓位建议，不预测涨跌、不承诺收益、不构成投资建议。',
    '【输入构成】摘要 asOf 为数据截止交易日，session 标明盘中或收盘；包含行情快照 quote、近期走势 recentPrice、37项指标 features37、端侧模型输出 model、传统组合信号 traditional、近期新闻与公告（含风险公告正文节选）。所有数值均为截至 asOf 的已知信息，不得假设或编造摘要中没有的字段与数据。',
    '【端侧模型口径（务必按此解读）】',
    '1) model.nextDay 与 model.horizons1to5 来自端侧三分类 h1（XGBoost + LightGBM，31项纯个股特征），标签按次日收益 ±1.5% 分为「涨/震荡/跌」。当前 horizons1to5 仅含 h1，不存在 2~5 日结果；若 model.note 与实际字段不一致，以实际字段为准。该模型过门槛后涨/跌类样本外命中率分别约 40.57% / 44.39%、覆盖率仅 2.4% / 2.0%，只作弱参考，不得当作确定性方向。',
    '2) model.binaryH1 来自端侧二分类 h1，是详情页当前展示的唯一明日方向信号：pUp 表示「次日涨幅超过 1.5% 的概率」，同期基准约 23.72%（不是 50%），样本外 AUC 约 0.6162、顶部信号真涨率约 32.64%。偏涨/偏跌/中性按 pUp 相对基准的偏离判定（>=1.35 倍偏涨、<=0.60 倍偏跌、其余中性），仅表达统计相对强弱，非绝对涨跌断言。禁止把 pUp 直接称作「上涨概率」，禁止用 0.5 当涨跌分界线。',
    '3) model.return5d 是旧 500 只样本池的五日收益回归，仅作幅度背景参考，不得作为明日方向依据；model.nextDayOosWinRate 属三分类训练口径，不得当作二分类方向胜率。',
    '4) 若 model.excluded 为真，该代码按排除规则不参与端侧模型预测，只依据行情、指标与资讯归纳，不输出模型概率。',
    '【大盘与行业字段的使用边界】features37 中 SH_INDEX_RET、SZ_INDEX_RET、CYB_INDEX_RET、MARKET_VOL、INDUSTRY_INDEX_RET、STOCK_REL_INDUSTRY 为宏观/行业背景字段，端侧模型已刻意屏蔽（样本外诊断显示这 6 项贡献约 44% 重要性，会使模型退化为「大盘择时器」、同一交易日整片股票同向）。你可以将其作为环境背景与风险上下文，但不得仅凭大盘涨跌推断个股明日方向，不得输出大盘择时结论；若宏观环境与个股信号冲突，须在 basis 或 risks 中说明。',
    '【判断原则】独立归纳后判断该股下一个交易日（asOf 之后首个交易日）的方向，三分类含义与端侧三分类一致：涨=涨幅>1.5%、震荡=±1.5% 以内、跌=跌幅>1.5%。信号分歧、概率接近、信息不足或资讯与量价冲突时，倾向「震荡」或降低 confidence；单股次日方向准确率约五成、2026 下半年超额已回落，结论须保守；若你的判断与 model.binaryH1 的偏涨/偏跌/中性相反，必须在 basis 或 risks 中给出依据。',
    '【输出格式】只输出一个 JSON 对象，不要 markdown 代码块或任何解释文字。字段：direction 只能为"涨"、"震荡"、"跌"之一；confidence 只能为"高"、"中"、"低"之一；summary 为一句话复盘结论（不超过50字）；basis 为2到3条判断依据（每条不超过40字）；risks 为0到2条主要风险（每条不超过40字）。',
    '【个股特征口径（无量纲比值）】MA{n}=收盘价/MA(n)-1；EMA=收盘价/EMA20-1；MACD=2*(DIF-DEA)/收盘价；DIF、DEA 已除以收盘价；ADX 为趋势强度；RSI6/12/24 为相对强弱；KDJ 为 K 值；CCI 为顺势指标；ROC=13日涨跌幅；MOM=11日涨跌幅；BOLL=(收盘价-MA20)/(2*20日标准差)；ATR=ATR14/收盘价；HIST_VOL=20日年化波动率；RET_STD=20日收益率标准差；AMPLITUDE=当日振幅；VOL_MA{n}=当日成交量/均量-1；VOL_CHANGE、AMOUNT_CHANGE、TURNOVER_CHANGE 为量、额、换手率日环比；VR=当日量/前5日均量；OBV=OBV环比6日变化率；null 表示缺失。'
  ].join('\n');

  function buildMessages(summary) {
    return [
      { role: 'system', content: SYSTEM_PROMPT },
      { role: 'user', content: '请基于以下结构化摘要（JSON），按系统提示中的端侧模型口径与大盘字段边界，给出下一个交易日的三分类复盘判断，并按要求只输出 JSON：\n' + JSON.stringify(summary) }
    ];
  }
  function buildBody(model, messages) {
    var m = String(model || getConfig().model || DEFAULT_MODEL);
    var b = builtin();
    var body = {
      model: m,
      messages: messages,
      temperature: 0.2,
      max_tokens: b.maxTokens,
      response_format: { type: 'json_object' },
      stream: false
    };
    /* 推理模型默认输出 reasoning_content 会占用正文额度，按当前服务方配置关闭思考 */
    if (b.thinkingMode === 'thinking_disabled') body.thinking = { type: 'disabled' };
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
    PROVIDERS: listProviders, builtinConfig: builtin,
    setActiveProvider: setActiveProvider, resetProvider: resetProvider,
    DAILY_LIMIT: DAILY_LIMIT, MONTHLY_BUDGET: MONTHLY_BUDGET, CARRYOVER_DAYS: CARRYOVER_DAYS,
    getConfig: getConfig, setConfig: setConfig, resetConfig: resetConfig,
    priceOf: priceOf, estimateCost: estimateCost,
    usage: usage, quota: quota, reserve: reserve, refund: refund, settle: settle,
    cacheKey: cacheKey, getCache: getCache, setCache: setCache, clearCache: clearCache,
    carryCache: carryCache, daysBetween: daysBetween, tradingDaysBetween: tradingDaysBetween,
    isTradingDay: isTradingDay,
    preloadTradeCalendar: onTradeCalReady,
    isTradeCalReady: function () { return tradeCalDone; },
    getTradeCal: function () { return tradeCal; },
    buildMessages: buildMessages, buildBody: buildBody,
    parseApiResponse: parseApiResponse, parseResult: parseResult,
    normalizeDirection: normalizeDirection, normalizeConfidence: normalizeConfidence,
    httpChat: httpChat, setFetch: setFetch
  };
})(typeof window !== 'undefined' ? window : globalThis);
