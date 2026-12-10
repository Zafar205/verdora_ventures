// Top three reasons for a forecast: SHAP values turned into short sentences (SDS 5.6). Port of explain.py.
import { WORDING, g, pyFixed } from "./recommender";

const ACTUATOR_NAMES: Record<string, string> = {
  fan_on: "fan", cooling_pad_on: "cooling pad", lamps_pct: "grow light", co2_dosing_on: "CO2 dosing",
  circulation_pump_on: "circulation pump", acid_pump_on: "acid pump", base_pump_on: "base pump",
  nutrient_pump_on: "nutrient pump", water_valve_on: "water valve", window_lee_pct: "lee window",
  window_wind_pct: "wind-side window", screen_energy_pct: "energy screen", screen_blackout_pct: "blackout screen",
  heating_pipe_temp_c: "heating pipe",
};
const OUTSIDE: Record<string, [string, string]> = {
  outside_temp_c: ["outside temperature", " °C"], outside_rh: ["outside humidity", "%"],
  outside_radiation: ["sunlight outside", " W/m²"], outside_ppfd: ["outside light", " µmol/m²/s"],
  outside_wind_speed: ["wind", " m/s"], outside_rain: ["rain", ""],
};
const BY_LENGTH = Object.keys(WORDING).sort((a, b) => b.length - a.length);

const cap = (t: string) => (t.slice(0, 1) === t.slice(0, 1).toUpperCase() || t.startsWith("pH") ? t : t[0].toUpperCase() + t.slice(1));

function variableOf(feature: string): [string | null, string] {
  for (const v of BY_LENGTH) if (feature.startsWith(v)) return [v, feature.slice(v.length).replace(/^_+/, "")];
  return [null, feature];
}

function fact(feature: string, x: number, row: Record<string, number>): string {
  const [v, rest] = variableOf(feature);
  if (v) {
    const [name, unit, dec] = WORDING[v];
    const show = (val: number) => `${pyFixed(val, dec)}${unit}`;
    let m: RegExpMatchArray | null;
    if (rest === "") return `${cap(name)} is now ${show(x)}`;
    if ((m = rest.match(/^lag_(\d+)m$/))) return `${cap(name)} was ${show(x)} ${m[1]} minutes ago`;
    if ((m = rest.match(/^mean_(\d+)m$/))) return `${cap(name)} averaged ${show(x)} over the last ${m[1]} minutes`;
    if ((m = rest.match(/^slope_(\d+)m$/))) {
      const change = (x * Number(m[1])) / 60;
      const way = change > 0 ? "rising" : change < 0 ? "falling" : "steady";
      return `${cap(name)} has been ${way} over the last ${m[1]} minutes (${change >= 0 ? "+" : ""}${pyFixed(change, dec)}${unit})`;
    }
    if (rest === "pos_in_limits") {
      const low = row[`${v}_limit_min`], high = row[`${v}_limit_max`];
      const where = x > 1 ? "above its maximum limit" : x < 0 ? "below its minimum limit" : x > 0.75 ? "near its maximum limit" : x < 0.25 ? "near its minimum limit" : "within its limits";
      return `${cap(name)} is ${where} (${show(row[v])}, limits ${g(low)}-${g(high)})`;
    }
    if ((m = rest.match(/^limit_(min|max|mid)$/))) return `The stage ${m[1] === "mid" ? "target" : m[1] + "imum"} for ${name} is ${show(x)}`;
  }
  if (feature === "hour_sin" || feature === "hour_cos") return "Time of day";
  if (feature === "stage_number") return "Growth stage";
  if (feature === "days_in_stage") return `${pyFixed(x, 0)} days into the current stage`;
  if (feature.endsWith("_min_since_switch")) {
    const base = feature.slice(0, -"_min_since_switch".length);
    const state = row[base];
    return `The ${ACTUATOR_NAMES[base] ?? feature} has been ${state && state > 0.5 ? "on" : "off"} for ${pyFixed(x, 0)} minutes`;
  }
  if (feature in ACTUATOR_NAMES) {
    const unit = feature === "heating_pipe_temp_c" ? " °C" : feature.endsWith("_pct") ? "%" : "";
    return `The ${ACTUATOR_NAMES[feature]} is ${unit ? `at ${pyFixed(x, 0)}${unit}` : x > 0.5 ? "on" : "off"}`;
  }
  if (feature in OUTSIDE) {
    const [name, unit] = OUTSIDE[feature];
    return feature !== "outside_rain" ? `The ${name} is ${pyFixed(x, 0)}${unit}` : x > 0.5 ? "It is raining" : "It is dry";
  }
  return `${feature} is ${Number(x.toPrecision(3))}`;
}

export interface Reason { text: string; feature: string; effect: number }

export function topReasons(values: number[], features: string[], row: Record<string, number>, target: string, k = 3): Reason[] {
  const [, unit, dec] = WORDING[target];
  const order = values.map((_, j) => j).sort((a, b) => Math.abs(values[b]) - Math.abs(values[a]));
  const out: Reason[] = [];
  for (const j of order) {
    if (out.length === k) break;
    const feature = features[j], x = row[feature];
    if (Number.isNaN(x) || Math.abs(values[j]) < 1e-9 || (feature === "hour_cos" && out.some((r) => r.text.includes("Time of day")))) continue;
    const amount = Math.max(Math.abs(values[j]), 10 ** -dec);
    out.push({ text: `${fact(feature, x, row)}: ${values[j] > 0 ? "raises" : "lowers"} the forecast by ${pyFixed(amount, dec)}${unit}.`, feature, effect: values[j] });
  }
  return out;
}
