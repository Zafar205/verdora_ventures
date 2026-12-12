# Datasets

Rebuild everything with `.venv/bin/python src/build_dataset.py` from `hydro_ml/`.
All sources share one schema (`src/common.py`). Every row keeps its `source`. Timestamps are UTC.

| source | crop | system | variables | interval | rows | date range (UTC) | licence | known issues |
|---|---|---|---|---|---|---|---|---|
| `agc4` | dwarf tomato | Greenhouse, pots on substrate, 6 compartments (real) | air temp, RH, CO2, PPFD, irrigation interval, lamps, CO2 dosing, windows, screens, heating pipe, outside weather; drain EC/pH in 2 compartments | 5 min | 129,884 | 2024-09-02 to 2024-11-21 | CC BY 4.0 per 4TU (as given to us; the ReadMe and channel_info.json in the zip state no licence, so confirm on the 4TU page) | Notes 1-6 |
| `synthetic_v2` | cherry tomato, capsicum, iceberg lettuce | Two simulated sheds in Thatta (`shed` column): hydroponic (tomato + capsicum, shared climate) and aeroponic (lettuce). One nutrient reservoir and 1 cycle per crop | air temp, RH, CO2, PPFD, pH, EC, water temp, irrigation events per day, outside weather, fan, cooling pad, grow light, CO2 dosing, circulation/acid/base/nutrient pumps, water valve, stage, growth day | 5 min | 79,708 | 2025-01-14 to 2025-05-03 | Ours | Notes 11-14 |
| `synthetic_v1` | tomato, capsicum | Hydroponic (simulated), 2 cycles per crop | air temp, RH, CO2, PPFD, pH, EC, water temp, irrigation events per day, stage, growth day | 1 h | 10,450 | 2026-01-01 to 2026-08-17 | Ours | Notes 7-8 |
| `verdora_lettuce` | iceberg lettuce | Not stated in the PDF (the crop spreadsheet lists iceberg under aeroponic tower) | air temp, RH, CO2, PPFD, pH, EC, water temp, stage, growth day | 1 day (daily averages) | 60 | 2024-01-15 to 2024-03-14 | **Confidential partner data, do not publish** | Notes 9-10 |
| `Pompeo_2022_US` | lettuce | Hydroponic reservoir, research greenhouse in the US, 4 trials (TT1-TT4) x 4 replicates (R1-R4) | air temp, RH, CO2, **reservoir** pH, EC, water temp | 15 min (never upsampled) | 41,154 | 2022-03-03 to 2022-09-27 | to confirm (partner file `combined_crops_partial_telemetry.csv`) | Notes 15-17 |
| `GreenhouseData_2020_Mexico` | capsicum | Greenhouse, climate sensors only | air temp, RH | 5 min | 69,179 | 2020-07-13 to 2021-06-24 | to confirm (partner file) | Note 18 |
| `AGC2_2019_Netherlands` | tomato | Greenhouse, substrate (2nd Autonomous Greenhouse Challenge) | air temp, RH, CO2, **drain** pH and EC | 5 min | 47,726 | 2019-12-15 to 2020-05-29 | to confirm (partner file) | Note 19 |
| `HydroGrowNet_2024_Egypt` | lettuce | Hydroponic, 36 series | air temp, RH, CO2, pH, EC, water temp | 1 day | 768 | 2024-03-10 to 2024-06-18 | to confirm (partner file) | Note 20, reference only |
| `cherrytomato_sensor_2024` | cherry tomato | One pot sensor (UTC+7) | temperature at the plant (light in lux and soil EC/moisture not mapped) | 5 min | 2,711 | 2024-04-29 to 2024-07-21 | to confirm (`cherrytomato.csv`) | Note 21 |
| `verdora_live` | as sent | Verdora sheds, real-time sensor exports dropped in `data/raw/live/` | common schema | 5 min | 0 so far | - | Verdora | Note 22 |

`crop_profiles.csv` holds target ranges from `Basic crops Requirements.xlsx`, not measurements.

## Known issues

1. **agc4 has no reservoir pH, EC or water temperature.** `drain_ec_ms_cm` and `drain_ph` are **substrate drain** values
   (water that has passed through the pots), not reservoir values, so do not mix them with `ec_ms_cm` and `ph`. They are
   filled for mugrow and agrifusion only. In the other four compartments the drain sensors read nonsense
   (EC below 0.12, pH 0.05 or above 14) and are left empty.
2. **Reference compartment, 3 to 9 September 2024 (local days): suspect temperature/RH sensor.** It reads -10 C once and up to
   38 C at night. Temperatures outside 5-35 C (6 readings) and one RH of 11.5% were removed. The other rows of that week are
   kept with `suspect_sensor = True`.
3. **One hour is missing in every compartment** on 2024-10-27, 01:00-01:55 UTC (clock change). A new segment starts after it.
4. `irrigation_interval_min` is the interval the climate computer used (`..._interval_vip`). The team's own setpoint is kept
   as `irrigation_interval_setpoint_min` but is about 90% or more empty for tomatonuts, ideas and trigger.
5. `heating_pipe_temp_c` reads 0 for long periods. That cannot be a real pipe temperature in a warm greenhouse,
   and probably means the heating is off.
6. mugrow PPFD never drops below 6, so its light sensor probably has a small offset.
7. **synthetic_v1 is not used for training** (`SOURCES` in `src/train_forecasters.py`); it stays in the parquet for reference.
   **Its capsicum flowering CO2 looks wrong.** It averages 318 ppm (tomato flowering: 767 ppm). It appears to have been
   generated from the spreadsheet typo "600 - 100ppm" instead of 600-1000. Values are kept as they are; do not train CO2 on them.
8. Synthetic raw file had 50 duplicate rows and mixed-case crop names (fixed), plus placeholder outliers such as
   150 C, pH 19.5 and CO2 -100 (set to NaN). The file has no time zone; taken as UTC.
9. The lettuce PDF skips 29 February 2024 although its day numbers run on. We follow the day number, so from day 46 our dates
   are one day earlier than printed.
10. Lettuce stage names are the partner's own (for example "head formation") and do not match the stages in `crop_profiles.csv`.
11. **synthetic_v2 is simulated, not measured.** The weather is a rough approximation of Thatta from January to May. Physics
    constants were tuned by hand so that 5-minute variability is near AGC4 and daily pH/EC/water temperature is near the
    lettuce record. Good scores on it do not show that a model works in the real shed.
12. Tomato and capsicum share one climate, so their climate rows are identical: count them once for shed-level models. The
    controller aims at the overlap of their limits. Lettuce has its own shed, for which we assumed a denser shade net and a weaker lamp.
    There is no heater or water chiller, and the fan with wet pad cannot hold the targets in the hot months.
13. Actuator columns are the rule-based "expert policy": on when a limit is crossed, off 20% of the range back inside. The
    state in a row is decided from that row's readings. The controller does not see the injected faults, so labels stay clean.
    The base pump is rarely on (17 rows for tomato, 74 capsicum, 49 lettuce), too few to train on.
14. Injected sensor faults: stuck sensors (1-12 h, `suspect_sensor = True`) and dropouts (5-60 min, missing values). Stage
    lengths are assumptions: 15/25/25/44 days for tomato and capsicum as in v1, and 60 days for lettuce as in the partner record.

15. **Partner file (`combined_crops_partial_telemetry.csv`) holds current-to-next pairs.** Each series is rebuilt from the
    current values plus every `next_*` value, so the last reading and readings after a gap are kept. Missing fields stay
    missing. Timestamps have no time zone: they are read as local clock time with a fixed offset (US -5, Mexico -6,
    Netherlands +1, Egypt +2), so hour-of-day features match the clock in the file. Pompeo's exact site is not stated.
16. Pompeo EC: 19 values below 0.2 mS/cm (mostly 0.00) removed as sensor errors. Pompeo has no stage in the file; all
    rows are labelled `vegetative` (lettuce is harvested before flowering) so the iceberg-lettuce limits can be used.
    Its crop is kept as `lettuce`; `features.PROFILE_NAME` maps it to the `iceberg_lettuce` ranges.
17. The four replicates of one Pompeo trial share the greenhouse air, so held-out tests leave a whole trial out.
18. **Mexico air temperature: 9,393 readings above 50 C (up to 67.7) and 26 below 0 removed; 1 RH below 5% removed.**
    The hot readings come at midday (11:00-17:00) on sunny months, so the sensor was probably in direct sun (unshielded).
    About 12% of rows, so the series breaks into 315 segments around noon. Treat its midday temperatures with caution.
19. AGC2 pH/EC are **substrate drain** values (like agc4) and are stored as `drain_ph` / `drain_ec_ms_cm`: 4,045 pH values
    outside 3.5-8.5 (including 0.0 and 13.3) and 130 EC values outside 0.3-10 removed. Its readings come every ~5 min with
    jitter (00:04, 00:15, 00:24 ...) and are averaged into 5-minute slots.
20. Egypt is one reading a day per series, too coarse for 60-minute forecasts: not trained on. 1 pH outside 4-8 and 1 EC
    above 6 (26.7) removed.
21. `cherrytomato.csv` is a soil/pot sensor (battery, lux, moisture, soil conductivity in uS/cm, temperature) in UTC+7:
    about 9 continuous days in May 2024 plus scattered later readings. Only temperature is used.
    `SustainAgro_ML/SustainAgro_CherryTomato_Synthetic.csv` has no timestamps (5,000 independent synthetic rows), so it
    cannot be used for forecasting and is not loaded. Every file looked at is listed in `outputs/data_coverage.json`.
22. Live Verdora data: put CSV or parquet files with the common-schema columns (at least `timestamp`, `unit_id`, `crop`,
    and the sensor columns) in `data/raw/live/`; `src/retrain.py` loads them as source `verdora_live`.

## Cleaning rules

- Implausible values become NaN (limits in `common.py`, with per-source overrides in the loaders).
- agc4 and synthetic_v2: gaps of up to 2 five-minute steps are filled (a straight line for sensors, last value for actuators).
  A longer gap in air temperature, RH, CO2 or PPFD starts a new `segment_id`, and the rows in the gap are dropped.
- The partner sources and the pot sensor: same rule as agc4 at their own interval (Pompeo: 2 steps of 15 minutes).
  A unit only needs the climate sensors it has (none of them has PPFD; Mexico and the pot sensor have no CO2).
- synthetic_v1 stays hourly and lettuce stays daily. Their missing readings are left as NaN.
- Never build a lag or forecast window across two `segment_id` values.
