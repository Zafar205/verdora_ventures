# hydro_ml

> **RESTORE the demo models (10 Dec 2026):** `cp -R models_backup_demo_2026-12-10/registry.json models_backup_demo_2026-12-10/yield_curves.json models_backup_demo_2026-12-10/*.joblib models/`, plus `cp models_backup_demo_2026-12-10/data_processed/* data/processed/` for the data, then restart the service.


Forecasts and setpoint recommendations for the Sustain Agro greenhouse.

## Setup (macOS)

XGBoost needs the OpenMP library, which pip does not install:

```bash
brew install libomp
```

Then, from this folder, with Python 3.12:

```bash
python3.12 -m venv .venv
.venv/bin/pip install -r requirements.txt
```

Without `libomp` everything still runs, but training skips XGBoost and says so.

## Run (from this folder, in this order)

| Step | Command | Result |
|---|---|---|
| 1. Build the dataset | `.venv/bin/python src/build_dataset.py` | `data/processed/*.parquet`, `crop_profiles.csv` |
| 2. Train and test the forecasters (takes a while) | `.venv/bin/python src/train_forecasters.py` | `models/registry.json`, the served models, `outputs/forecast_results.md` |
| 3. Create the yield curves (overwrites manual edits) | `.venv/bin/python src/yield_curves.py` | `models/yield_curves.json` |
| 4. Recommender demo | `.venv/bin/python src/demo_recommender.py` | printed setpoints and warnings |

Step 1 reads the original input files from `data/source/` (the AGC4 zip, the crop sheet, the lettuce PDF, `SustainAgro_ML 2/` and the partner and cherry-tomato CSVs), or from one folder up if `data/source/` is missing.

## Live demo

Open three terminals in this folder.

| What | Command | Then |
|---|---|---|
| API service | `.venv/bin/uvicorn --app-dir src service:app --port 8000` | http://localhost:8000/docs |
| Replay into the API | `.venv/bin/python src/replay.py` | prints one line per 5-minute step |
| Fallback page (no API needed) | `.venv/bin/streamlit run src/dashboard_app.py` | http://localhost:8501 |

Replay options: `--interval 3` seconds per step, `--start "2025-04-22 07:00"`, `--steps 60`,
`--switch-at 20 --section 2 --crop iceberg_lettuce --stage vegetative`, and `--source agc4 --unit mugrow` for a real
AGC4 compartment (one section; its pH and EC are drain values).

### Demo script (about 5 minutes)

1. **Start the API and show it is up.** Run the service, open http://localhost:8000/docs, call `GET /health`
   (13 models loaded) and `GET /profiles` (crops, stages and ranges from Verdora's sheet).
2. **Live shed.** Run `.venv/bin/python src/replay.py --switch-at 20`. Each line is one 5-minute step: temperature
   now, the 60-minute forecast, the setpoint, then humidity, CO2, light and each section's pH and EC. Every 12 steps it
   prints the advice in plain words and how far off the forecasts made an hour earlier were, compared with "no change".
3. **Crop switch.** At step 20 section 2 becomes iceberg lettuce. The line shows
   `INCOMPATIBLE: air temperature; INCOMPATIBLE: light`, and the temperature setpoint drops to the compromise.
4. **Why.** In the Streamlit page (or `/docs`, `POST /predict`), show the three reasons under a forecast, for example
   "Light is near its minimum limit (401 µmol/m²/s, limits 400-650): raises the forecast by 45 µmol/m²/s."
5. **Honest results.** Open `outputs/forecast_results.md`: the models beat "no change" by 15-41% on later weeks of the
   same compartments, but on a compartment they have never seen only the 6-hour temperature forecast is good. Real
   Verdora data is needed before the 60-minute forecasts are trusted.

If the API will not start during the presentation, use the Streamlit page: it runs the same code without the API.

## Retraining with new data (real-time sensors)

One command rebuilds the data, tests the models honestly, and refits them on everything:

```
.venv/bin/python src/retrain.py                       # -> models/v<today>/ ; the served models are not touched
.venv/bin/python src/retrain.py --promote models/v<today>   # merge into models/registry.json where not worse
```

- **New sensor data:** export the Verdora sensors to CSV or parquet in the common schema (`timestamp` in UTC or with an
  offset, `unit_id`, `crop`, `stage`, and the sensor columns named as in `src/common.py`) and drop the files in
  `data/raw/live/`. They are loaded as source `verdora_live` and used for training and testing like any other source.
- **What it does per target:** chooses settings on a time split, scores every model on units it has never seen (one AGC4
  compartment or one Pompeo lettuce trial left out at a time), checks whether any source makes those scores worse (such a
  source is left out of that target and logged in the registry with the numbers), then refits the served models on all
  usable rows. Results: `models/v<date>/forecast_results.md`.
- **Promotion:** `--promote` keeps the current model for a target and source unless the new one is at least as good on
  every held-out test both were scored on. The decision and both scores are written to `promotion_log` in the registry
  and to `models/v<date>/promotion.csv`. The registry before promotion is saved as `models/v<date>/registry_before_promote.json`.
- **Plan (SDS):** retrain monthly. Run a new version in shadow mode first (forecasts logged next to the served ones,
  not shown to growers) for a few weeks before promoting it.
- Coverage of every source and file: `outputs/data_coverage.json` / `.csv` (`.venv/bin/python src/data_coverage.py`).

## Files

- `data/DATASETS.md`: every data source, its licence and its known problems. The Verdora lettuce data is confidential.
- `src/features.py`: the feature vector of SDS Table 14.
- `src/forecast.py`: 60-minute forecasts from the served models.
- `src/recommender.py`: setpoints per shed and section, with plain-language advice.
- `src/service.py`, `src/explain.py`: the API and its top-three reasons (SHAP).
- `src/replay.py`, `src/live_data.py`, `src/dashboard_app.py`: the live demo.
- `outputs/sample_response.json`: one full `/predict` answer.
- `src/retrain.py`: retrain, test and promote; `src/load_partner_csv.py`, `src/load_cherrytomato_sensor.py`: new sources;
  `src/data_coverage.py`: per-source coverage for the dashboard; `models/FEATURES_CHANGELOG.md`.
- `models/v1/`, `outputs/forecast_v1/`: the first model version, kept for comparison.

The yield curves score how suitable a value is (0 to 1). They do not predict yield in kilograms. The ranges come from the
company sheet, but the optimal band (middle 50%) and the margin (25% of the range) are our assumptions.
