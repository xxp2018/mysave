/* ============ xgb.js — 浏览器端 XGBoost 树模型推理（零依赖） ============
 * 输入精简模型：{ base_score, trees:[{left_children,right_children,split_indices,
 *   split_conditions,split_type,default_left,base_weights}] }
 * 输出：正类概率（sigmoid 后）。与 Python xgboost 的 binary:logistic 一致。
 */
(function (global) {
  'use strict';

  function sigmoid(x) {
    if (x >= 0) { var e = Math.exp(-x); return 1 / (1 + e); }
    var e2 = Math.exp(x); return e2 / (1 + e2);
  }

  /** 遍历单棵树，返回叶子权重（raw score 的增量） */
  function evalTree(t, row) {
    var lc = t.left_children, rc = t.right_children, si = t.split_indices,
        sc = t.split_conditions, st = t.split_type, dl = t.default_left,
        bw = t.base_weights;
    var node = 0;                       // XGBoost JSON 里节点 0 是根
    var guard = 0, maxNodes = lc.length + 1;
    while (node >= 0 && lc[node] !== -1 && rc[node] !== -1) {
      if (++guard > maxNodes) return 0; // 防御：避免坏模型死循环
      var idx = si[node];
      var val = idx >= 0 && idx < row.length ? row[idx] : NaN;
      var goLeft;
      if (isNaN(val)) {
        goLeft = !!dl[node];            // 缺失值方向由 default_left 决定
      } else if (st && st[node] === 1) {
        goLeft = val === sc[node];      // 类别型：相等走左
      } else {
        goLeft = val < sc[node];        // 数值型：小于走左
      }
      node = goLeft ? lc[node] : rc[node];
      if (node < 0 || node >= lc.length) return 0;
    }
    return (node >= 0 && node < bw.length) ? bw[node] : 0;
  }

  /**
   * 预测正类概率。
   * @param model 精简模型对象
   * @param row   按 feature_cols 顺序排列的数值数组
   */
  function predictProba(model, row) {
    if (!model || !model.trees) return 0.5;
    var score = model.base_score || 0;
    var base = score;
    // XGBoost 内部把 base_score 存成概率，推理时先转 logit
    if (base > 0 && base < 1) score = Math.log(base / (1 - base));
    for (var i = 0; i < model.trees.length; i++) score += evalTree(model.trees[i], row);
    return sigmoid(score);
  }

  global.XGB = { predictProba: predictProba, sigmoid: sigmoid, evalTree: evalTree };
})(window);
