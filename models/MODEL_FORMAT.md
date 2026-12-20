# 模型 JSON 格式规范（gbt-json-v2 / gbt-reg-v1）

`js/infer.js` 是端侧唯一推理器；XGBoost / LightGBM 训练后由 `AI_Stock/training/export_for_app.py` 统一转成此格式放进 `models/`。
旧的 `gbt-json-v1`（二分类、sigmoid）仅由推理器兼容保留。当前导出 12 个模型：
- 10 个三分类方向模型（`xgb_t1..5.json`、`lgb_t1..5.json`）为 `gbt-json-v2`；
- 2 个五日收益回归模型（`xgb_ret5.json`、`lgb_ret5.json`）为 `gbt-reg-v1`（见文末「回归模型格式」）。

## 顶层结构

```json
{
  "format": "gbt-json-v2",
  "model": "xgb",
  "version": "v20261220-h4",
  "horizon": 4,
  "numClass": 3,
  "classes": ["down", "flat", "up"],
  "features": ["MA5", "MA10", "..."],
  "baseScores": [0.5303538, -1.0012058, 0.47085202],
  "treesByClass": [ [ <tree>, ... ], [ <tree>, ... ], [ <tree>, ... ] ]
}
```

| 字段 | 说明 |
|---|---|
| `format` | 固定 `gbt-json-v2` |
| `model` | `xgb` 或 `lgb`，仅作标识 |
| `version` | 模型版本（导出日期 + 周期） |
| `horizon` | 预测周期：未来 1～5 个交易日 |
| `numClass` | 类别数，固定 `3` |
| `classes` | `["down","flat","up"]`，与概率数组下标一一对应 |
| `features` | **37 个特征名，顺序即喂入顺序**；推理器按索引取值，不做名字匹配 |
| `baseScores` | 每类基准分数；XGBoost 取配置里的 `base_score`（向量），LightGBM 为 `[0,0,0]` |
| `treesByClass` | 长度为 `numClass` 的数组，第 `c` 组树累加到第 `c` 类原始分数（导出时按 `tree_index % numClass` 分组） |

## 树结构

```json
{
  "nodes": [
    { "f": 34, "t": 0.22660287, "op": 1, "l": 1, "r": 38, "m": 1 },
    { "p": 0.12 },
    { "p": -0.08 }
  ],
  "root": 0
}
```

`nodes` 为扁平数组，`root` 为根节点索引。节点两类：

**分裂节点**（有 `f`，无 `p`）：

| 字段 | 说明 |
|---|---|
| `f` | 特征在 `features` 中的下标（0～36） |
| `t` | 分裂阈值 |
| `op` | 比较方向：`0` 表示 `value < t` 走左；`1` 表示 `value <= t` 走左（XGBoost 导出为 `0`，LightGBM 为 `1`） |
| `l` / `r` | 左 / 右子节点下标 |
| `m` | 缺失值（null / NaN / 非有限数）走的子节点下标 |

**叶子节点**（有 `p`，无 `f`）：

| 字段 | 说明 |
|---|---|
| `p` | 叶子原始分数（raw score） |

### 缺失分支 `m` 的取值规则（必须与原生预测一致）

- **XGBoost**：取 dump 中的 `missing` 子节点（默认走右）。
- **LightGBM**：训练未开启 `use_missing`（`missing_type="None"`），原生预测把 NaN 当作 `0` 参与比较：
  - `op=1`（`<=`）：`0 <= t` 成立（即 `t >= 0`）走左，否则走右；
  - `op=0`（`<`）：`0 < t` 成立（即 `t > 0`）走左，否则走右。

  因此负阈值节点缺失时走右子树——导出脚本按此推导 `m`，不能一律写 `left`。

## 推理公式

对每个类别 `c`：

```
raw[c] = baseScores[c] + Σ treesByClass[c] 中各树叶子分数
```

从根节点循环：读特征 `v = features[f]`；`v` 为 null/NaN/±Infinity 时走 `m`；否则按 `op` 比较决定 `l` 或 `r`，直到叶子。

```
proba = softmax(raw)        // [p_down, p_flat, p_up]
margin = p_up - p_down
```

## 融合与决策（manifest.json）

- `weightsByHorizon["target_4"]` 等给出 XGBoost / LightGBM 的融合权重（和=1）：
  `proba = w_xgb * p_xgb + w_lgb * p_lgb`，再归一化。
- `decision`：`rule:"argmax"`，`marginThreshold:0.50`（仅强度参考），`activeHorizons:[1,2,3,4,5]`，`excludePrefixes:["920"]`。
  1～5 日全部直接输出预测方向（取融合概率最高的一类：涨 / 震荡 / 跌），不再区分「观察周期」、不再用阈值阻断输出；
  920 开头代码不参与、不推理。`marginThreshold` 仅用于界面上的强度提示。
- `training`：训练数据范围、样本量、各周期最终训练截止日、样本外测试区间与阈值检验胜率（端侧页面展示用，不参与推理）。
- `ai/index_snapshot.json`：指数快照 `SH/SZ/CYB`（收盘价）、`dates`（交易日序列）、`industryRet`（行业日收益，缺失为 null）、`stockIndustry`（股票→行业），供 `js/features.js` 计算市场环境 6 特征。
- `js/infer.js` 首次使用模型时把树编译为 TypedArray（`compile`，validate 只做一次）并检查环/越界，结构异常直接抛错；原始 `treesByClass` 随后释放。

## 关键约定：比较方向

- **XGBoost** `booster.get_dump(dump_format='json')`：`value < split_condition` 走 `yes` 分支 → 导出为 `op=0, l=yes, r=no`。
- **LightGBM** `booster.dump_model()['tree_info'][i]['tree_structure']`：`decision_type` 通常是 `<=` → 导出为 `op=1, l=left_child, r=right_child`；若 `decision_type` 是 `<` 则 `op=0`。

导出脚本必须按此映射，否则左右子树会颠倒，预测结果完全错误。


## 回归模型格式（gbt-reg-v1）

五日收益回归模型（`AI_Stock/training/train_regression.py` 训练，目标 `ret_5 = close[t+5]/close[t]-1`，标签训练时截尾 ±30%）：

```json
{
  "format": "gbt-reg-v1",
  "model": "xgb",
  "version": "v20261220-r5",
  "horizon": 5,
  "target": "ret_5",
  "features": ["...37 个特征，同 v2..."],
  "baseScore": 0.0015554354,
  "trees": [ <tree>, <tree>, ... ]
}
```

| 字段 | 说明 |
|---|---|
| `format` | 固定 `gbt-reg-v1` |
| `horizon` / `target` | 固定 `5` / `ret_5` |
| `baseScore` | XGBoost 取 `base_score` 单值（LightGBM 为 `0`） |
| `trees` | 单组树（不再是 `treesByClass` 分组），每棵树结构同 v2（`nodes` + `root`） |

推理公式（无 sigmoid / softmax，直接输出预计收益率）：

```
value = baseScore + Σ trees 中各树叶子分数
```

`manifest.json` 的 `regression` 字段给出 `horizon/target/format/weights/excludePrefixes/clip/models`；
融合权重 `value = (w_xgb * value_xgb + w_lgb * value_lgb) / (w_xgb + w_lgb)`（默认 0.5 / 0.5，与训练配置 `regression.weights` 一致）。
`training.regression` 给出回归模型的最终训练区间、样本外测试区间与 IC / RankIC / 方向命中率 / MAE / 日截面 IC。
端侧接口：`ModelInfer.predictValue(model, features)`、`ModelInfer.blendValue(models, features, weights)`；`AIEngine.run()` 结果的 `regression` 字段为
`{horizon, target, value, xgb, lgb, weights, clip, active}`（920 等排除代码与旧清单无 `regression` 时为 `null`）。

## 下个交易日预测（nextDay，固定 h=1）

`AIEngine.run()` 结果附带 `nextDay` 字段（920 等排除代码为 `null`），固定使用 1 日三分类模型 `xgb_t1` / `lgb_t1`：
若调用方未勾选 1 日周期，引擎会额外单独计算一次 h=1（不并入 `horizons` 列表）。结构：

```
nextDay = {
  horizon: 1,
  xgb: { dir, proba:[p跌,p震荡,p涨], top, lead, confidence },   // lead = 最高概率 - 次高概率
  lgb: { dir, proba, top, lead, confidence },
  blend: { dir, proba, top, margin },                            // 双模型融合（weightsFor(1)）
  sameDirection: bool,                                           // 两模型 argmax 是否相同
  resonance: '共振' | '分歧',
  direction, directionFrom: 'resonance' | 'blend',               // 共振取共识方向；分歧取融合概率最高类
  confidence,                                                    // 共振 = 两模型较低档置信度；分歧 = '低'
  weights: [w_xgb, w_lgb]                                        // weightsByHorizon.target_1
}
```

置信度分档按 `lead`（最高概率 − 次高概率）：`>= 0.10 → 高`，`>= 0.05 → 中`，否则 `低`。
页面展示两模型各自方向 / 概率 / 置信度、共振或分歧徽标、信号来源与风险提示（风险提示取 `training.oos["1"]` 与 `training.testRange["1"]` 动态生成）。
