"""Live prediction service: forecasts, setpoints and reasons for one shed.

Start from hydro_ml/:  .venv/bin/uvicorn --app-dir src service:app --port 8000
Open http://localhost:8000/docs for the interactive API page.
"""
import json
import time
from contextlib import asynccontextmanager
from typing import Literal

import joblib
import numpy as np
import pandas as pd
from fastapi import FastAPI, HTTPException
from pydantic import BaseModel, Field

from common import CLIMATE_COLS, ROOT, ROOT_ZONE_COLS, VALUE_COLS
from explain import top_reasons
from features import HISTORY_STEPS, LOCAL_TIME, build_features, use_drain_as_root_zone
from recommender import DAY_ONLY, LIGHT_HOURS_DEFAULT, load_curves, recommend

MODELS = ROOT / "models"
STEP = pd.Timedelta(minutes=5)
MAX_FILL_STEPS = 2                       # same rule as training: fill gaps up to 10 minutes


class Section(BaseModel):
    id: str
    crop: str = Field(examples=["cherry_tomato"])
    stage: str = Field(examples=["fruiting"])
    area_m2: float = Field(gt=0, examples=[90])
    days_in_stage: float | None = None


class PredictRequest(BaseModel):
    shed: str = Field(examples=["hydroponic"])
    timestamp: pd.Timestamp | None = Field(None, description="Time of the newest reading; default: last history row")
    data_source: Literal["synthetic_v2", "agc4"] = Field(
        "synthetic_v2", description="Which served models to use. The real Verdora shed has no models of its own yet.")
    sections: list[Section]
    climate_history: list[dict] = Field(description="Shed readings every 5 minutes, at least 65 minutes: "
                                        "timestamp, climate variables, actuator states, outside weather")
    section_history: dict[str, list[dict]] = Field(default_factory=dict, description="Section id: rows of timestamp, "
                                                   "ph, ec_ms_cm, water_temperature_c (or drain_ph, drain_ec_ms_cm) and pump states")

    model_config = {"arbitrary_types_allowed": True}


STATE = {}


def load_models():
    """Served models per (target, source), with a SHAP explainer for tree models."""
    import shap

    served = {}
    for entry in json.loads((MODELS / "registry.json").read_text(encoding="utf-8")):
        if entry["horizon_min"] != 60:
            continue
        for source, info in entry["served"].items():
            model = joblib.load(MODELS / info["file"]) if info["file"] else None
            explainer = None
            if model is not None and info["model"] in ("xgboost", "hist_gb", "random_forest"):
                try:
                    explainer = shap.TreeExplainer(model)
                except Exception as error:
                    print(f"no explanations for {entry['target']} ({info['model']}): {error}")
            served[(entry["target"], source)] = {"name": info["model"], "model": model, "explainer": explainer,
                                                 "features": info.get("features", entry["features"]),
                                                 "test": info["test_time_split"]}
    return served


@asynccontextmanager
async def lifespan(app):
    STATE["models"], STATE["curves"] = load_models(), load_curves()
    yield


app = FastAPI(title="Sustain Agro forecasts and setpoints", lifespan=lifespan)


def to_frame(rows, name):
    if not rows:
        raise HTTPException(422, f"{name} is empty")
    df = pd.DataFrame(rows)
    if "timestamp" not in df:
        raise HTTPException(422, f"every row of {name} needs a timestamp")
    df["timestamp"] = pd.to_datetime(df["timestamp"], utc=True)
    return df.set_index("timestamp").sort_index()


def unit_frame(request, climate, section):
    """One section's history in the training schema, on a 5-minute grid ending at the request time."""
    rows = section_rows = climate
    if section.id in request.section_history:
        section_rows = to_frame(request.section_history[section.id], f"section_history[{section.id}]")
        rows = climate.join(section_rows.drop(columns=climate.columns, errors="ignore"), how="outer")
    rows = rows[~rows.index.duplicated(keep="last")]
    end = pd.Timestamp(request.timestamp).tz_convert("UTC") if request.timestamp is not None else rows.index.max()
    grid = pd.date_range(rows.index.min().ceil("5min"), end, freq=STEP)
    df = rows.reindex(columns=[c for c in VALUE_COLS if c in rows]).resample("5min").mean().reindex(grid)
    df = df.interpolate(limit=MAX_FILL_STEPS, limit_area="inside").reindex(columns=VALUE_COLS)
    complete = df[CLIMATE_COLS].notna().all(axis=1)
    run = complete[::-1].cumprod()[::-1]               # newest unbroken stretch of complete rows
    df = df[run.astype(bool)]
    df = df.assign(source=request.data_source, unit_id=section.id, shed=request.shed, segment_id="live",
                   crop=section.crop, stage=section.stage, growth_day=np.nan, suspect_sensor=False,
                   days_in_stage=np.nan if section.days_in_stage is None else section.days_in_stage)
    return use_drain_as_root_zone(df.rename_axis("timestamp").reset_index())     # as in training


def forecast(frame, targets, source, explain):
    """{target: {value, model, reasons}} for the newest row of frame."""
    out = {}
    enough = len(frame) > HISTORY_STEPS
    features = build_features(frame).tail(1) if enough else None
    for target in targets:
        now = frame[target].iloc[-1] if len(frame) else np.nan
        served = STATE["models"].get((target, source))
        if served is None or np.isnan(now):
            out[target] = {"value": None if np.isnan(now) else round(float(now), 3), "model": "persistence",
                           "note": "no reading" if np.isnan(now) else f"no served model for {source}"}
            continue
        if not enough:
            out[target] = {"value": round(float(now), 3), "model": "persistence",
                           "note": f"needs {HISTORY_STEPS + 1} complete 5-minute rows, got {len(frame)}"}
            continue
        if served["model"] is None:
            out[target] = {"value": round(float(now), 3), "model": "persistence",
                           "note": "registry serves persistence: no model beat it on validation"}
            continue
        x = features[served["features"]]
        value = float(now + served["model"].predict(x)[0])
        result = {"value": round(value, 3), "model": served["name"],
                  "test_gain_vs_persistence_pct": served["test"]["gain_vs_persistence_pct"]}
        if explain and served["explainer"] is not None:
            try:
                result["reasons"] = top_reasons(served["explainer"], x, target)
            except Exception as error:
                result["reasons_error"] = str(error)
        out[target] = result
    return out


@app.get("/health")
def health():
    return {"status": "ok" if STATE.get("models") else "starting", "models_loaded": len(STATE.get("models", {})),
            "sources": sorted({s for _, s in STATE.get("models", {})})}


@app.get("/profiles")
def profiles():
    """Crops and stages the recommender knows, with their ranges."""
    return {crop: {stage: {v: {"min": c["min"], "max": c["max"], "unit": c["unit"]} for v, c in variables.items()}
                   for stage, variables in stages.items()} for crop, stages in STATE["curves"].items()}


@app.post("/predict")
def predict(request: PredictRequest, explain: bool = True):
    started = time.perf_counter()
    if not request.sections:
        raise HTTPException(422, "sections is empty")
    climate = to_frame(request.climate_history, "climate_history")
    frames = {s.id: unit_frame(request, climate, s) for s in request.sections}

    shed_frame = frames[request.sections[0].id]        # the climate model also sees one section's root zone
    climate_forecast = forecast(shed_frame, CLIMATE_COLS, request.data_source, explain)
    section_forecast = {s.id: forecast(frames[s.id], ROOT_ZONE_COLS, request.data_source, explain)
                        for s in request.sections}

    latest = lambda frame, columns: {c: (None if frame.empty or pd.isna(frame[c].iloc[-1]) else float(frame[c].iloc[-1]))
                                     for c in columns}
    now = shed_frame["timestamp"].iloc[-1] if len(shed_frame) else climate.index.max()
    local = now.tz_convert(LOCAL_TIME.get(request.data_source, "UTC"))
    is_day = LIGHT_HOURS_DEFAULT[0] <= local.hour < LIGHT_HOURS_DEFAULT[1]
    try:
        advice = recommend(request.shed, [
            {"crop": s.crop, "stage": s.stage, "area_m2": s.area_m2,
             "readings": latest(frames[s.id], ROOT_ZONE_COLS + ["irrigation_events_per_day"]),
             "forecasts": {v: f["value"] for v, f in section_forecast[s.id].items()}} for s in request.sections],
            latest(shed_frame, CLIMATE_COLS), {v: f["value"] for v, f in climate_forecast.items()},
            is_day=is_day, curves=STATE["curves"])
    except ValueError as error:
        raise HTTPException(422, str(error))

    def merge(rows, forecasts):
        merged = []
        for r in rows:
            f = forecasts.get(r["variable"], {})
            merged.append({**r, "forecast_60min": f.get("value"), "forecast_model": f.get("model"),
                           **{k: f[k] for k in ("note", "reasons", "reasons_error", "test_gain_vs_persistence_pct") if k in f}})
        return merged

    return {
        "shed": request.shed, "timestamp": now.isoformat(), "local_time": local.strftime("%Y-%m-%d %H:%M"),
        "is_day": is_day, "data_source": request.data_source,
        "climate": merge(advice["climate"], climate_forecast),
        "sections": [{"id": s.id, **out,
                      "root_zone_measured_in": "drain" if frames[s.id]["root_zone_is_drain"].any() else "reservoir",
                      "setpoints": merge(out["setpoints"], section_forecast[s.id])}
                     for s, out in zip(request.sections, advice["sections"])],
        "warnings": advice["warnings"] + ([] if is_day else [{"type": "night", "message":
                                           "Night: no setpoints for light and CO2."}]),
        "latency_ms": round(1000 * (time.perf_counter() - started)),
    }
