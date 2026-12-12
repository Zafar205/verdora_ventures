"""Shared paths, column schema and cleaning helpers."""
from pathlib import Path

import pandas as pd

ROOT = Path(__file__).resolve().parents[1]
SOURCE = ROOT / "data" / "source"     # copies of the original input files (kept in git)
FYP = SOURCE if SOURCE.is_dir() else ROOT.parent   # original input files, read only
RAW = ROOT / "data" / "raw"
PROCESSED = ROOT / "data" / "processed"

ID_COLS = ["timestamp", "source", "unit_id", "shed", "segment_id", "crop", "stage", "growth_day",
           "suspect_sensor"]
CLIMATE_COLS = ["air_temperature_c", "relative_humidity_pct", "co2_ppm", "ppfd"]
ROOT_ZONE_COLS = ["ph", "ec_ms_cm", "water_temperature_c"]           # reservoir
DRAIN_COLS = ["drain_ec_ms_cm", "drain_ph"]                         # substrate drain, not reservoir
IRRIGATION_COLS = ["irrigation_events_per_day", "irrigation_interval_min",
                   "irrigation_interval_setpoint_min"]
ACTUATOR_COLS = ["lamps_pct", "co2_dosing_on", "window_lee_pct", "window_wind_pct",
                 "screen_energy_pct", "screen_blackout_pct", "heating_pipe_temp_c",
                 "fan_on", "cooling_pad_on", "circulation_pump_on", "acid_pump_on",
                 "base_pump_on", "nutrient_pump_on", "water_valve_on"]
WEATHER_COLS = ["outside_temp_c", "outside_rh", "outside_radiation", "outside_ppfd",
                "outside_wind_speed", "outside_rain"]
VALUE_COLS = (CLIMATE_COLS + ROOT_ZONE_COLS + DRAIN_COLS + IRRIGATION_COLS
              + ACTUATOR_COLS + WEATHER_COLS)
SCHEMA = ID_COLS + VALUE_COLS

# Values outside these limits are sensor or data-entry errors, not growing conditions.
PLAUSIBLE = {
    "air_temperature_c": (5, 45),
    "relative_humidity_pct": (20, 100),
    "co2_ppm": (200, 3000),
    "ppfd": (0, 2500),
    "ph": (3, 9),
    "ec_ms_cm": (0, 6),
    "water_temperature_c": (5, 40),
    "irrigation_events_per_day": (0, 48),
}


def clip_to_nan(df, limits=PLAUSIBLE):
    """Replace implausible values with NaN. Returns (df, {column: count replaced})."""
    df = df.copy()
    replaced = {}
    for col, (low, high) in limits.items():
        if col in df:
            bad = df[col].notna() & ~df[col].between(low, high)
            df.loc[bad, col] = float("nan")
            replaced[col] = int(bad.sum())
    return df, replaced


def to_schema(df):
    """Put every source in the same columns and dtypes; absent variables become NaN."""
    df = df.reindex(columns=SCHEMA)
    df["suspect_sensor"] = df["suspect_sensor"].astype("boolean").fillna(False).astype(bool)
    for col in VALUE_COLS + ["growth_day"]:
        df[col] = pd.to_numeric(df[col]).astype("float64")
    for col in ["source", "unit_id", "shed", "segment_id", "crop", "stage"]:
        df[col] = df[col].astype("string")
    return df
