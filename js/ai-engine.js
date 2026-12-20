/* ai-engine.js — 端侧 AI 统计推演编排：加载模型 → 计算特征 → 融合概率 → 输出预测方向。
   所有计算在 WebView 本地完成；不上传行情、不联网调用模型服务。 */
(function (global) {
  'use strict';

  /* 端侧特征需要足够长的历史窗口预热：OBV 为累计量、EMA/ADX/RSI24 有较长预热期，
     窗口过短（如 260 根）会让特征相对训练口径偏移并导致信号翻转。请求 1500 根；
     备源（腾讯）上限 640 根，实际根数会写在结果 rows 中。 */
  var KLINE_LIMIT = 1500;
  var MIN_ROWS = 260;

  var state = {
    ready: false,
    manifest: null,
    market: null,
    cache: {}
  };

  function fetchJson(url) {
    return fetch(url, { cache: 'no-store' }).then(function (res) {
      if (!res || !res.ok) throw new Error('资源加载失败: ' + url);
      return res.json();
    });
  }

  function init() {
    if (state.ready) return Promise.resolve(state.manifest);
    if (state._init) return state._init;
    state._init = Promise.all([
      fetchJson('./models/manifest.json'),
      fetchJson('./ai/index_snapshot.json')
    ]).then(function (arr) {
      state.manifest = arr[0];
      state.market = arr[1];
      state.ready = true;
      return state.manifest;
    }).catch(function (err) {
      state._init = null;
      throw err;
    });
    return state._init;
  }

  function modelFile(key) {
    if (!state.manifest || !state.manifest.models[key]) throw new Error('未知模型: ' + key);
    return './models/' + state.manifest.models[key].file;
  }

  /* 加载并编译模型（compile 内部校验一次并把树结构转为 TypedArray，原始树对象随后释放） */
  function loadModel(key) {
    if (state.cache[key]) return state.cache[key];
    state.cache[key] = fetchJson(modelFile(key)).then(function (model) {
      global.ModelInfer.compile(model);
      return model;
    }).catch(function (err) {
      delete state.cache[key];
      throw err;
    });
    return state.cache[key];
  }

  function codeOf(secid) {
    var p = String(secid || '').split('.');
    return p.length > 1 ? p[1] : p[0];
  }

  function horizonKey(h) { return 'target_' + h; }

  function weightsFor(h) {
    var m = state.manifest || {};
    var w = (m.weightsByHorizon || {})[horizonKey(h)] || m.defaultWeights || {};
    return [Number(w.xgboost || w.xgb || 0.5), Number(w.lightgbm || w.lgb || 0.5)];
  }

  var DIR_LABELS = ['跌', '震荡', '涨'];

  function argmaxLabel(proba) {
    if (!proba) return '';
    var best = 0;
    for (var i = 1; i < proba.length; i++) if (proba[i] > proba[best]) best = i;
    return DIR_LABELS[best] || '';
  }

  function modelView(proba) {
    return {
      proba: proba,
      pDown: proba[0], pFlat: proba[1], pUp: proba[2],
      margin: proba[2] - proba[0],
      argmax: argmaxLabel(proba)
    };
  }

  /* 置信度分档：按「最高概率 - 次高概率」（领先幅度）划分，高 >=10pp、中 5~10pp、低 <5pp */
  var CONF_RANK = { '低': 0, '中': 1, '高': 2 };
  function confLevel(lead) { return lead >= 0.10 ? '高' : (lead >= 0.05 ? '中' : '低'); }
  function confLower(a, b) { return CONF_RANK[a] <= CONF_RANK[b] ? a : b; }

  /* 下个交易日预测（固定 h=1）：两模型各自方向/概率/置信度 + 融合方向 + 共振/分歧判定。
     共振 = 两模型 argmax 相同；分歧 = 不同（综合方向取融合概率最高，置信度统一为低）。 */
  function nextDayFrom(h1, weights) {
    function side(v) {
      var sorted = v.proba.slice().sort(function (a, b) { return b - a; });
      var lead = sorted[0] - sorted[1];
      return { dir: v.argmax, proba: v.proba, top: sorted[0], lead: lead, confidence: confLevel(lead) };
    }
    var x = side(h1.xgb), l = side(h1.lgb);
    var same = x.dir === l.dir;
    var b = h1.proba;
    return {
      horizon: 1,
      xgb: x,
      lgb: l,
      blend: { dir: h1.argmax, proba: b, top: Math.max.apply(null, b), margin: h1.margin },
      sameDirection: same,
      resonance: same ? '共振' : '分歧',
      direction: same ? x.dir : h1.argmax,
      directionFrom: same ? 'resonance' : 'blend',
      confidence: same ? confLower(x.confidence, l.confidence) : '低',
      weights: weights
    };
  }

  /* 按融合权重直接加权已算好的两个模型概率，避免再次推理 */
  function blendFrom(px, pl, weights) {
    var wx = Number(weights[0]) || 0, wl = Number(weights[1]) || 0;
    var wsum = wx + wl;
    if (!(wsum > 0)) { wx = 0.5; wl = 0.5; wsum = 1; }
    var out = [];
    for (var c = 0; c < px.length; c++) out.push((wx * px[c] + wl * (pl[c] || 0)) / wsum);
    var total = 0;
    for (var i = 0; i < out.length; i++) total += out[i];
    if (total > 0) for (var j = 0; j < out.length; j++) out[j] = out[j] / total;
    return out;
  }

  /* 五日收益回归模型配置（manifest.regression，可选；缺失时返回 null，旧清单降级不显示） */
  function regressionInfo(manifest) {
    var r = manifest && manifest.regression;
    if (!r || !r.models) return null;
    var w = r.weights || {};
    return {
      horizon: Number(r.horizon || 5),
      target: r.target || ('ret_' + Number(r.horizon || 5)),
      weights: [Number(w.xgboost == null ? 0.5 : w.xgboost), Number(w.lightgbm == null ? 0.5 : w.lightgbm)],
      excludePrefixes: (r.excludePrefixes || (manifest.decision && manifest.decision.excludePrefixes) || []).map(String),
      models: r.models,
      clip: r.clip == null ? null : Number(r.clip),
      note: r.note || ''
    };
  }

  function isExcludedForPrefixes(prefixes, code) {
    return (prefixes || []).some(function (p) { return String(code).indexOf(String(p)) === 0; });
  }

  /* 回归推理：xgb_ret5 / lgb_ret5 各自输出预计收益率，按清单权重加权融合。
     仅在端侧清单声明 regression 且代码不在排除前缀时执行；结果 { horizon, target, value, xgb, lgb, weights, clip, active }。 */
  function runReturn(manifest, features, code) {
    var info = regressionInfo(manifest);
    if (!info) return Promise.resolve(null);
    if (isExcludedForPrefixes(info.excludePrefixes, code)) return Promise.resolve(null);
    /* 固定顺序：xgb_* 在前、lgb_* 在后，与 weights [xgb, lgb] 对应 */
    var keys = Object.keys(info.models).sort(function (a, b) {
      var ra = /^lgb/i.test(a) ? 1 : 0, rb = /^lgb/i.test(b) ? 1 : 0;
      return ra - rb;
    });
    if (!keys.length) return Promise.resolve(null);
    return Promise.all(keys.map(function (k) { return loadModel(k); })).then(function (models) {
      var mi = global.ModelInfer;
      var vals = models.map(function (m, i) { return mi.predictValue(m, features); });
      var wsum = 0, out = 0;
      vals.forEach(function (v, i) { var w = Number(info.weights[i]) || 0; out += w * v; wsum += w; });
      var value = wsum > 0 ? out / wsum : (vals[0] || 0);
      return {
        horizon: info.horizon,
        target: info.target,
        value: value,
        xgb: vals[0],
        lgb: vals.length > 1 ? vals[1] : null,
        weights: info.weights,
        clip: info.clip,
        note: info.note,
        active: true
      };
    });
  }

  function isExcludedCode(manifest, code) {
    var prefixes = (manifest.decision && manifest.decision.excludePrefixes) || [];
    return prefixes.some(function (p) { return String(code).indexOf(String(p)) === 0; });
  }

  /* 本地时间是否处于 A 股交易时段（不含节假日判断，仅用于盘中数据标识） */
  function inTradingSession() {
    var d = new Date(), day = d.getDay(), t = d.getHours() * 60 + d.getMinutes();
    if (day === 0 || day === 6) return false;
    return (t >= 570 && t <= 690) || (t >= 780 && t <= 900);
  }

  function localDateStr() {
    var d = new Date(), p = function (n) { return n < 10 ? '0' + n : '' + n; };
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate());
  }

  function runOneHorizon(h, features, decision) {
    return Promise.all([loadModel('xgb_t' + h), loadModel('lgb_t' + h)]).then(function (models) {
      var mi = global.ModelInfer;
      var px = mi.predictProba(models[0], features);
      var pl = mi.predictProba(models[1], features);
      var proba = blendFrom(px, pl, weightsFor(h));
      var mg = mi.margin(proba);
      var active = (decision.activeHorizons || []).indexOf(h) >= 0;
      var threshold = Number(decision.marginThreshold || 0.5);
      var top = argmaxLabel(proba);
      /* 1～5 日全部直接输出预测方向（融合概率最高的一类）；阈值只作参考提示，不再阻断输出 */
      return {
        horizon: h,
        proba: proba,
        pDown: proba[0], pFlat: proba[1], pUp: proba[2],
        margin: mg,
        threshold: threshold,
        argmax: top,
        aboveThreshold: mg >= threshold,
        xgb: modelView(px),
        lgb: modelView(pl),
        active: active,
        signal: top || '—',
        passed: active && mg >= threshold
      };
    });
  }

  /* 被排除代码（如 920 北交所）：不推理、不给方向，明确标注不参与预测 */
  function excludedResult(secid, code, rows, horizons, manifest, intraday) {
    var decision = manifest.decision;
    var threshold = Number(decision.marginThreshold || 0.5);
    var results = horizons.map(function (h) {
      var active = (decision.activeHorizons || []).indexOf(h) >= 0;
      return {
        horizon: h,
        excluded: true,
        proba: null,
        pDown: null, pFlat: null, pUp: null,
        margin: null,
        threshold: threshold,
        argmax: '',
        aboveThreshold: false,
        xgb: null,
        lgb: null,
        active: active,
        signal: '不参与',
        passed: false
      };
    });
    return {
      secid: secid,
      code: code,
      date: rows[rows.length - 1].date,
      rows: rows.length,
      excluded: true,
      intraday: !!intraday,
      features: null,
      horizons: results,
      nextDay: null,
      regression: null,
      decision: decision,
      featureVersion: manifest.featureVersion,
      training: manifest.training || null,
      generatedAt: new Date().toISOString()
    };
  }

  function run(secid, options) {
    options = options || {};
    return init().then(function (manifest) {
      // 已持有日K时直接复用（详情页），避免重复请求
      var rowsPromise = (options.rows && options.rows.length)
        ? Promise.resolve(options.rows)
        : (global.API && typeof global.API.getKline === 'function'
            ? global.API.getKline(secid, KLINE_LIMIT)
            : Promise.reject(new Error('行情接口未加载')));
      return rowsPromise.then(function (rows) {
        if (!rows || !rows.length) throw new Error('历史 K 线为空');
        var code = codeOf(secid);
        var horizons = (options.horizons || manifest.decision.activeHorizons || [1, 2, 3, 4, 5]).slice().sort(function (a, b) { return a - b; });
        var lastDate = rows[rows.length - 1].date;
        var intraday = inTradingSession() && lastDate === localDateStr();
        /* 被排除代码（920）不做推理，不要求预热窗口长度 */
        if (isExcludedCode(manifest, code)) {
          return excludedResult(secid, code, rows, horizons, manifest, intraday);
        }
        if (rows.length < MIN_ROWS) throw new Error('历史 K 线不足（需至少 ' + MIN_ROWS + ' 根）');
        var features = global.FeatureEngine.computeFeatures(rows, state.market, code);
        /* 下个交易日预测固定用 h=1：若用户未勾选 1 日也单独计算一次（不并入 horizons 列表） */
        var needH1 = horizons.indexOf(1) < 0;
        var jobs = horizons.map(function (h) { return runOneHorizon(h, features, manifest.decision); });
        jobs.push(runReturn(manifest, features, code));
        /* 仅当未勾选 1 日时才追加 h=1 任务，避免占位 null 打乱 pop 顺序 */
        if (needH1) jobs.push(runOneHorizon(1, features, manifest.decision));
        return Promise.all(jobs).then(function (all) {
          var h1Extra = needH1 ? all.pop() : null;
          var regression = all.pop();
          var results = all;
          var h1 = h1Extra || results.filter(function (x) { return x.horizon === 1; })[0] || null;
          return {
            secid: secid,
            code: code,
            date: lastDate,
            rows: rows.length,
            excluded: false,
            intraday: intraday,
            features: features,
            horizons: results,
            nextDay: h1 ? nextDayFrom(h1, weightsFor(1)) : null,
            regression: regression,
            decision: manifest.decision,
            featureVersion: manifest.featureVersion,
            training: manifest.training || null,
            generatedAt: new Date().toISOString()
          };
        });
      });
    });
  }

  function getStatus() {
    return { ready: state.ready, models: Object.keys(state.cache), manifest: state.manifest };
  }
  function decision() {
    return state.manifest ? state.manifest.decision : null;
  }
  function training() {
    return state.manifest ? (state.manifest.training || null) : null;
  }

  function regression() {
    return state.manifest ? regressionInfo(state.manifest) : null;
  }

  global.AIEngine = {
    init: init, run: run, getStatus: getStatus, loadModel: loadModel,
    decision: decision, training: training, regression: regression,
    KLINE_LIMIT: KLINE_LIMIT, MIN_ROWS: MIN_ROWS
  };
})(typeof window !== 'undefined' ? window : globalThis);
