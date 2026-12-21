/* infer.js — 端侧树模型推理器（零依赖）
   支持：
   - gbt-json-v2：多分类，treesByClass[class] 分组，返回 [p_down, p_flat, p_up]
   - gbt-json-v1：二分类（兼容保留），返回 p(up)
   - gbt-reg-v1：连续收益率回归，trees 单组累加，返回预计收益率（baseScore + Σ 叶子）
   首次使用某个模型时把树结构编译为 TypedArray 并缓存（validate 只做一次），
   之后每次推理零对象访问；结构异常（环/越界）直接抛错，不再静默返回 0。
   训练代码不进 APK，本文件与模型 JSON 随包发布。 */
(function (global) {
  'use strict';

  var FORMAT_V1 = 'gbt-json-v1';
  var FORMAT_V2 = 'gbt-json-v2';
  var FORMAT_REG = 'gbt-reg-v1';

  function sigmoid(x) {
    if (x >= 0) { var e = Math.exp(-x); return 1 / (1 + e); }
    var e2 = Math.exp(x); return e2 / (1 + e2);
  }

  function softmax(nums) {
    var n = nums.length, max = -Infinity;
    for (var i = 0; i < n; i++) if (nums[i] > max) max = nums[i];
    var out = new Array(n), sum = 0;
    for (var j = 0; j < n; j++) {
      var v = Math.exp(nums[j] - max);
      out[j] = v; sum += v;
    }
    for (var k = 0; k < n; k++) out[k] = sum ? out[k] / sum : 1 / n;
    return out;
  }

  function validate(m) {
    if (!m) throw new Error('模型为空');
    if (m._fast) return m;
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
    if (m.format === FORMAT_REG) {
      if (!Array.isArray(m.features) || !m.features.length) throw new Error('模型缺少 features');
      if (!Array.isArray(m.trees) || !m.trees.length) throw new Error('模型缺少 trees');
      return m;
    }
    throw new Error('模型格式不符，需要 ' + FORMAT_V1 + '、' + FORMAT_V2 + ' 或 ' + FORMAT_REG);
  }

  function load(src) {
    if (typeof src === 'object' && src) return validate(src);
    throw new Error('ModelInfer.load: 需要模型对象，fetch 请自行完成');
  }

  /* ---------- 树编译（v2） ---------- */

  /* 迭代式三色标记检测树内环；节点越界同样视为结构异常 */
  function checkTree(nodes, root) {
    var len = nodes.length;
    var mark = new Uint8Array(len);
    var idxStack = [root], phStack = [0];
    while (idxStack.length) {
      var u = idxStack[idxStack.length - 1];
      var ph = phStack[phStack.length - 1];
      if (ph === 0) {
        if (mark[u] === 1) throw new Error('模型树结构异常（存在环或越界）');
        mark[u] = 1;
        phStack[phStack.length - 1] = 1;
        var nd = nodes[u];
        if (!nd) throw new Error('模型树结构异常（存在环或越界）');
        if (nd.p == null) {
          var kids = [nd.l, nd.r, nd.m != null ? nd.m : nd.l];
          for (var k = 0; k < 3; k++) {
            var c = kids[k];
            if (typeof c !== 'number' || c < 0 || c >= len || c !== Math.floor(c)) {
              throw new Error('模型树结构异常（存在环或越界）');
            }
            if (mark[c] === 1) throw new Error('模型树结构异常（存在环或越界）');
            idxStack.push(c); phStack.push(0);
          }
        }
      } else {
        mark[u] = 2;
        idxStack.pop(); phStack.pop();
      }
    }
  }

  function compile(model) {
    if (!model) throw new Error('模型为空');
    if (model._fast) return model._fast;
    validate(model);

    if (model.format === FORMAT_V1) {
      var fast1 = {
        format: FORMAT_V1,
        nClass: 1,
        bases: [Number(model.baseScore) || 0],
        v1Trees: model.trees,
        nFeat: model.features.length
      };
      model._fast = fast1;
      return fast1;
    }

    var isReg = model.format === FORMAT_REG;
    var nClass = isReg ? 1 : (Number(model.numClass) || 3);
    var nFeat = model.features.length;
    var classes = isReg ? [model.trees] : model.treesByClass;
    var c, t, i, totalNodes = 0, totalTrees = 0;
    for (c = 0; c < nClass; c++) {
      var cl = classes[c];
      if (!Array.isArray(cl)) throw new Error('模型缺少 treesByClass');
      totalTrees += cl.length;
      for (t = 0; t < cl.length; t++) {
        var tr = cl[t];
        if (!tr || !tr.nodes || !tr.nodes.length) throw new Error('模型树结构异常（存在环或越界）');
        totalNodes += tr.nodes.length;
      }
    }
    if (!totalTrees) throw new Error('模型缺少 treesByClass');

    var kind = new Uint8Array(totalNodes);     // 0 内部节点 1 叶子
    var feat = new Int16Array(totalNodes);
    var op = new Uint8Array(totalNodes);
    var thr = new Float64Array(totalNodes);
    var L = new Int32Array(totalNodes);
    var R = new Int32Array(totalNodes);
    var M = new Int32Array(totalNodes);
    var leaf = new Float64Array(totalNodes);
    var roots = new Int32Array(totalTrees);
    var rootCls = new Int16Array(totalTrees);
    var bases = new Float64Array(nClass);
    if (isReg) {
      bases[0] = Number(model.baseScore) || 0;
    } else {
      for (c = 0; c < nClass; c++) bases[c] = Number((model.baseScores || [])[c]) || 0;
    }

    var off = 0, ti = 0;
    for (c = 0; c < nClass; c++) {
      var clsTrees = classes[c];
      for (t = 0; t < clsTrees.length; t++) {
        var tree = clsTrees[t];
        var nodes = tree.nodes, len = nodes.length, base = off;
        var root = tree.root == null ? 0 : tree.root;
        if (root < 0 || root >= len || root !== Math.floor(root)) throw new Error('模型树结构异常（存在环或越界）');
        checkTree(nodes, root);
        roots[ti] = base + root;
        rootCls[ti] = c;
        ti++;
        for (i = 0; i < len; i++) {
          var nd = nodes[i], g = base + i;
          if (!nd) throw new Error('模型树结构异常（存在环或越界）');
          if (nd.p != null) { kind[g] = 1; leaf[g] = nd.p; continue; }
          var f = nd.f;
          if (typeof f !== 'number' || f < 0 || f >= nFeat || f !== Math.floor(f)) {
            throw new Error('模型树结构异常（存在环或越界）');
          }
          feat[g] = f;
          op[g] = nd.op === 1 ? 1 : 0;
          thr[g] = nd.t;
          L[g] = base + nd.l;
          R[g] = base + nd.r;
          M[g] = base + (nd.m != null ? nd.m : nd.l);
        }
        off += len;
      }
    }

    var fast = {
      format: isReg ? FORMAT_REG : FORMAT_V2,
      nClass: nClass,
      nFeat: nFeat,
      bases: bases,
      roots: roots,
      rootCls: rootCls,
      kind: kind,
      feat: feat,
      op: op,
      thr: thr,
      L: L,
      R: R,
      M: M,
      leaf: leaf
    };
    model._fast = fast;
    // 释放原始 JSON 树对象占用的堆内存（保留 features/元信息等小字段）
    if (isReg) model.trees = null;
    else model.treesByClass = null;
    return fast;
  }

  function isCompiled(model) { return !!(model && model._fast); }

  /* ---------- 推理 ---------- */

  /* 兼容旧 API：遍历单个树对象，返回叶子原始分数 */
  function evalTree(tree, vals) {
    var nodes = tree.nodes, idx = tree.root || 0, steps = 0, maxSteps = nodes.length + 8;
    while (steps++ < maxSteps) {
      var n = nodes[idx];
      if (!n) throw new Error('模型树结构异常（存在环或越界）');
      if (n.p != null) return n.p;
      var v = vals[n.f];
      if (v == null || !isFinite(v)) {
        idx = n.m != null ? n.m : n.l;
        continue;
      }
      idx = (n.op === 1 ? (v <= n.t) : (v < n.t)) ? n.l : n.r;
      if (idx == null || idx < 0 || idx >= nodes.length) throw new Error('模型树结构异常（存在环或越界）');
    }
    throw new Error('模型树结构异常（存在环或越界）');
  }

  function toValues(model, features) {
    if (Array.isArray(features)) return features;
    if (features && typeof features === 'object') {
      var names = model.features, out = new Array(names.length);
      for (var i = 0; i < names.length; i++) out[i] = features[names[i]];
      return out;
    }
    throw new Error('features 必须是对象或数组');
  }

  /* TypedArray 快速路径：一次遍历所有树，返回各类原始分数 */
  function scoresFast(fast, vals) {
    var nClass = fast.nClass;
    var out = new Array(nClass);
    for (var c = 0; c < nClass; c++) out[c] = fast.bases[c];
    var kind = fast.kind, feat = fast.feat, op = fast.op, thr = fast.thr;
    var L = fast.L, R = fast.R, M = fast.M, leaf = fast.leaf;
    var roots = fast.roots, rootCls = fast.rootCls, nTrees = roots.length;
    for (var t = 0; t < nTrees; t++) {
      var idx = roots[t], guard = 0, limit = kind.length + 1;
      while (guard++ < limit) {
        if (kind[idx] === 1) { out[rootCls[t]] += leaf[idx]; break; }
        var v = vals[feat[idx]];
        if (v == null || !isFinite(v)) {
          idx = M[idx];
        } else {
          var th = thr[idx];
          idx = op[idx] === 1 ? (v <= th ? L[idx] : R[idx]) : (v < th ? L[idx] : R[idx]);
        }
      }
    }
    return out;
  }

  /* v1 原始分数（未过 sigmoid） */
  function rawScore(model, features) {
    var fast = compile(model);
    if (fast.format !== FORMAT_V1) {
      var sc = scoresFast(fast, toValues(model, features));
      return sc;
    }
    var vals = toValues(model, features);
    var score = fast.bases[0];
    for (var i = 0; i < fast.v1Trees.length; i++) score += evalTree(fast.v1Trees[i], vals);
    return score;
  }

  function classScores(model, features) {
    var fast = compile(model);
    var vals = toValues(model, features);
    if (fast.format === FORMAT_V1) {
      var score = fast.bases[0];
      for (var i = 0; i < fast.v1Trees.length; i++) score += evalTree(fast.v1Trees[i], vals);
      return [score];
    }
    return scoresFast(fast, vals);
  }

  /* 返回概率数组：v1=[1-p,p]，v2=[p_down,p_flat,p_up] */
  function predictProba(model, features) {
    var fast = compile(model);
    if (fast.format === FORMAT_REG) throw new Error('回归模型请使用 predictValue');
    var vals = toValues(model, features);
    if (fast.format === FORMAT_V1) {
      var score = fast.bases[0];
      for (var i = 0; i < fast.v1Trees.length; i++) score += evalTree(fast.v1Trees[i], vals);
      var p = sigmoid(score);
      return [1 - p, p];
    }
    return softmax(scoresFast(fast, vals));
  }

  /* 单模型概率：v1 返回 p(up)，v2 返回 p_up */
  function predictOne(model, features) {
    var proba = predictProba(model, features);
    return proba[proba.length - 1];
  }

  /* 回归模型：直接返回预计收益率（gbt-reg-v1：baseScore + Σ 叶子，不做 sigmoid/softmax） */
  function predictValue(model, features) {
    var fast = compile(model);
    if (fast.format !== FORMAT_REG) {
      throw new Error('predictValue 仅用于回归模型（' + FORMAT_REG + '）');
    }
    var vals = toValues(model, features);
    return scoresFast(fast, vals)[0];
  }

  /* 多模型数值融合（回归）：weights 按模型顺序，默认等权 */
  function blendValue(models, features, weights) {
    models = Array.isArray(models) ? models : [models];
    if (!models.length) return 0;
    weights = weights || models.map(function () { return 1 / models.length; });
    var out = 0, wsum = 0;
    for (var i = 0; i < models.length; i++) {
      var w = Number(weights[i]) || 0;
      out += w * predictValue(models[i], features);
      wsum += w;
    }
    return wsum ? out / wsum : 0;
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

  /* ---------- 概率校准（方案3：逐类 isotonic 分段线性插值） ----------
     校准表来自训练侧 config/calibration.json（校准集取自非测试段末尾，绝不用测试段拟合），
     经 manifest.calibration 随包下发。表结构 { "0": {x:[...],y:[...]}, "1":..., "2":... }。
     训练侧拟合带 balanced 样本权重，与 class_weight=balanced 口径一致：
     不带权重会把概率拉回真实先验，样本外 86.4% 判震荡、macro-F1 0.435→0.343（已实测否决）。
     插值口径与 Python 侧 np.interp 完全一致：区间外取端点值（clip），x 必须单调不减。 */
  function interp(x, xs, ys) {
    var n = xs.length;
    if (!n) return x;
    if (x <= xs[0]) return ys[0];
    if (x >= xs[n - 1]) return ys[n - 1];
    var lo = 0, hi = n - 1;
    while (hi - lo > 1) {
      var mid = (lo + hi) >> 1;
      if (xs[mid] <= x) lo = mid; else hi = mid;
    }
    var x0 = xs[lo], x1 = xs[hi];
    if (x1 === x0) return ys[hi];
    return ys[lo] + (ys[hi] - ys[lo]) * (x - x0) / (x1 - x0);
  }

  /* 校验并规范化校准表；非法（点数不足 / x 非单调 / y 越界）返回 null 走降级 */
  function normalizeCalibration(calib, nClass) {
    if (!calib || typeof calib !== 'object') return null;
    nClass = Number(nClass) || 3;
    var out = [];
    for (var c = 0; c < nClass; c++) {
      var t = calib[String(c)];
      if (!t || !Array.isArray(t.x) || !Array.isArray(t.y)) return null;
      if (t.x.length < 2 || t.x.length !== t.y.length) return null;
      var xs = [], ys = [];
      for (var i = 0; i < t.x.length; i++) {
        var xv = Number(t.x[i]), yv = Number(t.y[i]);
        if (!isFinite(xv) || !isFinite(yv)) return null;
        if (i && xv < xs[i - 1]) return null;
        if (yv < 0 || yv > 1) return null;
        xs.push(xv); ys.push(yv);
      }
      out.push({ x: xs, y: ys });
    }
    return out;
  }

  /* 逐类插值后按行重新归一化（与训练侧 _apply_calibrators 一致）。
     calib 可以是原始表对象或已 normalize 的数组；非法时原样返回 proba。 */
  function calibrate(proba, calib) {
    if (!Array.isArray(proba) || !proba.length) return proba;
    var tables = Array.isArray(calib) ? calib : normalizeCalibration(calib, proba.length);
    if (!tables || tables.length !== proba.length) return proba;
    var out = new Array(proba.length), sum = 0;
    for (var c = 0; c < proba.length; c++) {
      var v = interp(Number(proba[c]) || 0, tables[c].x, tables[c].y);
      if (!isFinite(v) || v < 0) v = 0;
      out[c] = v; sum += v;
    }
    if (!(sum > 0)) return proba;
    for (var i = 0; i < out.length; i++) out[i] = out[i] / sum;
    return out;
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
    FORMAT_REG: FORMAT_REG,
    load: load,
    validate: validate,
    compile: compile,
    isCompiled: isCompiled,
    evalTree: evalTree,
    rawScore: rawScore,
    classScores: classScores,
    sigmoid: sigmoid,
    softmax: softmax,
    predictOne: predictOne,
    predictValue: predictValue,
    predictProba: predictProba,
    blendValue: blendValue,
    blend: blend,
    blendProba: blendProba,
    interp: interp,
    normalizeCalibration: normalizeCalibration,
    calibrate: calibrate,
    margin: margin,
    label: label
  };

  global.ModelInfer = API;
  if (typeof module !== 'undefined' && module.exports) module.exports = API;
})(typeof window !== 'undefined' ? window : globalThis);
