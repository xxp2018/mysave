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

  var PROMPT_VERSION = 'llm-judge-v1';
  var DEFAULT_MODEL = BUILTIN_MODEL || FALLBACK_MODEL;
  var API_BASE = BUILTIN_API_BASE || FALLBACK_API_BASE;
  var DAILY_LIMIT = 20;          // 每设备每日调用次数上限（缓存命中不计；重新生成计 1 次）
  var MONTHLY_BUDGET = 100;      // 每月 token 预算（元人民币，按 token 估算累加，超限停止调用）
  var CACHE_KEEP_DAYS = 90;      // 缓存保留天数
  var CACHE_MAX = 200;           // 缓存条数上限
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

  /* ---------- 提示词 ---------- */
  var SYSTEM_PROMPT = [
    '你是A股短线量化研究助手。用户会给你一只A股截至某交易日的结构化摘要，包含：行情快照；端侧XGBoost / LightGBM三分类模型对下个交易日及未来1~5个交易日的涨/震荡/跌概率、两模型共振或分歧；五日收益回归模型的预计涨跌幅；37项技术指标；传统综合加权评分；近期新闻标题与公告标题（含风险类公告正文节选）。',
    '请综合全部信息，独立判断该股下一个交易日（摘要 asOf 之后的首个交易日）的涨跌方向（三分类：涨、震荡、跌），并只输出一个 JSON 对象，不要输出 markdown 代码块或任何解释文字。',
    'JSON 字段要求：direction 只能是"涨"、"震荡"、"跌"之一；confidence 只能是"高"、"中"、"低"之一；summary 为一句话结论（不超过50字）；basis 为2到3条判断依据（每条不超过40字）；risks 为0到2条主要风险（每条不超过40字）。',
    '判断原则：模型信号分歧、概率接近或信息不足时，倾向"震荡"或降低 confidence；新闻公告与量价、模型信号冲突时须在 basis 或 risks 中说明；不要编造摘要中没有的数据。',
    '特征口径（均为无量纲比值）：MA{n}=收盘价/MA(n)-1；EMA=收盘价/EMA20-1；MACD=2*(DIF-DEA)/收盘价；DIF、DEA 已除以收盘价；ADX 为趋势强度；RSI6/12/24 为相对强弱；KDJ 为 K 值；CCI 为顺势指标；ROC=13日涨跌幅；MOM=11日涨跌幅；BOLL=(收盘价-MA20)/(2*20日标准差)；ATR=ATR14/收盘价；HIST_VOL=20日收益率标准差*√252（年化波动率）；RET_STD=20日收益率标准差；AMPLITUDE=当日振幅；VOL_MA{n}=当日成交量/均量-1；VOL_CHANGE、AMOUNT_CHANGE、TURNOVER_CHANGE 为成交量、成交额、换手率日环比；VR=当日量/前5日均量；OBV=OBV环比6日变化率；SH/SZ/CYB_INDEX_RET 为上证/深证/创业板当日涨跌幅；MARKET_VOL 为市场20日年化波动率；INDUSTRY_INDEX_RET 为所属行业当日涨跌幅；STOCK_REL_INDUSTRY 为个股相对行业超额收益；null 表示缺失。'
  ].join('\n');

  function buildMessages(summary) {
    return [
      { role: 'system', content: SYSTEM_PROMPT },
      { role: 'user', content: '请基于以下结构化摘要（JSON），给出下一个交易日的涨跌方向判断，并按要求只输出 JSON：\n' + JSON.stringify(summary) }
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
    DAILY_LIMIT: DAILY_LIMIT, MONTHLY_BUDGET: MONTHLY_BUDGET,
    getConfig: getConfig, setConfig: setConfig, resetConfig: resetConfig,
    priceOf: priceOf, estimateCost: estimateCost,
    usage: usage, quota: quota, reserve: reserve, refund: refund, settle: settle,
    cacheKey: cacheKey, getCache: getCache, setCache: setCache, clearCache: clearCache,
    buildMessages: buildMessages, buildBody: buildBody,
    parseApiResponse: parseApiResponse, parseResult: parseResult,
    normalizeDirection: normalizeDirection, normalizeConfidence: normalizeConfidence,
    httpChat: httpChat, setFetch: setFetch
  };
})(typeof window !== 'undefined' ? window : globalThis);
