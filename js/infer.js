/* infer.js — 端侧树模型推理器（零依赖）
   支持：
   - gbt-json-v1：二分类，返回 p(up)
   - gbt-json-v2：多分类，treesByClass[class] 分组，返回 [p_down, p_flat, p_up]
   训练代码不进 APK，本文件与模型 JSON 随包发布。 */
(function (global) {
  'use strict';

  var FORMAT_V1 = 'gbt-json-v1';
  var FORMAT_V2 = 'gbt-json-v2';

  function sigmoid(x) {
    if (x >= 0) { var e = Math.exp(-x); return 1 / (1 + e); }
    var e2 = Math.exp(x); return e2 / (1 + e2);
  }

  function softmax(nums) {
    var max = -Infinity;
    for (var i = 0; i < nums.length; i++) if (nums[i] > max) max = nums[i];
    var exps = [], sum = 0;
    for (var j = 0; j < nums.length; j++) {
      var v = Math.exp(nums[j] - max);
      exps.push(v); sum += v;
    }
    return exps.map(function (v) { return sum ? v / sum : 1 / nums.length; });
  }

  function validate(m) {
    if (!m) throw new Error('模型为空');
    if (m.format === FORMAT_V1) {
      if (!Array.isArray(m.features) || !m.features.length) throw new Error('模型缺少 features');
      if (!Array.isArray(m.trees) || !m.trees.length) throw new Error('模型缺少 trees');
      return m;
    }
    if (m.format === FORMAT_V2) {
      if (!Array.isArray(m.features) || !m.features.length) throw new Error('模型缺少 features');
      if (!Array.isArray(m.treesByClass) || !m.treesByClass.length) throw new Error('模型缺少 treesByClass');
      var n = Number(m.numClass) || 3;
      if (m.treesByClass.length !== n) throw new Error('treesByClass 数量与 numClass 不符');
      return m;
    }
    throw new Error('模型格式不符，需要 ' + FORMAT_V1 + ' 或 ' + FORMAT_V2);
  }

  function load(src) {
    if (typeof src === 'object' && src) return validate(src);
    throw new Error('ModelInfer.load: 需要模型对象，fetch 请自行完成');
  }

  /* 遍历一棵树，返回叶子原始分数 */
  function evalTree(tree, vals) {
    var nodes = tree.nodes, idx = tree.root || 0, guard = 0, maxSteps = nodes.length + 8;
    while (guard++ < maxSteps) {
      var n = nodes[idx];
      if (!n) return 0;
      if (n.p != null) return n.p;
      var v = vals[n.f];
      var goLeft;
      if (v == null || !isFinite(v)) {
        idx = n.m != null ? n.m : n.l;
        continue;
      }
      goLeft = n.op === 1 ? (v <= n.t) : (v < n.t);
      idx = goLeft ? n.l : n.r;
    }
    return 0;
  }

  function toValues(model, features) {
    if (Array.isArray(features)) return features;
    if (features && typeof features === 'object') {
      return model.features.map(function (name) { return features[name]; });
    }
    throw new Error('features 必须是对象或数组');
  }

  /* v1 原始分数（未过 sigmoid） */
  function rawScore(model, features) {
    validate(model);
    var vals = toValues(model, features);
    var score = Number(model.baseScore) || 0;
    for (var i = 0; i < model.trees.length; i++) score += evalTree(model.trees[i], vals);
    return score;
  }

  function classScores(model, features) {
    validate(model);
    if (model.format === FORMAT_V1) return [rawScore(model, features)];
    var vals = toValues(model, features);
    var bases = model.baseScores || [0, 0, 0];
    return model.treesByClass.map(function (trees, c) {
      var score = Number(bases[c]) || 0;
      for (var i = 0; i < trees.length; i++) score += evalTree(trees[i], vals);
      return score;
    });
  }

  /* 返回概率数组：v1=[1-p,p]，v2=[p_down,p_flat,p_up] */
  function predictProba(model, features) {
    validate(model);
    if (model.format === FORMAT_V1) {
      var p = sigmoid(rawScore(model, features));
      return [1 - p, p];
    }
    return softmax(classScores(model, features));
  }

  /* 单模型概率：v1 返回 p(up)，v2 返回 p_up */
  function predictOne(model, features) {
    var proba = predictProba(model, features);
    return proba[proba.length - 1];
  }

  /* 多模型概率融合：weights 按模型顺序，默认等权 */
  function blendProba(models, features, weights) {
    models = Array.isArray(models) ? models : [models];
    if (!models.length) return [0.34, 0.33, 0.33];
    weights = weights || models.map(function () { return 1 / models.length; });
    var n = predictProba(models[0], features).length;
    var out = new Array(n).fill(0), wsum = 0;
    for (var i = 0; i < models.length; i++) {
      var w = Number(weights[i]) || 0;
      var p = predictProba(models[i], features);
      for (var c = 0; c < n; c++) out[c] += w * (p[c] || 0);
      wsum += w;
    }
    return wsum ? out.map(function (v) { return v / wsum; }) : out.map(function () { return 1 / n; });
  }

  function blend(models, features, weights) {
    var p = blendProba(models, features, weights);
    return p[p.length - 1];
  }

  /* 看涨-看跌差值，与第五阶段决策规则一致 */
  function margin(proba) {
    if (!Array.isArray(proba) || proba.length < 3) return 0;
    return proba[2] - proba[0];
  }

  /* 概率 → 方向标签 */
  function label(prob, up, down) {
    up = up == null ? 0.55 : up;
    down = down == null ? 0.45 : down;
    return prob >= up ? 'up' : (prob <= down ? 'down' : 'flat');
  }

  var API = {
    FORMAT: FORMAT_V1,
    FORMAT_V1: FORMAT_V1,
    FORMAT_V2: FORMAT_V2,
    load: load,
    validate: validate,
    evalTree: evalTree,
    rawScore: rawScore,
    classScores: classScores,
    sigmoid: sigmoid,
    softmax: softmax,
    predictOne: predictOne,
    predictProba: predictProba,
    blend: blend,
    blendProba: blendProba,
    margin: margin,
    label: label
  };

  global.ModelInfer = API;
  if (typeof module !== 'undefined' && module.exports) module.exports = API;
})(typeof window !== 'undefined' ? window : globalThis);
