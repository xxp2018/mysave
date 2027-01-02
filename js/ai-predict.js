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
    var out = {
      ready: ready,
      error: lastError,
      featureCount: meta ? meta.feature_cols.length : 0,
      trainedAt: meta ? (meta.trainedAt || '') : '',
      items: []
    };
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

  /* ---------------- 样本外逐期实测（与算力预测 Lanes 同口径展示） ----------------
   * 与算力预测「样本外回放」同一套展示逻辑：逐期回放历史，每期只用此前数据预测
   * 之后那一期，与实际比对，得到「命中 X / Y 期」的真实命中率（不是训练时的 val_acc）。
   * 快照持久化：只回放上次末期之后的新增期，代价与新增期数成正比。
   */
  var AI_WALK_MIN = 100;      // 首折最少历史期数（与 Lanes.MIN_HISTORY 一致）
  var AI_SNAP_KEY = 'datamonitor.aiWalkSnap.v1';

  function aiSnapLoad() {
    try {
      var raw = global.localStorage && global.localStorage.getItem(AI_SNAP_KEY);
      if (!raw) return null;
      var s = JSON.parse(raw);
      if (!s || typeof s.hit !== 'number' || typeof s.n !== 'number' ||
          typeof s.baseHit !== 'number' || typeof s.baseN !== 'number' ||
          typeof s.throughCount !== 'number' || !s.throughTime || !s.fingerprint) return null;
      return s;
    } catch (e) { return null; }
  }

  function aiSnapSave(hit, n, baseHit, baseN, throughTime, throughCount, fingerprint) {
    try {
      if (!global.localStorage) return;
      global.localStorage.setItem(AI_SNAP_KEY, JSON.stringify({
        hit: hit, n: n, baseHit: baseHit, baseN: baseN,
        throughTime: throughTime, throughCount: throughCount, fingerprint: fingerprint, at: Date.now()
      }));
    } catch (e) { /* 配额满就算了 */ }
  }

  function aiFingerprint(recs) {
    var n = recs.length;
    if (!n) return '0';
    var a = recs[n - 1] || {}, b = recs[n - 2] || {};
    return n + '|' + (a.time || 0) + '|' + (a.red) + '_' + (a.blue) + '|' + (b.time || 0);
  }

  /** 单条记录 → 过滤序列项（与 buildFeatureRow 的 seq 完全同口径） */
  function toSeqItem(r) {
    var red = Number(r.red), blue = Number(r.blue);
    return {
      red: red, blue: blue,
      diff: red - blue, sum: red + blue,
      red_gt: red > blue ? 1 : 0, blue_gt: blue > red ? 1 : 0,
      tie: red === blue ? 1 : 0,
      result_code: r.result === 'redBig' ? 1 : 0,
      last_side: red > blue ? 1 : (blue > red ? 0 : 2)
    };
  }

  /**
   * 样本外逐期回放「大小」模型（代表整个 AI 页签的实测命中率）：
   * 每期只用此前数据（过滤序列）构造特征行 → P(红大)，倾向侧与实际比对；
   * 和局/异常期不参与统计；基线是同窗口「恒猜多数侧」（与算力预测的对照一致）。
   * 返回 { hit, n, rate, baseHit, baseN, baseRate, through, mode }；样本不足返回 n=0。
   */
  function walkforward(state) {
    if (!ready || !models.size || !meta || !meta.feature_cols) {
      return { hit: 0, n: 0, rate: 0, baseHit: 0, baseN: 0, baseRate: null, through: 0, mode: 'unready' };
    }
    var recs = (state.records || []).filter(function (r) {
      return r && !r.abnormal && typeof r.red === 'number' && typeof r.blue === 'number' &&
        r.red >= 0 && r.red <= 9 && r.blue >= 0 && r.blue <= 9;
    }).slice().sort(function (a, b) { return (a.time || 0) - (b.time || 0); });
    var through = recs.length;
    if (through <= AI_WALK_MIN) {
      return { hit: 0, n: 0, rate: 0, baseHit: 0, baseN: 0, baseRate: null, through: through, mode: 'insufficient' };
    }

    var fp = aiFingerprint(recs);
    var snap = aiSnapLoad();
    var hit = 0, n = 0, baseHit = 0, baseN = 0;
    var startIdx;               // 从第几期开始回放（该期之前只做统计不做预测）
    var validSide = 0, redSide = 0;   // 「恒猜多数侧」基线的累计
    var resumeIdx = -1;         // 快照末期在 recs 的下标（校验通过时）

    if (snap && snap.fingerprint === fp) {
      // 指纹完全一致：直接用快照
      return {
        hit: snap.hit, n: snap.n, rate: snap.n ? snap.hit / snap.n : 0,
        baseHit: snap.baseHit, baseN: snap.baseN,
        baseRate: snap.baseN ? snap.baseHit / snap.baseN : null,
        through: through, mode: 'snapshot'
      };
    }
    if (snap && snap.throughCount <= through - 1) {
      // 快照是当前数据的前缀（按期数+末期时间戳校验）：从快照之后增量回放
      var lastT = (recs[snap.throughCount - 1] || {}).time || 0;
      if (lastT === snap.throughTime) {
        hit = snap.hit; n = snap.n; baseHit = snap.baseHit; baseN = snap.baseN;
        resumeIdx = snap.throughCount;
      }
    }

    var cols = meta.feature_cols;
    var fseq = [];              // 过滤序列（仅 redBig/blueBig，增量 push）
    var seqConsumed = 0;        // fseq 已消费到 recs 的下标

    function consumeTo(t) {
      // 把 recs[seqConsumed, t) 的有效期喂进过滤序列
      while (seqConsumed < t) {
        var r = recs[seqConsumed];
        seqConsumed++;
        if (r.result !== 'redBig' && r.result !== 'blueBig') continue;
        if (!(r.red >= 0 && r.red <= 9 && r.blue >= 0 && r.blue <= 9)) continue;
        fseq.push(toSeqItem(r));
      }
    }

    // 模拟一次特征行构造 + 推理（从 fseq 尾部取锚点）
    function predictAt() {
      var k = fseq.length - 1;
      if (k < 0) return null;
      // 与 buildFeatureRow 完全同口径的 lag / rolling 构造
      var feat = {};
      var j, s, arr;
      for (var li = 0; li < LAGS.length; li++) {
        var lag = LAGS[li];
        s = k - lag >= 0 ? fseq[k - lag] : null;
        feat['red_lag_' + lag] = s ? s.red : NaN;
        feat['blue_lag_' + lag] = s ? s.blue : NaN;
        feat['diff_lag_' + lag] = s ? s.diff : NaN;
        feat['sum_lag_' + lag] = s ? s.sum : NaN;
        feat['red_gt_lag_' + lag] = s ? s.red_gt : NaN;
        feat['blue_gt_lag_' + lag] = s ? s.blue_gt : NaN;
        feat['tie_lag_' + lag] = s ? s.tie : NaN;
      }
      for (var ri = 0; ri < ROLLS.length; ri++) {
        var w = ROLLS[ri];
        arr = [];
        for (j = Math.max(0, k - w); j < k; j++) arr.push(fseq[j]);
        var full = (k - w >= 0) && (arr.length === w);
        var vR = [], vB = [], vD = [], vRG = [], vBG = [], vT = [];
        if (full) {
          for (j = 0; j < arr.length; j++) {
            vR.push(arr[j].red); vB.push(arr[j].blue); vD.push(arr[j].diff);
            vRG.push(arr[j].red_gt); vBG.push(arr[j].blue_gt); vT.push(arr[j].tie);
          }
        }
        feat['red_mean_' + w] = full ? mean(vR) : NaN;
        feat['blue_mean_' + w] = full ? mean(vB) : NaN;
        feat['diff_mean_' + w] = full ? mean(vD) : NaN;
        feat['red_std_' + w] = full ? stdSample(vR) : NaN;
        feat['blue_std_' + w] = full ? stdSample(vB) : NaN;
        feat['red_big_rate_' + w] = full ? mean(vRG) : NaN;
        feat['blue_big_rate_' + w] = full ? mean(vBG) : NaN;
        feat['tie_rate_' + w] = full ? mean(vT) : NaN;
      }
      [1, 2, 3, 5].forEach(function (lag) {
        s = k - lag >= 0 ? fseq[k - lag] : null;
        feat['result_code_lag_' + lag] = s ? s.result_code : NaN;
      });
      feat['last_side_lag_1'] = k - 1 >= 0 ? fseq[k - 1].last_side : NaN;
      feat['last_side_lag_2'] = k - 2 >= 0 ? fseq[k - 2].last_side : NaN;

      var row = cols.map(function (c) {
        var v = feat[c];
        return (v == null || isNaN(v)) ? 0 : v;
      });
      var pRed = global.XGB.predictProba(models.size, row);
      return pRed >= 0.5 ? 'red' : 'blue';
    }

    // 回放：前 AI_WALK_MIN 期只喂序列和基线统计；resumeIdx 有效时从快照后继续
    startIdx = resumeIdx >= 0 ? Math.max(resumeIdx, AI_WALK_MIN) : AI_WALK_MIN;
    for (var t = 0; t < through; t++) {
      var cur = recs[t];
      var actual = cur.result === 'blueBig' ? 'blue'
        : (cur.result === 'redBig' ? 'red' : null);   // 和局（tie）不参与
      if (t < startIdx) {
        if (actual) {
          validSide++;
          if (actual === 'red') redSide++;
        }
        consumeTo(t + 1);
        continue;
      }
      // 预测第 t 期（只用 t 之前的数据），再喂入第 t 期
      consumeTo(t);
      var pick = predictAt();
      if (actual) {
        // 恒猜多数侧基线：用「第 t 期之前」的红蓝占比
        var majSide = validSide > 0 ? (redSide / validSide >= 0.5 ? 'red' : 'blue') : 'red';
        baseN++;
        if (majSide === actual) baseHit++;
        n++;
        if (pick === actual) hit++;
        validSide++;
        if (actual === 'red') redSide++;
      }
      consumeTo(t + 1);
    }
    var lastT2 = (recs[through - 1] || {}).time || 0;
    aiSnapSave(hit, n, baseHit, baseN, lastT2, through, fp);
    return {
      hit: hit, n: n, rate: n ? hit / n : 0,
      baseHit: baseHit, baseN: baseN, baseRate: baseN ? baseHit / baseN : null,
      through: through,
      mode: resumeIdx >= 0 ? 'snapshot+incremental' : 'full'
    };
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
    walkforward: walkforward,
    resetPending: resetPending,
    modelInfo: modelInfo,
    importBundle: importBundle,
    exportBundle: exportBundle,
    clearImported: clearImported,
    buildFeatureRow: buildFeatureRow,   // 供交叉验证用
    proba: proba
  };
})(window);
