"""Top three reasons for a forecast: SHAP values turned into short sentences (SDS 5.6)."""
import re

import numpy as np

from recommender import WORDING

ACTUATOR_NAMES = {
    "fan_on": "fan", "cooling_pad_on": "cooling pad", "lamps_pct": "grow light", "co2_dosing_on": "CO2 dosing",
    "circulation_pump_on": "circulation pump", "acid_pump_on": "acid pump", "base_pump_on": "base pump",
    "nutrient_pump_on": "nutrient pump", "water_valve_on": "water valve", "window_lee_pct": "lee window",
    "window_wind_pct": "wind-side window", "screen_energy_pct": "energy screen", "screen_blackout_pct": "blackout screen",
    "heating_pipe_temp_c": "heating pipe",
}
OUTSIDE = {"outside_temp_c": ("outside temperature", " °C"), "outside_rh": ("outside humidity", "%"),
           "outside_radiation": ("sunlight outside", " W/m²"), "outside_ppfd": ("outside light", " µmol/m²/s"),
           "outside_wind_speed": ("wind", " m/s"), "outside_rain": ("rain", "")}


def cap(text):
    """Capitalise the first letter, but leave names like pH, CO2 and EC alone."""
    return text if text[:1].isupper() or text[:2] == "pH" else text[:1].upper() + text[1:]


def variable_of(feature):
    for v in sorted(WORDING, key=len, reverse=True):
        if feature.startswith(v):
            return v, feature[len(v):].lstrip("_")
    return None, feature


def fact(feature, x, row):
    """What the feature says, in words."""
    v, rest = variable_of(feature)
    if v:
        name, unit, dec = WORDING[v]
        show = lambda value: f"{value:.{dec}f}{unit}"
        if rest == "":
            return f"{cap(name)} is now {show(x)}"
        if m := re.fullmatch(r"lag_(\d+)m", rest):
            return f"{cap(name)} was {show(x)} {m[1]} minutes ago"
        if m := re.fullmatch(r"mean_(\d+)m", rest):
            return f"{cap(name)} averaged {show(x)} over the last {m[1]} minutes"
        if m := re.fullmatch(r"slope_(\d+)m", rest):
            change = x * int(m[1]) / 60
            way = "rising" if change > 0 else "falling" if change < 0 else "steady"
            return f"{cap(name)} has been {way} over the last {m[1]} minutes ({change:+.{dec}f}{unit})"
        if rest == "pos_in_limits":
            low, high = row.get(f"{v}_limit_min"), row.get(f"{v}_limit_max")
            where = ("above its maximum limit" if x > 1 else "below its minimum limit" if x < 0 else
                     "near its maximum limit" if x > 0.75 else "near its minimum limit" if x < 0.25 else "within its limits")
            return f"{cap(name)} is {where} ({show(row[v])}, limits {low:g}-{high:g})"
        if m := re.fullmatch(r"limit_(min|max|mid)", rest):
            return f"The stage {'target' if m[1] == 'mid' else m[1] + 'imum'} for {name} is {show(x)}"
    if feature in ("hour_sin", "hour_cos"):
        return "Time of day"
    if feature == "stage_number":
        return "Growth stage"
    if feature == "days_in_stage":
        return f"{x:.0f} days into the current stage"
    if feature.endswith("_min_since_switch"):
        actuator = ACTUATOR_NAMES.get(feature[:-len("_min_since_switch")], feature)
        state = row.get(feature[:-len("_min_since_switch")])
        status = "on" if state and state > 0.5 else "off"
        return f"The {actuator} has been {status} for {x:.0f} minutes"
    if feature in ACTUATOR_NAMES:
        unit = " °C" if feature == "heating_pipe_temp_c" else "%" if feature.endswith("_pct") else ""
        state = f"at {x:.0f}{unit}" if unit else ("on" if x > 0.5 else "off")
        return f"The {ACTUATOR_NAMES[feature]} is {state}"
    if feature in OUTSIDE:
        name, unit = OUTSIDE[feature]
        return f"The {name} is {x:.0f}{unit}" if feature != "outside_rain" else ("It is raining" if x > 0.5 else "It is dry")
    return f"{feature} is {x:.3g}"


def top_reasons(explainer, features, target, k=3):
    """Three plain sentences for the features that move this forecast most."""
    values = np.asarray(explainer.shap_values(features))[0]
    row = features.iloc[0]
    _, unit, dec = WORDING[target]
    reasons = []
    for j in np.argsort(-np.abs(values)):
        if len(reasons) == k:
            break
        feature, x = features.columns[j], row.iloc[j]
        if np.isnan(x) or abs(values[j]) < 1e-9 or (feature == "hour_cos" and any("Time of day" in r for r in reasons)):
            continue
        way = "raises" if values[j] > 0 else "lowers"
        amount = max(abs(values[j]), 10 ** -dec)
        reasons.append(f"{fact(feature, x, row)}: {way} the forecast by {amount:.{dec}f}{unit}.")
    return reasons
