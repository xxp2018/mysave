/* ai-engine.js — 端侧 AI 统计推演编排：加载模型 → 计算特征 → 融合概率 → 输出观察信号。
   所有计算在 WebView 本地完成；不上传行情、不联网调用模型服务。 */
(function (global) {
  'use strict';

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

  function loadModel(key) {
    if (state.cache[key]) return state.cache[key];
    state.cache[key] = fetchJson(modelFile(key)).then(function (model) {
      return global.ModelInfer.validate(model);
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

  function runOneHorizon(h, features, decision) {
    return Promise.all([loadModel('xgb_t' + h), loadModel('lgb_t' + h)]).then(function (models) {
      var px = global.ModelInfer.predictProba(models[0], features);
      var pl = global.ModelInfer.predictProba(models[1], features);
      var proba = global.ModelInfer.blendProba(models, features, weightsFor(h));
      var mg = global.ModelInfer.margin(proba);
      var active = (decision.activeHorizons || []).indexOf(h) >= 0;
      var threshold = Number(decision.marginThreshold || 0.5);
      var passed = active && mg >= threshold;
      return {
        horizon: h,
        proba: proba,
        pDown: proba[0], pFlat: proba[1], pUp: proba[2],
        margin: mg,
        threshold: threshold,
        argmax: argmaxLabel(proba),
        xgb: modelView(px),
        lgb: modelView(pl),
        active: active,
        /* 非观察周期（h=1/2/3）仅展示概率，不叫「未触发」，避免误读为模型看空 */
        signal: passed ? '统计观察' : (active ? '未触发' : '仅展示概率'),
        passed: passed
      };
    });
  }

  function run(secid, options) {
    options = options || {};
    return init().then(function (manifest) {
      // 已持有日K时直接复用（详情页），避免重复请求
      var rowsPromise = (options.rows && options.rows.length)
        ? Promise.resolve(options.rows)
        : (global.API && typeof global.API.getKline === 'function'
            ? global.API.getKline(secid, 260)
            : Promise.reject(new Error('行情接口未加载')));
      return rowsPromise.then(function (rows) {
        if (!rows || rows.length < 130) throw new Error('历史 K 线不足（需至少 130 根）');
        var features = global.FeatureEngine.computeFeatures(rows, state.market);
        var code = codeOf(secid);
        var horizons = options.horizons || manifest.decision.activeHorizons || [4, 5];
        var excluded = (manifest.decision.excludePrefixes || []).some(function (p) { return code.indexOf(p) === 0; });
        return Promise.all(horizons.map(function (h) {
          return runOneHorizon(h, features, manifest.decision).then(function (r) {
            if (excluded) { r.excluded = true; r.signal = '不参与'; r.passed = false; }
            return r;
          });
        })).then(function (results) {
          return {
            secid: secid,
            code: code,
            date: rows[rows.length - 1].date,
            rows: rows.length,
            features: features,
            horizons: results,
            decision: manifest.decision,
            featureVersion: manifest.featureVersion,
            generatedAt: new Date().toISOString()
          };
        });
      });
    });
  }

  function getStatus() {
    return { ready: state.ready, models: Object.keys(state.cache), manifest: state.manifest };
  }

  global.AIEngine = { init: init, run: run, getStatus: getStatus, loadModel: loadModel };
})(typeof window !== 'undefined' ? window : globalThis);
