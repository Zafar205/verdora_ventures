"""Fallback demo page: replays the simulated hydroponic shed through the same code as the service.

Run from hydro_ml/:  .venv/bin/streamlit run src/dashboard_app.py
It calls the prediction code directly, so the API service does not need to be running.
"""
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))

import pandas as pd
import streamlit as st

import service
from live_data import HISTORY_ROWS, load_units, payload
from recommender import WORDING

STAGES = ["seedling", "vegetative", "flowering", "fruiting"]
CROPS = ["cherry_tomato", "capsicum", "iceberg_lettuce"]
UNITS = {"row1": "cherry_tomato_1", "row2": "capsicum_1"}
START = pd.Timestamp("2025-04-22 07:00", tz="Asia/Karachi")

st.set_page_config(page_title="Sustain Agro live demo", layout="wide")


@st.cache_resource
def setup():
    """Models and data, loaded once per server."""
    units = load_units("synthetic_v2", list(UNITS.values()))
    first = max(HISTORY_ROWS, int(units["cherry_tomato_1"].index.searchsorted(START)))
    return service.load_models(), service.load_curves(), units, first


models, curves, units, first_step = setup()
service.STATE.update(models=models, curves=curves)      # every run: Streamlit may reload the module
state = st.session_state
state.setdefault("step", first_step)
state.setdefault("history", [])

with st.sidebar:
    st.header("Hydroponic shed")
    sections = []
    for i, (sid, unit) in enumerate(UNITS.items()):
        default_crop = units[unit]["crop"].iloc[0]
        crop = st.selectbox(f"Section {i + 1} crop", CROPS, index=CROPS.index(default_crop), key=f"crop_{sid}")
        stage = st.selectbox(f"Section {i + 1} stage", STAGES, index=3, key=f"stage_{sid}")
        sections.append({"id": sid, "unit": unit, "crop": crop, "stage": stage, "area_m2": 90})
    running = st.toggle("Play", value=False)
    seconds = st.slider("Seconds per 5-minute step", 1, 10, 3)
    explain = st.checkbox("Show reasons", value=True)
    if st.button("Restart", help="Back to the start, clears the charts"):
        state.step, state.history = first_step, []
    st.caption("Readings are simulated (synthetic_v2). Section 2's readings stay those of capsicum "
               "when you change its crop; only the targets change.")


@st.fragment(run_every=seconds if running else None)
def live():
    request = service.PredictRequest(**payload(units, state.step, sections, "hydroponic", "synthetic_v2"))
    out = service.predict(request, explain=explain)
    climate = {r["variable"]: r for r in out["climate"]}
    now = pd.Timestamp(out["local_time"])
    state.history = [h for h in state.history if h["time"] != now]      # a rerun without a step repeats the time
    state.history.append({"time": now, **{f"{v}_actual": r["current"] for v, r in climate.items()},
                          **{f"{v}_forecast": r["forecast_60min"] for v, r in climate.items()},
                          **{f"{v}_setpoint": r["setpoint"] for v, r in climate.items()}})
    state.history = state.history[-288:]
    if running and state.step + 1 < len(units["cherry_tomato_1"]):
        state.step += 1

    st.subheader(f"{out['local_time']} (Thatta time)   ·   response {out['latency_ms']} ms")
    for w in out["warnings"]:
        st.warning(w["message"])

    history = pd.DataFrame(state.history).set_index("time")
    cols = st.columns(2)
    for col, v in zip(cols * 2, ["air_temperature_c", "relative_humidity_pct", "co2_ppm", "ppfd"]):
        name, unit, _ = WORDING[v]
        forecast = history[f"{v}_forecast"].copy()
        forecast.index = forecast.index + pd.Timedelta(minutes=60)          # drawn at the time it is for
        chart = pd.concat({"actual": history[f"{v}_actual"], "forecast (made 1 h earlier)": forecast,
                           "setpoint": history[f"{v}_setpoint"]}, axis=1)
        col.markdown(f"**{name.capitalize() if name[0].islower() and name[:2] != 'pH' else name} ({unit.strip()})**")
        col.line_chart(chart, height=180)

    st.markdown("#### Recommendations")
    blocks = [("Shared climate", out["climate"])] + [(f"{s['id']}: {s['crop']}, {s['stage']}", s["setpoints"])
                                                      for s in out["sections"]]
    for col, (title, rows) in zip(st.columns(len(blocks)), blocks):
        col.markdown(f"**{title}**")
        for r in rows:
            box = col.container(border=True)
            box.markdown(r["advice"])
            if r.get("forecast_model"):
                box.caption(f"forecast by {r['forecast_model']}")
            for reason in r.get("reasons", []):
                box.caption("• " + reason)


live()
