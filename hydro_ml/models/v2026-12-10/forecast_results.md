# Forecast results, version v2026-12-10

Improvement over persistence (no change), in % of MAE. Served models are refitted on all usable data
after these tests; the numbers below come from models that had not seen the test rows.

## Time split per source (test = last 15% of each unit)

| Target | Horizon | Source | interval | ridge | random_forest | hist_gb | xgboost | served | 15% goal |
|---|---|---|---|---|---|---|---|---|---|
| air_temperature_c | 60 min | AGC2_2019_Netherlands | 5 min | +17% | +40% | +43% | +40% | hist_gb | ok |
| air_temperature_c | 60 min | GreenhouseData_2020_Mexico | 5 min | +37% | +57% | +57% | +57% | hist_gb | ok |
| air_temperature_c | 60 min | Pompeo_2022_US | 15 min | -70% | +84% | +79% | +76% | hist_gb | ok |
| air_temperature_c | 60 min | agc4 | 5 min | -18% | +24% | +24% | +25% | xgboost | ok |
| air_temperature_c | 60 min | cherrytomato_sensor_2024 | 5 min | -64% | -13% | -3% | -17% | persistence | MISS |
| air_temperature_c | 60 min | synthetic_v2 | 5 min | +13% | +49% | +48% | +48% | xgboost | ok |
| relative_humidity_pct | 60 min | AGC2_2019_Netherlands | 5 min | +11% | +7% | +5% | -1% | xgboost | MISS |
| relative_humidity_pct | 60 min | GreenhouseData_2020_Mexico | 5 min | +28% | +54% | +54% | +54% | xgboost | ok |
| relative_humidity_pct | 60 min | Pompeo_2022_US | 15 min | -34% | +67% | +58% | +51% | hist_gb | ok |
| relative_humidity_pct | 60 min | agc4 | 5 min | -0% | +21% | +23% | +23% | xgboost | ok |
| relative_humidity_pct | 60 min | synthetic_v2 | 5 min | +7% | +25% | +27% | +27% | xgboost | ok |
| co2_ppm | 60 min | AGC2_2019_Netherlands | 5 min | -48% | -48% | -10% | -17% | hist_gb | MISS |
| co2_ppm | 60 min | Pompeo_2022_US | 15 min | -1% | +8% | +24% | +21% | hist_gb | ok |
| co2_ppm | 60 min | agc4 | 5 min | -5% | +26% | +27% | +26% | hist_gb | ok |
| co2_ppm | 60 min | synthetic_v2 | 5 min | +6% | +27% | +27% | +27% | hist_gb | ok |
| ppfd | 60 min | agc4 | 5 min | -30% | +12% | +16% | +21% | hist_gb | ok |
| ppfd | 60 min | synthetic_v2 | 5 min | +6% | +63% | +63% | +61% | hist_gb | ok |
| ph | 60 min | AGC2_2019_Netherlands | 5 min | -463% | -40% | -88% | -25% | persistence | MISS |
| ph | 60 min | Pompeo_2022_US | 15 min | -1% | +22% | +28% | +11% | hist_gb | ok |
| ph | 60 min | agc4 | 5 min | -6% | +11% | +7% | +16% | xgboost | ok |
| ph | 60 min | synthetic_v2 | 5 min | +9% | +21% | +23% | +21% | hist_gb | ok |
| ec_ms_cm | 60 min | AGC2_2019_Netherlands | 5 min | -12% | -64% | -1% | +7% | hist_gb | MISS |
| ec_ms_cm | 60 min | Pompeo_2022_US | 15 min | -99% | +60% | +66% | +54% | hist_gb | ok |
| ec_ms_cm | 60 min | agc4 | 5 min | -1% | +15% | +16% | +17% | hist_gb | ok |
| ec_ms_cm | 60 min | synthetic_v2 | 5 min | +9% | +18% | +25% | +24% | hist_gb | ok |
| water_temperature_c | 60 min | Pompeo_2022_US | 15 min | +52% | +88% | +87% | +86% | hist_gb | ok |
| water_temperature_c | 60 min | synthetic_v2 | 5 min | +39% | +43% | +43% | +44% | hist_gb | ok |
| air_temperature_c | 360 min | AGC2_2019_Netherlands | 5 min | +48% | +67% | +69% | +66% | hist_gb | ok |
| air_temperature_c | 360 min | GreenhouseData_2020_Mexico | 5 min | +35% | +61% | +59% | +62% | hist_gb | ok |
| air_temperature_c | 360 min | Pompeo_2022_US | 15 min | +47% | +92% | +91% | +89% | hist_gb | ok |
| air_temperature_c | 360 min | agc4 | 5 min | -11% | +39% | +44% | +42% | hist_gb | ok |
| air_temperature_c | 360 min | synthetic_v2 | 5 min | +64% | +77% | +75% | +74% | hist_gb | ok |

## Held-out units (never tuned on)

AGC4: one compartment left out at a time. Pompeo: one lettuce trial (4 replicates) left out at a time.
Mean improvement over persistence across the units, then the range.

| Target | Horizon | Test | ridge | hist_gb | xgboost | served version before (same test) |
|---|---|---|---|---|---|---|
| air_temperature_c | 60 min | agc4_leave_one_compartment_out | -20% (-30 to -9) | +15% (+2 to +32) | +14% (+0 to +32) | agc4: +48%; synthetic_v2: +48% |
| air_temperature_c | 60 min | pompeo_leave_one_trial_out | -92% (-145 to -51) | +59% (+45 to +73) | +59% (+47 to +70) | agc4: -57%; synthetic_v2: -64% |
| relative_humidity_pct | 60 min | agc4_leave_one_compartment_out | +0% (-12 to +8) | +11% (+2 to +19) | +12% (+2 to +21) | agc4: +40%; synthetic_v2: +39% |
| relative_humidity_pct | 60 min | pompeo_leave_one_trial_out | -34% (-66 to -13) | +38% (+26 to +49) | +35% (+24 to +40) | agc4: -179%; synthetic_v2: -98% |
| co2_ppm | 60 min | agc4_leave_one_compartment_out | -21% (-95 to -1) | -10% (-42 to +14) | -10% (-55 to +12) | agc4: +37%; synthetic_v2: +37% |
| co2_ppm | 60 min | pompeo_leave_one_trial_out | -7% (-39 to +14) | +21% (+13 to +27) | +20% (+16 to +24) | agc4: -215%; synthetic_v2: -215% |
| ppfd | 60 min | agc4_leave_one_compartment_out | -21% (-60 to +1) | +2% (-35 to +14) | -1% (-27 to +14) | agc4: +37%; synthetic_v2: +37% |
| ph | 60 min | agc4_leave_one_compartment_out | -322% (-630 to -14) | -39% (-72 to -6) | -39% (-75 to -2) | agc4: +21%; synthetic_v2: +21% |
| ph | 60 min | pompeo_leave_one_trial_out | -26% (-59 to +1) | -9% (-71 to +17) | -18% (-81 to +8) | agc4: -397%; synthetic_v2: -397% |
| ec_ms_cm | 60 min | agc4_leave_one_compartment_out | -54% (-92 to -15) | -5% (-9 to -2) | -9% (-11 to -7) | agc4: +33%; synthetic_v2: +33% |
| ec_ms_cm | 60 min | pompeo_leave_one_trial_out | -115% (-170 to -93) | +56% (+30 to +73) | +50% (+28 to +62) | agc4: -385%; synthetic_v2: -385% |
| water_temperature_c | 60 min | pompeo_leave_one_trial_out | +46% (+30 to +53) | +74% (+62 to +80) | +72% (+58 to +80) | synthetic_v2: -53% |
| air_temperature_c | 360 min | agc4_leave_one_compartment_out | +5% (-49 to +29) | +40% (+29 to +54) | +39% (+24 to +56) | agc4: +62%; synthetic_v2: +62% |
| air_temperature_c | 360 min | pompeo_leave_one_trial_out | +34% (+1 to +55) | +69% (+51 to +85) | +65% (+47 to +80) | agc4: +18%; synthetic_v2: +18% |

## Source checks

Change in held-out gain (points) if the source is removed from training. Positive = the source hurts.

- air_temperature_c 60 min, Pompeo_2022_US (hist_gb): {'agc4_leave_one_compartment_out': -0.9}
- air_temperature_c 60 min, GreenhouseData_2020_Mexico (hist_gb): {'agc4_leave_one_compartment_out': -1.6, 'pompeo_leave_one_trial_out': 0.0}
- air_temperature_c 60 min, AGC2_2019_Netherlands (hist_gb): {'agc4_leave_one_compartment_out': -1.2, 'pompeo_leave_one_trial_out': 1.7}
- relative_humidity_pct 60 min, Pompeo_2022_US (hist_gb): {'agc4_leave_one_compartment_out': -0.4}
- relative_humidity_pct 60 min, GreenhouseData_2020_Mexico (hist_gb): {'agc4_leave_one_compartment_out': 0.5, 'pompeo_leave_one_trial_out': -0.9}
- relative_humidity_pct 60 min, AGC2_2019_Netherlands (hist_gb): {'agc4_leave_one_compartment_out': -0.3, 'pompeo_leave_one_trial_out': -0.7}
- co2_ppm 60 min, Pompeo_2022_US (hist_gb): {'agc4_leave_one_compartment_out': -0.3}
- co2_ppm 60 min, AGC2_2019_Netherlands (hist_gb): {'agc4_leave_one_compartment_out': -0.2, 'pompeo_leave_one_trial_out': 0.1}
- ph 60 min, Pompeo_2022_US (hist_gb): {'agc4_leave_one_compartment_out': -5.8}
- ph 60 min, AGC2_2019_Netherlands (hist_gb): {'agc4_leave_one_compartment_out': -16.8, 'pompeo_leave_one_trial_out': -5.2}
- ph 60 min, drain pH/EC (agc4 + AGC2) (hist_gb): {'pompeo_leave_one_trial_out': -0.3}
- ec_ms_cm 60 min, Pompeo_2022_US (hist_gb): {'agc4_leave_one_compartment_out': 0.7}
- ec_ms_cm 60 min, AGC2_2019_Netherlands (hist_gb): {'agc4_leave_one_compartment_out': 0.1, 'pompeo_leave_one_trial_out': 1.2}
- ec_ms_cm 60 min, drain pH/EC (agc4 + AGC2) (hist_gb): {'pompeo_leave_one_trial_out': 0.5}
- water_temperature_c 60 min, Pompeo_2022_US (hist_gb): {}
- air_temperature_c 360 min, Pompeo_2022_US (hist_gb): {'agc4_leave_one_compartment_out': -0.2}
- air_temperature_c 360 min, GreenhouseData_2020_Mexico (hist_gb): {'agc4_leave_one_compartment_out': 0.3, 'pompeo_leave_one_trial_out': 0.0}
- air_temperature_c 360 min, AGC2_2019_Netherlands (hist_gb): {'agc4_leave_one_compartment_out': -0.9, 'pompeo_leave_one_trial_out': -0.5}
