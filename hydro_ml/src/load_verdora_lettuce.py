"""Extract the 60-day iceberg lettuce table from the partner PDF (confidential)."""
import pandas as pd
import pdfplumber

from common import FYP, clip_to_nan, to_schema

PDF = FYP / "Ice Berg Lettuce crop Cycle Data.pdf"
COLUMNS = ["growth_day", "printed_date", "stage", "air_temperature_c", "relative_humidity_pct",
           "ph", "ec_ms_cm", "water_temperature_c", "ppfd", "co2_ppm"]
START = pd.Timestamp("2024-01-15", tz="UTC")


def extract_table():
    with pdfplumber.open(PDF) as pdf:
        rows = [row for page in pdf.pages for table in page.extract_tables() for row in table
                if row[0] and row[0].strip().isdigit()]
    df = pd.DataFrame(rows, columns=COLUMNS)
    numeric = [c for c in COLUMNS if c not in ("printed_date", "stage")]
    df[numeric] = df[numeric].apply(pd.to_numeric)
    if df["growth_day"].tolist() != list(range(1, 61)):
        raise ValueError("expected days 1 to 60 in the PDF table")
    return df


def load():
    df = extract_table()
    # The PDF skips 29 Feb 2024 (day 45 = 28 Feb, day 46 = 1 Mar) although days are numbered
    # without a break. We follow the day number, so from day 46 we are one day before the print.
    df["timestamp"] = START + pd.to_timedelta(df["growth_day"] - 1, unit="D")
    df["stage"] = df["stage"].str.replace("\n", " ").str.strip(" .").str.lower()
    df, replaced = clip_to_nan(df)
    print("verdora_lettuce: outliers set to NaN", {k: v for k, v in replaced.items() if v})
    return to_schema(df.assign(source="verdora_lettuce", unit_id="lettuce_cycle_1", crop="iceberg_lettuce"))


if __name__ == "__main__":
    print(load().dropna(axis=1, how="all").to_string())
