"""Use the served models in models/registry.json to forecast from recent 5-minute data."""
import json

import joblib

from common import ROOT
from features import build_features, use_drain_as_root_zone

MODELS = ROOT / "models"


def forecast_next_hour(history):
    """{variable: value in 60 minutes} for one unit.

    history: at least 65 minutes of one segment in the common schema, newest row last. Stage and growth
    day must be filled, and `history` should start before the current stage did for a correct days_in_stage.
    """
    source = history["source"].iloc[0]
    history = use_drain_as_root_zone(history)
    features, now = build_features(history).tail(1), history.iloc[-1]
    out = {}
    for entry in json.loads((MODELS / "registry.json").read_text(encoding="utf-8")):
        served = entry["served"].get(source)
        if entry["horizon_min"] != 60 or served is None:
            continue
        change = 0.0
        if served["file"]:
            change = float(joblib.load(MODELS / served["file"]).predict(features.reindex(columns=served.get("features", entry["features"])))[0])
        out[entry["target"]] = round(float(now[entry["target"]]) + change, 2)
    return out
