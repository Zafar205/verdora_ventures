"""Feature vector of SDS Table 14, built from the common schema (5- or 15-minute data).

Lags and windows are defined in minutes. For a 5-minute feed they are exactly the original steps (lags 1/3/6
steps, windows of 4 and 13 readings), so 5-minute values are unchanged. At 15 minutes a 5-minute lag does not
exist and is left empty; see models/FEATURES_CHANGELOG.md.

Everything is computed inside one segment, so no lag, trend or target crosses a gap, unit or source.
A row only uses readings up to its own timestamp. Targets are added separately by add_targets().
"""
import numpy as np
import pandas as pd

from common import ACTUATOR_COLS, CLIMATE_COLS, PROCESSED, ROOT_ZONE_COLS, WEATHER_COLS

STEP_MIN = 5
VARIABLES = CLIMATE_COLS + ROOT_ZONE_COLS
LAGS = [5, 15, 30]                                    # minutes back (1/3/6 steps at 5 minutes)
WINDOWS = [15, 60]                                    # minutes covered, both ends included (4 and 13 readings at 5 minutes)
STEP_BY_SOURCE = {"Pompeo_2022_US": 15}               # minutes between readings; 5 for every other source
STAGE_NUMBER = {"seedling": 1, "vegetative": 2, "flowering": 3, "fruiting": 4}
PROFILE_NAME = {"cherry_tomato": "tomato", "lettuce": "iceberg_lettuce"}   # crop: name in crop_profiles.csv
LOCAL_TIME = {"agc4": "Europe/Amsterdam", "synthetic_v2": "Asia/Karachi",
              # partner sources: the same fixed offsets used to read their clock times (load_partner_csv.INFO)
              "Pompeo_2022_US": "Etc/GMT+5", "GreenhouseData_2020_Mexico": "Etc/GMT+6",
              "AGC2_2019_Netherlands": "Etc/GMT-1", "cherrytomato_sensor_2024": "Asia/Bangkok",
              "verdora_live": "Asia/Karachi"}
HISTORY_MIN = 60                                      # a row needs this much history in its segment
MAX_SWITCH_MIN = 1440
HISTORY_STEPS = HISTORY_MIN // STEP_MIN               # 12 rows of history at 5 minutes (used by the service)


def step_of(source):
    return STEP_BY_SOURCE.get(source, STEP_MIN)


def rolling_slope(x, window, step=STEP_MIN):
    """Least-squares slope per hour over the last `window` readings."""
    weights = np.arange(window) - (window - 1) / 2
    weights /= (weights**2).sum()
    slope = sum(w * x.shift(window - 1 - i) for i, w in enumerate(weights))
    return slope * 60 / step


def minutes_since_switch(state, step=STEP_MIN):
    """Minutes since the actuator last went on or off (since segment start if it has not), at most a day."""
    run = (state != state.shift()).cumsum()
    return (state.groupby(run).cumcount() * step).clip(upper=MAX_SWITCH_MIN)


def load_limits():
    profiles = pd.read_csv(PROCESSED / "crop_profiles.csv")
    return profiles[profiles["variable"].isin(VARIABLES)].pivot(index=["crop", "stage"], columns="variable",
                                                                values=["min", "max", "mid"])


def use_drain_as_root_zone(df):
    """AGC4 measures pH and EC in the drain only. Use those values, but tell the model with a flag."""
    df = df.copy()
    df["root_zone_is_drain"] = df["drain_ph"].notna().astype(float)
    df["ph"] = df["ph"].fillna(df["drain_ph"])
    df["ec_ms_cm"] = df["ec_ms_cm"].fillna(df["drain_ec_ms_cm"])
    return df


def segment_features(g, limits):
    """Features for one continuous segment, sorted by time."""
    f = {}
    step = step_of(g["source"].iloc[0])
    empty = pd.Series(np.nan, index=g.index)
    for v in VARIABLES:
        x = g[v]
        f[v] = x
        for minutes in LAGS:
            f[f"{v}_lag_{minutes}m"] = x.shift(minutes // step) if minutes % step == 0 else empty
        for minutes in WINDOWS:
            window = minutes // step + 1
            f[f"{v}_mean_{minutes}m"] = x.rolling(window).mean()
            f[f"{v}_slope_{minutes}m"] = rolling_slope(x, window, step)

    crop = g["crop"].iloc[0]
    keys = pd.MultiIndex.from_arrays([[PROFILE_NAME.get(crop, crop)] * len(g), g["stage"].fillna("")])
    stage_limits = limits.reindex(keys)                # NaN where a source has no stage (agc4)
    for v in VARIABLES:
        low, high, mid = (stage_limits[(k, v)].to_numpy() for k in ["min", "max", "mid"])
        f[f"{v}_limit_min"], f[f"{v}_limit_max"], f[f"{v}_limit_mid"] = low, high, mid
        f[f"{v}_pos_in_limits"] = (g[v].to_numpy() - low) / (high - low)
    f["stage_number"] = g["stage"].map(STAGE_NUMBER).astype(float)
    f["days_in_stage"] = g["days_in_stage"]

    local = g["timestamp"].dt.tz_convert(LOCAL_TIME[g["source"].iloc[0]])
    angle = 2 * np.pi * (local.dt.hour + local.dt.minute / 60) / 24
    f["hour_sin"], f["hour_cos"] = np.sin(angle), np.cos(angle)

    for a in ACTUATOR_COLS:
        f[a] = g[a]
        f[f"{a}_min_since_switch"] = (minutes_since_switch(g[a] > 0.5, step) if g[a].notna().any()
                                      else pd.Series(np.nan, index=g.index))
    for c in WEATHER_COLS + ["irrigation_events_per_day", "irrigation_interval_min", "root_zone_is_drain"]:
        f[c] = g[c]
    return pd.DataFrame(f, index=g.index).astype("float32")


def build_features(df):
    """Feature table with the same index as df (which must hold 5-minute sources only)."""
    df = use_drain_as_root_zone(df)
    if "days_in_stage" not in df:                     # live requests pass it directly
        first_day = df.groupby(["source", "unit_id", "stage"])["growth_day"].transform("min")
        df["days_in_stage"] = df["growth_day"] - first_day
    limits = load_limits()
    parts = [segment_features(g, limits) for _, g in df.groupby("segment_id", sort=False)]
    return pd.concat(parts).loc[df.index]


def future_value(df, column, steps):
    """Value `steps` later in the same segment, NaN at the end of the segment."""
    return df.groupby("segment_id", sort=False)[column].shift(-steps)


def future_value_minutes(df, column, minutes):
    """Value `minutes` later in the same segment, whatever each source's interval. NaN at the end of a segment."""
    out = pd.Series(np.nan, index=df.index)
    for source, rows in df.groupby("source", sort=False).groups.items():
        part = df.loc[rows]
        out[rows] = future_value(part, column, minutes // step_of(source))
    return out


def has_history(df, minutes=HISTORY_MIN):
    """True where the row's segment already holds `minutes` of earlier readings."""
    steps = df["source"].map(lambda s: minutes // step_of(s))
    return df.groupby("segment_id").cumcount() >= steps
