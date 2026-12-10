"""Load our first synthetic hydroponics dataset (hourly, tomato and capsicum)."""
import pandas as pd

from common import FYP, PLAUSIBLE, clip_to_nan, to_schema

CSV = FYP / "SustainAgro_ML 2" / "data" / "SustainAgro_Hydroponics_Raw.csv"
# Capsicum flowering CO2 averages 318 ppm, apparently generated from the spreadsheet typo
# "600 - 100ppm". A 200 ppm floor would cut off only its low tail and hide the problem, so only
# the impossible -100 values are removed here. See data/DATASETS.md.
LIMITS = {**PLAUSIBLE, "co2_ppm": (0, 3000)}


def load():
    df = pd.read_csv(CSV)
    df = df.rename(columns={"crop_cycle_id": "unit_id", "crop_type": "crop", "growth_stage": "stage",
                            "irrigation_frequency": "irrigation_events_per_day"})
    df["timestamp"] = pd.to_datetime(df["timestamp"], utc=True)     # no offset in file, taken as UTC
    df["crop"] = df["crop"].str.strip().str.lower()                 # 'Tomato' and 'tomato' both occur
    df["stage"] = df["stage"].str.strip().str.lower()
    rows = len(df)
    df = df.drop_duplicates(["unit_id", "timestamp"])
    df, replaced = clip_to_nan(df, LIMITS)
    print(f"synthetic_v1: {rows - len(df)} duplicate rows dropped, outliers set to NaN", replaced)
    return to_schema(df.assign(source="synthetic_v1"))


if __name__ == "__main__":
    print(load().groupby("unit_id")["timestamp"].agg(["size", "min", "max"]))
