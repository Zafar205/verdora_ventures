"""Export replay windows + reference responses from the Python service, for the TS port."""
import json, sys
from pathlib import Path
import numpy as np, pandas as pd

ML = Path(sys.argv[1]); OUT = Path(sys.argv[2]); OUT.mkdir(parents=True, exist_ok=True)
sys.path.insert(0, str(ML / "src"))
import service
from service import PredictRequest, predict, unit_frame, to_frame
from features import build_features
from live_data import records, SECTION_FIELDS, SECTION_ACTUATORS, CLIMATE_FIELDS

DAYS = 14
WINDOWS = {  # unit: Karachi-midnight start
    "cherry_tomato_1": "2025-04-07", "capsicum_1": "2025-04-07", "iceberg_lettuce_1": "2025-02-03",
}
COLS = ["air_temperature_c", "relative_humidity_pct", "co2_ppm", "ppfd", "ph", "ec_ms_cm", "water_temperature_c",
        "irrigation_events_per_day", "lamps_pct", "co2_dosing_on", "fan_on", "cooling_pad_on", "circulation_pump_on",
        "acid_pump_on", "base_pump_on", "nutrient_pump_on", "water_valve_on",
        "outside_temp_c", "outside_rh", "outside_radiation", "outside_ppfd"]
DEC = {"air_temperature_c": 3, "relative_humidity_pct": 2, "co2_ppm": 1, "ppfd": 1, "ph": 3, "ec_ms_cm": 3,
       "water_temperature_c": 3, "outside_temp_c": 2, "outside_rh": 1, "outside_radiation": 1, "outside_ppfd": 1}

d = pd.read_parquet(ML / "data/processed/synthetic_v2.parquet")
units, replay = {}, {}
for u, start in WINDOWS.items():
    x = d[d.unit_id == u].sort_values("timestamp").set_index("timestamp")
    first = x.groupby("stage")["growth_day"].min()
    x["days_in_stage"] = x["growth_day"] - x["stage"].map(first).astype(float)
    t0 = pd.Timestamp(start, tz="Asia/Karachi").tz_convert("UTC")
    idx = pd.date_range(t0, periods=DAYS * 288, freq="5min")
    w = x.reindex(idx)
    w[COLS[:7]] = w[COLS[:7]].astype(float).interpolate(limit_area="inside").ffill().bfill()
    print(u, "remaining NaN:", w[COLS[:7]].isna().sum().to_dict())
    assert w[COLS[:4]].notna().all().all(), u
    units[u] = w.rename_axis("timestamp")
    replay[u] = {
        "unit": u, "crop": str(w["crop"].iloc[0]), "start": t0.isoformat(), "step_min": 5, "rows": len(w),
        "stage": [str(s) for s in w["stage"]], "days_in_stage": [float(v) for v in w["days_in_stage"]],
        "cols": {c: [None if pd.isna(v) else round(float(v), DEC.get(c, 3)) for v in w[c]] for c in COLS},
    }
# compress stage + days_in_stage into runs
for r in replay.values():
    st = r.pop("stage"); ds = r.pop("days_in_stage"); runs = []
    for i, (s, dd) in enumerate(zip(st, ds)):
        if not runs or runs[-1][1] != s or runs[-1][2] != dd: runs.append([i, s, dd])
    r["stage_runs"] = runs
(OUT / "replay.json").write_text(json.dumps(replay, separators=(",", ":")))

# Rounded values are what the TS side sees, so build the reference from them as well.
for u, w in units.items():
    for c in COLS: w[c] = replay[u]["cols"][c]
    units[u] = w.astype({c: float for c in COLS})

service.STATE["models"], service.STATE["curves"] = service.load_models(), service.load_curves()
HIST = int(sys.argv[3]) if len(sys.argv) > 3 else 18

def payload(sections, step, shed):
    window = slice(step - HIST + 1, step + 1)
    first = units[sections[0]["unit"]]
    sh = {s["id"]: records(units[s["unit"]].iloc[window], SECTION_FIELDS + SECTION_ACTUATORS) for s in sections}
    def dis(s):
        uu = units[s["unit"]]
        return float(uu["days_in_stage"].iloc[step]) if uu["stage"].iloc[step] == s["stage"] else None
    return {"shed": shed, "data_source": "synthetic_v2",
            "sections": [{"id": s["id"], "crop": s["crop"], "stage": s["stage"], "area_m2": s["area_m2"],
                          "days_in_stage": dis(s)} for s in sections],
            "climate_history": records(first.iloc[window], [c for c in CLIMATE_FIELDS if c not in SECTION_ACTUATORS]),
            "section_history": sh}

scen = {
    "hydro": ("hydroponic", [{"id": "row1", "unit": "cherry_tomato_1", "crop": "cherry_tomato", "stage": "fruiting", "area_m2": 90},
                             {"id": "row2", "unit": "capsicum_1", "crop": "capsicum", "stage": "fruiting", "area_m2": 90}]),
    "hydro_switch": ("hydroponic", [{"id": "row1", "unit": "cherry_tomato_1", "crop": "cherry_tomato", "stage": "fruiting", "area_m2": 90},
                                    {"id": "row2", "unit": "capsicum_1", "crop": "iceberg_lettuce", "stage": "vegetative", "area_m2": 90}]),
    "aero": ("aeroponic", [{"id": "towers", "unit": "iceberg_lettuce_1", "crop": "iceberg_lettuce", "stage": "vegetative", "area_m2": 60}]),
}
fixtures = []
for name, (shed, secs) in scen.items():
    for step in [300, 1111, 2000, 2222, 2900, 3333, 3900]:
        req = PredictRequest(**payload(secs, step, shed))
        res = predict(req, explain=True)
        res.pop("latency_ms")
        climate = to_frame(req.climate_history, "c")
        feats = {s.id: build_features(unit_frame(req, climate, s)).tail(1).iloc[0].astype(float).replace({np.nan: None}).to_dict()
                 for s in req.sections}
        fixtures.append({"scenario": name, "step": step, "sections": secs, "response": res, "features": feats})
(OUT.parent / "scripts" / f"fixtures_{HIST}.json").write_text(json.dumps(fixtures, default=str))
print("ok", len(fixtures))
