"""Load the 4th Autonomous Greenhouse Challenge (dwarf tomato) into the common schema."""
import zipfile

import pandas as pd

from common import FYP, PLAUSIBLE, RAW, clip_to_nan, to_schema

ZIP = FYP / "autonomous_greenhouse_challenge4_timeseries.zip"
OUT = RAW / "agc4"
SERIES = OUT / "autonomous_greenhouse_challenge4_timeseries" / "timeseries"
TEAMS = ["tomatonuts", "mugrow", "agrifusion", "reference", "ideas", "trigger"]

# Units checked in channel_info.json: PAR is already umol/m2/s, intervals are minutes.
COLUMNS = {
    "compartment/air_temperature": "air_temperature_c",
    "compartment/relative_humidity": "relative_humidity_pct",
    "compartment/co2_concentration": "co2_ppm",
    "compartment/par": "ppfd",
    # 'vip' is the interval the climate computer used; 'setpoint' is what the team sent,
    # which is about 90% or more empty for tomatonuts, ideas and trigger.
    "compartment/water_supply/water_supply_interval_vip": "irrigation_interval_min",
    "compartment/water_supply/water_supply_interval_setpoint": "irrigation_interval_setpoint_min",
    "compartment/lamps_activation_percentage": "lamps_pct",
    "compartment/co2_actuation_state": "co2_dosing_on",
    "compartment/window_position_lee_side": "window_lee_pct",
    "compartment/window_position_wind_side": "window_wind_pct",
    "compartment/screen_energy/screen_position": "screen_energy_pct",
    "compartment/screen_blackout/screen_position": "screen_blackout_pct",
    "compartment/heating_lower_circuit/pipe_temperature": "heating_pipe_temp_c",
}
# Substrate drain, only where the sensors work (the other four teams read nonsense). dS/m = mS/cm.
DRAIN = {
    "compartment/water_drain/ec": "drain_ec_ms_cm",
    "compartment/water_drain/ph": "drain_ph",
}
DRAIN_TEAMS = ["mugrow", "agrifusion"]
WEATHER = {
    "weather/air_temperature.outside": "outside_temp_c",
    "weather/relative_humidity.outside": "outside_rh",
    "weather/radiation_global": "outside_radiation",     # W/m2
    "weather/par.outside": "outside_ppfd",
    "weather/wind_speed": "outside_wind_speed",          # m/s
    "weather/rain_state": "outside_rain",                # 1 = rain
}
# Other compartments never pass 31.5 C; readings above 35 are the faulty reference sensor.
LIMITS = {**PLAUSIBLE, "air_temperature_c": (5, 35)}
# The reference compartment's temperature/RH sensor misbehaves from 3 to 9 September (local days).
SUSPECT_TEAM = "reference"
SUSPECT_FROM, SUSPECT_UNTIL = pd.Timestamp("2024-09-03", tz="Europe/Amsterdam"), pd.Timestamp("2024-09-10", tz="Europe/Amsterdam")


def extract():
    if SERIES.exists():
        return
    with zipfile.ZipFile(ZIP) as archive:
        members = [m for m in archive.namelist()
                   if not m.startswith("__MACOSX") and not m.endswith(".DS_Store")]
        archive.extractall(OUT, members)


def read_series(name, columns):
    df = pd.read_csv(SERIES / f"{name}.csv", usecols=["time", *columns], low_memory=False)
    df = df.rename(columns={"time": "timestamp", **columns})
    df["timestamp"] = pd.to_datetime(df["timestamp"], utc=True)
    return df


def load_team(team, weather):
    df = read_series(team, {**COLUMNS, **DRAIN} if team in DRAIN_TEAMS else COLUMNS)
    df["co2_dosing_on"] = df["co2_dosing_on"].map({1: 1, 2: 0})     # raw: 1 = on, 2 = off
    # Temperature and humidity glitch together, so drop both when temperature is impossible.
    bad_temp = df["air_temperature_c"].notna() & ~df["air_temperature_c"].between(*LIMITS["air_temperature_c"])
    df.loc[bad_temp, "relative_humidity_pct"] = float("nan")
    df, replaced = clip_to_nan(df, LIMITS)
    print(f"agc4/{team}: glitches set to NaN", {k: v for k, v in replaced.items() if v})
    df = df.merge(weather, on="timestamp", how="left", validate="one_to_one")
    df["suspect_sensor"] = (team == SUSPECT_TEAM) & (df["timestamp"] >= SUSPECT_FROM) & (df["timestamp"] < SUSPECT_UNTIL)
    return df.assign(source="agc4", unit_id=team, crop="dwarf_tomato")


def load():
    extract()
    weather = read_series("weather", WEATHER)
    return to_schema(pd.concat([load_team(t, weather) for t in TEAMS], ignore_index=True))


if __name__ == "__main__":
    print(load().groupby("unit_id")["timestamp"].agg(["size", "min", "max"]))
