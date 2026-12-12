# Forecast results

MAE, with the improvement over persistence (no change) in brackets. **Bold** is the served model: XGBoost for
every target and source (run with --serve xgboost), whatever scored best. MISS = served model less than
15% better than persistence. `hist_gb` is scikit-learn gradient boosting trained on absolute error.

## View 1: time split (test = last 15% of each unit)

Settings and served model chosen on validation, then refitted on train + validation. **The test period was already
looked at for version v1, and v1's results led to the changes in v2, so this view is no longer fully independent.**

| Target | Horizon | Source | persistence | ridge | random_forest | hist_gb | xgboost | 15% goal |
|---|---|---|---|---|---|---|---|---|
| air_temperature_c | 60 min | agc4 | 0.794 | 0.764 (+4%) | 0.6 (+24%) | 0.597 (+25%) | **0.577 (+27%)** | ok |
| air_temperature_c | 60 min | synthetic_v2 | 0.658 | 0.42 (+36%) | 0.335 (+49%) | 0.329 (+50%) | **0.332 (+50%)** | ok |
| relative_humidity_pct | 60 min | agc4 | 2.47 | 2.31 (+7%) | 1.95 (+21%) | 1.92 (+22%) | **1.9 (+23%)** | ok |
| relative_humidity_pct | 60 min | synthetic_v2 | 2.2 | 1.95 (+11%) | 1.65 (+25%) | 1.57 (+29%) | **1.58 (+28%)** | ok |
| co2_ppm | 60 min | agc4 | 43.7 | 46.5 (-6%) | 33.1 (+24%) | 33 (+24%) | **33 (+24%)** | ok |
| co2_ppm | 60 min | synthetic_v2 | 20.2 | 18.3 (+9%) | 14.8 (+27%) | 14.5 (+28%) | **14.7 (+27%)** | ok |
| ppfd | 60 min | agc4 | 32.5 | 42.4 (-30%) | 28.7 (+12%) | 27.4 (+16%) | **25.8 (+21%)** | ok |
| ppfd | 60 min | synthetic_v2 | 53.8 | 50.6 (+6%) | 20.1 (+63%) | 19.9 (+63%) | **20.8 (+61%)** | ok |
| ph | 60 min | agc4 | 0.0233 | 0.026 (-11%) | 0.0325 (-39%) | 0.0268 (-15%) | **0.0199 (+15%)** | MISS |
| ph | 60 min | synthetic_v2 | 0.0505 | 0.0438 (+13%) | 0.04 (+21%) | 0.0383 (+24%) | **0.0384 (+24%)** | ok |
| ec_ms_cm | 60 min | agc4 | 0.0245 | 0.0232 (+5%) | 0.0299 (-22%) | 0.0201 (+18%) | **0.0199 (+19%)** | ok |
| ec_ms_cm | 60 min | synthetic_v2 | 0.0373 | 0.033 (+12%) | 0.0304 (+19%) | 0.0273 (+27%) | **0.0277 (+26%)** | ok |
| water_temperature_c | 60 min | synthetic_v2 | 0.235 | 0.129 (+45%) | 0.136 (+42%) | 0.13 (+45%) | **0.13 (+45%)** | ok |
| air_temperature_c | 360 min | agc4 | 2.16 | 1.68 (+22%) | 1.29 (+40%) | 1.28 (+41%) | **1.28 (+41%)** | ok |
| air_temperature_c | 360 min | synthetic_v2 | 2.92 | 0.994 (+66%) | 0.673 (+77%) | 0.739 (+75%) | **0.764 (+74%)** | ok |

## View 2: leave one AGC4 compartment out

Trained on the other compartments plus synthetic_v2 and tested on the full series of the one left out. Each cell is the
mean over compartments of MAE and of the improvement, then the standard deviation and range of the improvement.
Nothing was tuned on this view. All compartments ran in the same weeks under the same weather, so it tests a new
compartment, not a new season. Settings come from view 1, whose validation data includes every compartment.

| Target | Horizon | Compartments | persistence | ridge | random_forest | hist_gb | xgboost | 15% goal (mean) |
|---|---|---|---|---|---|---|---|---|
| air_temperature_c | 60 min | 6 | 0.854 | 0.917 (-12% ± 28, -57 to +17) | 0.764 (+11% ± 7, +1 to +23) | 0.744 (+14% ± 10, +1 to +32) | **0.743 (+14% ± 10, +2 to +33)** | MISS |
| relative_humidity_pct | 60 min | 6 | 2.88 | 3.22 (-15% ± 33, -78 to +10) | 2.64 (+8% ± 8, -5 to +19) | 2.58 (+10% ± 8, -4 to +18) | **2.58 (+10% ± 9, -3 to +20)** | MISS |
| co2_ppm | 60 min | 6 | 53.5 | 62.2 (-23% ± 39, -103 to -0) | 62.2 (-24% ± 41, -101 to +4) | 57.5 (-11% ± 18, -44 to +5) | **58.6 (-13% ± 19, -51 to +2)** | MISS |
| ppfd | 60 min | 6 | 51.6 | 61 (-21% ± 25, -60 to +1) | 56.1 (-11% ± 15, -33 to +6) | 49.9 (+2% ± 19, -35 to +13) | **50.7 (-1% ± 20, -27 to +14)** | MISS |
| ph | 60 min | 2 | 0.021 | 0.0396 (-243% ± 326, -473 to -13) | 0.0299 (-119% ± 163, -234 to -4) | 0.0258 (-61% ± 80, -118 to -4) | **0.0245 (-45% ± 59, -86 to -3)** | MISS |
| ec_ms_cm | 60 min | 2 | 0.0231 | 0.04 (-73% ± 0, -73 to -73) | 0.028 (-20% ± 15, -31 to -9) | 0.025 (-8% ± 1, -9 to -7) | **0.0251 (-8% ± 3, -10 to -6)** | MISS |
| air_temperature_c | 360 min | 6 | 2.55 | 1.77 (+29% ± 14, +10 to +45) | 1.51 (+41% ± 11, +28 to +57) | 1.54 (+40% ± 11, +30 to +57) | **1.53 (+40% ± 11, +29 to +57)** | ok |
