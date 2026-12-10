// Feature vector of SDS Table 14, a line-by-line port of hydro_ml/src/features.py for the newest row.

export const STEP_MIN = 5;
export const CLIMATE = ["air_temperature_c", "relative_humidity_pct", "co2_ppm", "ppfd"] as const;
export const ROOT = ["ph", "ec_ms_cm", "water_temperature_c"] as const;
export const VARIABLES = [...CLIMATE, ...ROOT];
export type Variable = (typeof VARIABLES)[number];
export const ACTUATOR_COLS = ["lamps_pct", "co2_dosing_on", "window_lee_pct", "window_wind_pct", "screen_energy_pct",
  "screen_blackout_pct", "heating_pipe_temp_c", "fan_on", "cooling_pad_on", "circulation_pump_on", "acid_pump_on",
  "base_pump_on", "nutrient_pump_on", "water_valve_on"];
export const WEATHER_COLS = ["outside_temp_c", "outside_rh", "outside_radiation", "outside_ppfd", "outside_wind_speed", "outside_rain"];
const LAGS: [number, number][] = [[5, 1], [15, 3], [30, 6]];
const WINDOWS: [number, number][] = [[15, 4], [60, 13]];
const STAGE_NUMBER: Record<string, number> = { seedling: 1, vegetative: 2, flowering: 3, fruiting: 4 };
export const PROFILE_NAME: Record<string, string> = { cherry_tomato: "tomato" };
const MAX_SWITCH_MIN = 1440;
export const LOCAL_OFFSET_MIN = 300; // Asia/Karachi, UTC+5, no daylight saving
export const HISTORY_STEPS = 12;     // needs 13 complete rows (65 minutes)

/** A unit's recent 5-minute rows: columns of equal length, oldest first. Missing column = all NaN. */
export interface Frame { ts: number[]; cols: Record<string, number[]> }

export type Profiles = Record<string, Record<string, Record<string, { min: number; max: number; mid: number; unit: string }>>>;

const f32 = Math.fround;

export function lastRowFeatures(fr: Frame, crop: string, stage: string, daysInStage: number | null, profiles: Profiles): Record<string, number> {
  const n = fr.ts.length;
  const col = (c: string) => fr.cols[c];
  const at = (c: string, i: number) => { const a = col(c); return a && i >= 0 && i < n ? a[i] ?? NaN : NaN; };
  const f: Record<string, number> = {};
  for (const v of VARIABLES) {
    f[v] = at(v, n - 1);
    for (const [min, k] of LAGS) f[`${v}_lag_${min}m`] = at(v, n - 1 - k);
    for (const [min, w] of WINDOWS) {
      if (n < w) { f[`${v}_mean_${min}m`] = NaN; f[`${v}_slope_${min}m`] = NaN; continue; }
      let s = 0;
      for (let i = n - w; i < n; i++) s += at(v, i);
      f[`${v}_mean_${min}m`] = s / w;
      // Least-squares slope per hour over the window.
      const c = (w - 1) / 2;
      let den = 0;
      for (let i = 0; i < w; i++) den += (i - c) ** 2;
      let sl = 0;
      for (let i = 0; i < w; i++) sl += ((i - c) / den) * at(v, n - w + i);
      f[`${v}_slope_${min}m`] = (sl * 60) / STEP_MIN;
    }
  }
  const lim = profiles[PROFILE_NAME[crop] ?? crop]?.[stage] ?? {};
  for (const v of VARIABLES) {
    const l = lim[v];
    const low = l?.min ?? NaN, high = l?.max ?? NaN, mid = l?.mid ?? NaN;
    f[`${v}_limit_min`] = low; f[`${v}_limit_max`] = high; f[`${v}_limit_mid`] = mid;
    f[`${v}_pos_in_limits`] = (f[v] - low) / (high - low);
  }
  f.stage_number = STAGE_NUMBER[stage] ?? NaN;
  f.days_in_stage = daysInStage ?? NaN;

  const local = new Date(fr.ts[n - 1] + LOCAL_OFFSET_MIN * 60000);
  const angle = (2 * Math.PI * (local.getUTCHours() + local.getUTCMinutes() / 60)) / 24;
  f.hour_sin = Math.sin(angle); f.hour_cos = Math.cos(angle);

  for (const a of ACTUATOR_COLS) {
    const arr = col(a);
    f[a] = at(a, n - 1);
    if (!arr || !arr.some((x) => x != null && !Number.isNaN(x))) { f[`${a}_min_since_switch`] = NaN; continue; }
    const on = (i: number) => (arr[i] ?? NaN) > 0.5;
    let k = 0;
    while (n - 2 - k >= 0 && on(n - 2 - k) === on(n - 1)) k++;
    f[`${a}_min_since_switch`] = Math.min(k * STEP_MIN, MAX_SWITCH_MIN);
  }
  for (const c of [...WEATHER_COLS, "irrigation_events_per_day", "irrigation_interval_min"]) f[c] = at(c, n - 1);
  f.root_zone_is_drain = 0; // Verdora's reservoirs are measured directly, not in the drain
  for (const k of Object.keys(f)) f[k] = f32(f[k]);
  return f;
}
