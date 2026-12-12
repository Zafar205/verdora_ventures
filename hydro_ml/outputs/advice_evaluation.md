# Advice evaluation (synthetic_v2 test period)

| Target | Horizon | Model | MAE | Persistence MAE | Inside range now | Events | Caught | Recall | Precision | State F1 model | State F1 persistence |
|---|---|---|---|---|---|---|---|---|---|---|---|
| air_temperature_c | 60 | xgboost | 0.332 | 0.658 | 32.4% | 388 | 214 | 55.2% | 76.7% | 0.958 | 0.919 |
| relative_humidity_pct | 60 | xgboost | 1.58 | 2.2 | 32.2% | 449 | 177 | 39.4% | 67.3% | 0.925 | 0.907 |
| co2_ppm | 60 | xgboost | 14.7 | 20.2 | 31.3% | 181 | 31 | 17.1% | 68.9% | 0.965 | 0.941 |
| ppfd | 60 | xgboost | 20.8 | 53.8 | 50.6% | 567 | 244 | 43.0% | 82.7% | 0.863 | 0.732 |
| ph | 60 | xgboost | 0.0384 | 0.0505 | 99.3% | 80 | 0 | 0.0% | None% | 0.0 | 0.0 |
| ec_ms_cm | 60 | xgboost | 0.0277 | 0.0373 | 99.6% | 52 | 0 | 0.0% | None% | 0.0 | 0.0 |
| water_temperature_c | 60 | xgboost | 0.13 | 0.235 | 7.1% | 109 | 80 | 73.4% | 92.0% | 0.997 | 0.991 |
| air_temperature_c | 360 | xgboost | 0.764 | 2.92 | 32.9% | 1430 | 1370 | 95.8% | 89.0% | 0.913 | 0.69 |

| Scope | Variable | Steps | Raise | Lower | Keep | Score now | Score at setpoint | Setpoint in range |
|---|---|---|---|---|---|---|---|---|
| climate | air_temperature_c | 2431 | 1.3% | 91.2% | 7.5% | 0.39 | 1.0 | 100.0% |
| climate | relative_humidity_pct | 2431 | 10.1% | 69.4% | 20.6% | 0.39 | 1.0 | 100.0% |
| climate | co2_ppm | 1418 | 98.7% | 0% | 1.3% | 0.22 | 1.0 | 100.0% |
| climate | ppfd | 1418 | 60.0% | 14.5% | 25.5% | 0.49 | 1.0 | 100.0% |
| cherry_tomato | ph | 1567 | 0.1% | 65.9% | 33.6% | 0.86 | 1.0 | 100.0% |
| cherry_tomato | ec_ms_cm | 1567 | 35.3% | 0% | 64.7% | 0.94 | 1.0 | 100.0% |
| cherry_tomato | water_temperature_c | 1567 | 0% | 99.9% | 0% | 0.0 | 1.0 | 100.0% |
| cherry_tomato | irrigation_events_per_day | 1567 | 0% | 0% | 100.0% | 1.0 | 1.0 | 100.0% |
| capsicum | ph | 1567 | 0% | 69.4% | 30.6% | 0.85 | 1.0 | 100.0% |
| capsicum | ec_ms_cm | 1567 | 62.2% | 0% | 37.5% | 0.87 | 1.0 | 100.0% |
| capsicum | water_temperature_c | 1567 | 0% | 100.0% | 0% | 0.0 | 1.0 | 100.0% |
| capsicum | irrigation_events_per_day | 1567 | 0% | 0% | 100.0% | 1.0 | 1.0 | 100.0% |
| iceberg_lettuce | ph | 864 | 11.7% | 62.0% | 26.3% | 0.82 | 1.0 | 100.0% |
| iceberg_lettuce | ec_ms_cm | 864 | 59.3% | 0% | 40.7% | 0.9 | 1.0 | 100.0% |
| iceberg_lettuce | water_temperature_c | 864 | 17.9% | 57.2% | 24.9% | 0.35 | 1.0 | 100.0% |

| Variable | Side | Controller actuator | Steps out of range | Advice points back | Controller on |
|---|---|---|---|---|---|
| air_temperature_c | high | fan_on | 1648 | 100.0% | 100.0% |
| co2_ppm | low | co2_dosing_on | 962 | 100.0% | 1.5% |
| ec_ms_cm | low | nutrient_pump_on | 23 | 100.0% | 100.0% |
| ph | high | acid_pump_on | 32 | 100.0% | 100.0% |
| ppfd | low | lamps_pct | 648 | 100.0% | 100.0% |
| relative_humidity_pct | low | cooling_pad_on | 103 | 100.0% | 48.5% |
