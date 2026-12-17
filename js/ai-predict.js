/* ============ ai-predict.js — XGBoost AI 预测（离线） ============
 * 与 F:\xgboost_train\train_ai_models.py 严格同一口径：
 *   1) 按 time 升序；2) 过滤 result 非 redBig/blueBig 的期；
 *   3) 在过滤序列上算 lag/rolling（std 为样本标准差 ddof=1）；
 *   4) NaN 填 0；5) 特征顺序按 meta.feature_cols。
 * 4 个模型：size(红大/蓝大)、u6(是否终极6)、blueodd(蓝奇偶)、redodd(红奇偶)。
 * 命中校验沿用与 Predict.settle 完全相同的 pending.afterIndex 机制。
 */
(function (global) {
  'use strict';

  var Store = global.Store;
  var MODEL_DIR = 'ai-models/';
  var LS_KEY = 'datamonitor.ai.models.v1';   // 用户导入的模型包

  var meta = null;              // {feature_cols, models}
  var models = {};              // {size, u6, blueodd, redodd} 精简模型
  var ready = false;
  var lastError = '';
  var loading = null;

  var LAGS = [1, 2, 3, 5, 10, 20];
  var ROLLS = [3, 5, 10, 20];

  function log(tag) {
    if (global.console && console.info) console.info('[AIPredict]', tag);
  }

  /** 读取 JSON（Relative to App root，Capacitor assets/public 下可用） */
  function fetchJSON(url) {
    return fetch(url).then(function (r) {
      if (!r.ok) throw new Error('HTTP ' + r.status + ' ' + url);
      return r.json();
    });
  }

  /** 加载默认模型（打包在 App 内）+ 用户导入的覆盖 */
  function init() {
    if (loading) return loading;
    loading = fetchJSON(MODEL_DIR + 'meta.json')
      .then(function (m) {
        meta = m;
        var names = ['size', 'u6', 'blueodd', 'redodd'];
        return Promise.all(names.map(function (n) {
          var f = m.models[n] && m.models[n].file;
          if (!f) return Promise.resolve(null);
          return fetchJSON(MODEL_DIR + f).catch(function (e) { log('load fail ' + n + ' ' + e.message); return null; });
        })).then(function (arr) {
          names.forEach(function (n, i) { if (arr[i]) models[n] = arr[i]; });
          return applyImported();
        });
      })
      .then(function () {
        ready = Object.keys(models).length >= 2;
        if (!ready) lastError = '模型不足（至少需要 size）';
        log('ready=' + ready + ' models=' + Object.keys(models).join(','));
        return ready;
      })
      .catch(function (e) {
        lastError = e.message || String(e);
        ready = false;
        log('init error ' + lastError);
        return false;
      });
    return loading;
  }

  function applyImported() {
    try {
      var raw = localStorage.getItem(LS_KEY);
      if (!raw) return;
      var obj = JSON.parse(raw);
      if (obj && obj.models) {
        Object.keys(obj.models).forEach(function (k) {
          if (obj.models[k] && obj.models[k].trees) models[k] = obj.models[k];
        });
      }
      if (obj && obj.meta && obj.meta.feature_cols) meta = obj.meta;
      log('applied imported models');
    } catch (e) { log('imported model parse fail'); }
  }

  /** 判断模型包是否有效：必须含 size 且带 trees */
  function validBundle(obj) {
    return !!(obj && obj.models && obj.models.size && obj.models.size.trees &&
              obj.meta && obj.meta.feature_cols && obj.meta.feature_cols.length > 0);
  }

  /** 导入模型包（JSON 字符串），成功返回说明 */
  function importBundle(text) {
    var obj;
    try { obj = JSON.parse(text); }
    catch (e) { throw new Error('不是合法的 JSON'); }
    if (!validBundle(obj)) throw new Error('模型包格式不对：需含 meta.feature_cols 与 models.size.trees');
    localStorage.setItem(LS_KEY, JSON.stringify(obj));
    meta = obj.meta;
    Object.keys(obj.models).forEach(function (k) { models[k] = obj.models[k]; });
    ready = true;
    lastError = '';
    log('import ok models=' + Object.keys(obj.models).join(','));
    return Object.keys(obj.models).map(function (k) { return k; }).join(' / ');
  }

  function clearImported() {
    localStorage.removeItem(LS_KEY);
    log('cleared imported');
  }

  /** 导出当前所有模型为可再次导入的包 */
  function exportBundle() {
    return JSON.stringify({ meta: meta, models: models });
  }

  /** 模型版本/验证信息（设置页展示） */
  function modelInfo() {
    var out = { ready: ready, error: lastError, featureCount: meta ? meta.feature_cols.length : 0, items: [] };
    if (!meta || !meta.models) return out;
    Object.keys(meta.models).forEach(function (k) {
      var m = meta.models[k] || {};
      out.items.push({
        key: k,
        label: ({ size: '大小（红大/蓝大）', u6: '终极6', blueodd: '蓝单双', redodd: '红单双' })[k] || k,
        file: m.file || '',
        samples: m.samples || 0,
        positive: m.positive || 0,
        acc: m.val_acc == null ? null : m.val_acc,
        auc: m.val_auc == null ? null : m.val_auc,
        // 类别平衡性相关：用于设置页诚实展示（避免极不平衡时的虚高准确率误导）
        recall: m.val_recall == null ? null : m.val_recall,
        precision: m.val_precision == null ? null : m.val_precision,
        posRate: (m.samples > 0 && m.positive != null) ? (m.positive / m.samples) : null,
        baseline: (m.samples > 0 && m.positive != null) ? (1 - m.positive / m.samples) : null,
        imbalanced: (m.samples > 0 && m.positive != null && (m.positive / m.samples) < 0.15),
        trainedAt: meta.trainedAt || '',
        loaded: !!(models[k] && models[k].trees)
      });
    });
    return out;
  }

  /* ---------------- 特征工程（严格对齐 Python） ---------------- */

  function mean(arr) {
    if (!arr.length) return NaN;
    var s = 0;
    for (var i = 0; i < arr.length; i++) s += arr[i];
    return s / arr.length;
  }
  function stdSample(arr) {
    if (arr.length < 2) return NaN;
    var mu = mean(arr), s = 0;
    for (var i = 0; i < arr.length; i++) { var d = arr[i] - mu; s += d * d; }
    return Math.sqrt(s / (arr.length - 1));   // ddof=1，与 pandas rolling.std() 一致
  }

  /**
   * 用「当前全部 records」构造预测下一期的特征行。
   * 返回 {values: number[], anchorIndex}：values 按 feature_cols 顺序，NaN→0。
   */
  function buildFeatureRow(records) {
    var cols = (meta && meta.feature_cols) || [];
    var recs = (records || []).slice().sort(function (a, b) { return (a.time || 0) - (b.time || 0); });
    var seq = [];                       // 过滤序列（仅 redBig/blueBig）
    for (var i = 0; i < recs.length; i++) {
      var r = recs[i];
      if (r.result !== 'redBig' && r.result !== 'blueBig') continue;
      var red = Number(r.red), blue = Number(r.blue);
      if (!(red >= 0 && red <= 9 && blue >= 0 && blue <= 9)) continue;
      seq.push({
        red: red, blue: blue,
        diff: red - blue,
        sum: red + blue,
        red_gt: red > blue ? 1 : 0,
        blue_gt: blue > red ? 1 : 0,
        tie: red === blue ? 1 : 0,
        result_code: r.result === 'redBig' ? 1 : 0,
        last_side: red > blue ? 1 : (blue > red ? 0 : 2)
      });
    }
    if (!seq.length) return { values: cols.map(function () { return 0; }), anchorIndex: -1 };

    var k = seq.length - 1;             // 过滤序列最后一行 = 锚点
    var feat = {};
    var j, s, w, arr;

    // 滞后特征
    for (var li = 0; li < LAGS.length; li++) {
      var lag = LAGS[li];
      s = k - lag >= 0 ? seq[k - lag] : null;
      feat['red_lag_' + lag] = s ? s.red : NaN;
      feat['blue_lag_' + lag] = s ? s.blue : NaN;
      feat['diff_lag_' + lag] = s ? s.diff : NaN;
      feat['sum_lag_' + lag] = s ? s.sum : NaN;
      feat['red_gt_lag_' + lag] = s ? s.red_gt : NaN;
      feat['blue_gt_lag_' + lag] = s ? s.blue_gt : NaN;
      feat['tie_lag_' + lag] = s ? s.tie : NaN;
    }

    // 滚动统计：rolling(w).mean().shift(1) → 取锚点之前 w 期（不含当前）
    for (var ri = 0; ri < ROLLS.length; ri++) {
      w = ROLLS[ri];
      arr = [];
      for (j = Math.max(0, k - w); j < k; j++) arr.push(seq[j]);
      // pandas rolling 需要满 w 个窗口，否则 NaN
      var full = (k - w >= 0) && (arr.length === w);
      var vRed = [], vBlue = [], vDiff = [], vRedGt = [], vBlueGt = [], vTie = [];
      if (full) {
        for (j = 0; j < arr.length; j++) {
          vRed.push(arr[j].red); vBlue.push(arr[j].blue); vDiff.push(arr[j].diff);
          vRedGt.push(arr[j].red_gt); vBlueGt.push(arr[j].blue_gt); vTie.push(arr[j].tie);
        }
      }
      feat['red_mean_' + w] = full ? mean(vRed) : NaN;
      feat['blue_mean_' + w] = full ? mean(vBlue) : NaN;
      feat['diff_mean_' + w] = full ? mean(vDiff) : NaN;
      feat['red_std_' + w] = full ? stdSample(vRed) : NaN;
      feat['blue_std_' + w] = full ? stdSample(vBlue) : NaN;
      feat['red_big_rate_' + w] = full ? mean(vRedGt) : NaN;
      feat['blue_big_rate_' + w] = full ? mean(vBlueGt) : NaN;
      feat['tie_rate_' + w] = full ? mean(vTie) : NaN;
    }

    // 结果编码滞后（在过滤序列上）
    [1, 2, 3, 5].forEach(function (lag) {
      s = k - lag >= 0 ? seq[k - lag] : null;
      feat['result_code_lag_' + lag] = s ? s.result_code : NaN;
    });
    feat['last_side_lag_1'] = k - 1 >= 0 ? seq[k - 1].last_side : NaN;
    feat['last_side_lag_2'] = k - 2 >= 0 ? seq[k - 2].last_side : NaN;

    var values = cols.map(function (c) {
      var v = feat[c];
      return (v == null || isNaN(v)) ? 0 : v;
    });
    return { values: values, anchorIndex: seq.length ? seq.length - 1 : -1 };
  }

  function proba(name, row) {
    if (!models[name]) return 0.5;
    return global.XGB.predictProba(models[name], row);
  }

  /* ---------------- 预测与校验（与 Predict 同机制） ---------------- */

  function ensureState(state) {
    if (!state.aiPrediction) {
      state.aiPrediction = { correct: 0, total: 0, history: [], pending: null, lastForecast: null };
    }
  }

  /** 结算上一期 AI 预测；逻辑与 Predict.settle 一致（和局打平顺延） */
  function settle(state) {
    ensureState(state);
    var p = state.aiPrediction.pending;
    if (!p) return false;
    var recs = state.records || [];
    if (recs.length <= p.afterIndex) return false;
    var actual = recs[p.afterIndex];
    if (actual.result === 'tie' || actual.abnormal) {
      if (actual.result === 'tie') {
        state.aiPrediction.history.unshift({
          time: Date.now(), pick: p.pick, pickProb: p.pickProb,
          red: actual.red, blue: actual.blue,
          actual: 'tie', actualLabel: 'tie', isTie: true,
          strength: p.strength, issue: actual.issue || ''
        });
        if (state.aiPrediction.history.length > 60) state.aiPrediction.history.length = 60;
      }
      p.afterIndex++;
      return 'hold';
    }
    var side = actual.result === 'redBig' || actual.result === 'ultimate6' ? 'red' : 'blue';
    var hit = (side === p.pick);
    state.aiPrediction.total++;
    if (hit) state.aiPrediction.correct++;
    state.aiPrediction.history.unshift({
      time: Date.now(), pick: p.pick, pickProb: p.pickProb,
      red: actual.red, blue: actual.blue,
      actual: side, actualLabel: actual.result, hit: hit,
      strength: p.strength, issue: actual.issue || ''
    });
    if (state.aiPrediction.history.length > 60) state.aiPrediction.history.length = 60;
    state.aiPrediction.pending = null;
    return true;
  }

  /** 预测下一期，返回与 Predict.forecast 兼容的结构 */
  function forecast(state) {
    ensureState(state);
    var feat = buildFeatureRow(state.records);
    var row = feat.values;
    var pRed = proba('size', row);            // P(红大)
    var pBlue = 1 - pRed;
    var pU6 = proba('u6', row);
    var pBlueOdd = proba('blueodd', row);     // P(蓝奇数)
    var pRedOdd = proba('redodd', row);

    var pick = pRed >= pBlue ? 'red' : 'blue';
    var pickProb = Math.max(pRed, pBlue);
    var bluePick = pBlueOdd >= 0.5 ? 'odd' : 'even';
    var redPick = pRedOdd >= 0.5 ? 'odd' : 'even';

    var result = {
      pick: pick,
      sideProb: { blue: pBlue, red: pRed },
      strength: Math.round(pickProb * 100),
      samples: (state.records || []).length,
      predBlue: { digit: 0, count: 0 },
      predRed: { digit: 0, count: 0 },
      source: 'ai',
      methods: [
        { name: 'XGBoost 大小', prob: pRed, top: pRed >= pBlue ? 'redBig' : 'blueBig', note: '树模型 · 下一期方向', samples: (meta && meta.models && meta.models.size && meta.models.size.samples) || 0 },
        { name: 'XGBoost 终极6', prob: pU6, top: pU6 >= 0.5 ? 'ultimate6' : 'redBig', note: '树模型 · 是否终极6', samples: (meta && meta.models && meta.models.u6 && meta.models.u6.samples) || 0 },
        { name: 'XGBoost 蓝单双', prob: Math.max(pBlueOdd, 1 - pBlueOdd), top: bluePick === 'odd' ? 'blueBig' : 'redBig', note: '树模型 · 蓝' + (bluePick === 'odd' ? '单' : '双'), samples: (meta && meta.models && meta.models.blueodd && meta.models.blueodd.samples) || 0 },
        { name: 'XGBoost 红单双', prob: Math.max(pRedOdd, 1 - pRedOdd), top: redPick === 'odd' ? 'redBig' : 'blueBig', note: '树模型 · 红' + (redPick === 'odd' ? '单' : '双'), samples: (meta && meta.models && meta.models.redodd && meta.models.redodd.samples) || 0 }
      ],
      parity: {
        blue: { pick: bluePick, prob: Math.max(pBlueOdd, 1 - pBlueOdd), stats: { summary: 'XGBoost · 蓝' + (bluePick === 'odd' ? '单' : '双') } },
        red: { pick: redPick, prob: Math.max(pRedOdd, 1 - pRedOdd), stats: { summary: 'XGBoost · 红' + (redPick === 'odd' ? '单' : '双') } }
      },
      ultimate: {
        prob: pU6,
        hot: pU6 >= 0.5,
        patterns: [],
        count: (meta && meta.models && meta.models.u6 && meta.models.u6.positive) || 0,
        samples: (meta && meta.models && meta.models.u6 && meta.models.u6.samples) || 0,
        methods: [{ name: 'XGBoost 终极6', prob: pU6 }],
        custom: null
      }
    };

    state.aiPrediction.pending = {
      afterIndex: (state.records || []).length,
      pick: pick, pickProb: pickProb, strength: result.strength, time: Date.now()
    };
    state.aiPrediction.lastForecast = result;
    return result;
  }

  function currentForecast(state) {
    ensureState(state);
    return state.aiPrediction.lastForecast || forecast(state);
  }

  function accuracy(state) {
    var p = (state && state.aiPrediction) || {};
    return { total: p.total || 0, correct: p.correct || 0, rate: p.total ? p.correct / p.total : 0 };
  }

  /** 导入备份后重建预测，避免校验错位（与导入六算法时的处理一致） */
  function resetPending(state) {
    if (state && state.aiPrediction) state.aiPrediction.pending = null;
  }

  global.AIPredict = {
    init: init,
    isReady: function () { return ready; },
    lastError: function () { return lastError; },
    forecast: forecast,
    settle: settle,
    currentForecast: currentForecast,
    accuracy: accuracy,
    resetPending: resetPending,
    modelInfo: modelInfo,
    importBundle: importBundle,
    exportBundle: exportBundle,
    clearImported: clearImported,
    buildFeatureRow: buildFeatureRow,   // 供交叉验证用
    proba: proba
  };
})(window);
