"""Build models/yield_curves.json: one suitability curve per crop, stage and variable.

Each curve is a trapezoid: 1 across the optimal band, falling in a straight line to 0 at a margin
outside the company range. It scores how suitable a value is. It does not predict kilograms.

The optimal band and the margin are our assumptions until Verdora or the literature gives better
numbers. To improve a curve, edit its entry in the JSON, and fill in `source` and `citation`.
Running this script again overwrites those edits.
"""
import json

from common import ROOT
from crop_profiles import parse_profiles

CURVES = ROOT / "models" / "yield_curves.json"
BAND = 0.5            # the middle 50% of the company range is optimal
MARGIN = 0.25         # score reaches 0 this share of the range beyond min and max
SINGLE_VALUE_MARGIN = 1.0          # for a range with min = max (tomato seedling: 3 irrigations a day)


def build():
    curves = {}
    for row in parse_profiles().itertuples():
        width = row.max - row.min
        margin = MARGIN * width or SINGLE_VALUE_MARGIN
        edge = width * (1 - BAND) / 2
        source = "range: company sheet (Basic crops Requirements.xlsx); optimal band and margin: our assumption"
        if row.note:
            source += f"; {row.note}"
        curves.setdefault(row.crop, {}).setdefault(row.stage, {})[row.variable] = {
            "zero_low": round(row.min - margin, 4), "min": row.min, "opt_low": round(row.min + edge, 4),
            "opt_high": round(row.max - edge, 4), "max": row.max, "zero_high": round(row.max + margin, 4),
            "unit": row.unit, "source": source, "citation": ""}
    return curves


if __name__ == "__main__":
    CURVES.write_text(json.dumps(build(), indent=1), encoding="utf-8")
    print(f"wrote {CURVES}")
