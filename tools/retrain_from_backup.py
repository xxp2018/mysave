# -*- coding: utf-8 -*-
"""
用「新的同款备份 JSON」重训 App 的 AI 模型，并导出可直接导入真机的模型包。

与 App 端严格同一口径（80 特征，见 train_ai_models.py）：
  1) 按 time 升序；
  2) 特征只在过滤序列（仅 redBig/blueBig）上算 lag/rolling，NaN 填 0；
  3) 特征顺序按 ai-models/meta.json 的 feature_cols（80 列）。

训练的模型：
  size    : 下一期（过滤序列）是否 redBig   —— 与 App 现有大小模型同语义
  blueodd : 下一期（原始序列）蓝是否奇数
  redodd  : 下一期（原始序列）红是否奇数
  u6      : 默认不重训，沿用内置 slim_u6.json；加 --retrain-u6 参数则随新数据重训

导出物：一个 JSON 模型包，格式与 js/ai-predict.js 的 importBundle 一致：
  { "meta": {feature_cols, models:{...}, trainedAt, note},
    "models": { size:{base_score,trees}, blueodd:{...}, redodd:{...}, u6:{...} } }
在 App「设置 → AI 模型 → 导入模型」选择该文件即可生效，无需重装 APK。

用法：
  python tools/retrain_from_backup.py <新备份.json> [输出模型包.json]
  python tools/retrain_from_backup.py <新备份.json> [输出模型包.json] --retrain-u6
"""
import os
import sys
import json
import importlib.util

import numpy as np
import pandas as pd
import xgboost as xgb
from sklearn.metrics import accuracy_score, roc_auc_score

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
BUILTIN_DIR = os.path.join(ROOT, "ai-models")
DEFAULT_DATA = os.path.join(HERE, "data", "预测系统备份_2026-12-15.json")
DEFAULT_OUT = os.path.join(ROOT, "build-temp", "ai-model-bundle.json")

# 复用 train_ai_models.py 的特征工程/参数/导出函数，保证口径零偏差
_spec = importlib.util.spec_from_file_location(
    "tam", os.path.join(HERE, "train_ai_models.py"))
tam = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(tam)

LABELS = {
    "size": "大小（红大/蓝大）",
    "blueodd": "蓝单双",
    "redodd": "红单双",
    "u6": "终极6",
}


def build_labels(rows, keep_idx, kind):
    """返回 {rows下标: 0/1}。特征行必须是过滤序列里的行（keep_idx）。"""
    out = {}
    if kind == "size":
        # 过滤序列内相邻两期：下一期是否 redBig（与 train.py 的 shift(-1) 同义）
        for a, b in zip(keep_idx, keep_idx[1:]):
            out[a] = 1 if rows[b]["result"] == "redBig" else 0
    elif kind == "blueodd":
        # 原始序列下一期蓝的奇偶
        for a in keep_idx:
            if a + 1 < len(rows):
                out[a] = rows[a + 1]["blue"] % 2
    elif kind == "redodd":
        for a in keep_idx:
            if a + 1 < len(rows):
                out[a] = rows[a + 1]["red"] % 2
    elif kind == "u6":
        # 原始序列下一期是否 ultimate6（与 train_ai_models.py 的 make_label 同语义）
        for a in keep_idx:
            if a + 1 < len(rows):
                out[a] = 1 if rows[a + 1]["result"] == "ultimate6" else 0
    return out


def train_kind(rows, feat, cols, keep_idx, kind):
    labels = build_labels(rows, keep_idx, kind)
    idx = sorted(i for i in keep_idx if i in labels)
    X = feat[cols].iloc[idx].values.astype(float)
    y = np.array([int(labels[i]) for i in idx])
    pos = int(y.sum())
    if pos < 10 or (len(y) - pos) < 10:
        raise RuntimeError("%s 样本类别过少（正例 %d / 共 %d），无法训练" % (kind, pos, len(y)))

    scale = (len(y) - pos) / float(pos)
    params = dict(tam.PARAMS, scale_pos_weight=scale)

    split = int(len(X) * 0.8)
    clf = xgb.XGBClassifier(**params)
    clf.fit(X[:split], y[:split], verbose=False)
    proba = clf.predict_proba(X[split:])[:, 1]
    pred = (proba >= 0.5).astype(int)
    acc = accuracy_score(y[split:], pred)
    try:
        auc = roc_auc_score(y[split:], proba)
    except Exception:
        auc = float("nan")

    # 类别极不平衡时「准确率」会被全猜否刷高（如终极6），补充真实识别力指标：
    # 召回率 recall = 真正例里报对的比例；精确率 precision = 报正的里面真的比例；
    # baseline = 全猜否也能拿到的准确率。这三项写进模型包 meta，App 设置页会优先显示真值。
    yv = y[split:]
    val_pos = int(yv.sum())
    tp = int(((pred == 1) & (yv == 1)).sum())
    fp = int(((pred == 1) & (yv == 0)).sum())
    recall = tp / float(val_pos) if val_pos else 0.0
    precision = tp / float(tp + fp) if (tp + fp) else 0.0
    baseline = 1 - val_pos / float(len(yv))

    final = xgb.XGBClassifier(**params)
    final.fit(X, y, verbose=False)

    print("\n=== %s: 样本 %d, 正例 %d (%.1f%%) ===" %
          (LABELS[kind], len(idx), pos, 100.0 * pos / len(idx)))
    print("验证集 %d 期  准确率 %.4f  AUC %.4f  正例 %d  猜中 %d  召回 %.4f  全猜否基线 %.4f" %
          (len(yv), acc, auc, val_pos, tp, recall, baseline))
    return final, {
        "samples": len(idx), "positive": pos,
        "val_acc": round(float(acc), 4),
        "val_auc": None if np.isnan(auc) else round(float(auc), 4),
        "val_recall": round(float(recall), 4),
        "val_precision": round(float(precision), 4),
        "val_baseline": round(float(baseline), 4),
    }


def load_builtin_slim(name):
    with open(os.path.join(BUILTIN_DIR, "slim_%s.json" % name), "r", encoding="utf-8") as f:
        return json.load(f)


def main():
    argv = [a for a in sys.argv[1:] if a != "--retrain-u6"]
    retrain_u6 = "--retrain-u6" in sys.argv[1:]
    data_path = argv[0] if len(argv) > 0 else DEFAULT_DATA
    out_path = argv[1] if len(argv) > 1 else DEFAULT_OUT
    if not os.path.isfile(data_path):
        raise SystemExit("找不到数据文件: " + data_path)

    tam.DATA_PATH = data_path          # load_records() 读该全局变量
    rows = tam.load_records()
    feat, keep = tam.build_features(rows)
    with open(os.path.join(BUILTIN_DIR, "meta.json"), "r", encoding="utf-8") as f:
        builtin_meta = json.load(f)
    cols = builtin_meta["feature_cols"]
    X_all = feat[cols].apply(pd.to_numeric, errors="coerce").fillna(0)
    keep_idx = [i for i in range(len(rows)) if bool(keep.iloc[i])]

    print("数据文件:", data_path)
    print("有效记录:", len(rows), " 过滤序列期数:", len(keep_idx), " 特征数:", len(cols))
    from collections import Counter
    print("result 分布:", dict(Counter(r["result"] for r in rows)))

    models, info = {}, {}
    kinds = ("size", "blueodd", "redodd") + (("u6",) if retrain_u6 else ())
    for kind in kinds:
        final, meta = train_kind(rows, X_all, cols, keep_idx, kind)
        # slim_export 需要落盘路径，用临时文件
        import tempfile
        h, tmp = tempfile.mkstemp(suffix=".json")
        os.close(h)
        try:
            tam.slim_export(final, tmp)
            with open(tmp, "r", encoding="utf-8") as f:
                models[kind] = json.load(f)
        finally:
            try:
                os.remove(tmp)
            except Exception:
                pass
        info[kind] = dict(meta, file="slim_%s.json" % kind)

    # u6：默认沿用内置；--retrain-u6 时用上面已重训并导出的结果覆盖
    if not retrain_u6:
        models["u6"] = load_builtin_slim("u6")
        u6 = dict(builtin_meta["models"]["u6"])
        u6.pop("probe", None)
        u6.pop("probe_expect", None)
        u6["source"] = "沿用内置模型（未随新数据重训）"
        info["u6"] = u6

    bundle = {
        "meta": {
            "feature_cols": cols,
            "models": info,
            "note": builtin_meta.get("note", ""),
            "trainedAt": pd.Timestamp.now(tz="Asia/Shanghai").isoformat(),
            "dataFile": os.path.basename(data_path),
        },
        "models": models,
    }
    os.makedirs(os.path.dirname(out_path), exist_ok=True)
    with open(out_path, "w", encoding="utf-8") as f:
        json.dump(bundle, f, ensure_ascii=False, separators=(",", ":"))
    print("\n模型包已导出:", out_path)
    print("大小:", os.path.getsize(out_path), "bytes")
    print("在 App「设置 → AI 模型 → 导入模型」选择该文件即可生效")


if __name__ == "__main__":
    main()
