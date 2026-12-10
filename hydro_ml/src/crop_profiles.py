"""Parse the crop requirements spreadsheet into a tidy table of target ranges."""
import re

import openpyxl
import pandas as pd

from common import FYP, PROCESSED

XLSX = FYP / "Basic crops Requirements.xlsx"

# Spreadsheet row label -> (variable, unit). Spellings follow the spreadsheet.
VARIABLES = {
    "temprature": ("air_temperature_c", "degC"),
    "relative humidity": ("relative_humidity_pct", "%"),
    "co2 concentration": ("co2_ppm", "ppm"),
    "ppfd": ("ppfd", "umol/m2/s"),
    "ph": ("ph", "-"),
    "ec": ("ec_ms_cm", "mS/cm"),
    "water temprature": ("water_temperature_c", "degC"),
    "irrigation frequency": ("irrigation_events_per_day", "events/day"),
}
CROPS = {"tomato": "tomato", "capsicum": "capsicum", "ice berg": "iceberg_lettuce"}
STAGES = ["seedling", "vegetative", "flowering", "fruiting"]


def parse_range(text):
    """'600–1,000 ppm' -> (600, 1000); '3 per day' -> (3, 3); no number -> None."""
    numbers = [float(n) for n in re.findall(r"\d+(?:\.\d+)?", str(text).replace(",", ""))]
    return (numbers[0], numbers[-1]) if numbers else None


def parse_profiles(path=XLSX):
    sheet = openpyxl.load_workbook(path, data_only=True).active
    rows, crop, stages = [], None, []
    for cells in sheet.iter_rows(min_col=2, max_col=6, values_only=True):
        title = " ".join(str(c) for c in cells if c).lower()
        if "basic parameters" in title:
            crop = next(name for key, name in CROPS.items() if key in title)
            continue
        label = " ".join(str(cells[0] or "").lower().split())
        if label == "parameters":
            stages = [next(s for s in STAGES if s in str(c).lower()) for c in cells[1:]]
        elif label in VARIABLES:
            variable, unit = VARIABLES[label]
            for stage, cell in zip(stages, cells[1:]):
                limits = parse_range(cell)
                if limits is None:        # 'As Required' or '-'
                    continue
                low, high, note = *limits, ""
                if (crop, stage, variable) == ("capsicum", "flowering", "co2_ppm") and high == 100:
                    high, note = 1000.0, f"source typo '{cell.strip()}', read as 600-1000"
                rows.append((crop, stage, variable, low, high, (low + high) / 2, unit, note))
    df = pd.DataFrame(rows, columns=["crop", "stage", "variable", "min", "max", "mid", "unit", "note"])
    if (df["min"] > df["max"]).any():
        raise ValueError(f"min above max:\n{df[df['min'] > df['max']]}")
    return df


if __name__ == "__main__":
    profiles = parse_profiles()
    profiles.to_csv(PROCESSED / "crop_profiles.csv", index=False)
    print(profiles.to_string())
