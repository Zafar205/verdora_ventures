// Setpoint recommender (layer B), a port of hydro_ml/src/recommender.py.
// Sections of a shed share one climate, so climate setpoints are an area-weighted compromise.
import { CLIMATE, PROFILE_NAME, ROOT } from "./features";

export interface Curve { zero_low: number; min: number; opt_low: number; opt_high: number; max: number; zero_high: number; unit: string }
export type Curves = Record<string, Record<string, Record<string, Curve>>>;

export const SECTION_VARIABLES = [...ROOT, "irrigation_events_per_day"];
export const DAY_ONLY = ["co2_ppm", "ppfd"];
export const LIGHT_HOURS: [number, number] = [6, 20];
export const WORDING: Record<string, [string, string, number]> = {
  air_temperature_c: ["air temperature", " °C", 1], relative_humidity_pct: ["humidity", "%", 0],
  co2_ppm: ["CO2", " ppm", 0], ppfd: ["light", " µmol/m²/s", 0], ph: ["pH", "", 2],
  ec_ms_cm: ["EC", " mS/cm", 2], water_temperature_c: ["water temperature", " °C", 1],
  irrigation_events_per_day: ["irrigation", " times a day", 0],
};

/** Python's {x:.Nf}: like toFixed, but exact .5 ties round to even. */
export function pyFixed(x: number, d: number): string {
  const k = 10 ** d, scaled = x * k;
  if (!Number.isInteger(scaled) && Number.isInteger(scaled * 2)) {
    const lo = Math.floor(scaled), even = lo % 2 === 0 ? lo : lo + 1;
    return (even / k).toFixed(d);
  }
  return x.toFixed(d);
}
/** Python's {x:g}. */
export const g = (x: number) => String(Number(x.toPrecision(6)));
const roundTo = (x: number, d: number) => Number(x.toFixed(d));

export function score(x: number, c: Curve): number {
  const xs = [c.zero_low, c.opt_low, c.opt_high, c.zero_high], ys = [0, 1, 1, 0];
  if (x <= xs[0]) return ys[0];
  if (x >= xs[3]) return ys[3];
  for (let i = 0; i < 3; i++) if (x <= xs[i + 1]) return xs[i + 1] === xs[i] ? ys[i + 1] : ys[i] + ((x - xs[i]) * (ys[i + 1] - ys[i])) / (xs[i + 1] - xs[i]);
  return 0;
}

function nearestBest(cands: number[], obj: number[], current: number | null): number {
  const mx = Math.max(...obj);
  const best = cands.filter((_, i) => obj[i] >= mx - 1e-9);
  const anchor = current ?? (Math.min(...best) + Math.max(...best)) / 2;
  let bi = 0;
  for (let i = 1; i < best.length; i++) if (Math.abs(best[i] - anchor) < Math.abs(best[bi] - anchor)) bi = i;
  return best[bi];
}

function candidates(low: number, high: number, curves: Curve[], current: number | null): number[] {
  const out: number[] = [];
  for (let i = 0; i <= 200; i++) out.push(low + ((high - low) * i) / 200);
  for (const c of curves) for (const v of [c.min, c.opt_low, c.opt_high, c.max]) if (v >= low && v <= high) out.push(v);
  if (current != null && current >= low && current <= high) out.push(current);
  return [...new Set(out)].sort((a, b) => a - b);
}

export interface Warning { type: string; variable?: string; crops?: string[]; message: string }
interface SectionIn { crop: string; stage: string; area_m2: number; readings: Record<string, number | null>; forecasts: Record<string, number | null> }

function chooseShared(variable: string, sections: SectionIn[], curves: Curve[], current: number | null): [number, [number, number] | null, Warning | null] {
  const areas = sections.map((s) => s.area_m2);
  const low = Math.max(...curves.map((c) => c.min)), high = Math.min(...curves.map((c) => c.max));
  const total = (x: number) => curves.reduce((s, c, i) => s + areas[i] * score(x, c), 0);
  if (low < high) {
    const x = candidates(low, high, curves, current);
    return [nearestBest(x, x.map(total), current), [low, high], null];
  }
  const x = candidates(Math.min(...curves.map((c) => c.min)), Math.max(...curves.map((c) => c.max)), curves, current);
  const outside = x.map((v) => curves.reduce((s, c, i) => s + areas[i] * Math.max(0, c.min - v, v - c.max), 0));
  const mo = Math.min(...outside);
  const keep = x.map((_, i) => outside[i] <= mo + 1e-9);
  const xs = x.filter((_, i) => keep[i]);
  const [name, unit] = WORDING[variable];
  const ranges = [...new Set(sections.map((s, i) => `${s.crop} (${s.stage}) needs ${g(curves[i].min)}-${g(curves[i].max)}${unit}`))].join("; ");
  return [nearestBest(xs, xs.map(total), current), null, {
    type: "crops incompatible in one shed", variable, crops: [...new Set(sections.map((s) => s.crop))],
    message: `Crops incompatible in one shed: no common range for ${name}. ${ranges}.`,
  }];
}

function describe(variable: string, setpoint: number, current: number | null, forecast: number | null, limits: [number, number] | null) {
  const [name, unit, dec] = WORDING[variable];
  const show = (v: number) => pyFixed(v, dec);
  if (current == null) return `Set ${name} to ${show(setpoint)}${unit} (no current reading).`;
  let line = show(current) === show(setpoint)
    ? `Keep ${name} at ${show(setpoint)}${unit}.`
    : `${setpoint > current ? "Raise" : "Lower"} ${name} from ${show(current)} to ${show(setpoint)}${unit}.`;
  if (forecast != null && limits) {
    if (forecast > limits[1]) line += ` Forecast for the next hour: ${show(forecast)}, above the limit of ${g(limits[1])}.`;
    else if (forecast < limits[0]) line += ` Forecast for the next hour: ${show(forecast)}, below the limit of ${g(limits[0])}.`;
  }
  return line;
}

export interface SetpointRow {
  variable: string; setpoint: number; current: number | null; forecast_60min: number | null; gap: number | null;
  allowed_range: [number, number] | null; score_now: number | null; score_at_setpoint: number; advice: string;
}

function result(variable: string, sp: number, current: number | null, forecast: number | null, limits: [number, number] | null, sNow: number | null, sThen: number): SetpointRow {
  const setpoint = roundTo(sp, Math.max(WORDING[variable][2], 2));
  return { variable, setpoint, current, forecast_60min: forecast, gap: current == null ? null : roundTo(setpoint - current, 2),
    allowed_range: limits, score_now: sNow, score_at_setpoint: sThen, advice: describe(variable, setpoint, current, forecast, limits) };
}

const clean = (o: Record<string, number | null> | undefined, v: string) => { const x = o?.[v]; return x == null || Number.isNaN(x) ? null : x; };

export function recommend(sections: SectionIn[], readings: Record<string, number | null>, forecasts: Record<string, number | null>, isDay: boolean, curves: Curves) {
  if (!sections.length) throw new Error("a shed needs at least one section");
  const bySection = sections.map((s) => {
    const c = curves[PROFILE_NAME[s.crop] ?? s.crop]?.[s.stage];
    if (!c) throw new Error(`no yield curves for ${s.crop} in stage ${s.stage}`);
    return c;
  });
  const tot = sections.reduce((a, s) => a + s.area_m2, 0);
  const share = sections.map((s) => s.area_m2 / tot);
  const climate: SetpointRow[] = [], warnings: Warning[] = [];
  for (const v of CLIMATE) {
    if (DAY_ONLY.includes(v) && !isDay) continue;
    const current = clean(readings, v), forecast = clean(forecasts, v);
    const vc = bySection.map((c) => c[v]);
    const [sp, limits, warning] = chooseShared(v, sections, vc, current);
    if (warning) warnings.push(warning);
    const total = (x: number) => roundTo(vc.reduce((s, c, i) => s + share[i] * score(x, c), 0), 2);
    climate.push(result(v, sp, current, forecast, limits, current == null ? null : total(current), total(sp)));
  }
  const sectionResults = sections.map((s, k) => {
    const rows: SetpointRow[] = [];
    for (const v of SECTION_VARIABLES) {
      const c = bySection[k][v];
      if (!c) continue; // the sheet gives no irrigation count for lettuce
      const current = clean(s.readings, v), forecast = clean(s.forecasts, v);
      let x = candidates(c.min, c.max, [c], current);
      if (v === "irrigation_events_per_day") { x = []; for (let i = Math.ceil(c.min); i <= Math.floor(c.max); i++) x.push(i); }
      const sp = nearestBest(x, x.map((y) => score(y, c)), current);
      rows.push(result(v, sp, current, forecast, [c.min, c.max], current == null ? null : roundTo(score(current, c), 2), roundTo(score(sp, c), 2)));
    }
    return { crop: s.crop, stage: s.stage, area_m2: s.area_m2, setpoints: rows };
  });
  return { climate, sections: sectionResults, warnings };
}
