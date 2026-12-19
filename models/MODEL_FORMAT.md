# 模型 JSON 格式规范（gbt-json-v1）

`js/infer.js` 只认这一种统一格式。XGBoost / LightGBM 都由 `training/export_model.py` 转成此格式后放进 `models/`。

## 顶层结构

```json
{
  "format": "gbt-json-v1",
  "model": "xgb",
  "version": "2026-12-19-001",
  "trainedAt": "2026-12-19",
  "objective": "binary",
  "features": ["rsi6", "macd", "dif", "bollPctB", "volRatio5", "pct", "ma5_ma20", "close_ma20"],
  "baseScore": 0.5,
  "trees": [ <tree>, <tree>, ... ]
}
```

| 字段 | 说明 |
|---|---|
| `format` | 固定 `gbt-json-v1`，推理器据此校验 |
| `model` | `xgb` 或 `lgb`，仅作标识 |
| `version` | 模型版本，与 meta.json 对应 |
| `objective` | 固定 `binary`（涨跌二分类） |
| `features` | **特征名数组，顺序即喂入顺序**。推理器不做名字匹配，只按索引取值 |
| `baseScore` | 基准分数，XGBoost 取 `base_score`，LightGBM 取 `0`（其初始分数已含在叶子里） |
| `trees` | 树数组 |

## 树结构

```json
{
  "nodes": [
    { "f": 0, "t": 30.0, "op": 0, "l": 1, "r": 2, "m": 1 },
    { "p": 0.12 },
    { "p": -0.08 }
  ],
  "root": 0
}
```

`nodes` 是扁平数组，`root` 是根节点索引。节点分两类：

**分裂节点**（有 `f`）：
| 字段 | 说明 |
|---|---|
| `f` | 特征在 `features` 里的索引 |
| `t` | 阈值 |
| `op` | `0` 表示 `value < t` 走左，`1` 表示 `value <= t` 走左 |
| `l` / `r` | 左 / 右子节点索引 |
| `m` | 缺失值（null/NaN）走的子节点索引 |

**叶子节点**（有 `p`）：
| 字段 | 说明 |
|---|---|
| `p` | 叶子原始分数（raw score，未加 baseScore、未过 sigmoid） |

## 推理公式

```
score = baseScore + Σ leaf.p   （遍历每棵树，根到叶）
prob  = 1 / (1 + exp(-score))  （二分类概率）
```

## 关键约定：比较方向

- **XGBoost** `booster.get_dump(dump_format='json')`：`value < split_condition` 走 `yes` 分支 → 导出为 `op=0, l=yes, r=no`。
- **LightGBM** `booster.dump_model()['tree_info'][i]['tree_structure']`：`decision_type` 通常是 `<=` → 导出为 `op=1, l=left_child, r=right_child`；若 `decision_type` 是 `<` 则 `op=0`。

导出脚本必须按此映射，否则左右子树会颠倒，预测结果完全错误。
