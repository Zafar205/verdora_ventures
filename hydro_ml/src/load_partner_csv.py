"""Load the partner's combined_crops_partial_telemetry.csv (in FYP/, read only) into the common schema.

The file holds current-to-next pairs. Each series is rebuilt as a time series from the current values, plus the
next values of every pair (so the last reading and readings after gaps are kept). Missing fields stay missing.
Sensor errors (limits below, given with the data review) become NaN and are counted in CLEANING.
"""
import pandas as pd

from common import FYP, to_schema

PARTNER_CSV = FYP / "combined_crops_partial_telemetry.csv"
FIELDS = {"air_temp_c": "air_temperature_c", "relative_humidity_pct": "relative_humidity_pct", "ph": "ph",
          "ec_ms_cm": "ec_ms_cm", "water_temp_c": "water_temperature_c", "co2_ppm": "co2_ppm"}

# Timestamps in the file have no time zone and are taken as local clock time. A fixed offset keeps the clock hour
# exactly as given (no daylight-saving gaps); features.LOCAL_TIME uses the same zone, so hour of day is unchanged.
INFO = {
    "Pompeo_2022_US": dict(crop="lettuce", system="hydroponic (reservoir), US research greenhouse, 4 trials x 4 reps",
                           country="US", interval_min=15, zone="Etc/GMT+5", root_zone="reservoir", used_for="train",
                           stage="vegetative"),       # lettuce trials: leafy growth to harvest (assumed, not in the file)
    "GreenhouseData_2020_Mexico": dict(crop="capsicum", system="greenhouse, climate sensors only", country="Mexico",
                                       interval_min=5, zone="Etc/GMT+6", root_zone=None, used_for="train", stage=None),
    "AGC2_2019_Netherlands": dict(crop="tomato", system="greenhouse, substrate (2nd Autonomous Greenhouse Challenge)",
                                  country="Netherlands", interval_min=5, zone="Etc/GMT-1", root_zone="drain",
                                  used_for="train", stage=None),
    "HydroGrowNet_2024_Egypt": dict(crop="lettuce", system="hydroponic, 36 series of daily readings", country="Egypt",
                                    interval_min=1440, zone="Etc/GMT-2", root_zone="reservoir", used_for="reference",
                                    stage=None),
}
# Valid ranges per source (schema names). Outside = sensor error.
VALID = {
    "Pompeo_2022_US": {"ec_ms_cm": (0.2, 10)},
    "GreenhouseData_2020_Mexico": {"air_temperature_c": (0, 50), "relative_humidity_pct": (5, 100)},
    "AGC2_2019_Netherlands": {"ph": (3.5, 8.5), "ec_ms_cm": (0.3, 10)},
    "HydroGrowNet_2024_Egypt": {"ph": (4, 8), "ec_ms_cm": (0, 6)},
}
CLEANING = {}                                         # source: {column: values removed}


def read_series():
    raw = pd.read_csv(PARTNER_CSV)
    now = raw[["source", "series_id", "crop", "timestamp"] + list(FIELDS)]
    nxt = raw[["source", "series_id", "crop", "next_timestamp"] + [f"next_{c}" for c in FIELDS]]
    nxt.columns = now.columns
    both = pd.concat([now, nxt], ignore_index=True)    # current rows first, so they win on duplicates
    both = both.drop_duplicates(["source", "series_id", "timestamp"], keep="first")
    return both.rename(columns=FIELDS)


def load(source):
    info = INFO[source]
    df = read_series()
    df = df[df["source"] == source].copy()
    removed = {}
    for col, (low, high) in VALID.get(source, {}).items():
        bad = df[col].notna() & ~df[col].between(low, high)
        df.loc[bad, col] = float("nan")
        removed[col] = int(bad.sum())
    CLEANING[source] = removed
    local = pd.to_datetime(df["timestamp"]).dt.tz_localize(info["zone"])
    df["timestamp"] = local.dt.tz_convert("UTC")
    df["unit_id"] = df["series_id"]
    df["shed"] = source
    df["stage"] = info["stage"]
    df["suspect_sensor"] = False
    if info["root_zone"] == "drain":                  # substrate drain, not reservoir: same rule as AGC4
        df = df.rename(columns={"ph": "drain_ph", "ec_ms_cm": "drain_ec_ms_cm"})
    return to_schema(df.sort_values(["unit_id", "timestamp"]).reset_index(drop=True))


if __name__ == "__main__":
    for s in INFO:
        d = load(s).dropna(axis=1, how="all")
        print(s, len(d), d["unit_id"].nunique(), d["timestamp"].min(), d["timestamp"].max(), CLEANING[s])
