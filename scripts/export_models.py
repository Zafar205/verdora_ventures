"""Export the served synthetic_v2 models to plain JSON trees for the TypeScript runtime."""
import json, sys
from pathlib import Path
import joblib, numpy as np

ML = Path(sys.argv[1]); OUT = Path(sys.argv[2]); OUT.mkdir(parents=True, exist_ok=True)
reg = json.loads((ML / "models/registry.json").read_text())

def fin(x):
    x = float(x)
    return 1e308 if x == float("inf") else -1e308 if x == float("-inf") else x
def f32(a): return [fin(np.float32(v)) for v in a]

def export_hgb(m):
    trees = []
    for it in m._predictors:
        n = it[0].nodes
        trees.append({
            "f": n["feature_idx"].astype(int).tolist(), "t": [fin(x) for x in n["num_threshold"]],
            "l": n["left"].astype(int).tolist(), "r": n["right"].astype(int).tolist(),
            "m": n["missing_go_to_left"].astype(int).tolist(), "leaf": n["is_leaf"].astype(int).tolist(),
            "v": [float(x) for x in n["value"]], "c": [float(x) for x in n["count"]],
        })
    assert not any(it[0].nodes["is_categorical"].any() for it in m._predictors)
    return {"kind": "trees", "cmp": "le", "base": float(np.ravel(m._baseline_prediction)[0]), "trees": trees}

def export_xgb(m):
    raw = json.loads(m.get_booster().save_raw("json"))
    lm = raw["learner"]["learner_model_param"]
    base = float(lm["base_score"].strip("[]").split(",")[0])
    assert raw["learner"]["objective"]["name"].startswith("reg:"), raw["learner"]["objective"]["name"]
    trees = []
    for t in raw["learner"]["gradient_booster"]["model"]["trees"]:
        l, r = t["left_children"], t["right_children"]
        leaf = [int(a == -1) for a in l]
        trees.append({"f": t["split_indices"], "t": f32(t["split_conditions"]), "l": l, "r": r,
                      "m": t["default_left"], "leaf": leaf,
                      "v": f32(t["split_conditions"]), "c": [float(x) for x in t["sum_hessian"]]})
    return {"kind": "trees", "cmp": "lt", "f32": True, "base": base, "trees": trees}

def export_ridge(p):
    imp, sc, rd = p.named_steps["simpleimputer"], p.named_steps["standardscaler"], p.named_steps["ridge"]
    ind = imp.indicator_.features_.tolist() if imp.indicator_ is not None else []
    return {"kind": "linear", "median": [None if np.isnan(x) else float(x) for x in imp.statistics_],
            "indicator": ind, "mean": sc.mean_.tolist(), "scale": sc.scale_.tolist(),
            "coef": np.ravel(rd.coef_).tolist(), "intercept": float(np.ravel(rd.intercept_)[0])}

out = []
for e in reg:
    s = e["served"].get("synthetic_v2")
    if not s: continue
    entry = {"target": e["target"], "horizon_min": e["horizon_min"], "features": e["features"], "model": s["model"],
             "test_mae": s["test_time_split"]["mae"], "gain_vs_persistence_pct": s["test_time_split"]["gain_vs_persistence_pct"]}
    if s["file"]:
        m = joblib.load(ML / "models" / s["file"])
        entry["fn"] = export_hgb(m) if s["model"] == "hist_gb" else export_xgb(m) if s["model"] == "xgboost" else export_ridge(m)
        if entry["fn"]["kind"] == "trees":
            n = entry["fn"]["trees"]
            print(e["target"], e["horizon_min"], s["model"], len(n), "trees")
    name = f"{e['target']}_{e['horizon_min']}"
    (OUT / f"{name}.json").write_text(json.dumps(entry, separators=(",", ":"), allow_nan=False))
    out.append(name)
(OUT / "index.json").write_text(json.dumps(out))
