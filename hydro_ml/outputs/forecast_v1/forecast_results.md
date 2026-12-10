# Forecast results on the test period

MAE on the last 15% of each unit. In brackets: improvement over persistence (no change).
Bold marks the model chosen on validation data. MISS = the chosen model is less than 15% better than persistence.

XGBoost was skipped because it could not be loaded: XGBoost Library (libxgboost.dylib) could not be loaded.

| Target | Horizon | Source | persistence | ridge | random_forest | 15% goal |
|---|---|---|---|---|---|---|
| air_temperature_c | 60 min | agc4 | 0.794 | 0.795 (-0%) | **0.723 (+9%)** | MISS |
| air_temperature_c | 60 min | synthetic_v2 | 0.658 | 0.422 (+36%) | **0.389 (+41%)** | ok |
| relative_humidity_pct | 60 min | agc4 | 2.47 | 2.39 (+3%) | **2.25 (+9%)** | MISS |
| relative_humidity_pct | 60 min | synthetic_v2 | 2.2 | 2.03 (+8%) | **2.04 (+7%)** | MISS |
| co2_ppm | 60 min | agc4 | 43.7 | 48.3 (-11%) | **42.5 (+3%)** | MISS |
| co2_ppm | 60 min | synthetic_v2 | 20.2 | 20.6 (-2%) | **16 (+21%)** | ok |
| ppfd | 60 min | agc4 | 32.5 | 45.1 (-39%) | **40 (-23%)** | MISS |
| ppfd | 60 min | synthetic_v2 | 53.8 | 51.4 (+4%) | **21.9 (+59%)** | ok |
| ph | 60 min | agc4 | 0.0233 | 0.028 (-20%) | **0.0461 (-98%)** | MISS |
| ph | 60 min | synthetic_v2 | 0.0505 | 0.0442 (+12%) | **0.0403 (+20%)** | ok |
| ec_ms_cm | 60 min | agc4 | 0.0245 | 0.0241 (+1%) | **0.0315 (-29%)** | MISS |
| ec_ms_cm | 60 min | synthetic_v2 | 0.0373 | 0.0335 (+10%) | **0.0315 (+15%)** | ok |
| water_temperature_c | 60 min | synthetic_v2 | 0.235 | **0.134 (+43%)** | 0.143 (+39%) | ok |
| air_temperature_c | 360 min | agc4 | 2.16 | 1.8 (+17%) | **1.48 (+31%)** | ok |
| air_temperature_c | 360 min | synthetic_v2 | 2.92 | 1.05 (+64%) | **0.901 (+69%)** | ok |
