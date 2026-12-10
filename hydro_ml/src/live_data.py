"""Turn stored data into /predict requests, for the replay script and the Streamlit page."""
import numpy as np
import pandas as pd

from common import ACTUATOR_COLS, CLIMATE_COLS, PROCESSED, ROOT_ZONE_COLS, WEATHER_COLS

HISTORY_ROWS = 18                                     # 90 minutes, a little more than the 65 the models need
CLIMATE_FIELDS = CLIMATE_COLS + ACTUATOR_COLS + WEATHER_COLS
SECTION_FIELDS = ROOT_ZONE_COLS + ["drain_ph", "drain_ec_ms_cm", "irrigation_events_per_day"]
SECTION_ACTUATORS = ["circulation_pump_on", "acid_pump_on", "base_pump_on", "nutrient_pump_on", "water_valve_on"]


def load_units(source, units):
    """{unit_id: rows of that unit}, sorted by time, on the timestamps all units share."""
    data = pd.read_parquet(PROCESSED / f"{source}.parquet")
    frames = {u: data[data["unit_id"] == u].set_index("timestamp").sort_index() for u in units}
    common = frames[units[0]].index
    for f in frames.values():
        common = common.intersection(f.index)
    return {u: f.loc[common] for u, f in frames.items()}


def records(frame, columns):
    """JSON-ready rows: timestamp plus the columns that have values."""
    cols = [c for c in columns if c in frame and frame[c].notna().any()]
    out = frame[cols].astype(float).replace({np.nan: None}).reset_index()
    out["timestamp"] = out["timestamp"].map(pd.Timestamp.isoformat)
    return out.to_dict("records")


def payload(units, step, sections, shed, source):
    """Request for the newest row `step`. sections: [{id, unit, crop, stage, area_m2}].

    The shed climate comes from the first section's unit. Each section's root zone comes from its own unit.
    """
    first = units[sections[0]["unit"]]
    window = slice(max(0, step - HISTORY_ROWS + 1), step + 1)
    section_history = {}
    for s in sections:
        rows = units[s["unit"]].iloc[window]
        section_history[s["id"]] = records(rows, SECTION_FIELDS + SECTION_ACTUATORS)

    def days_in_stage(s):
        """Days since the stored stage began, if the section still has that stage; otherwise unknown."""
        unit = units[s["unit"]]
        stage = unit["stage"].iloc[step]
        if pd.isna(stage) or stage != s["stage"]:
            return None
        return float(unit["growth_day"].iloc[step] - unit.loc[unit["stage"] == stage, "growth_day"].min())

    return {
        "shed": shed, "data_source": source,
        "sections": [{"id": s["id"], "crop": s["crop"], "stage": s["stage"], "area_m2": s["area_m2"],
                      "days_in_stage": days_in_stage(s)} for s in sections],
        "climate_history": records(first.iloc[window], [c for c in CLIMATE_FIELDS if c not in SECTION_ACTUATORS]),
        "section_history": section_history,
    }
