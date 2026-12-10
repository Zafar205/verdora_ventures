"""Per-source data coverage for the dashboard: outputs/data_coverage.json and .csv.

Run from hydro_ml/:  .venv/bin/python src/data_coverage.py   (retrain.py runs it after rebuilding the data)
"""
import json

import pandas as pd

from common import CLIMATE_COLS, DRAIN_COLS, PROCESSED, ROOT, ROOT_ZONE_COLS
from load_partner_csv import INFO

VARIABLES = CLIMATE_COLS + ROOT_ZONE_COLS + DRAIN_COLS
OUR = {
    "agc4": dict(crop="tomato", system="greenhouse, substrate, 6 compartments (4th Autonomous Greenhouse Challenge)",
                 country="Netherlands", interval_min=5, root_zone="drain", used_for="train"),
    "synthetic_v2": dict(crop="cherry_tomato, capsicum, iceberg_lettuce", system="simulated Thatta sheds (hydroponic, aeroponic)",
                         country="Pakistan (simulated)", interval_min=5, root_zone="reservoir", used_for="train"),
    "synthetic_v1": dict(crop="tomato, capsicum", system="simulated hydroponic", country="-", interval_min=60,
                         root_zone="reservoir", used_for="reference"),
    "verdora_lettuce": dict(crop="iceberg_lettuce", system="Verdora record (confidential)", country="Pakistan",
                            interval_min=1440, root_zone="reservoir", used_for="reference"),
    "cherrytomato_sensor_2024": dict(crop="cherry_tomato", system="single pot sensor (temperature, lux, soil moisture, soil EC)",
                                     country="Thailand (UTC+7)", interval_min=5, root_zone=None, used_for="train"),
    "verdora_live": dict(crop="as sent", system="Verdora sheds, live sensors", country="Pakistan", interval_min=5,
                         root_zone="reservoir", used_for="train"),
}


# Every data file in FYP/ that was looked at, used or not.
FILES = [
    {"file": "autonomous_greenhouse_challenge4_timeseries.zip", "source": "agc4", "used": True, "reason": "real 5-min greenhouse climate; training"},
    {"file": "combined_crops_partial_telemetry.csv", "source": "Pompeo_2022_US, GreenhouseData_2020_Mexico, AGC2_2019_Netherlands, HydroGrowNet_2024_Egypt",
     "used": True, "reason": "partner file; Pompeo, Mexico and AGC2 train, Egypt is daily so reference only"},
    {"file": "cherrytomato.csv", "source": "cherrytomato_sensor_2024", "used": True,
     "reason": "pot sensor, 5 min, about 9 days plus a few in July; only temperature maps (light is lux, conductivity is soil EC)"},
    {"file": "SustainAgro_ML 2/data/SustainAgro_Hydroponics_Raw.csv", "source": "synthetic_v1", "used": False,
     "reason": "hourly synthetic; kept for reference, not trained on (see DATASETS.md note 7)"},
    {"file": "Ice Berg Lettuce crop Cycle Data.pdf", "source": "verdora_lettuce", "used": False,
     "reason": "60 daily averages, confidential; reference for ranges"},
    {"file": "Basic crops Requirements.xlsx", "source": "crop_profiles.csv", "used": True,
     "reason": "target ranges per crop and stage (limits, setpoints), not measurements"},
    {"file": "SustainAgro_ML 2/data/Basic crops Requirements.xlsx", "source": None, "used": False,
     "reason": "copy of Basic crops Requirements.xlsx"},
    {"file": "SustainAgro_ML/SustainAgro_CherryTomato_Synthetic.csv", "source": None, "used": False,
     "reason": "5,000 synthetic rows with no timestamps (air temp, humidity, lux, pH, EC, water requirement): cannot "
               "be used for time forecasting; reference only"},
    {"file": "SustainAgro_ML 2/outputs/*.csv (8 files)", "source": None, "used": False,
     "reason": "results of the earlier notebook (model scores, predictions, cleaned copy of synthetic_v1), not data"},
    {"file": "data/raw/live/*", "source": "verdora_live", "used": True, "reason": "real-time Verdora sensor exports, when present"},
]


def write():
    data = pd.read_parquet(PROCESSED / "training.parquet")
    rows = []
    for source, g in data.groupby("source"):
        info = {**OUR.get(source, {}), **{k: v for k, v in INFO.get(source, {}).items() if k not in ("zone", "stage")}}
        measured = {v: bool(g[v].notna().any()) for v in VARIABLES}
        rows.append({
            "source": source, "crop": info.get("crop"), "system": info.get("system"), "country": info.get("country"),
            "interval_min": info.get("interval_min"), "rows": len(g), "n_series": int(g["unit_id"].nunique()),
            "start": g["timestamp"].min().isoformat(), "end": g["timestamp"].max().isoformat(),
            "ph_ec_kind": "drain" if measured["drain_ph"] or measured["drain_ec_ms_cm"] else (info.get("root_zone") or "none"),
            "used_for": info.get("used_for"),
            "fields": measured,
            "missing_pct": {v: round(100 * float(g[v].isna().mean()), 1) for v in VARIABLES},
        })
    out = ROOT / "outputs"
    (out / "data_coverage.json").write_text(json.dumps({"sources": rows, "files_considered": FILES}, indent=1),
                                            encoding="utf-8")
    pd.DataFrame(FILES).to_csv(out / "data_files_considered.csv", index=False)
    flat = pd.json_normalize(rows)
    flat.columns = [c.replace("fields.", "has_").replace("missing_pct.", "missing_pct_") for c in flat.columns]
    flat.to_csv(out / "data_coverage.csv", index=False)
    return flat


if __name__ == "__main__":
    print(write()[["source", "crop", "interval_min", "rows", "n_series", "ph_ec_kind", "used_for"]].to_string(index=False))
