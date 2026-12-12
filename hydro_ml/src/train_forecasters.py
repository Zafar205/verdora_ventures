"""Train and test the forecasting models (SDS 5.4).

Two views of the same models:
  1. Time split: oldest 70% train, next 15% validation, last 15% test, per unit. Settings and the served
     model are chosen on validation, then refitted on train + validation and scored on test.
  2. Leave one compartment out: train on five AGC4 compartments plus synthetic_v2, test on the sixth.
     Uses the settings from view 1. Nothing is tuned on it.

Run from hydro_ml/:  .venv/bin/python src/train_forecasters.py
                     .venv/bin/python src/train_forecasters.py --serve xgboost
With --serve xgboost every candidate is still trained and scored, but XGBoost is served for every target and
source, so one model family is used throughout (it uses its own checkpoint folder).
All models predict the change from the current value, because later test data can be outside the
range seen in training (a hotter month, for example) and trees cannot extrapolate.
"""
import argparse
import json
import warnings
from datetime import datetime, timezone

import joblib
import numpy as np
import pandas as pd
from sklearn.base import clone
from sklearn.ensemble import HistGradientBoostingRegressor, RandomForestRegressor
from sklearn.impute import SimpleImputer
from sklearn.linear_model import Ridge
from sklearn.pipeline import make_pipeline
from sklearn.preprocessing import StandardScaler

from common import CLIMATE_COLS, PROCESSED, ROOT
from features import HISTORY_STEPS, build_features, future_value, use_drain_as_root_zone

try:
    from xgboost import XGBRegressor
    XGB_PROBLEM = None
except Exception as error:                            # XGBoostError when libomp is missing
    XGBRegressor = None
    XGB_PROBLEM = str(error).strip().splitlines()[0] if str(error).strip() else type(error).__name__

SOURCES = ["agc4", "synthetic_v2"]                    # synthetic_v1 is excluded on purpose
TARGETS = [(v, 60) for v in CLIMATE_COLS + ["ph", "ec_ms_cm", "water_temperature_c"]] + [("air_temperature_c", 360)]
REQUIRED_GAIN = 15                                    # % lower MAE than persistence
VERSION = "v2"
SEED = 42
MODELS, OUTPUTS = ROOT / "models", ROOT / "outputs"
CHECKPOINTS = OUTPUTS / "checkpoints"                 # one file per finished target, so a stopped run can resume
SERVE = "best"                                        # "best" = best on validation; "xgboost" = always XGBoost


def candidates():
    """model name: list of (settings, unfitted model) to compare on validation data."""
    grid = {
        "ridge": [({"alpha": a}, make_pipeline(SimpleImputer(strategy="median", add_indicator=True,
                                                             keep_empty_features=True),
                                               StandardScaler(), Ridge(alpha=a))) for a in (10, 1000)],
        "random_forest": [({"min_samples_leaf": leaf},
                           RandomForestRegressor(n_estimators=100, min_samples_leaf=leaf, max_features=0.3,
                                                 max_samples=0.5, n_jobs=-1, random_state=SEED)) for leaf in (10, 50)],
        # Stand-in for XGBoost. No early stopping: it would validate on shuffled rows.
        "hist_gb": [({"max_leaf_nodes": leaves},
                     HistGradientBoostingRegressor(loss="absolute_error", max_iter=300, learning_rate=0.05,
                                                   max_leaf_nodes=leaves, min_samples_leaf=50, max_features=0.5,
                                                   early_stopping=False, random_state=SEED)) for leaves in (15, 63)],
    }
    if XGBRegressor:
        grid["xgboost"] = [({"max_depth": depth},
                            XGBRegressor(objective="reg:absoluteerror", n_estimators=400, learning_rate=0.05,
                                         max_depth=depth, subsample=0.8, colsample_bytree=0.5, min_child_weight=20,
                                         n_jobs=-1, random_state=SEED)) for depth in (4, 7)]
    return grid


def load_data():
    df = pd.read_parquet(PROCESSED / "training.parquet")
    return use_drain_as_root_zone(df[df["source"].isin(SOURCES)]).reset_index(drop=True)


def split_by_time(df, steps):
    """Part per row: oldest 70% 'train', next 15% 'val', last 15% 'test' of each unit.

    Rows whose target falls in the next part are 'gap1' (train to val) or 'gap2' (val to test), so no
    part sees another's readings as a label.
    """
    part = pd.Series("", index=df.index, dtype=object)
    for _, g in df.groupby(["source", "unit_id"]):
        start, end = g["timestamp"].min(), g["timestamp"].max()
        cut1, cut2 = start + 0.70 * (end - start), start + 0.85 * (end - start)
        now, target = g["timestamp"], g["timestamp"] + pd.Timedelta(minutes=5 * steps)
        part[g.index] = np.select([target < cut1, now < cut1, target < cut2, now < cut2],
                                  ["train", "gap1", "val", "gap2"], "test")
    return part


def usable_rows(df, column, steps):
    """Rows with a full hour of history, a target, and no flagged sensor now or at the target time."""
    history = df.groupby("segment_id").cumcount() >= HISTORY_STEPS
    future_suspect = future_value(df.assign(s=df["suspect_sensor"].astype(float)), "s", steps)
    ok = history & df[column].notna() & future_value(df, column, steps).notna()
    ok &= ~df["suspect_sensor"] & (future_suspect == 0)
    if column in CLIMATE_COLS:                        # tomato and capsicum share one climate: count it once
        ok &= df["unit_id"] != "capsicum_1"
    return ok


def mae(error):
    return float(np.mean(np.abs(error)))


def gain(error, baseline_error):
    """% lower MAE than the baseline."""
    return 100 * (1 - mae(error) / mae(baseline_error))


def gain_by_source(error, baseline_error, source):
    return {str(s): gain(error[source == s], baseline_error[source == s]) for s in np.unique(source)}


def choose_settings(X, y, rows, source):
    """model name: (settings, unfitted model, validation gain per source), best settings per model."""
    chosen = {}
    for name, options in candidates().items():
        best = None
        for settings, model in options:
            fitted = clone(model).fit(X.loc[rows["train"]], y[rows["train"]])
            error = y[rows["val"]] - fitted.predict(X.loc[rows["val"]])
            gains = gain_by_source(error.to_numpy(), y[rows["val"]].to_numpy(), source[rows["val"]].to_numpy(str))
            if best is None or np.mean(list(gains.values())) > np.mean(list(best[2].values())):
                best = (settings, model, gains)
        chosen[name] = best
        print(f"  {name}: {best[0]}, validation gain "
              + ", ".join(f"{s} {g:+.1f}%" for s, g in best[2].items()), flush=True)
    return chosen


def choose_served(chosen):
    """Per source the best model on validation, or persistence if none beats it (or XGBoost if forced)."""
    served = {}
    for s in next(iter(chosen.values()))[2]:
        if SERVE == "xgboost":
            served[s] = "xgboost"
            continue
        best = max(chosen, key=lambda name: chosen[name][2][s])
        served[s] = best if chosen[best][2][s] > 0 else "persistence"
    return served


def time_split_view(X, y, source, rows, chosen, served):
    """Refit on train + validation and score on test. Returns result rows and the fitted models."""
    test_y, test_source = y[rows["test"]].to_numpy(), source[rows["test"]].to_numpy(str)
    fitted, errors = {}, {"persistence": test_y}      # persistence predicts no change
    for name, (_, model, _) in chosen.items():
        fitted[name] = clone(model).fit(X.loc[rows["refit"]], y[rows["refit"]])
        errors[name] = test_y - fitted[name].predict(X.loc[rows["test"]])
    results = [{"source": str(s), "model": name, "test_rows": int((test_source == s).sum()),
                "test_mae": mae(e[test_source == s]), "gain_vs_persistence_pct": gain(e[test_source == s], test_y[test_source == s]),
                "served": served[s] == name}
               for s in np.unique(test_source) for name, e in errors.items()]
    return results, fitted


def compartment_view(df, X, y, ok, chosen):
    """Leave one AGC4 compartment out. Compartments without this variable are skipped."""
    agc4 = df["source"] == "agc4"
    results = []
    for unit in sorted(df.loc[ok & agc4, "unit_id"].unique()):
        held_out = agc4 & (df["unit_id"] == unit)
        train, test = df.index[ok & ~held_out], df.index[ok & held_out]
        test_y = y[test].to_numpy()
        results.append({"compartment": unit, "model": "persistence", "test_rows": len(test), "test_mae": mae(test_y),
                        "gain_vs_persistence_pct": 0.0})
        for name, (_, model, _) in chosen.items():
            error = test_y - clone(model).fit(X.loc[train], y[train]).predict(X.loc[test])
            results.append({"compartment": unit, "model": name, "test_rows": len(test), "test_mae": mae(error),
                            "gain_vs_persistence_pct": gain(error, test_y)})
        print(f"  left out {unit}", flush=True)
    return results


def time_split_rows(key, results):
    return [{**key, **r, "served": bool(r["served"])} for r in results]


def goal(value):
    return "ok" if value >= REQUIRED_GAIN else "MISS"


def write_markdown(time_split, compartments):
    models = list(dict.fromkeys(time_split["model"]))
    if SERVE == "xgboost":
        served_text = ["MAE, with the improvement over persistence (no change) in brackets. **Bold** is the served model: XGBoost for",
                       "every target and source (run with --serve xgboost), whatever scored best. MISS = served model less than",
                       f"{REQUIRED_GAIN}% better than persistence. `hist_gb` is scikit-learn gradient boosting trained on absolute error.", ""]
    else:
        served_text = ["MAE, with the improvement over persistence (no change) in brackets. **Bold** is the served model: the best one on",
                       f"validation data for that source, or persistence if none beat it. MISS = served model less than {REQUIRED_GAIN}% better than",
                       "persistence. `hist_gb` is scikit-learn gradient boosting trained on absolute error.", ""]
    lines = ["# Forecast results", ""] + served_text
    if XGB_PROBLEM:
        lines += [f"XGBoost was skipped because it could not be loaded: {XGB_PROBLEM}", ""]
    lines += ["## View 1: time split (test = last 15% of each unit)", "",
              "Settings and served model chosen on validation, then refitted on train + validation. **The test period was already",
              "looked at for version v1, and v1's results led to the changes in v2, so this view is no longer fully independent.**", "",
              "| Target | Horizon | Source | " + " | ".join(models) + " | 15% goal |", "|---" * (len(models) + 4) + "|"]
    for (target, horizon, source), g in time_split.groupby(["target", "horizon_min", "source"], sort=False):
        cells = []
        for _, r in g.iterrows():
            text = f"{r['test_mae']:.3g}" + ("" if r["model"] == "persistence" else f" ({r['gain_vs_persistence_pct']:+.0f}%)")
            cells.append(f"**{text}**" if r["served"] else text)
        lines.append(f"| {target} | {horizon} min | {source} | " + " | ".join(cells)
                     + f" | {goal(g.loc[g['served'], 'gain_vs_persistence_pct'].iloc[0])} |")

    lines += ["", "## View 2: leave one AGC4 compartment out", "",
              "Trained on the other compartments plus synthetic_v2 and tested on the full series of the one left out. Each cell is the",
              "mean over compartments of MAE and of the improvement, then the standard deviation and range of the improvement.",
              "Nothing was tuned on this view. All compartments ran in the same weeks under the same weather, so it tests a new",
              "compartment, not a new season. Settings come from view 1, whose validation data includes every compartment.", "",
              "| Target | Horizon | Compartments | " + " | ".join(models) + " | 15% goal (mean) |", "|---" * (len(models) + 4) + "|"]
    for (target, horizon), g in compartments.groupby(["target", "horizon_min"], sort=False):
        cells = []
        for name in models:
            m = g[g["model"] == name]
            gains = m["gain_vs_persistence_pct"]
            text = f"{m['test_mae'].mean():.3g}"
            if name != "persistence":
                text += f" ({gains.mean():+.0f}% ± {gains.std():.0f}, {gains.min():+.0f} to {gains.max():+.0f})"
            cells.append(f"**{text}**" if m["served"].iloc[0] else text)
        lines.append(f"| {target} | {horizon} min | {g['compartment'].nunique()} | " + " | ".join(cells)
                     + f" | {goal(g.loc[g['served'], 'gain_vs_persistence_pct'].mean())} |")
    (OUTPUTS / "forecast_results.md").write_text("\n".join(lines) + "\n", encoding="utf-8")


def main():
    global SERVE, CHECKPOINTS
    parser = argparse.ArgumentParser()
    parser.add_argument("--serve", choices=["best", "xgboost"], default="best",
                        help="best = best model on validation per source; xgboost = serve XGBoost everywhere")
    SERVE = parser.parse_args().serve
    if SERVE == "xgboost":
        if XGB_PROBLEM:
            raise SystemExit("--serve xgboost needs XGBoost, which could not be loaded: " + XGB_PROBLEM)
        CHECKPOINTS = OUTPUTS / "checkpoints_serve_xgboost"
    print("Served model: " + SERVE)
    print("XGBoost skipped, it could not be loaded: " + XGB_PROBLEM if XGB_PROBLEM else "XGBoost available")
    df = load_data()
    all_features = build_features(df)
    CHECKPOINTS.mkdir(exist_ok=True)
    for column, minutes in TARGETS:
        checkpoint = CHECKPOINTS / f"{column}_{minutes}min_{VERSION}.json"
        if checkpoint.exists():
            print(f"\n{column} +{minutes} min: already done, see {checkpoint.name}", flush=True)
            continue
        steps = minutes // 5
        ok, part = usable_rows(df, column, steps), split_by_time(df, steps)
        y = future_value(df, column, steps) - df[column]
        # Drop features with no values for this target (water temperature exists only in synthetic_v2).
        # scikit-learn gradient boosting fails on an empty column.
        X = all_features.loc[:, all_features.loc[ok].notna().any()]
        rows = {p: df.index[ok & (part == p)] for p in ["train", "val", "test"]}
        rows["refit"] = df.index[ok & part.isin(["train", "gap1", "val"])]
        print(f"\n{column} +{minutes} min: " + ", ".join(f"{p} {len(i):,}" for p, i in rows.items()), flush=True)
        chosen = choose_settings(X, y, rows, df["source"])
        served = choose_served(chosen)
        print("  served:", served, flush=True)

        results, fitted = time_split_view(X, y, df["source"], rows, chosen, served)
        key = {"target": column, "horizon_min": minutes}
        held_out = compartment_view(df, X, y, ok, chosen)

        files = {}
        for name in sorted(set(served.values()) - {"persistence"}):
            files[name] = f"{column}_{minutes}min_{name}_{VERSION}.joblib"
            joblib.dump(fitted[name], MODELS / files[name], compress=3)
        entry = {
            **key, "version": VERSION, "trained_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
            "predicts": "change from the current value; add the current value to get the forecast. persistence = no change",
            "data_sources": sorted(served), "trained_on": "oldest 85% of each unit",
            "served": {s: {"model": name, "file": files.get(name), "settings": chosen[name][0] if name in chosen else None,
                           "validation_gain_pct": round(chosen[name][2][s], 1) if name in chosen else 0.0,
                           "test_time_split": next({"mae": round(r["test_mae"], 4),
                                                    "gain_vs_persistence_pct": round(r["gain_vs_persistence_pct"], 1)}
                                                   for r in results if r["source"] == s and r["served"])}
                       for s, name in served.items()},
            "features": list(X.columns)}
        checkpoint.write_text(json.dumps({"registry": entry, "time_split": time_split_rows(key, results),
                                          "compartments": [{**key, **r, "served": r["model"] == served.get("agc4")}
                                                           for r in held_out]}, indent=1), encoding="utf-8")

    parts = [json.loads((CHECKPOINTS / f"{c}_{m}min_{VERSION}.json").read_text(encoding="utf-8")) for c, m in TARGETS]
    registry = [p["registry"] for p in parts]
    time_rows = [r for p in parts for r in p["time_split"]]
    compartment_rows = [r for p in parts for r in p["compartments"]]
    time_split, compartments = pd.DataFrame(time_rows), pd.DataFrame(compartment_rows)
    time_split["meets_15pct"] = time_split["gain_vs_persistence_pct"] >= REQUIRED_GAIN
    time_split.round(4).to_csv(OUTPUTS / "forecast_results.csv", index=False)
    compartments.round(4).to_csv(OUTPUTS / "forecast_results_compartments.csv", index=False)
    write_markdown(time_split, compartments)
    (MODELS / "registry.json").write_text(json.dumps(registry, indent=1), encoding="utf-8")
    print("\n" + (OUTPUTS / "forecast_results.md").read_text())


if __name__ == "__main__":
    warnings.filterwarnings("ignore", message="X does not have valid feature names")
    main()
