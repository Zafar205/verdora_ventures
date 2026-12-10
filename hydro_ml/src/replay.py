"""Replay stored data to the running service, one 5-minute step every few seconds.

Start the service first (see README.md), then from hydro_ml/:
  .venv/bin/python src/replay.py                                   # hydroponic shed, tomato + capsicum
  .venv/bin/python src/replay.py --switch-at 20 --section 2 --crop iceberg_lettuce --stage vegetative
  .venv/bin/python src/replay.py --source agc4 --unit mugrow         # a real AGC4 compartment
"""
import argparse
import json
import re
import time
import urllib.error
import urllib.request

import pandas as pd

from live_data import HISTORY_ROWS, load_units, payload

SYNTHETIC_SECTIONS = [
    {"id": "row1", "unit": "cherry_tomato_1", "crop": "cherry_tomato", "area_m2": 90},
    {"id": "row2", "unit": "capsicum_1", "crop": "capsicum", "area_m2": 90},
]
LOCAL = {"synthetic_v2": "Asia/Karachi", "agc4": "Europe/Amsterdam"}


def arguments():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--url", default="http://localhost:8000")
    p.add_argument("--source", choices=["synthetic_v2", "agc4"], default="synthetic_v2")
    p.add_argument("--unit", default="mugrow", help="AGC4 compartment (with --source agc4)")
    p.add_argument("--start", default=None, help="local start time, e.g. '2025-04-22 06:00' (default: a sunny morning)")
    p.add_argument("--steps", type=int, default=60, help="number of 5-minute steps to send")
    p.add_argument("--interval", type=float, default=3.0, help="seconds between steps")
    p.add_argument("--switch-at", type=int, default=None, help="step at which a section changes crop")
    p.add_argument("--section", type=int, default=2, help="section number to switch (1 = first)")
    p.add_argument("--crop", default="iceberg_lettuce")
    p.add_argument("--stage", default="vegetative")
    return p.parse_args()


def post(url, body):
    request = urllib.request.Request(url, data=json.dumps(body).encode(), headers={"Content-Type": "application/json"})
    with urllib.request.urlopen(request, timeout=10) as response:
        return json.load(response)


def main():
    a = arguments()
    if a.source == "agc4":
        sections = [{"id": a.unit, "unit": a.unit, "crop": "tomato", "area_m2": 100}]
        start = a.start or "2024-10-20 07:00"
    else:
        sections = [dict(s) for s in SYNTHETIC_SECTIONS]
        start = a.start or "2025-04-22 07:00"
    units = load_units(a.source, [s["unit"] for s in sections])
    index = units[sections[0]["unit"]].index
    step = max(HISTORY_ROWS, int(index.searchsorted(pd.Timestamp(start, tz=LOCAL[a.source]))))
    for s in sections:
        stage = units[s["unit"]]["stage"].iloc[step]
        s["stage"] = stage if isinstance(stage, str) else "fruiting"      # AGC4 has no stages
    try:
        print("service:", json.load(urllib.request.urlopen(a.url + "/health", timeout=5)))
    except urllib.error.URLError as error:
        raise SystemExit(f"Cannot reach the service at {a.url} ({error.reason}). Start it first, see README.md.")

    pending, errors = {}, {"model": [], "persistence": []}
    print(f"{'local time':16} {'temp now>1h (set)':>19} {'RH':>4} {'CO2':>5} {'light':>5} | "
          + " | ".join(f"{s['id']} pH/EC" for s in sections) + " | ms | notes")
    for k in range(a.steps):
        if k == a.switch_at:
            s = sections[a.section - 1]
            s.update(crop=a.crop, stage=a.stage)
            print(f"--- section {a.section} ({s['id']}) switched to {a.crop}, {a.stage} ---")
        i = step + k
        if i >= len(index):
            break
        shed = "hydroponic" if a.source == "synthetic_v2" else a.unit
        out = post(a.url + "/predict", payload(units, i, sections, shed, a.source))
        c = {r["variable"]: r for r in out["climate"]}
        t = c["air_temperature_c"]
        actual = t["current"]
        if k in pending:                              # score the forecast made 60 minutes ago
            forecast, then = pending.pop(k)
            errors["model"].append(abs(forecast - actual))
            errors["persistence"].append(abs(then - actual))
        if t["forecast_60min"] is not None:
            pending[k + 12] = (t["forecast_60min"], actual)
        show = lambda v, d=0: "-" if v is None else f"{v:.{d}f}"
        get = lambda v: c[v]["current"] if v in c else None
        roots = []
        for sec in out["sections"]:
            v = {x["variable"]: x["current"] for x in sec["setpoints"]}
            roots.append(f"{show(v.get('ph'), 2)}/{show(v.get('ec_ms_cm'), 2)}")
        notes = [re.split(r"(?<=\.) ", w["message"])[0].rstrip(".").replace("Crops incompatible in one shed: no common range for", "INCOMPATIBLE:")
                 for w in out["warnings"]]
        print(f"{out['local_time']:16} {show(actual, 1):>5} > {show(t['forecast_60min'], 1):>4} ({show(t['setpoint'], 1):>4})"
              f" {show(get('relative_humidity_pct')):>4} {show(get('co2_ppm')):>5} {show(get('ppfd')):>5} | "
              + " | ".join(f"{r:>13}" for r in roots) + f" | {out['latency_ms']:>3} | " + "; ".join(notes), flush=True)
        if k % 12 == 11:
            print("    advice:", " ".join(re.split(r"(?<=\.) ", r["advice"])[0] for r in out["climate"]))
            if errors["model"]:
                m, p = (sum(errors[x]) / len(errors[x]) for x in ("model", "persistence"))
                print(f"    temperature forecasts so far: error {m:.2f} °C vs {p:.2f} °C for 'no change' "
                      f"({len(errors['model'])} checked)")
        time.sleep(a.interval)


if __name__ == "__main__":
    main()
