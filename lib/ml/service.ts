// The ML advisory layer, running inside Next.js (server only): replay feed -> features -> forecasts
// -> setpoints -> SHAP reasons. Port of hydro_ml/src/service.py + live_data.py; models are exported
// from the trained hydro_ml models by tools/export_models.py and checked against Python (see README).
import fs from "node:fs";
import path from "node:path";
import { ACTUATOR_COLS, CLIMATE, HISTORY_STEPS, LOCAL_OFFSET_MIN, ROOT, WEATHER_COLS, lastRowFeatures, type Frame, type Profiles } from "./features";
import { LIGHT_HOURS, recommend, type Curves, type SetpointRow, type Warning } from "./recommender";
import { topReasons, type Reason } from "./explain";
import { planIrrigation, type IrrigationPlan } from "./irrigation";
import { predict, shap, type ModelFn } from "./trees";

export const STEP_MS = 5 * 60000;
/** Rows sent to the models: one day, so "minutes since switch" sees what it saw in training (capped at 1440). */
export const HISTORY_ROWS = 289;

const DIR = path.join(process.cwd(), "ml-data");
const readJson = <T,>(f: string): T => JSON.parse(fs.readFileSync(path.join(DIR, f), "utf8")) as T;

interface ServedModel {
  target: string; horizon_min: number; features: string[]; model: string; test_mae: number; gain_vs_persistence_pct: number; fn?: ModelFn;
}
interface ReplayUnit { unit: string; crop: string; start: string; step_min: number; rows: number; cols: Record<string, (number | null)[]>; stage_runs: [number, string, number][] }

let cache: { models: ServedModel[]; replay: Record<string, ReplayUnit>; profiles: Profiles; curves: Curves } | null = null;
function data() {
  if (!cache) {
    const names = readJson<string[]>("index.json");
    cache = {
      models: names.map((n) => readJson<ServedModel>(`${n}.json`)),
      replay: readJson("replay.json"), profiles: readJson("profiles.json"), curves: readJson("curves.json"),
    };
  }
  return cache;
}

// ---- Sheds, sections and crops ---------------------------------------------

export type ShedId = "hydroponic" | "aeroponic";
export interface SectionCfg { id: string; label: string; unit: string; crop: string; stage: string; area_m2: number }
export const CROPS: Record<string, { label: string; stages: string[] }> = {
  cherry_tomato: { label: "Cherry tomato", stages: ["seedling", "vegetative", "flowering", "fruiting"] },
  capsicum: { label: "Capsicum", stages: ["seedling", "vegetative", "flowering", "fruiting"] },
  iceberg_lettuce: { label: "Iceberg lettuce", stages: ["seedling", "vegetative", "flowering"] },
};
export const STAGE_LABEL: Record<string, string> = { seedling: "Seedling", vegetative: "Vegetative", flowering: "Flowering (head formation for lettuce)", fruiting: "Fruiting" };

/** Which recorded unit feeds each section. Areas: Verdora's rows, assumed equal until measured. */
export const DEFAULT_SECTIONS: Record<ShedId, SectionCfg[]> = {
  hydroponic: [
    { id: "row1", label: "Row 1", unit: "cherry_tomato_1", crop: "cherry_tomato", stage: "fruiting", area_m2: 90 },
    { id: "row2", label: "Row 2", unit: "capsicum_1", crop: "capsicum", stage: "fruiting", area_m2: 90 },
  ],
  aeroponic: [
    { id: "towers", label: "Towers", unit: "iceberg_lettuce_1", crop: "iceberg_lettuce", stage: "vegetative", area_m2: 60 },
  ],
};

// ---- Replay feed: recorded synthetic_v2 data, looped and aligned to Pakistan time of day -----------

const SECTION_COLS = ["ph", "ec_ms_cm", "water_temperature_c", "irrigation_events_per_day", "circulation_pump_on", "acid_pump_on", "base_pump_on", "nutrient_pump_on", "water_valve_on"];
const CLIMATE_COLS = [...CLIMATE, "lamps_pct", "co2_dosing_on", "fan_on", "cooling_pad_on", ...WEATHER_COLS];

export const stepOf = (t: number) => Math.floor(t / STEP_MS);
/** Replay row for a real 5-minute step: same Karachi time of day, looping over the recorded fortnight. */
export function replayIndex(unit: string, step: number) {
  const n = data().replay[unit].rows;
  const slot = step + LOCAL_OFFSET_MIN / 5;
  return ((slot % n) + n) % n;
}
function stageAt(u: ReplayUnit, i: number): [string, number] {
  let s: [string, number] = [u.stage_runs[0][1], u.stage_runs[0][2]];
  for (const [at, st, d] of u.stage_runs) { if (at > i) break; s = [st, d]; }
  return s;
}
export function replayValue(unit: string, col: string, step: number): number {
  const u = data().replay[unit];
  return u.cols[col]?.[replayIndex(unit, step)] ?? NaN;
}
export function replayDate(unit: string, step: number) {
  const u = data().replay[unit];
  return new Date(Date.parse(u.start) + replayIndex(unit, step) * STEP_MS);
}

/** Offsets the dashboard's actuators add on top of the recording (fan, chiller, light). */
export type OffsetFn = (shed: ShedId, step: number) => Partial<Record<string, number>>;

/** Recorded unit per crop: a section replays its own crop's recording. */
const CROP_UNIT: Record<string, string> = { cherry_tomato: "cherry_tomato_1", capsicum: "capsicum_1", iceberg_lettuce: "iceberg_lettuce_1" };
export const unitForCrop = (crop: string, fallback: string) => (CROP_UNIT[crop] && data().replay[CROP_UNIT[crop]] ? CROP_UNIT[crop] : fallback);
/** The shed's climate always comes from its own default recording, whatever crops its rows are set to. */
export const climateUnit = (shed: ShedId) => DEFAULT_SECTIONS[shed][0].unit;

function frameFor(shed: ShedId, sections: SectionCfg[], sec: SectionCfg, end: number, rows: number, offsets?: OffsetFn): Frame {
  const cUnit = climateUnit(shed);
  const ts: number[] = [], cols: Record<string, number[]> = {};
  for (const c of [...CLIMATE_COLS, ...SECTION_COLS]) cols[c] = [];
  for (let s = end - rows + 1; s <= end; s++) {
    ts.push(s * STEP_MS);
    const off = offsets?.(shed, s) ?? {};
    for (const c of CLIMATE_COLS) cols[c].push(replayValue(cUnit, c, s) + (off[c] ?? 0));
    for (const c of SECTION_COLS) cols[c].push(replayValue(sec.unit, c, s) + (off[c] ?? 0));
  }
  for (const a of ACTUATOR_COLS) if (!cols[a]) cols[a] = new Array(rows).fill(NaN);
  return { ts, cols };
}

function daysInStage(sec: SectionCfg, step: number): number | null {
  const u = data().replay[sec.unit];
  const [stage, d] = stageAt(u, replayIndex(sec.unit, step));
  return u.crop === sec.crop && stage === sec.stage ? d : null;
}

// ---- Forecasts ----------------------------------------------------------------

export interface Forecast { value: number | null; model: string; note?: string; reasons?: Reason[]; gain?: number; mae?: number }

function forecastAt(fr: Frame, sec: SectionCfg, step: number, targets: readonly string[], explain: boolean, horizon = 60): Record<string, Forecast> {
  const { models, profiles } = data();
  const out: Record<string, Forecast> = {};
  const n = fr.ts.length;
  const feats = n > HISTORY_STEPS ? lastRowFeatures(fr, sec.crop, sec.stage, daysInStage(sec, step), profiles) : null;
  for (const target of targets) {
    const now = fr.cols[target][n - 1];
    const m = models.find((x) => x.target === target && x.horizon_min === horizon);
    if (!m || Number.isNaN(now)) { out[target] = { value: Number.isNaN(now) ? null : now, model: "persistence", note: Number.isNaN(now) ? "no reading" : "no served model" }; continue; }
    if (!feats) { out[target] = { value: now, model: "persistence", note: `needs ${HISTORY_STEPS + 1} rows` }; continue; }
    if (!m.fn) { out[target] = { value: now, model: "persistence", note: "no model beat persistence on validation" }; continue; }
    const x = m.features.map((f) => feats[f]);
    const value = now + predict(m.fn, x);
    const f: Forecast = { value: Number(value.toFixed(3)), model: m.model, gain: m.gain_vs_persistence_pct, mae: m.test_mae };
    if (explain && m.fn.kind === "trees") f.reasons = topReasons(shap(m.fn, x), m.features, feats, target);
    out[target] = f;
  }
  return out;
}

// ---- Public: one shed's advice, plus the series for the charts ---------------------------------

export interface SeriesSet { actual: [number, number][]; forecast: [number, number][]; setpoint: [number, number][]; limits: [number, number] | null }
export type AdviceRow = SetpointRow & { model?: string; note?: string; reasons?: Reason[]; gain?: number; mae?: number };

export interface MlAdvice {
  shed: ShedId; now: number; step: number; isDay: boolean; localTime: string; replayDate: string;
  sections: { id: string; label: string; crop: string; stage: string; area_m2: number; dataCrop: string; daysInStage: number | null; setpoints: AdviceRow[]; irrigation: IrrigationPlan | null }[];
  climate: AdviceRow[]; warnings: Warning[]; forecast6h: Forecast | null;
  series: Record<string, SeriesSet>;
  models: { target: string; horizon_min: number; model: string; gain: number; mae: number }[];
  latencyMs: number;
}

const memo = new Map<string, { forecasts: Record<string, Forecast>; setpoints: Record<string, number> }>();

function stepAdvice(shed: ShedId, sections: SectionCfg[], step: number, explain: boolean, offsets?: OffsetFn) {
  const frames = sections.map((s) => frameFor(shed, sections, s, step, HISTORY_ROWS, offsets));
  const climateF = forecastAt(frames[0], sections[0], step, CLIMATE, explain);
  const sectionF = sections.map((s, i) => forecastAt(frames[i], s, step, ROOT, explain));
  const local = new Date(step * STEP_MS + LOCAL_OFFSET_MIN * 60000);
  const isDay = local.getUTCHours() >= LIGHT_HOURS[0] && local.getUTCHours() < LIGHT_HOURS[1];
  const last = (fr: Frame, c: string) => { const v = fr.cols[c]?.[fr.ts.length - 1]; return v == null || Number.isNaN(v) ? null : v; };
  const advice = recommend(
    sections.map((s, i) => ({
      crop: s.crop, stage: s.stage, area_m2: s.area_m2,
      readings: Object.fromEntries([...ROOT, "irrigation_events_per_day"].map((c) => [c, last(frames[i], c)])),
      forecasts: Object.fromEntries(ROOT.map((v) => [v, sectionF[i][v].value])),
    })),
    Object.fromEntries(CLIMATE.map((c) => [c, last(frames[0], c)])),
    Object.fromEntries(CLIMATE.map((v) => [v, climateF[v].value])), isDay, data().curves);
  return { frames, climateF, sectionF, advice, isDay, local };
}

function key(shed: ShedId, sections: SectionCfg[], step: number, offsets?: OffsetFn) {
  const off = offsets ? JSON.stringify(offsets(shed, step)) : "";
  return `${shed}|${sections.map((s) => `${s.id}:${s.crop}:${s.stage}`).join(",")}|${step}|${off}`;
}

/** Forecast values and setpoints for one step (cached), for the history charts. */
function compact(shed: ShedId, sections: SectionCfg[], step: number, offsets?: OffsetFn) {
  const k = key(shed, sections, step, offsets);
  let hit = memo.get(k);
  if (!hit) {
    const { climateF, sectionF, advice } = stepAdvice(shed, sections, step, false, offsets);
    const forecasts: Record<string, Forecast> = { ...climateF };
    const setpoints: Record<string, number> = {};
    for (const r of advice.climate) setpoints[r.variable] = r.setpoint;
    sections.forEach((s, i) => {
      for (const v of ROOT) forecasts[`${s.id}.${v}`] = sectionF[i][v];
      for (const r of advice.sections[i].setpoints) setpoints[`${s.id}.${r.variable}`] = r.setpoint;
    });
    hit = { forecasts, setpoints };
    memo.set(k, hit);
    if (memo.size > 5000) memo.delete(memo.keys().next().value!);
  }
  return hit;
}

export function advise(shed: ShedId, sections: SectionCfg[], now: number, opts: { hours?: number; offsets?: OffsetFn } = {}): MlAdvice {
  const started = Date.now();
  const step = stepOf(now);
  const { frames, climateF, sectionF, advice, isDay, local } = stepAdvice(shed, sections, step, true, opts.offsets);
  const sixH = forecastAt(frames[0], sections[0], step, ["air_temperature_c"], false, 360).air_temperature_c ?? null;
  const merge = (rows: SetpointRow[], f: Record<string, Forecast>): AdviceRow[] =>
    rows.map((r) => { const x = f[r.variable]; return x ? { ...r, forecast_60min: x.value, model: x.model, note: x.note, reasons: x.reasons, gain: x.gain, mae: x.mae } : r; });

  // Charts: actual vs the forecast made an hour earlier vs the setpoint, plus the next hour ahead.
  const hours = opts.hours ?? 6;
  const back = Math.round((hours * 60) / 5);
  const series: Record<string, SeriesSet> = {};
  const keys = [...CLIMATE.map((v) => [v, v, 0] as const), ...sections.flatMap((s, i) => ROOT.map((v) => [`${s.id}.${v}`, v, i] as const))];
  for (const [k] of keys) series[k] = { actual: [], forecast: [], setpoint: [], limits: null };
  for (let s = step - back - 12; s <= step; s++) {
    const c = compact(shed, sections, s, opts.offsets);
    for (const [k] of keys) {
      const f = c.forecasts[k]?.value;
      if (f != null) series[k].forecast.push([(s + 12) * STEP_MS, f]);
      if (s >= step - back && c.setpoints[k] != null) series[k].setpoint.push([s * STEP_MS, c.setpoints[k]]);
    }
  }
  for (const [k, v, i] of keys) {
    const fr = frames[i];
    for (let j = Math.max(0, fr.ts.length - 1 - back); j < fr.ts.length; j++) series[k].actual.push([fr.ts[j], fr.cols[v][j]]);
  }
  for (const r of advice.climate) if (series[r.variable]) series[r.variable].limits = r.allowed_range;
  sections.forEach((s, i) => { for (const r of advice.sections[i].setpoints) if (series[`${s.id}.${r.variable}`]) series[`${s.id}.${r.variable}`].limits = r.allowed_range; });

  const pad = (n: number) => String(n).padStart(2, "0");
  return {
    shed, now, step, isDay,
    localTime: `${pad(local.getUTCHours())}:${pad(local.getUTCMinutes())}`,
    replayDate: replayDate(sections[0].unit, step).toISOString(),
    climate: merge(advice.climate, climateF),
    sections: sections.map((s, i) => ({
      id: s.id, label: s.label, crop: s.crop, stage: s.stage, area_m2: s.area_m2,
      dataCrop: data().replay[s.unit].crop, daysInStage: daysInStage(s, step),
      setpoints: merge(advice.sections[i].setpoints, sectionF[i]),
      irrigation: planIrrigation(frames[i], s.crop, s.stage, data().profiles,
        advice.sections[i].setpoints.find((r) => r.variable === "irrigation_events_per_day")?.setpoint ?? null,
        { t1: climateF.air_temperature_c?.value, rh1: climateF.relative_humidity_pct?.value, t6: sixH?.value }),
    })),
    warnings: [...advice.warnings, ...(isDay ? [] : [{ type: "night", message: "Night: no setpoints for light and CO2." }])],
    forecast6h: sixH,
    series,
    models: data().models.map((m) => ({ target: m.target, horizon_min: m.horizon_min, model: m.model, gain: m.gain_vs_persistence_pct, mae: m.test_mae })),
    latencyMs: Date.now() - started,
  };
}

/** For the Python comparison test: raw pieces for one step. */
export const _internal = { data, frameFor, forecastAt, stepAdvice, lastRowFeatures };
