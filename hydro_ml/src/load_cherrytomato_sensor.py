"""Load FYP/cherrytomato.csv (read only): a plant-pot sensor next to cherry tomatoes, about every 5 minutes, UTC+7.

Columns: temperature (degC), light (lux), soil moisture (%), soil conductivity (uS/cm), battery. Only temperature
maps onto our schema (air_temperature_c, measured at the plant). Light is in lux, not PPFD, and conductivity is soil
EC, not reservoir EC, so both stay out of the schema rather than being converted by guesswork.
"""
import pandas as pd

from common import FYP, to_schema

CSV = FYP / "cherrytomato.csv"
SOURCE = "cherrytomato_sensor_2024"
CLEANING = {}


def load():
    raw = pd.read_csv(CSV)
    df = pd.DataFrame({
        "timestamp": pd.to_datetime(raw["createdAt"], format="ISO8601", utc=True),
        "air_temperature_c": raw["temperature"],
    })
    bad = ~df["air_temperature_c"].between(0, 50)
    df.loc[bad, "air_temperature_c"] = float("nan")
    CLEANING[SOURCE] = {"air_temperature_c": int(bad.sum())}
    df = df.assign(source=SOURCE, unit_id="pot_sensor_1", shed=SOURCE, crop="cherry_tomato", suspect_sensor=False)
    return to_schema(df.sort_values("timestamp").reset_index(drop=True))
