"""Build data/processed/training.parquet from every source and print a sanity report.

Run from hydro_ml/:  .venv/bin/python src/build_dataset.py
"""
import pandas as pd

import crop_profiles
import load_agc4
import load_cherrytomato_sensor
import load_partner_csv
import load_synthetic
import load_verdora_lettuce
import synthetic_v2
from common import (ACTUATOR_COLS, CLIMATE_COLS, IRRIGATION_COLS, PROCESSED,
                    VALUE_COLS, WEATHER_COLS, to_schema)

# source: (loader, native interval, longest gap to fill in steps).
# Hourly and daily data are never upsampled, and their gaps are never filled.
SOURCES = {
    "agc4": (load_agc4.load, "5min", 2),
    "synthetic_v2": (synthetic_v2.load, "5min", 2),
    "synthetic_v1": (load_synthetic.load, "1h", 0),
    "verdora_lettuce": (load_verdora_lettuce.load, "1D", 0),
    # Partner file (10 Dec 2026). Pompeo stays at its own 15 minutes; it is never upsampled.
    "Pompeo_2022_US": (lambda: load_partner_csv.load("Pompeo_2022_US"), "15min", 2),
    "GreenhouseData_2020_Mexico": (lambda: load_partner_csv.load("GreenhouseData_2020_Mexico"), "5min", 2),
    "AGC2_2019_Netherlands": (lambda: load_partner_csv.load("AGC2_2019_Netherlands"), "5min", 2),
    "HydroGrowNet_2024_Egypt": (lambda: load_partner_csv.load("HydroGrowNet_2024_Egypt"), "1D", 0),
    "cherrytomato_sensor_2024": (load_cherrytomato_sensor.load, "5min", 2),
    # Real-time Verdora sensor exports, dropped into data/raw/live/ in the common schema (see README).
    "verdora_live": (lambda: load_live(), "5min", 2),
}
def load_live():
    """Every CSV/parquet in data/raw/live/, common schema, source 'verdora_live'. Empty if there are none."""
    from common import RAW, SCHEMA
    files = sorted((RAW / "live").glob("*.csv")) + sorted((RAW / "live").glob("*.parquet"))
    parts = [pd.read_parquet(f) if f.suffix == ".parquet" else pd.read_csv(f) for f in files]
    if not parts:
        return pd.DataFrame(columns=SCHEMA)
    df = pd.concat(parts, ignore_index=True)
    df["timestamp"] = pd.to_datetime(df["timestamp"], utc=True)
    df["source"] = "verdora_live"
    return to_schema(df)


STEP_COLS = IRRIGATION_COLS + ACTUATOR_COLS + ["outside_rain"]      # hold last value, do not draw a line
SMOOTH_COLS = [c for c in VALUE_COLS if c not in STEP_COLS]


def gap_lengths(missing):
    """For each row, the length of the run of missing rows it belongs to (0 if present)."""
    run = (missing != missing.shift()).cumsum()
    return missing.groupby(run).transform("sum")


def fill_short_gaps(df, max_steps):
    """Fill gaps of up to max_steps rows completely and leave longer gaps untouched."""
    for col in VALUE_COLS:
        if col == "irrigation_interval_setpoint_min":     # sparse by design, keep as sent
            continue
        missing = df[col].isna()
        if not missing.any() or missing.all():
            continue
        short = missing & (gap_lengths(missing) <= max_steps)
        filled = df[col].interpolate(limit_area="inside") if col in SMOOTH_COLS else df[col].ffill()
        df.loc[short, col] = filled[short]
    return df


def clean_unit(df, interval, max_steps):
    """Regular time grid, short gaps filled, rows without sensor data dropped, segments numbered."""
    source, unit = df["source"].iloc[0], df["unit_id"].iloc[0]
    df = df.set_index("timestamp").sort_index()
    constant = {c: df[c].iloc[0] for c in ["source", "unit_id", "shed", "crop"]}
    values = df[VALUE_COLS].resample(interval).mean()
    labels = df[["stage", "growth_day", "suspect_sensor"]].resample(interval).first()
    df = values.join(labels).assign(**constant)
    if max_steps:
        df = fill_short_gaps(df, max_steps)
    # Only the climate sensors this unit has at all (the partner sources have no PPFD, Mexico no CO2).
    present = df[[c for c in CLIMATE_COLS if df[c].notna().any()]].notna()
    # 5-min data: an unfilled gap in any climate sensor ends the segment. Hourly and daily data:
    # single missing readings stay as NaN, only a missing row ends the segment.
    df = df[present.all(axis=1) if max_steps else present.any(axis=1)].reset_index()
    new_segment = df["timestamp"].diff() > pd.Timedelta(interval)
    df["segment_id"] = [f"{source}/{unit}/{n}" for n in new_segment.cumsum()]
    return to_schema(df)


def build(only=None):
    """Rebuild the sources in `only` (all if None); training.parquet always joins every source's parquet."""
    for source, (load, interval, max_steps) in SOURCES.items():
        if only and source not in only:
            continue
        units = [clean_unit(g, interval, max_steps) for _, g in load().groupby("unit_id")]
        if not units:                                 # e.g. no live files yet
            (PROCESSED / f"{source}.parquet").unlink(missing_ok=True)
            continue
        part = pd.concat(units, ignore_index=True)
        part.to_parquet(PROCESSED / f"{source}.parquet", index=False)
    data = pd.concat([pd.read_parquet(PROCESSED / f"{s}.parquet") for s in SOURCES
                      if (PROCESSED / f"{s}.parquet").exists()], ignore_index=True)
    data.to_parquet(PROCESSED / "training.parquet", index=False)
    return data


def report(data):
    by_source = data.groupby("source")
    print("\n== Rows, units, segments and dates per source ==")
    print(by_source.agg(rows=("timestamp", "size"), units=("unit_id", "nunique"),
                        segments=("segment_id", "nunique"), start=("timestamp", "min"),
                        end=("timestamp", "max")).to_string())
    print("\n== % missing per variable (100 = not measured) ==")
    print(data[VALUE_COLS].isna().groupby(data["source"]).mean().mul(100).round(2).T.to_string())
    print("\n== agc4 main variables ==")
    agc4 = data[data["source"] == "agc4"]
    print(agc4[CLIMATE_COLS + ["irrigation_interval_min"] + ACTUATOR_COLS + WEATHER_COLS[:3]]
          .dropna(axis=1, how="all").describe().T.round(2).to_string())
    print("\n== synthetic_v2 against the crop targets (% of time; CO2 and PPFD 09:00-16:00 only) ==")
    print(synthetic_v2.range_report(data[data["source"] == "synthetic_v2"]).to_string(index=False))


if __name__ == "__main__":
    import sys
    PROCESSED.mkdir(parents=True, exist_ok=True)
    only = sys.argv[1:] or None                       # e.g. Pompeo_2022_US AGC2_2019_Netherlands
    if not only:
        crop_profiles.parse_profiles().to_csv(PROCESSED / "crop_profiles.csv", index=False)
    report(build(only))
    if load_partner_csv.CLEANING:
        print("\n== Partner file: sensor errors removed ==", load_partner_csv.CLEANING)
