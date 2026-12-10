"""Demo: hydroponic shed with tomato + capsicum, then the capsicum section switched to iceberg lettuce.

Readings come from the simulated shed (synthetic_v2), forecasts from the served models. The areas are
made up for the demo. Run from hydro_ml/:  .venv/bin/python src/demo_recommender.py
"""
import pandas as pd

from common import CLIMATE_COLS, PROCESSED, ROOT_ZONE_COLS
from forecast import forecast_next_hour
from recommender import recommend

NOW = {"cherry_tomato_1": "2025-04-22 11:00", "capsicum_1": "2025-04-22 11:00",        # in the test period
       "iceberg_lettuce_1": "2025-02-10 11:00"}                                         # lettuce, vegetative
AREA_M2 = 90


def snapshot(data, unit):
    """Section description with current readings and forecasts at the demo time."""
    now = pd.Timestamp(NOW[unit], tz="Asia/Karachi")
    history = data[(data["unit_id"] == unit) & (data["timestamp"] <= now)]
    row, forecast = history.iloc[-1], forecast_next_hour(history)
    climate = ({v: row[v] for v in CLIMATE_COLS}, {v: forecast[v] for v in CLIMATE_COLS})
    section = {"crop": row["crop"], "stage": row["stage"], "area_m2": AREA_M2,
               "readings": {v: row[v] for v in ROOT_ZONE_COLS + ["irrigation_events_per_day"]},
               "forecasts": {v: forecast[v] for v in ROOT_ZONE_COLS}}
    return section, climate


def show(title, out):
    print(f"\n=== {title} ===")
    for w in out["warnings"]:
        print("WARNING:", w["message"])
    blocks = [("Shared climate", out["climate"])]
    blocks += [(f"{s['crop']}, {s['stage']}, {s['area_m2']} m2", s["setpoints"]) for s in out["sections"]]
    for name, rows in blocks:
        print(f"\n{name}")
        table = pd.DataFrame(rows)[["variable", "current", "forecast_60min", "setpoint", "gap", "score_now", "score_at_setpoint"]]
        print(table.astype(object).where(table.notna(), "-").to_string(index=False))
        for r in rows:
            print("  -", r["advice"])


def main():
    data = pd.read_parquet(PROCESSED / "synthetic_v2.parquet")
    tomato, (readings, forecasts) = snapshot(data, "cherry_tomato_1")
    capsicum, _ = snapshot(data, "capsicum_1")
    lettuce, _ = snapshot(data, "iceberg_lettuce_1")
    show("Hydroponic shed: cherry tomato + capsicum", recommend("hydroponic", [tomato, capsicum], readings, forecasts))
    show("Same shed, capsicum section switched to iceberg lettuce", recommend("hydroponic", [tomato, lettuce], readings, forecasts))


if __name__ == "__main__":
    main()
