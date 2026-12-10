"""Setpoint recommender (layer B): the best target value for every variable in a shed.

recommend() takes the shed, its sections, the current readings and the 60-minute forecasts, and returns
setpoints with a plain-language line for each. The sections of a shed share one climate, so climate
setpoints are a compromise weighted by area. Each section has its own reservoir and its own setpoints.
"""
import json

import numpy as np

from common import CLIMATE_COLS, ROOT, ROOT_ZONE_COLS

SECTION_VARIABLES = ROOT_ZONE_COLS + ["irrigation_events_per_day"]
PROFILE_NAME = {"cherry_tomato": "tomato"}
DAY_ONLY = ["co2_ppm", "ppfd"]                        # light and CO2 dosing are not used at night
LIGHT_HOURS_DEFAULT = (6, 20)                         # local hours counted as day, as in synthetic_v2
# variable: (name in sentences, unit in sentences, decimals)
WORDING = {
    "air_temperature_c": ("air temperature", " °C", 1), "relative_humidity_pct": ("humidity", "%", 0),
    "co2_ppm": ("CO2", " ppm", 0), "ppfd": ("light", " µmol/m²/s", 0), "ph": ("pH", "", 2),
    "ec_ms_cm": ("EC", " mS/cm", 2), "water_temperature_c": ("water temperature", " °C", 1),
    "irrigation_events_per_day": ("irrigation", " times a day", 0),
}


def load_curves(path=ROOT / "models" / "yield_curves.json"):
    return json.loads(path.read_text(encoding="utf-8"))


def score(x, curve):
    """Suitability from 0 to 1."""
    return np.interp(x, [curve[k] for k in ["zero_low", "opt_low", "opt_high", "zero_high"]], [0, 1, 1, 0])


def nearest_best(candidates, objective, current):
    """Candidate with the highest objective. Among equals, the one closest to the current value."""
    best = candidates[objective >= objective.max() - 1e-9]
    anchor = current if current is not None else (best.min() + best.max()) / 2
    return float(best[np.argmin(np.abs(best - anchor))])


def candidate_values(low, high, curves, current):
    """Fine grid plus the corners of the curves, where the optimum of a sum of trapezoids lies."""
    corners = [c[k] for c in curves for k in ["min", "opt_low", "opt_high", "max"]]
    extra = corners + ([current] if current is not None else [])
    return np.unique([*np.linspace(low, high, 201), *[v for v in extra if low <= v <= high]])


def choose_shared(variable, sections, curves, current):
    """Area-weighted compromise. Returns (setpoint, (low, high) to aim for, warning or None)."""
    areas = np.array([s["area_m2"] for s in sections], dtype=float)
    low, high = max(c["min"] for c in curves), min(c["max"] for c in curves)
    if low < high:                                    # a single common point is not a range one can control to
        x = candidate_values(low, high, curves, current)
        total = sum(a * score(x, c) for a, c in zip(areas, curves))
        return nearest_best(x, total, current), (low, high), None

    x = candidate_values(min(c["min"] for c in curves), max(c["max"] for c in curves), curves, current)
    outside = sum(a * np.maximum(0, np.maximum(c["min"] - x, x - c["max"])) for a, c in zip(areas, curves))
    least = outside <= outside.min() + 1e-9
    total = sum(a * score(x, c) for a, c in zip(areas, curves))
    name, unit, _ = WORDING[variable]
    ranges = "; ".join(dict.fromkeys(f"{s['crop']} ({s['stage']}) needs {c['min']:g}-{c['max']:g}{unit}"
                                     for s, c in zip(sections, curves)))
    warning = {"type": "crops incompatible in one shed", "variable": variable,
               "crops": list(dict.fromkeys(s["crop"] for s in sections)),
               "message": f"Crops incompatible in one shed: no common range for {name}. {ranges}."}
    return nearest_best(x[least], total[least], current), None, warning


def describe(variable, setpoint, current, forecast, limits):
    """One plain sentence, for example 'Raise EC from 1.6 to 2.0 mS/cm.'"""
    name, unit, decimals = WORDING[variable]
    show = lambda v: f"{v:.{decimals}f}"
    if current is None:
        return f"Set {name} to {show(setpoint)}{unit} (no current reading)."
    if show(current) == show(setpoint):
        line = f"Keep {name} at {show(setpoint)}{unit}."
    else:
        line = f"{'Raise' if setpoint > current else 'Lower'} {name} from {show(current)} to {show(setpoint)}{unit}."
    if forecast is not None and limits is not None:
        if forecast > limits[1]:
            line += f" Forecast for the next hour: {show(forecast)}, above the limit of {limits[1]:g}."
        elif forecast < limits[0]:
            line += f" Forecast for the next hour: {show(forecast)}, below the limit of {limits[0]:g}."
    return line


def result(variable, setpoint, current, forecast, limits, score_now, score_then):
    decimals = WORDING[variable][2]
    setpoint = round(setpoint, max(decimals, 2))
    return {"variable": variable, "setpoint": setpoint, "current": current, "forecast_60min": forecast,
            "gap": None if current is None else round(setpoint - current, 2), "allowed_range": limits,
            "score_now": score_now, "score_at_setpoint": score_then,
            "advice": describe(variable, setpoint, current, forecast, limits)}


def clean(values, variable):
    """Reading as float, or None if it is missing or NaN."""
    value = (values or {}).get(variable)
    return None if value is None or np.isnan(value) else float(value)


def recommend(shed_id, sections, readings, forecasts=None, is_day=True, curves=None):
    """Setpoints for one shed.

    sections:  [{"crop", "stage", "area_m2", "readings": {...}, "forecasts": {...}}], the last two for the
               section's own reservoir and optional
    readings:  current shared climate {variable: value}; forecasts: the same variables 60 minutes ahead
    is_day:    at night no setpoints are given for light and CO2
    """
    curves = curves or load_curves()
    if not sections:
        raise ValueError("a shed needs at least one section")
    by_section = []
    for s in sections:
        crop = PROFILE_NAME.get(s["crop"], s["crop"])
        if crop not in curves or s["stage"] not in curves[crop]:
            raise ValueError(f"no yield curves for {s['crop']} in stage {s['stage']}")
        if s["area_m2"] <= 0:
            raise ValueError("area_m2 must be above 0")
        by_section.append(curves[crop][s["stage"]])
    share = np.array([s["area_m2"] for s in sections], dtype=float)
    share /= share.sum()

    climate, warnings = [], []
    for v in CLIMATE_COLS:
        if v in DAY_ONLY and not is_day:
            continue
        current, forecast = clean(readings, v), clean(forecasts, v)
        v_curves = [c[v] for c in by_section]
        setpoint, limits, warning = choose_shared(v, sections, v_curves, current)
        if warning:
            warnings.append(warning)
        total = lambda x: round(float(sum(w * score(x, c) for w, c in zip(share, v_curves))), 2)
        climate.append(result(v, setpoint, current, forecast, limits,
                              None if current is None else total(current), total(setpoint)))

    section_results = []
    for s, s_curves in zip(sections, by_section):
        rows = []
        for v in SECTION_VARIABLES:
            if v not in s_curves:                     # the sheet gives no irrigation count for lettuce
                continue
            c, current, forecast = s_curves[v], clean(s.get("readings"), v), clean(s.get("forecasts"), v)
            x = candidate_values(c["min"], c["max"], [c], current)
            if v == "irrigation_events_per_day":
                x = np.arange(np.ceil(c["min"]), np.floor(c["max"]) + 1)
            setpoint = nearest_best(x, score(x, c), current)
            rows.append(result(v, setpoint, current, forecast, (c["min"], c["max"]),
                               None if current is None else round(float(score(current, c)), 2),
                               round(float(score(setpoint, c)), 2)))
        section_results.append({"crop": s["crop"], "stage": s["stage"], "area_m2": s["area_m2"], "setpoints": rows})
    return {"shed_id": shed_id, "climate": climate, "sections": section_results, "warnings": warnings}
