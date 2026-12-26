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
  var CLASS_KEYS = ['down', 'flat', 'up'];

  /* ---------- 方案3：概率校准 ----------
     校准表随 manifest.calibration.byHorizon['target_h'] 下发（逐类 isotonic 折线）。
     训练侧拟合带 balanced 权重，避免把概率拉回真实先验导致全部判震荡。
     规范化只做一次并缓存；表非法时返回 null，推理走未校准原概率（降级不报错）。 */
  var calibCache = {};
  function calibFor(h) {
    var key = horizonKey(h);
    if (Object.prototype.hasOwnProperty.call(calibCache, key)) return calibCache[key];
    var m = state.manifest || {};
    var raw = ((m.calibration || {}).byHorizon || {})[key];
    var tables = raw ? global.ModelInfer.normalizeCalibration(raw, 3) : null;
    calibCache[key] = tables;
    return tables;
  }

  /* ---------- 方案1：max 概率门槛（按预测类别） ----------
     旧 margin>=0.5 口径样本外准确率仅 0.34（比随机差），已废弃。
     新口径取「融合并校准后最高一类的概率」，门槛按 跌/震荡/涨 分别标定。 */
  function gateFor(h, classIdx) {
    var d = (state.manifest || {}).decision || {};
    var byH = d.maxProbaThreshold || {};
    var t = byH[String(h)] || byH[h];
    var key = CLASS_KEYS[classIdx] || 'flat';
    var v = t && t[key];
    if (v == null || !isFinite(Number(v))) {
      var ov = (d.maxProbaOverall || {})[String(h)];
      v = ov == null ? 0.45 : ov;
    }
    return Number(v);
  }

  /* 该类过门槛后的样本外命中率与覆盖率（随包下发）。
     必须披露：震荡类过门槛后命中率显著高于基准，涨/跌类提升有限且覆盖极低，
     不能让「整体准确率高」被误读成「方向判断准」。缺失时返回 null，UI 不显示。 */
  function gateOos(h, classIdx) {
    var d = (state.manifest || {}).decision || {};
    var key = CLASS_KEYS[classIdx] || 'flat';
    var a = ((d.gateOosAcc || {})[String(h)] || {})[key];
    var c = ((d.gateOosCover || {})[String(h)] || {})[key];
    if (a == null || !isFinite(Number(a))) return null;
    return { acc: Number(a), cover: c == null ? null : Number(c), classKey: key };
  }

  function gateCaveat() {
    return ((state.manifest || {}).decision || {}).gateCaveat || '';
  }

  function argmaxLabel(proba) {
    if (!proba) return '';
    var best = 0;
    for (var i = 1; i < proba.length; i++) if (proba[i] > proba[best]) best = i;
    return DIR_LABELS[best] || '';
  }

  function argmaxIndex(proba) {
    var best = 0;
    for (var i = 1; i < proba.length; i++) if (proba[i] > proba[best]) best = i;
    return best;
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
    var dir = same ? x.dir : h1.argmax;
    /* 置信度：先看是否过 max 门槛（方案1）。不过门槛统一为「低」，
       过门槛后再按两模型领先幅度取较低档，避免「共振」被误读为确定性。 */
    var conf = same ? confLower(x.confidence, l.confidence) : '低';
    if (!h1.clear) conf = '低';
    return {
      horizon: 1,
      xgb: x,
      lgb: l,
      blend: { dir: h1.argmax, proba: b, top: Math.max.apply(null, b), margin: h1.margin },
      sameDirection: same,
      resonance: same ? '共振' : '分歧',
      direction: dir,
      directionFrom: same ? 'resonance' : 'blend',
      confidence: conf,
      /* 门槛判定：低于门槛时 UI 显示「信号不明确」，方向仅作倾向参考 */
      clear: !!h1.clear,
      gate: h1.threshold,
      maxProba: h1.maxProba,
      calibrated: !!h1.calibrated,
      signal: h1.clear ? dir : '信号不明确',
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

  /* ---------- 方案4：二分类「涨 vs 不涨」通道 ----------
     输出未来 h 日「收益超过阈值」的概率，用于同一交易日候选池内的相对强弱排序。
     实测排序能力显著强于绝对方向判断（h1 AUC 0.6074、每日 Top10% 上涨占比 0.3191 vs 基准 0.2384），
     因此本通道只给「相对分位」，不给买卖建议。 */
  function binaryInfo(manifest) {
    var b = manifest && manifest.binary;
    if (!b || !b.models) return null;
    var w = b.weights || {};
    return {
      horizons: (b.horizons || [1, 2, 3, 4, 5]).map(Number),
      upThreshold: Number(b.upThreshold == null ? 0.015 : b.upThreshold),
      weights: [Number(w.xgboost == null ? 0.5 : w.xgboost), Number(w.lightgbm == null ? 0.5 : w.lightgbm)],
      excludePrefixes: (b.excludePrefixes || (manifest.decision && manifest.decision.excludePrefixes) || []).map(String),
      quantileBins: Number(b.quantileBins || 5),
      models: b.models,
      oos: b.oos || {},
      note: b.note || ''
    };
  }

  /* 训练侧二分类用 class_weight=balanced，把正类权重放大了 (1-base)/base，
     模型输出的是「平衡先验」下的分数而非真实命中率（h1 平均 0.47，基准仅 0.237）。
     这里按训练先验换回真实概率：p_true = p / (p + (1-p) * (1-base)/base)。
     单调变换，不改变同日横截面排序；base 缺失时原样返回。 */
  function priorCorrect(p, o) {
    var base = o ? Number(o.baseHit) : NaN;
    if (!isFinite(p) || p <= 0 || p >= 1) return p;
    if (!(base > 0 && base < 1)) return p;
    var odds = (1 - base) / base;
    return p / (p + (1 - p) * odds);
  }

  /* 单只股票的二分类概率（多周期）。返回 { horizon: {pUp, pUpRaw, xgb, lgb} }
     pUp 为按训练先验校正后的真实概率口径，pUpRaw 保留模型原始输出备查。 */
  function runBinary(manifest, features, code, horizons) {
    var info = binaryInfo(manifest);
    if (!info) return Promise.resolve(null);
    if (isExcludedForPrefixes(info.excludePrefixes, code)) return Promise.resolve(null);
    var hs = (horizons && horizons.length ? horizons : info.horizons)
      .filter(function (h) { return info.horizons.indexOf(Number(h)) >= 0; });
    if (!hs.length) return Promise.resolve(null);
    var jobs = [];
    hs.forEach(function (h) {
      var kx = 'xgb_bin_t' + h, kl = 'lgb_bin_t' + h;
      if (!info.models[kx] || !info.models[kl]) return;
      jobs.push(Promise.all([loadModel(kx), loadModel(kl)]).then(function (ms) {
        var mi = global.ModelInfer;
        /* gbt-json-v1 的 predictOne 返回 sigmoid 后的 p(up) */
        var px = mi.predictOne(ms[0], features);
        var pl = mi.predictOne(ms[1], features);
        var wx = info.weights[0], wl = info.weights[1], s = wx + wl;
        if (!(s > 0)) { wx = 0.5; wl = 0.5; s = 1; }
        var o = (info.oos || {})[String(h)] || null;
        var raw = (wx * px + wl * pl) / s;
        return { horizon: Number(h), pUp: priorCorrect(raw, o), pUpRaw: raw,
          xgb: priorCorrect(px, o), lgb: priorCorrect(pl, o), xgbRaw: px, lgbRaw: pl };
      }));
    });
    if (!jobs.length) return Promise.resolve(null);
    return Promise.all(jobs).then(function (arr) {
      var out = { upThreshold: info.upThreshold, quantileBins: info.quantileBins, byHorizon: {}, oos: info.oos, note: info.note };
      arr.forEach(function (r) { out.byHorizon[String(r.horizon)] = r; });
      return out;
    });
  }

  /* ---------- 方案4/5：横截面分位排序 ----------
     把同一交易日的候选池按分数排序，给出百分位与分档（1=最强档）。
     分数可以是二分类 pUp（方案4）或回归预计收益率（方案5）。
     口径与训练侧 _daily_quantile_stats 一致：只在「同一天、同一池子」内比较，
     不跨日比较绝对数值。样本不足（<5）时不排序，避免小样本分位失真。 */
  function rankCrossSection(items, scoreKey, bins) {
    bins = Math.max(2, Number(bins) || 5);
    var list = (items || []).filter(function (it) {
      return it && isFinite(Number(it[scoreKey]));
    }).map(function (it) { return { ref: it, score: Number(it[scoreKey]) }; });
    var n = list.length;
    if (n < 5) {
      list.forEach(function (x) { x.ref.rank = null; x.ref.percentile = null; x.ref.bin = null; x.ref.rankN = n; });
      return { n: n, ranked: false, bins: bins };
    }
    list.sort(function (a, b) { return b.score - a.score; });
    list.forEach(function (x, i) {
      /* percentile：0~1，越大越强；第 1 名 = 1，末名 = 1/n */
      x.ref.rank = i + 1;
      x.ref.rankN = n;
      x.ref.percentile = (n - i) / n;
      x.ref.bin = Math.min(bins, Math.floor(i * bins / n) + 1);
    });
    return { n: n, ranked: true, bins: bins };
  }

  function isExcludedCode(manifest, code) {
    var prefixes = (manifest.decision && manifest.decision.excludePrefixes) || [];
    return prefixes.some(function (p) { return String(code).indexOf(String(p)) === 0; });
  }

  /* 北京时间（东八区）「墙上时间」，与 TradeCal.bjNow 同一口径；
     设备不在东八区时也能正确判断 A 股交易时段与交易日。 */
  function bjNowDate() {
    var n = new Date();
    return new Date(n.getTime() + (n.getTimezoneOffset() + 480) * 60000);
  }

  /* 北京时间是否处于 A 股交易时段（不含节假日判断，仅用于盘中数据标识） */
  function inTradingSession() {
    var d = bjNowDate(), day = d.getDay(), t = d.getHours() * 60 + d.getMinutes();
    if (day === 0 || day === 6) return false;
    return (t >= 570 && t <= 690) || (t >= 780 && t <= 900);
  }

  function localDateStr() {
    var d = bjNowDate(), p = function (n) { return n < 10 ? '0' + n : '' + n; };
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate());
  }

  function runOneHorizon(h, features, decision) {
    return Promise.all([loadModel('xgb_t' + h), loadModel('lgb_t' + h)]).then(function (models) {
      var mi = global.ModelInfer;
      var pxRaw = mi.predictProba(models[0], features);
      var plRaw = mi.predictProba(models[1], features);
      /* 方案3：先按权重融合，再逐类 isotonic 校准（与训练侧 _apply_calibrators 顺序一致） */
      var rawProba = blendFrom(pxRaw, plRaw, weightsFor(h));
      var tables = calibFor(h);
      var proba = tables ? mi.calibrate(rawProba, tables) : rawProba;
      var calibrated = !!tables;
      var mg = mi.margin(proba);
      var active = (decision.activeHorizons || []).indexOf(h) >= 0;
      var idx = argmaxIndex(proba);
      var top = DIR_LABELS[idx] || '';
      var topProb = proba[idx];
      /* 方案1：门槛按预测类别取，用 max(p) 而非 margin */
      var gate = gateFor(h, idx);
      var clear = topProb >= gate;
      return {
        horizon: h,
        proba: proba,
        rawProba: rawProba,
        calibrated: calibrated,
        pDown: proba[0], pFlat: proba[1], pUp: proba[2],
        margin: mg,
        /* 兼容旧字段：threshold 现指 max 概率门槛（不再是 margin 门槛） */
        threshold: gate,
        gateMode: 'max_proba',
        maxProba: topProb,
        classIndex: idx,
        classKey: CLASS_KEYS[idx],
        /* 该类过门槛后的样本外命中率/覆盖率，供 UI 如实标注方向类的局限 */
        gateOos: gateOos(h, idx),
        argmax: top,
        aboveThreshold: clear,
        xgb: modelView(pxRaw),
        lgb: modelView(plRaw),
        active: active,
        /* 低于门槛：仍给出概率最高一类，但明确标注「信号不明确」，不当作方向结论 */
        signal: clear ? (top || '—') : '信号不明确',
        lean: top,
        clear: clear,
        passed: active && clear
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
      binary: null,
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
        jobs.push(runBinary(manifest, features, code, horizons));
        /* 仅当未勾选 1 日时才追加 h=1 任务，避免占位 null 打乱 pop 顺序 */
        if (needH1) jobs.push(runOneHorizon(1, features, manifest.decision));
        return Promise.all(jobs).then(function (all) {
          var h1Extra = needH1 ? all.pop() : null;
          var binary = all.pop();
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
            binary: binary,
            decision: manifest.decision,
            featureVersion: manifest.featureVersion,
            training: manifest.training || null,
            generatedAt: new Date().toISOString()
          };
        });
      });
    });
  }

  /* 批量相对强弱排序（方案4 二分类分位 + 方案5 回归分位）。
     items: [{ secid, rows? }]；同一交易日候选池内比较，串行执行避免同时占用过多内存。
     返回 { date, n, items:[{secid, code, name, pUp, ret5, rank, percentile, bin, ...}], oos }
     仅作统计学习的相对强弱参考，不构成投资建议、不承诺收益。 */
  function rankBatch(items, options) {
    options = options || {};
    var h = Number(options.horizon || 1);
    var bins = Number(options.bins || 0);
    return init().then(function (manifest) {
      var binfo = binaryInfo(manifest);
      bins = bins || (binfo ? binfo.quantileBins : 5);
      var out = [];
      var seq = Promise.resolve();
      (items || []).forEach(function (it) {
        seq = seq.then(function () {
          var secid = it.secid;
          var code = codeOf(secid);
          if (isExcludedCode(manifest, code)) return null;
          var rowsP = (it.rows && it.rows.length) ? Promise.resolve(it.rows)
            : (global.API && global.API.getKline ? global.API.getKline(secid, KLINE_LIMIT) : Promise.resolve(null));
          return rowsP.then(function (rows) {
            if (!rows || rows.length < MIN_ROWS) return null;
            var features = global.FeatureEngine.computeFeatures(rows, state.market, code);
            return Promise.all([
              runBinary(manifest, features, code, [h]),
              runReturn(manifest, features, code)
            ]).then(function (arr) {
              var b = arr[0], rg = arr[1];
              var bh = b && b.byHorizon ? b.byHorizon[String(h)] : null;
              return {
                secid: secid, code: code, name: it.name || '',
                date: rows[rows.length - 1].date,
                pUp: bh ? bh.pUp : null,
                ret5: rg && isFinite(Number(rg.value)) ? Number(rg.value) : null,
                rank: null, percentile: null, bin: null
              };
            });
          }).catch(function () { return null; });
        }).then(function (r) { if (r) out.push(r); });
      });
      return seq.then(function () {
        /* 只对同一交易日的样本排序：跨日绝对数值不可比 */
        var dates = {};
        out.forEach(function (r) { dates[r.date] = (dates[r.date] || 0) + 1; });
        var mainDate = Object.keys(dates).sort(function (a, b) { return dates[b] - dates[a]; })[0] || '';
        var same = out.filter(function (r) { return r.date === mainDate; });
        var pRank = rankCrossSection(same, 'pUp', bins);
        /* 回归分位另存一份，避免覆盖二分类排名 */
        var regItems = same.map(function (r) { return { ret5: r.ret5 }; });
        var rRank = rankCrossSection(regItems, 'ret5', bins);
        same.forEach(function (r, i) {
          r.retRank = regItems[i].rank;
          r.retPercentile = regItems[i].percentile;
          r.retBin = regItems[i].bin;
        });
        out.forEach(function (r) { if (r.date !== mainDate) { r.rank = null; r.percentile = null; r.bin = null; } });
        return {
          date: mainDate, horizon: h, n: out.length,
          ranked: pRank.ranked, regRanked: rRank.ranked, bins: bins,
          upThreshold: binfo ? binfo.upThreshold : null,
          items: out.slice().sort(function (a, b) {
            if (a.rank == null) return 1;
            if (b.rank == null) return -1;
            return a.rank - b.rank;
          }),
          oos: binfo ? (binfo.oos[String(h)] || null) : null,
          note: '相对强弱排序仅在同一交易日候选池内比较，分位靠前不代表一定上涨；'
            + '模型基于历史量价统计，不构成投资建议、不承诺收益。'
        };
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

  function binary() {
    return state.manifest ? binaryInfo(state.manifest) : null;
  }
  function calibration() {
    return state.manifest ? (state.manifest.calibration || null) : null;
  }

  global.AIEngine = {
    init: init, run: run, getStatus: getStatus, loadModel: loadModel,
    decision: decision, training: training, regression: regression,
    binary: binary, calibration: calibration,
    gateOos: gateOos, gateCaveat: gateCaveat,
    rankBatch: rankBatch, rankCrossSection: rankCrossSection,
    KLINE_LIMIT: KLINE_LIMIT, MIN_ROWS: MIN_ROWS
  };
})(typeof window !== 'undefined' ? window : globalThis);
