# -*- coding: utf-8 -*-
"""最终训练脚本（2026-12-21）：用全部历史数据重训 4 个模型，并写入诚实的滚动回测指标。

与旧脚本的区别：
  1) 模型包 meta 里的 val_acc / val_auc / val_recall / val_precision 改为
     「滚动时间回测（walk-forward）」结果，即每折只用历史训练、预测之后的期，
     更接近手机上的实际使用方式；同时保留单次 80/20 划分结果在 val_split_acc 供参考。
  2) 额外写入 val_forward_n / eval_method，说明指标口径。

用法：
  python tools/train_final.py <数据.json> [输出模型包.json]
"""
import os
import sys
import json
import tempfile
import importlib.util

import numpy as np
import pandas as pd
import xgboost as xgb
from sklearn.metrics import accuracy_score, roc_auc_score

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
BUILTIN_DIR = os.path.join(ROOT, "ai-models")

_spec = importlib.util.spec_from_file_location("tam", os.path.join(HERE, "train_ai_models.py"))
tam = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(tam)

LABELS = {"size": "大小（红大/蓝大）", "blueodd": "蓝单双", "redodd": "红单双", "u6": "终极6"}
WF_STEP = 40          # 滚动回测每折步长
WF_MIN_TRAIN = 300    # 首折最少训练期数


def build_labels(rows, keep_idx, kind):
    """与 App 同口径：size 取过滤序列下一期，其余取原始序列下一期。"""
    out = {}
    for a in keep_idx:
        if a + 1 >= len(rows):
            continue
        nxt = rows[a + 1]
        if kind == "size":
            nx = [b for b in keep_idx if b > a]
            if nx:
                out[a] = 1 if rows[nx[0]]["result"] == "redBig" else 0
        elif kind == "blueodd":
            out[a] = nxt["blue"] % 2
        elif kind == "redodd":
            out[a] = nxt["red"] % 2
        elif kind == "u6":
            out[a] = 1 if nxt["result"] == "ultimate6" else 0
    return out


def walk_forward(X, y):
    """滚动回测：返回 (命中率, AUC, 召回, 精确, 多数类基线, 期数, 折数)。"""
    n = len(y)
    probs, trues = [], []
    model_hits = base_hits = total = folds = 0
    for s in range(WF_MIN_TRAIN, n - 5, WF_STEP):
        Xu, yu = X[:s], y[:s]
        Xv, yv = X[s:s + WF_STEP], y[s:s + WF_STEP]
        pos = int(yu.sum())
        if pos < 8 or (len(yu) - pos) < 8 or len(yv) < 3:
            continue
        scale = (len(yu) - pos) / float(pos)
        clf = xgb.XGBClassifier(**dict(tam.PARAMS, scale_pos_weight=scale))
        clf.fit(Xu, yu, verbose=False)
        pv = clf.predict_proba(Xv)[:, 1]
        probs.extend(pv.tolist())
        trues.extend(yv.tolist())
        model_hits += int(((pv >= 0.5).astype(int) == yv).sum())
        maj = 1 if yu.mean() >= 0.5 else 0
        base_hits += int((maj == yv).sum())
        total += len(yv)
        folds += 1
    if not total:
        return None
    yt = np.array(trues)
    pp = np.array(probs)
    pred = (pp >= 0.5).astype(int)
    tp = int(((pred == 1) & (yt == 1)).sum())
    fp = int(((pred == 1) & (yt == 0)).sum())
    pos_v = int(yt.sum())
    try:
        auc = float(roc_auc_score(yt, pp))
    except Exception:
        auc = float("nan")
    return {
        "acc": model_hits / total,
        "auc": auc,
        "recall": tp / pos_v if pos_v else 0.0,
        "precision": tp / float(tp + fp) if (tp + fp) else 0.0,
        "baseline": base_hits / total,
        "n": total,
        "folds": folds,
    }


def split_eval(X, y):
    """单次 80/20 时间划分（旧口径，留作参考）。"""
    split = int(len(X) * 0.8)
    pos = int(y[:split].sum())
    if pos < 8 or (split - pos) < 8:
        return None
    scale = (split - pos) / float(pos)
    clf = xgb.XGBClassifier(**dict(tam.PARAMS, scale_pos_weight=scale))
    clf.fit(X[:split], y[:split], verbose=False)
    p = clf.predict_proba(X[split:])[:, 1]
    pred = (p >= 0.5).astype(int)
    return float(accuracy_score(y[split:], pred))


def main():
    if len(sys.argv) < 2:
        raise SystemExit("用法: python tools/train_final.py <数据.json> [输出模型包.json]")
    data_path = sys.argv[1]
    out_path = sys.argv[2] if len(sys.argv) > 2 else os.path.join(ROOT, "build-temp", "ai-model-bundle.json")
    if not os.path.isfile(data_path):
        raise SystemExit("找不到数据文件: " + data_path)

    tam.DATA_PATH = data_path
    rows = tam.load_records()
    feat, keep = tam.build_features(rows)
    with open(os.path.join(BUILTIN_DIR, "meta.json"), "r", encoding="utf-8") as f:
        cols = json.load(f)["feature_cols"]
    X_all = feat[cols].apply(pd.to_numeric, errors="coerce").replace([np.inf, -np.inf], np.nan).fillna(0)
    keep_idx = [i for i in range(len(rows)) if bool(keep.iloc[i])]

    print("数据文件:", os.path.basename(data_path))
    print("有效记录: %d   过滤序列: %d   特征数: %d" % (len(rows), len(keep_idx), len(cols)))
    from collections import Counter
    print("result 分布:", dict(Counter(r["result"] for r in rows)))
    print("\n评估口径：滚动时间回测（每折步长 %d 期，首折训练 %d 期），模拟实盘逐期预测\n" % (WF_STEP, WF_MIN_TRAIN))

    models, info = {}, {}
    for kind in ("size", "blueodd", "redodd", "u6"):
        lab = build_labels(rows, keep_idx, kind)
        idx = sorted(i for i in keep_idx if i in lab)
        X = X_all.iloc[idx].values.astype(float)
        y = np.array([int(lab[i]) for i in idx])
        pos = int(y.sum())
        if pos < 10 or (len(y) - pos) < 10:
            print("!! %s 样本类别过少（正 %d / 共 %d），跳过" % (kind, pos, len(y)))
            continue

        wf = walk_forward(X, y)
        sp = split_eval(X, y)

        # 全量训练最终模型
        scale = (len(y) - pos) / float(pos)
        final = xgb.XGBClassifier(**dict(tam.PARAMS, scale_pos_weight=scale))
        final.fit(X, y, verbose=False)

        fd, tmp = tempfile.mkstemp(suffix=".json")
        os.close(fd)
        try:
            tam.slim_export(final, tmp)
            with open(tmp, "r", encoding="utf-8") as f:
                models[kind] = json.load(f)
        finally:
            try:
                os.remove(tmp)
            except Exception:
                pass

        meta = {
            "samples": len(idx), "positive": pos,
            "eval_method": "walk-forward",
            "val_forward_n": wf["n"] if wf else 0,
            "val_forward_folds": wf["folds"] if wf else 0,
        }
        if wf:
            verdict = "无可用信号（等同随机）" if (wf["auc"] < 0.53 or wf["acc"] <= wf["baseline"] + 0.015) else "存在微弱信号"
            meta.update({
                "val_acc": round(wf["acc"], 4),
                "val_auc": None if np.isnan(wf["auc"]) else round(wf["auc"], 4),
                "val_recall": round(wf["recall"], 4),
                "val_precision": round(wf["precision"], 4),
                "val_baseline": round(wf["baseline"], 4),
                "verdict": verdict,
            })
            print("=== %-18s 样本 %4d 正例 %4d (%.1f%%) ===" % (LABELS[kind], len(idx), pos, 100.0 * pos / len(idx)))
            print("    滚动回测 %d 折 / %d 期：命中 %.4f  多数类基线 %.4f  AUC %.4f  召回 %.4f  精确 %.4f"
                  % (wf["folds"], wf["n"], wf["acc"], wf["baseline"], wf["auc"], wf["recall"], wf["precision"]))
            print("    → %s" % verdict)
        if sp is not None:
            meta["val_split_acc"] = round(sp, 4)
            print("    （参考）单次 80/20 划分准确率 %.4f" % sp)
        print()
        info[kind] = dict(meta, file="slim_%s.json" % kind)

    bundle = {
        "meta": {
            "feature_cols": cols,
            "models": info,
            "note": "特征口径与 App 完全一致（80 列，过滤序列上算 lag/rolling，NaN 填 0）。"
                    "指标为滚动时间回测（每折只用历史训练、预测之后的期），比单次划分更接近实盘。",
            "trainedAt": pd.Timestamp.now(tz="Asia/Shanghai").isoformat(),
            "dataFile": os.path.basename(data_path),
            "dataRecords": len(rows),
        },
        "models": models,
    }
    os.makedirs(os.path.dirname(os.path.abspath(out_path)), exist_ok=True)
    with open(out_path, "w", encoding="utf-8") as f:
        json.dump(bundle, f, ensure_ascii=False, separators=(",", ":"))
    print("模型包已导出:", out_path)
    print("大小: %d bytes（%.2f MB）" % (os.path.getsize(out_path), os.path.getsize(out_path) / 1048576.0))
    print("在 App「设置 → AI 模型 → 导入模型」选择该文件即可生效")


if __name__ == "__main__":
    main()
