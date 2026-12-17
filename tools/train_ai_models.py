# -*- coding: utf-8 -*-
"""
训练 App 内置 AI(XGBoost) 预测所需的 4 个二分类模型。

口径统一（与 App 端 JS 完全一致）：
  1) 先按 time 升序排序；
  2) 过滤掉 result 不是 redBig/blueBig 的期（tie、ultimate6 都跳过）；
  3) 在过滤后的序列上计算滞后/滚动特征（与 train.py 的 build_sequence_features 相同）；
  4) NaN 统一填 0（与 predict_one.py 的 fillna(0) 相同）；
  5) 特征顺序严格按 xgboost_next_meta.json 的 feature_cols（80 列）。

4 个模型：
  size   : 下一期 redBig(1) / blueBig(0)  —— 复用已训练好的 xgboost_next_model.json
  u6     : 下一期是否 ultimate6（红=6 且 红>蓝）
  blueodd: 下一期蓝是否奇数
  redodd : 下一期红是否奇数
注意：u6/单双 的标签需要「原始下一期」，所以 u6/单双 用「全量序列的下一期」做标签，
      但特征依然在「过滤序列」上算，保证与 size 同一套特征口径。
"""
import os
import json

import numpy as np
import pandas as pd
import xgboost as xgb
from sklearn.model_selection import TimeSeriesSplit
from sklearn.metrics import accuracy_score, roc_auc_score

# 路径：优先仓库内 tools/data（自包含，换机器也能重训）；
# 找不到时回退到原来的 F:\xgboost_train / D:\WORK\predict（兼容本机旧环境）。
HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)                       # 仓库根
DATA_DIR = os.path.join(HERE, "data")
LEGACY_DATA_DIR = r"F:\xgboost_train"
if os.path.isfile(os.path.join(DATA_DIR, "预测系统备份_2026-12-15.json")):
    BASE = DATA_DIR
else:
    BASE = LEGACY_DATA_DIR
DATA_PATH = os.path.join(BASE, "预测系统备份_2026-12-15.json")
META_PATH = os.path.join(BASE, "xgboost_next_meta.json")
OUT_DIR = os.path.join(ROOT, "ai-models") if os.path.isdir(os.path.join(ROOT, "ai-models")) else r"D:\WORK\predict\ai-models"

LAG_WINDOWS = [1, 2, 3, 5, 10, 20]
ROLL_WINDOWS = [3, 5, 10, 20]
RESULT_MAP = {"blueBig": 0, "redBig": 1, "tie": 2, "ultimate6": 3}
PARAMS = dict(
    n_estimators=500,
    max_depth=3,
    learning_rate=0.03,
    subsample=0.9,
    colsample_bytree=0.9,
    min_child_weight=3,
    gamma=0.2,
    reg_lambda=1.5,
    reg_alpha=0.2,
    eval_metric="logloss",
    random_state=42,
    n_jobs=2,
)


def load_records():
    with open(DATA_PATH, "r", encoding="utf-8") as f:
        data = json.load(f)
    recs = data["records"] if isinstance(data, dict) else data
    rows = []
    for r in recs:
        try:
            red = int(r["red"]); blue = int(r["blue"])
        except (ValueError, TypeError, KeyError):
            continue
        if not (0 <= red <= 9 and 0 <= blue <= 9):
            continue
        rows.append({
            "issue": r.get("issue", ""),
            "time": int(r.get("time", 0) or 0),
            "red": red, "blue": blue,
            "result": r.get("result", ""),
        })
    rows.sort(key=lambda x: x["time"])
    return rows


def build_features(rows):
    """在过滤序列(仅 redBig/blueBig)上计算特征，返回 DataFrame(行与 rows 对齐，被过滤期为 NaN 行)。"""
    df = pd.DataFrame(rows)
    df["red_minus_blue"] = df["red"] - df["blue"]
    df["red_plus_blue"] = df["red"] + df["blue"]
    df["red_gt_blue"] = (df["red"] > df["blue"]).astype(int)
    df["blue_gt_red"] = (df["blue"] > df["red"]).astype(int)
    df["is_tie"] = (df["red"] == df["blue"]).astype(int)
    df["result_code"] = df["result"].map(RESULT_MAP)

    feat = pd.DataFrame(index=df.index)
    # 只在过滤序列上计算：用 mask 把非 redBig/blueBig 的行排除后再 shift/rolling
    keep = df["result"].isin(["redBig", "blueBig"])
    src = df[keep]

    for lag in LAG_WINDOWS:
        feat.loc[keep, "red_lag_%d" % lag] = src["red"].shift(lag)
        feat.loc[keep, "blue_lag_%d" % lag] = src["blue"].shift(lag)
        feat.loc[keep, "diff_lag_%d" % lag] = src["red_minus_blue"].shift(lag)
        feat.loc[keep, "sum_lag_%d" % lag] = src["red_plus_blue"].shift(lag)
        feat.loc[keep, "red_gt_lag_%d" % lag] = src["red_gt_blue"].shift(lag)
        feat.loc[keep, "blue_gt_lag_%d" % lag] = src["blue_gt_red"].shift(lag)
        feat.loc[keep, "tie_lag_%d" % lag] = src["is_tie"].shift(lag)

    for w in ROLL_WINDOWS:
        feat.loc[keep, "red_mean_%d" % w] = src["red"].rolling(w).mean().shift(1)
        feat.loc[keep, "blue_mean_%d" % w] = src["blue"].rolling(w).mean().shift(1)
        feat.loc[keep, "diff_mean_%d" % w] = src["red_minus_blue"].rolling(w).mean().shift(1)
        feat.loc[keep, "red_std_%d" % w] = src["red"].rolling(w).std().shift(1)
        feat.loc[keep, "blue_std_%d" % w] = src["blue"].rolling(w).std().shift(1)
        feat.loc[keep, "red_big_rate_%d" % w] = src["red_gt_blue"].rolling(w).mean().shift(1)
        feat.loc[keep, "blue_big_rate_%d" % w] = src["blue_gt_red"].rolling(w).mean().shift(1)
        feat.loc[keep, "tie_rate_%d" % w] = src["is_tie"].rolling(w).mean().shift(1)

    for lag in [1, 2, 3, 5]:
        feat.loc[keep, "result_code_lag_%d" % lag] = src["result_code"].shift(lag)

    last_side = pd.Series(index=src.index, dtype=float)
    last_side[src["red"] > src["blue"]] = 1
    last_side[src["blue"] > src["red"]] = 0
    last_side[src["red"] == src["blue"]] = 2
    feat.loc[keep, "last_side_lag_1"] = last_side.shift(1)
    feat.loc[keep, "last_side_lag_2"] = last_side.shift(2)
    return feat, keep


def make_label(rows, kind):
    out = []
    for i, r in enumerate(rows[:-1]):
        nxt = rows[i + 1]
        if kind == "size":
            lbl = 1 if nxt["result"] == "redBig" else 0
        elif kind == "u6":
            lbl = 1 if nxt["result"] == "ultimate6" else 0
        elif kind == "blueodd":
            lbl = nxt["blue"] % 2
        elif kind == "redodd":
            lbl = nxt["red"] % 2
        out.append(lbl)
    out.append(None)
    return np.array(out, dtype=object)


def slim_export(model, path):
    """导出浏览器端需要的紧凑树结构（与 js/xgb.js 对齐）。"""
    booster = model.get_booster()
    trees = booster.get_dump(dump_format="json")
    parsed = []
    for t in trees:
        # get_dump(json) 每棵树是 {"nodes":[...],"leaf":...} 的嵌套树；改用底层 json 结构更稳
        pass
    # 用 save_model 的 JSON 结构提取
    import tempfile
    fd, tmp = tempfile.mkstemp(suffix=".json")
    os.close(fd)
    try:
        model.save_model(tmp)
        with open(tmp, "r", encoding="utf-8") as f:
            m = json.load(f)
    finally:
        try: os.remove(tmp)
        except Exception: pass
    raw = m["learner"]["gradient_booster"]["model"]["trees"]
    keys = ("left_children", "right_children", "split_indices", "split_conditions",
            "split_type", "default_left", "base_weights")
    sl = [{k: t[k] for k in keys} for t in raw]
    base = float(m["learner"]["learner_model_param"]["base_score"].strip("[]") or "0.5")
    obj = {"base_score": base, "trees": sl}
    with open(path, "w", encoding="utf-8") as f:
        json.dump(obj, f, separators=(",", ":"))
    return len(sl)


def main():
    os.makedirs(OUT_DIR, exist_ok=True)
    with open(META_PATH, "r", encoding="utf-8") as f:
        meta = json.load(f)
    feature_cols = meta["feature_cols"]
    print("特征数:", len(feature_cols))

    rows = load_records()
    print("有效记录:", len(rows))
    feat, keep = build_features(rows)

    # 训练样本：特征行必须属于过滤序列，且下一期标签存在
    X_all = feat[feature_cols].apply(pd.to_numeric, errors="coerce")
    X_all = X_all.replace([np.inf, -np.inf], np.nan).fillna(0)

    nn = len(rows)
    print("过滤序列期数:", int(keep.sum()))

    summary = {}
    for kind in ["u6", "blueodd", "redodd"]:
        y = make_label(rows, kind)
        idx = [i for i in range(nn - 1) if bool(keep.iloc[i]) and y[i] is not None]
        X = X_all.iloc[idx].values.astype(float)
        yy = np.array([int(y[i]) for i in idx])
        pos = int(yy.sum())
        print("\n=== %s 样本 %d, 正例 %d (%.1f%%) ===" % (kind, len(idx), pos, 100.0 * pos / max(1, len(idx))))
        if pos < 10 or (len(yy) - pos) < 10:
            print("!! 样本类别过少，跳过")
            continue

        scale = (len(yy) - pos) / float(pos)
        clf = xgb.XGBClassifier(**dict(PARAMS, scale_pos_weight=scale))
        # 时间序列切分：前 80% 训练，后 20% 验证
        split = int(len(X) * 0.8)
        clf.fit(X[:split], yy[:split], verbose=False)
        proba = clf.predict_proba(X[split:])[:, 1]
        pred = (proba >= 0.5).astype(int)
        acc = accuracy_score(yy[split:], pred)
        try:
            auc = roc_auc_score(yy[split:], proba)
        except Exception:
            auc = float("nan")
        # 类别极不平衡时准确率会失真（全猜否即可得高分），补充召回率/精确率如实反映识别力
        val_pos = int(yy[split:].sum())
        tp = int(((pred == 1) & (yy[split:] == 1)).sum())
        fp = int(((pred == 1) & (yy[split:] == 0)).sum())
        recall = tp / float(val_pos) if val_pos else 0.0
        precision = tp / float(tp + fp) if (tp + fp) else 0.0
        baseline = 1 - val_pos / float(len(yy[split:]))
        print("验证集 %d 期 准确率 %.3f  AUC %.3f  正例 %d  猜中 %d  召回 %.3f  全猜否基线 %.3f" %
              (len(yy[split:]), acc, auc, val_pos, tp, recall, baseline))
        # 全量训练最终模型
        final = xgb.XGBClassifier(**dict(PARAMS, scale_pos_weight=scale))
        final.fit(X, yy, verbose=False)
        slim_export(final, os.path.join(OUT_DIR, "slim_%s.json" % kind))

        # 导出测试向量：最后 3 期的特征，供 JS 交叉验证
        summary[kind] = {
            "file": "slim_%s.json" % kind,
            "samples": len(idx), "positive": pos,
            "val_acc": round(float(acc), 4), "val_auc": round(float(auc), 4),
            "val_recall": round(float(recall), 4), "val_precision": round(float(precision), 4),
            "val_baseline": round(float(baseline), 4),
            "scale_pos_weight": round(float(scale), 4),
            "probe": [list(map(lambda v: None if pd.isna(v) else v, X_all.iloc[i].values)) for i in idx[-3:]],
            "probe_expect": [int(y[i]) for i in idx[-3:]],
        }

    # size 直接复用用户已训练的模型，转成 slim 供 JS 推理
    size_model = xgb.XGBClassifier()
    size_model.load_model(os.path.join(BASE, "xgboost_next_model.json"))
    slim_export(size_model, os.path.join(OUT_DIR, "slim_size.json"))
    summary["size"] = {
        "file": "slim_size.json",
        "source": "xgboost_next_model.json（用户已训练，验证准确率 0.6639）",
        "samples": len([r for r in rows if r.get("result") in ("redBig", "blueBig")]) - 1,
        "val_acc": 0.6639,
        "val_auc": None,
    }
    # 导出 meta：特征列、标签、模型说明
    bundle = {
        "feature_cols": feature_cols,
        "models": summary,
        "note": "特征口径：过滤 result 非 redBig/blueBig 后在过滤序列上算 lag/rolling，NaN 填 0；size 预测过滤序列的下一 redBig/blueBig 方向，u6/单双 预测原始序列下一期。",
        "trainedAt": pd.Timestamp.now(tz="Asia/Shanghai").isoformat(),
    }
    with open(os.path.join(OUT_DIR, "meta.json"), "w", encoding="utf-8") as f:
        json.dump(bundle, f, ensure_ascii=False, indent=2)
    print("\n导出目录:", OUT_DIR)
    print("文件:", os.listdir(OUT_DIR))


if __name__ == "__main__":
    main()
