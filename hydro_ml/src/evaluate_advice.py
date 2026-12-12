"""How well the served models and the recommender work against the crop ranges (report, Dec 2026).

Uses the synthetic_v2 test period only (last 15% of each unit, never used to fit the served models) because it
is the only source with crop, stage and every variable. For each target:

  1. Range compliance: share of test readings inside the company range for that crop and stage.
  2. Early warning: an "event" is a reading inside the range now that is outside it at the horizon. The served
     model warns when its forecast is outside the range. Recall = events warned about; precision = warnings that
     came true. Persistence ("no change") can never warn about such an event, so every event it misses.
  3. Out-of-range state at the horizon: forecast outside vs actually outside (accuracy, F1), model vs persistence.
  4. Advice: the recommender runs on every test step (current readings + model forecasts). Reports how often it
     says raise / lower / keep, the mean suitability score now vs at the setpoint, that every setpoint is inside
     the allowed range, and whether the simulated rule-based controller acted the same way when a limit was crossed.

Run from hydro_ml/:  .venv/bin/python src/evaluate_advice.py
Writes outputs/advice_evaluation.json and outputs/advice_evaluation.md.
"""
import json
import warnings

import joblib
import numpy as np
import pandas as pd

from common import CLIMATE_COLS, ROOT_ZONE_COLS
from features import build_features, future_value
from recommender import load_curves, recommend
from train_forecasters import MODELS, OUTPUTS, load_data, split_by_time, usable_rows

PROFILE = {"cherry_tomato": "tomato"}
LOCAL = "Asia/Karachi"
DAY = (6, 20)
DAY_ONLY = {"co2_ppm", "ppfd"}
# Simulated controller actuator that should be on when a limit is crossed in this direction.
CONTROLLER = {("air_temperature_c", "high"): "fan_on", ("ppfd", "low"): "lamps_pct", ("co2_ppm", "low"): "co2_dosing_on",
              ("ph", "high"): "acid_pump_on", ("ph", "low"): "base_pump_on", ("ec_ms_cm", "low"): "nutrient_pump_on",
              ("ec_ms_cm", "high"): "water_valve_on", ("relative_humidity_pct", "low"): "cooling_pad_on"}


def limits_for(df, column, curves):
    """(low, high) per row: the crop range, or for the shared hydroponic climate the overlap of tomato and capsicum."""
    low, high = pd.Series(np.nan, index=df.index), pd.Series(np.nan, index=df.index)
    for (crop, stage), rows in df.groupby(["crop", "stage"]).groups.items():
        c = curves[PROFILE.get(crop, crop)].get(stage, {}).get(column)
        if c:
            low[rows], high[rows] = c["min"], c["max"]
    if column in CLIMATE_COLS:                         # hydroponic climate: tomato row stands for the shed
        for stage, rows in df[df["crop"] == "cherry_tomato"].groupby("stage").groups.items():
            t, p = curves["tomato"][stage][column], curves["capsicum"][stage][column]
            low[rows], high[rows] = max(t["min"], p["min"]), min(t["max"], p["max"])
    return low, high


def f1(tp, fp, fn):
    return 2 * tp / (2 * tp + fp + fn) if tp else 0.0


def warning_scores(now, future, forecast, low, high):
    inside_now = now.between(low, high)
    out_future = ~future.between(low, high)
    out_pred = ~forecast.between(low, high)
    out_now = ~inside_now
    event = inside_now & out_future
    warned = inside_now & out_pred
    tp, fp = int((event & warned).sum()), int((warned & ~event).sum())
    res = {"rows": int(len(now)), "inside_now_pct": round(100 * inside_now.mean(), 1),
           "events": int(event.sum()), "warned": int(warned.sum()), "caught": tp,
           "recall_pct": round(100 * tp / event.sum(), 1) if event.sum() else None,
           "precision_pct": round(100 * tp / warned.sum(), 1) if warned.sum() else None}
    for name, pred in [("model", out_pred), ("persistence", out_now)]:
        tp_, fp_, fn_ = int((pred & out_future).sum()), int((pred & ~out_future).sum()), int((~pred & out_future).sum())
        res[f"{name}_state_accuracy_pct"] = round(100 * (pred == out_future).mean(), 1)
        res[f"{name}_state_f1"] = round(f1(tp_, fp_, fn_), 3)
    return res


def main():
    registry = json.loads((MODELS / "registry.json").read_text())
    curves = load_curves()
    all_df = load_data()
    df = all_df[all_df["source"] == "synthetic_v2"]
    feats = build_features(all_df).loc[df.index]
    local_hour = df["timestamp"].dt.tz_convert(LOCAL).dt.hour
    is_day = local_hour.between(DAY[0], DAY[1] - 1)

    forecasts, results = {}, []
    for entry in registry:
        column, minutes = entry["target"], entry["horizon_min"]
        served = entry["served"].get("synthetic_v2")
        if not served:
            continue
        steps = minutes // 5
        ok = usable_rows(df, column, steps) & (split_by_time(df, steps) == "test")
        rows = df.index[ok]
        now, future = df.loc[rows, column], future_value(df, column, steps).loc[rows]
        if served["file"]:
            model = joblib.load(MODELS / served["file"])
            forecast = now + model.predict(feats.loc[rows, entry["features"]])
        else:
            forecast = now.copy()
        forecast = pd.Series(np.asarray(forecast, dtype=float), index=rows)
        if minutes == 60:
            forecasts[column] = forecast
        low, high = limits_for(df.loc[rows], column, curves)
        keep = low.notna() & (is_day.loc[rows] if column in DAY_ONLY else True)
        r = warning_scores(now[keep], future[keep], forecast[keep], low[keep], high[keep])
        r.update({"target": column, "horizon_min": minutes, "model": served["model"],
                  "mae": round(float(np.mean(np.abs(future - forecast))), 4),
                  "persistence_mae": round(float(np.mean(np.abs(future - now))), 4),
                  "by_crop": {}})
        for crop, idx in df.loc[rows[keep]].groupby("crop").groups.items():
            if column in CLIMATE_COLS and crop == "capsicum":
                continue
            label = "tomato + capsicum shed" if (column in CLIMATE_COLS and crop == "cherry_tomato") else crop
            r["by_crop"][label] = warning_scores(now[idx], future[idx], forecast[idx], low[idx], high[idx])
        results.append(r)
        print(column, minutes, {k: r[k] for k in ["events", "caught", "recall_pct", "precision_pct"]}, flush=True)

    # Advice on every test step where the shed has readings for all its sections.
    test = df.index[split_by_time(df, 12) == "test"]
    t = df.loc[test]
    advice_rows, out_of_range = [], []
    where = {(u, ts): i for i, u, ts in zip(df.index, df["unit_id"], df["timestamp"])}
    for shed, units in [("hydroponic", ["cherry_tomato_1", "capsicum_1"]), ("aeroponic", ["iceberg_lettuce_1"])]:
        parts = {u: t[t["unit_id"] == u].set_index("timestamp") for u in units}
        stamps = sorted(set.intersection(*(set(p.index) for p in parts.values())))
        for ts in stamps[::3]:                         # every 15 minutes is plenty
            first = parts[units[0]].loc[ts]
            fc = lambda col, unit: float(forecasts[col].get(where[(unit, ts)], np.nan)) if col in forecasts else np.nan
            sections = [{"crop": u.rsplit("_", 1)[0], "stage": parts[u].loc[ts, "stage"], "area_m2": 90,
                         "readings": {v: parts[u].loc[ts, v] for v in ROOT_ZONE_COLS + ["irrigation_events_per_day"]},
                         "forecasts": {v: fc(v, u) for v in ROOT_ZONE_COLS}} for u in units]
            hour = pd.Timestamp(ts).tz_convert(LOCAL).hour
            res = recommend(shed, sections, {v: first[v] for v in CLIMATE_COLS},
                            {v: fc(v, units[0]) for v in CLIMATE_COLS}, is_day=DAY[0] <= hour < DAY[1], curves=curves)
            for scope, rows, src in [("climate", res["climate"], first)] + [
                    (s["crop"], s["setpoints"], parts[u].loc[ts]) for s, u in zip(res["sections"], units)]:
                for row in rows:
                    gap, lim = row["gap"], row["allowed_range"]
                    action = "none" if gap is None else "keep" if abs(gap) < 1e-9 or row["advice"].startswith("Keep") else (
                        "raise" if gap > 0 else "lower")
                    inside = lim is None or (lim[0] - 1e-9 <= row["setpoint"] <= lim[1] + 1e-9)
                    advice_rows.append({"shed": shed, "scope": scope, "variable": row["variable"], "action": action,
                                        "score_now": row["score_now"], "score_at_setpoint": row["score_at_setpoint"],
                                        "setpoint_inside_range": inside})
                    cur = row["current"]
                    if lim is not None and cur is not None:
                        side = "high" if cur > lim[1] else "low" if cur < lim[0] else None
                        act = CONTROLLER.get((row["variable"], side)) if side else None
                        if act and act in src and not pd.isna(src[act]):
                            out_of_range.append({"variable": row["variable"], "side": side, "actuator": act,
                                                 "advice_points_back": (action == "lower") if side == "high" else (action == "raise"),
                                                 "controller_on": bool(src[act] > 0)})
    adv = pd.DataFrame(advice_rows)
    summary = []
    for (scope, variable), g in adv.groupby(["scope", "variable"], sort=False):
        a = g["action"].value_counts(normalize=True) * 100
        summary.append({"scope": scope, "variable": variable, "steps": len(g),
                        "raise_pct": round(a.get("raise", 0), 1), "lower_pct": round(a.get("lower", 0), 1),
                        "keep_pct": round(a.get("keep", 0), 1),
                        "mean_score_now": round(g["score_now"].dropna().mean(), 2),
                        "mean_score_at_setpoint": round(g["score_at_setpoint"].mean(), 2),
                        "setpoints_inside_range_pct": round(100 * g["setpoint_inside_range"].mean(), 1)})
    agree = pd.DataFrame(out_of_range)
    agreement = []
    for (v, side, act), g in agree.groupby(["variable", "side", "actuator"]):
        agreement.append({"variable": v, "side": side, "actuator": act, "steps_out_of_range": len(g),
                          "advice_points_back_pct": round(100 * g["advice_points_back"].mean(), 1),
                          "controller_on_pct": round(100 * g["controller_on"].mean(), 1)})
    out = {"forecast_and_warning": results, "advice": summary, "controller_agreement": agreement,
           "advice_steps": int(adv.groupby("shed").size().sum())}
    (OUTPUTS / "advice_evaluation.json").write_text(json.dumps(out, indent=1, default=float), encoding="utf-8")

    md = ["# Advice evaluation (synthetic_v2 test period)", "",
          "| Target | Horizon | Model | MAE | Persistence MAE | Inside range now | Events | Caught | Recall | Precision | State F1 model | State F1 persistence |",
          "|---|---|---|---|---|---|---|---|---|---|---|---|"]
    for r in results:
        md.append(f"| {r['target']} | {r['horizon_min']} | {r['model']} | {r['mae']:.3g} | {r['persistence_mae']:.3g} | "
                  f"{r['inside_now_pct']}% | {r['events']} | {r['caught']} | {r['recall_pct']}% | {r['precision_pct']}% | "
                  f"{r['model_state_f1']} | {r['persistence_state_f1']} |")
    md += ["", "| Scope | Variable | Steps | Raise | Lower | Keep | Score now | Score at setpoint | Setpoint in range |",
           "|---|---|---|---|---|---|---|---|---|"]
    for s in summary:
        md.append(f"| {s['scope']} | {s['variable']} | {s['steps']} | {s['raise_pct']}% | {s['lower_pct']}% | {s['keep_pct']}% | "
                  f"{s['mean_score_now']} | {s['mean_score_at_setpoint']} | {s['setpoints_inside_range_pct']}% |")
    md += ["", "| Variable | Side | Controller actuator | Steps out of range | Advice points back | Controller on |",
           "|---|---|---|---|---|---|"]
    for a in agreement:
        md.append(f"| {a['variable']} | {a['side']} | {a['actuator']} | {a['steps_out_of_range']} | "
                  f"{a['advice_points_back_pct']}% | {a['controller_on_pct']}% |")
    (OUTPUTS / "advice_evaluation.md").write_text("\n".join(md) + "\n", encoding="utf-8")
    print("\n".join(md))


if __name__ == "__main__":
    warnings.filterwarnings("ignore", message="X does not have valid feature names")
    main()
