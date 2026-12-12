# Feature changelog

## v2026-12-10 (partner data, 15-minute support)

**No feature was added, renamed or removed.** The same 125 names keep the same meaning. What changed is how lags and
windows are computed: in minutes instead of rows, so 15-minute data (Pompeo) can be used.

| Feature | Definition | 5-minute feed (unchanged) | 15-minute feed (Pompeo) |
|---|---|---|---|
| `<var>_lag_5m` | value 5 minutes earlier | 1 row back | **empty (NaN)**: no reading 5 minutes back |
| `<var>_lag_15m` | value 15 minutes earlier | 3 rows back | 1 row back |
| `<var>_lag_30m` | value 30 minutes earlier | 6 rows back | 2 rows back |
| `<var>_mean_15m` | mean of the readings in the last 15 minutes, both ends included | 4 readings | 2 readings |
| `<var>_mean_60m` | same over 60 minutes | 13 readings | 5 readings |
| `<var>_slope_15m`, `_slope_60m` | least-squares slope over those readings, per hour | as before | same definition |
| `*_min_since_switch` | minutes since an actuator changed | rows x 5 | rows x 15 (no partner source has actuators) |
| `hour_sin`, `hour_cos` | local clock hour | Karachi for synthetic_v2 and verdora_live | the clock time in the file |

Checked: features for synthetic_v2 and agc4 computed with the new code are identical to the old ones (the v2 models
predict the same values). A row needs 60 minutes of history in its segment (12 rows at 5 minutes, 4 at 15).

`root_zone_is_drain` keeps its meaning: 1 where pH/EC come from a substrate drain (agc4, AGC2), 0 for reservoir data
(synthetic_v2, Pompeo, a Verdora reservoir feed).

`crop_profiles.csv` and `yield_curves.json` are unchanged. The only new mapping is crop `lettuce` -> `iceberg_lettuce`
ranges for the `*_limit_*` and `*_pos_in_limits` features.
