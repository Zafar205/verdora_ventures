"""One command to retrain the forecasters on every source, test them honestly, and (optionally) promote them.

Run from hydro_ml/:
  .venv/bin/python src/retrain.py                  # rebuild data, evaluate, refit -> models/v<date>/ (served models untouched)
  .venv/bin/python src/retrain.py --skip-build     # reuse data/processed/
  .venv/bin/python src/retrain.py --promote models/v2026-12-10   # merge a finished version into models/registry.json

Steps per target (the 7 targets at 60 minutes and air temperature at 6 hours):
  1. Time split per unit (oldest 70% train, 15% validation, last 15% test). Settings and the served model type per
     source are chosen on validation. Served types are limited to ridge, hist_gb and xgboost (what the dashboard can run).
  2. Held-out units, never tuned on: leave one AGC4 compartment out, and leave one Pompeo lettuce trial out (all four
     replicates of a trial together, since they share one greenhouse air).
  3. Source check: the main model type is refitted without each partner source (and, for pH/EC, without the drain
     sources) and scored on the held-out units. A source that measurably hurts (removing it raises the held-out gain by
     at least 1 point on average and lowers none by more than 1) is left out of that target and logged.
  4. The served models are refitted on ALL usable rows of the included sources (train + validation + test).
New sensor data: put files in data/raw/live/ (CSV or parquet, common schema, source='verdora_live'); they are
loaded as their own source. --promote only replaces a served model where the new one is at least as good on every
held-out test both versions were scored on.
"""
import argparse
import json
import shutil
import warnings
from datetime import date, datetime, timezone

import joblib
import numpy as np
import pandas as pd
from sklearn.base import clone

from common import CLIMATE_COLS, PROCESSED, ROOT
from features import build_features, future_value_minutes, has_history, use_drain_as_root_zone
from train_forecasters import REQUIRED_GAIN, SEED, candidates, gain, mae

TRAIN_SOURCES = ["agc4", "synthetic_v2", "Pompeo_2022_US", "GreenhouseData_2020_Mexico", "AGC2_2019_Netherlands",
                 "cherrytomato_sensor_2024", "verdora_live"]
TARGETS = [(v, 60) for v in CLIMATE_COLS + ["ph", "ec_ms_cm", "water_temperature_c"]] + [("air_temperature_c", 360)]
SERVABLE = ["ridge", "hist_gb", "xgboost"]
HELD_OUT = {                                          # name: (source, how units are grouped)
    "agc4_leave_one_compartment_out": ("agc4", "unit_id"),
    "pompeo_leave_one_trial_out": ("Pompeo_2022_US", "trial"),
}
DRAIN = ["agc4", "AGC2_2019_Netherlands"]
CHECKS = {"Pompeo_2022_US": None, "GreenhouseData_2020_Mexico": None, "AGC2_2019_Netherlands": None,
          "drain pH/EC (agc4 + AGC2)": DRAIN}          # source group -> sources (None = the name itself)
HURTS_BY = 1.0                                        # percentage points
MODELS = ROOT / "models"
BASELINE_OUTPUTS = ROOT / "outputs"                   # v2 results, for a served version without held-out scores


# ---------------------------------------------------------------- data
def load_data():
    df = pd.read_parquet(PROCESSED / "training.parquet")
    df = use_drain_as_root_zone(df[df["source"].isin(TRAIN_SOURCES)]).reset_index(drop=True)
    df["trial"] = df["unit_id"].str.split("_").str[0]
    return df


def split_by_time(df, minutes):
    """'train' / 'gap1' / 'val' / 'gap2' / 'test' per row, cut per unit at 70% and 85% of its time span."""
    part = pd.Series("", index=df.index, dtype=object)
    for _, g in df.groupby(["source", "unit_id"]):
        start, end = g["timestamp"].min(), g["timestamp"].max()
        cut1, cut2 = start + 0.70 * (end - start), start + 0.85 * (end - start)
        now, target = g["timestamp"], g["timestamp"] + pd.Timedelta(minutes=minutes)
        part[g.index] = np.select([target < cut1, now < cut1, target < cut2, now < cut2],
                                  ["train", "gap1", "val", "gap2"], "test")
    return part


def usable_rows(df, column, minutes, excluded=()):
    future_suspect = future_value_minutes(df.assign(s=df["suspect_sensor"].astype(float)), "s", minutes)
    ok = has_history(df) & df[column].notna() & future_value_minutes(df, column, minutes).notna()
    ok &= ~df["suspect_sensor"] & (future_suspect == 0) & ~df["source"].isin(list(excluded))
    if column in CLIMATE_COLS:                        # tomato and capsicum share one climate: count it once
        ok &= df["unit_id"] != "capsicum_1"
    return ok


# ---------------------------------------------------------------- tests
def fit_predict(model, X, y, train, test):
    """Fit on `train` rows and predict `test` rows, leaving out features that are empty in the training rows
    (scikit-learn gradient boosting fails on an all-empty column)."""
    cols = X.columns[X.loc[train].notna().any()]
    return clone(model).fit(X.loc[train, cols], y[train]).predict(X.loc[test, cols])


def held_out(df, X, y, ok, model, sets=HELD_OUT):
    """{set: {"mean_gain_pct", "per_unit": {unit: gain}}} for units never seen in training."""
    out = {}
    for name, (source, by) in sets.items():
        mask = ok & (df["source"] == source)
        units = sorted(df.loc[mask, by].unique())
        if len(units) < 2:
            continue
        per = {}
        for u in units:
            test = mask & (df[by] == u)
            pred = fit_predict(model, X, y, ok & ~test, test)
            per[u] = round(gain(y[test].to_numpy() - pred, y[test].to_numpy()), 1)
        out[name] = {"mean_gain_pct": round(float(np.mean(list(per.values()))), 1), "per_unit": per}
    return out


def baseline_scores(df, features, y, ok, entry):
    """Held-out scores of the served (baseline) version for this target, per source key.

    Read from its registry if it has them. Otherwise: AGC4 from the v2 results files, and the baseline model run
    directly on held-out sources it was never trained on (fair, since it has not seen them).
    """
    scores = {}
    if entry is None:
        return scores
    # Sources the baseline was trained on. (v2 registries store trained_on as a sentence, so use data_sources.)
    trained = set(entry["trained_on"]) if isinstance(entry.get("trained_on"), dict) else set(entry.get("data_sources", []))
    compartments = pd.read_csv(BASELINE_OUTPUTS / "forecast_results_compartments.csv")
    for key, info in entry["served"].items():
        if info.get("evaluated_by"):
            scores[key] = {k: v["mean_gain_pct"] for k, v in info["evaluated_by"].items()}
            continue
        s = {}
        c = compartments[(compartments["target"] == entry["target"]) & (compartments["horizon_min"] == entry["horizon_min"])
                         & (compartments["model"] == info["model"])]
        if len(c):
            s["agc4_leave_one_compartment_out"] = round(float(c["gain_vs_persistence_pct"].mean()), 1)
        if info.get("file"):
            model = joblib.load(MODELS / info["file"])
            cols = info.get("features", entry["features"])
            for name, (source, by) in HELD_OUT.items():
                rows = ok & (df["source"] == source)
                if source in trained or name in s or not rows.any():
                    continue
                per = [gain(y[rows & (df[by] == u)].to_numpy()
                            - model.predict(features.loc[rows & (df[by] == u)].reindex(columns=cols)),
                            y[rows & (df[by] == u)].to_numpy()) for u in sorted(df.loc[rows, by].unique())]
                s[name] = round(float(np.mean(per)), 1)
        scores[key] = s
    return scores


# ---------------------------------------------------------------- one target
def run_target(df, features, column, minutes, baseline_entry, out):
    part = split_by_time(df, minutes)
    y_all = future_value_minutes(df, column, minutes) - df[column]
    log = {"target": column, "horizon_min": minutes}

    def prepare(excluded):
        ok = usable_rows(df, column, minutes, excluded)
        X = features.loc[:, features.loc[ok].notna().any()]
        rows = {p: ok & (part == p) for p in ["train", "val", "test"]}
        rows["refit"] = ok & part.isin(["train", "gap1", "val"])
        return ok, X, rows

    ok, X, rows = prepare(())
    src = df["source"]
    print(f"\n{column} +{minutes} min: " + ", ".join(f"{p} {int(r.sum()):,}" for p, r in rows.items()), flush=True)

    # 1. settings and served type per source, on validation
    chosen = {}
    for name, options in candidates().items():
        best = None
        for settings, model in options:
            err = y_all[rows["val"]] - fit_predict(model, X, y_all, rows["train"], rows["val"])
            gains = {s: gain(err[src[rows["val"]] == s].to_numpy(), y_all[rows["val"] & (src == s)].to_numpy())
                     for s in sorted(src[rows["val"]].unique())}
            if best is None or np.mean(list(gains.values())) > np.mean(list(best[2].values())):
                best = (settings, model, gains)
        chosen[name] = best
        print(f"  {name}: {best[0]}, validation " + ", ".join(f"{s} {g:+.1f}%" for s, g in best[2].items()), flush=True)

    def served_types(excluded):
        keys = [s for s in chosen["ridge"][2] if s not in excluded]
        out = {}
        for s in keys:
            best = max(SERVABLE, key=lambda n: chosen[n][2][s])
            out[s] = best if chosen[best][2][s] > 0 else "persistence"
        return out

    served = served_types(())
    main = max(SERVABLE, key=lambda n: np.mean(list(chosen[n][2].values())))

    # 3. source check with the main type
    excluded, checks = [], {}
    with_all = held_out(df, X, y_all, ok, chosen[main][1])
    for group, members in CHECKS.items():
        members = members or [group]
        if group.startswith("drain") and column not in ("ph", "ec_ms_cm"):
            continue
        if not (ok & src.isin(members)).any():
            continue
        ok_without = ok & ~src.isin(members)
        sets = {k: v for k, v in HELD_OUT.items() if v[0] not in members}
        without = held_out(df, X, y_all, ok_without, chosen[main][1], sets)
        diffs = {k: round(without[k]["mean_gain_pct"] - with_all[k]["mean_gain_pct"], 1) for k in without if k in with_all}
        hurts = bool(diffs) and np.mean(list(diffs.values())) >= HURTS_BY and min(diffs.values()) > -HURTS_BY
        checks[group] = {"model": main, "held_out_gain_with": {k: with_all[k]["mean_gain_pct"] for k in diffs},
                         "held_out_gain_without": {k: without[k]["mean_gain_pct"] for k in diffs},
                         "change_if_removed_pts": diffs, "excluded": hurts}
        print(f"  check {group}: removing it changes held-out gain by {diffs} -> {'EXCLUDE' if hurts else 'keep'}",
              flush=True)
        if hurts:
            excluded += members
    log["source_checks"] = checks
    first = None
    if excluded:                                      # excluded sources keep their own key, served by the main type
        first = (ok, X, rows)                         # trained on all sources (it is their own data)
        ok, X, rows = prepare(excluded)
        served = served_types(excluded)

    # 1b. time-split test (refit on train + val) and 2. held-out units, per model type
    test = rows["test"]
    results, unseen = [], {}
    for name, (settings, model, _) in chosen.items():
        err = y_all[test] - fit_predict(model, X, y_all, rows["refit"], test)
        for s in sorted(src[test].unique()):
            m = (src[test] == s).to_numpy()
            results.append({"target": column, "horizon_min": minutes, "source": s, "model": name,
                            "test_rows": int(m.sum()), "test_mae": mae(err[m]),
                            "gain_vs_persistence_pct": gain(err[m].to_numpy(), y_all[test][m].to_numpy()),
                            "persistence_mae": mae(y_all[test][m]), "served": served.get(s) == name})
        if name in SERVABLE:                          # the main type's scores were already computed above
            unseen[name] = with_all if (name == main and not excluded) else held_out(df, X, y_all, ok, model)
        print(f"  tested {name}", flush=True)

    # 4. refit on everything usable and save
    files = {}
    for name in sorted(set(served.values()) - {"persistence"}):
        files[name] = f"{out.name}/{column}_{minutes}min_{name}.joblib"
        joblib.dump(clone(chosen[name][1]).fit(X[ok], y_all[ok]), MODELS / files[name], compress=3)
    own = {}                                          # keys of excluded sources
    if first:
        ok1, X1, rows1 = first
        for s in sorted(set(excluded) & set(src[ok1].unique())):
            t = rows1["test"] & (src == s)
            err = y_all[t] - fit_predict(chosen[main][1], X1, y_all, rows1["refit"], t)
            f = f"{out.name}/{column}_{minutes}min_{main}_all_sources.joblib"
            if not (MODELS / f).exists():
                joblib.dump(clone(chosen[main][1]).fit(X1[ok1], y_all[ok1]), MODELS / f, compress=3)
            own[s] = {"model": main, "file": f, "settings": chosen[main][0],
                      "validation_gain_pct": round(chosen[main][2].get(s, float("nan")), 1),
                      "test_time_split": {"mae": round(mae(err), 4),
                                          "gain_vs_persistence_pct": round(gain(err.to_numpy(), y_all[t].to_numpy()), 1)},
                      "evaluated_by": with_all, "features": list(X1.columns),
                      "note": "this source is excluded from the shared model; its own key uses the model trained on all sources"}
    base = baseline_scores(df, features, y_all, ok, baseline_entry)
    ts = {(r["source"], r["model"]): r for r in results}
    entry = {
        "target": column, "horizon_min": minutes, "version": out.name,
        "trained_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "predicts": "change from the current value; add the current value to get the forecast. persistence = no change",
        "data_sources": sorted(set(served) | set(own)), "refit_on_all": True,
        "trained_on": {s: int((ok & (src == s)).sum()) for s in sorted(src[ok].unique())},
        "excluded_sources": {g: c for g, c in checks.items() if c["excluded"]},
        "source_checks": checks,
        "served": {s: {"model": n, "file": files.get(n), "settings": chosen[n][0] if n in chosen else None,
                       "validation_gain_pct": round(chosen[n][2][s], 1) if n in chosen else 0.0,
                       "test_time_split": ({"mae": round(ts[(s, n)]["test_mae"], 4),
                                            "gain_vs_persistence_pct": round(ts[(s, n)]["gain_vs_persistence_pct"], 1)}
                                           if (s, n) in ts else None),
                       "evaluated_by": unseen.get(n, {}), "features": list(X.columns)}
                   for s, n in served.items()} | own,
        "baseline_held_out": base,
        "features": list(X.columns)}
    return entry, results, unseen


# ---------------------------------------------------------------- promotion
def promote(new_dir):
    """Merge a finished version into models/registry.json, per target and source key, only where not worse."""
    current = json.loads((MODELS / "registry.json").read_text(encoding="utf-8"))
    new = {(e["target"], e["horizon_min"]): e for e in json.loads((new_dir / "registry.json").read_text(encoding="utf-8"))}
    shutil.copy(MODELS / "registry.json", new_dir / "registry_before_promote.json")
    merged, decisions = [], []
    for old in current:
        key = (old["target"], old["horizon_min"])
        e = json.loads(json.dumps(old))
        n = new.get(key)
        if n is None:
            merged.append(e)
            continue
        e.setdefault("promotion_log", {})
        for s, info in n["served"].items():
            new_scores = {k: v["mean_gain_pct"] for k, v in info["evaluated_by"].items()}
            if s == "synthetic_v2" and info["test_time_split"]:
                new_scores["time_split:synthetic_v2"] = info["test_time_split"]["gain_vs_persistence_pct"]
            old_scores = dict(n["baseline_held_out"].get(s, {}))
            if s == "synthetic_v2" and s in old["served"] and old["served"][s].get("test_time_split"):
                old_scores["time_split:synthetic_v2"] = old["served"][s]["test_time_split"]["gain_vs_persistence_pct"]
            common = sorted(set(new_scores) & set(old_scores))
            if s in old["served"]:
                ok = info["model"] != "persistence" and all(new_scores[k] >= old_scores[k] for k in common)
                reason = ("not worse on " + ", ".join(common)) if ok else (
                    "worse on " + ", ".join(k for k in common if new_scores[k] < old_scores[k]) if common
                    else "new version serves persistence")
            else:
                ok, reason = info["model"] != "persistence", "new source key (no earlier model)"
            if s in n.get("excluded_sources", {}):
                ok, reason = False, "source excluded from this target"
            decisions.append({"target": key[0], "horizon_min": key[1], "source": s, "promoted": ok, "reason": reason,
                              "new": new_scores, "old": old_scores, "new_model": info["model"],
                              "old_model": old["served"].get(s, {}).get("model")})
            e["promotion_log"][s] = {"promoted": ok, "reason": reason, "new_held_out": new_scores,
                                     "old_held_out": old_scores, "candidate_version": n["version"]}
            if ok:
                e["served"][s] = {**info, "version": n["version"]}
        for k in ["trained_on", "refit_on_all", "excluded_sources", "source_checks"]:
            e.setdefault("latest_candidate", {})[k] = n[k]
        if any(d["promoted"] and d["source"] == "synthetic_v2" for d in decisions if (d["target"], d["horizon_min"]) == key):
            e["features"] = n["served"]["synthetic_v2"]["features"]
        e["data_sources"] = sorted(e["served"])
        merged.append(e)
    (MODELS / "registry.json").write_text(json.dumps(merged, indent=1), encoding="utf-8")
    pd.DataFrame(decisions).to_csv(new_dir / "promotion.csv", index=False)
    return pd.DataFrame(decisions)


# ---------------------------------------------------------------- report
def write_markdown(out, results, unseen_rows, entries):
    r = pd.DataFrame(results)
    lines = [f"# Forecast results, version {out.name}", "",
             "Improvement over persistence (no change), in % of MAE. Served models are refitted on all usable data",
             "after these tests; the numbers below come from models that had not seen the test rows.", "",
             "## Time split per source (test = last 15% of each unit)", "",
             "| Target | Horizon | Source | interval | " + " | ".join(dict.fromkeys(r["model"])) + " | served | 15% goal |",
             "|---" * (len(set(r["model"])) + 6) + "|"]
    for (t, h, s), g in r.groupby(["target", "horizon_min", "source"], sort=False):
        cells = " | ".join(f"{x:+.0f}%" for x in g["gain_vs_persistence_pct"])
        served = g.loc[g["served"], "model"]
        sv = served.iloc[0] if len(served) else "persistence"
        gv = g.loc[g["served"], "gain_vs_persistence_pct"]
        lines.append(f"| {t} | {h} min | {s} | {15 if s.startswith('Pompeo') else 5} min | {cells} | {sv} | "
                     f"{'ok' if len(gv) and gv.iloc[0] >= REQUIRED_GAIN else 'MISS'} |")
    u = pd.DataFrame(unseen_rows)
    lines += ["", "## Held-out units (never tuned on)", "",
              "AGC4: one compartment left out at a time. Pompeo: one lettuce trial (4 replicates) left out at a time.",
              "Mean improvement over persistence across the units, then the range.", "",
              "| Target | Horizon | Test | ridge | hist_gb | xgboost | served version before (same test) |", "|---|---|---|---|---|---|---|"]
    for (t, h, test), g in u.groupby(["target", "horizon_min", "test"], sort=False):
        cells = []
        for m in SERVABLE:
            x = g[g["model"] == m]
            cells.append(f"{x['mean'].iloc[0]:+.0f}% ({x['min'].iloc[0]:+.0f} to {x['max'].iloc[0]:+.0f})" if len(x) else "-")
        e = entries[(t, h)]
        before = "; ".join(f"{k}: {v[test]:+.0f}%" for k, v in e["baseline_held_out"].items() if test in v) or "-"
        lines.append(f"| {t} | {h} min | {test} | " + " | ".join(cells) + f" | {before} |")
    lines += ["", "## Source checks", "", "Change in held-out gain (points) if the source is removed from training."
              " Positive = the source hurts.", ""]
    for (t, h), e in entries.items():
        for g, c in e["source_checks"].items():
            lines.append(f"- {t} {h} min, {g} ({c['model']}): {c['change_if_removed_pts']}"
                         + (" **excluded**" if c["excluded"] else ""))
    (out / "forecast_results.md").write_text("\n".join(lines) + "\n", encoding="utf-8")


def refresh_baselines(new_dir):
    """Recompute baseline_held_out in a finished version (the first v2026-12-10 run scored the v2 models on AGC4
    rows they had been trained on, which overstated them)."""
    df = load_data()
    features = build_features(df)
    current = {(e["target"], e["horizon_min"]): e for e in json.loads((MODELS / "registry.json").read_text(encoding="utf-8"))}
    for cp in sorted((new_dir / "checkpoints").glob("*.json")):
        saved = json.loads(cp.read_text(encoding="utf-8"))
        e = saved["entry"]
        c, m = e["target"], e["horizon_min"]
        excluded = [x for g in e["excluded_sources"] for x in (CHECKS[g] or [g])]
        ok = usable_rows(df, c, m, excluded)
        y = future_value_minutes(df, c, m) - df[c]
        e["baseline_held_out"] = baseline_scores(df, features, y, ok, current.get((c, m)))
        print(c, m, e["baseline_held_out"], flush=True)
        cp.write_text(json.dumps(saved, indent=1), encoding="utf-8")
    # then rebuild registry.json and forecast_results.md from the checkpoints (main() reuses them)


def main():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--skip-build", action="store_true")
    p.add_argument("--out", default=None, help="output folder (default models/v<today>)")
    p.add_argument("--promote", default=None, help="merge this finished version folder into models/registry.json")
    p.add_argument("--refresh-baselines", default=None, help="recompute the served version's held-out scores in a version folder")
    a = p.parse_args()
    if a.refresh_baselines:
        refresh_baselines(ROOT / a.refresh_baselines)
        a.skip_build, a.out = True, a.refresh_baselines.split("/")[-1]
    if a.promote:
        print(promote(ROOT / a.promote if not a.promote.startswith("/") else __import__("pathlib").Path(a.promote))
              .to_string(index=False))
        return
    out = MODELS / (a.out or f"v{date.today().isoformat()}")
    (out / "checkpoints").mkdir(parents=True, exist_ok=True)
    if not a.skip_build:
        import build_dataset, data_coverage
        build_dataset.build()
        data_coverage.write()
    df = load_data()
    print("rows per source:", df["source"].value_counts().to_dict(), flush=True)
    features = build_features(df)
    current = {(e["target"], e["horizon_min"]): e
               for e in json.loads((MODELS / "registry.json").read_text(encoding="utf-8"))}
    entries, results, unseen_rows = {}, [], []
    for column, minutes in TARGETS:
        cp = out / "checkpoints" / f"{column}_{minutes}min.json"
        if cp.exists():
            saved = json.loads(cp.read_text(encoding="utf-8"))
            print(f"{column} +{minutes} min: done earlier", flush=True)
        else:
            entry, res, unseen = run_target(df, features, column, minutes, current.get((column, minutes)), out)
            rows = [{"target": column, "horizon_min": minutes, "test": t, "model": m, "mean": v["mean_gain_pct"],
                     "min": min(v["per_unit"].values()), "max": max(v["per_unit"].values()), "per_unit": v["per_unit"]}
                    for m, sets in unseen.items() for t, v in sets.items()]
            saved = {"entry": entry, "results": res, "unseen": rows}
            cp.write_text(json.dumps(saved, indent=1, default=lambda o: o.item() if hasattr(o, "item") else str(o)),
                          encoding="utf-8")
            saved = json.loads(cp.read_text(encoding="utf-8"))      # plain Python types from here on
        entries[(column, minutes)] = saved["entry"]
        results += saved["results"]
        unseen_rows += saved["unseen"]
    (out / "registry.json").write_text(json.dumps(list(entries.values()), indent=1), encoding="utf-8")
    pd.DataFrame(results).round(4).to_csv(out / "forecast_results.csv", index=False)
    pd.DataFrame(unseen_rows).drop(columns="per_unit").to_csv(out / "forecast_results_held_out.csv", index=False)
    write_markdown(out, results, unseen_rows, entries)
    print((out / "forecast_results.md").read_text())
    print(f"\nNothing served has changed. To promote: .venv/bin/python src/retrain.py --promote models/{out.name}")


if __name__ == "__main__":
    warnings.filterwarnings("ignore", message="X does not have valid feature names")
    np.random.seed(SEED)
    main()
