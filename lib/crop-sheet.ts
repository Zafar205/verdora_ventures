// The layout of Verdora's "Basic crops requirements" sheet. Safe to import from the browser.
export interface Param { id: string; label: string; unit: string; lo: number; hi: number; step: number }

/** The four parameters on the sheet. `id` is the column name used by the crop profile data (ml-data/profiles.json). */
export const PARAMS: Param[] = [
  { id: "air_temperature_c", label: "Temperature", unit: "°C", lo: -10, hi: 60, step: 0.5 },
  { id: "relative_humidity_pct", label: "Relative humidity", unit: "%", lo: 0, hi: 100, step: 1 },
  { id: "ph", label: "pH", unit: "", lo: 0, hi: 14, step: 0.1 },
  { id: "water_temperature_c", label: "Water temperature", unit: "°C", lo: 0, hi: 45, step: 0.5 },
];

export const STAGES = ["seedling", "vegetative", "flowering", "fruiting"] as const;
const STAGE_NAME: Record<string, string> = { seedling: "Seedling stage", vegetative: "Vegetative stage", flowering: "Flowering stage", fruiting: "Fruiting stage" };

export interface Crop { id: string; title: string; system: string; builtin: boolean; fruitingLabel: string }
export const stagesOf = (c: Crop) => STAGES.map((id) => ({ id, label: id === "fruiting" ? c.fruitingLabel : STAGE_NAME[id] }));

/** Crops that exist from the start. Their ids match the profile data used for shed alert limits. */
export const BUILTIN_CROPS: Crop[] = [
  { id: "tomato", title: "Tomato crop", system: "Hydroponics", builtin: true, fruitingLabel: "Fruiting mature stage" },
  { id: "capsicum", title: "Capsicum", system: "Hydroponics", builtin: true, fruitingLabel: "Fruiting stage" },
  { id: "iceberg_lettuce", title: "Ice berg lettuce", system: "Aeroponics tower", builtin: true, fruitingLabel: "Fruiting stage" },
];

/** Starting values for a crop someone adds; they are shown straight away in edit mode. */
export const NEW_CROP_DEFAULTS: Record<string, [number, number]> = {
  air_temperature_c: [20, 26], relative_humidity_pct: [60, 75], ph: [5.5, 6.5], water_temperature_c: [18, 22],
};

export const SYSTEM_SUGGESTIONS = ["Hydroponics", "Aeroponics", "Aeroponics tower"];
export const TITLE_MAX = 60;
export const SYSTEM_MAX = 40;

export interface Range { min: number; max: number }
export interface CellValue extends Range { by?: string; at?: number }
/** key = `${crop}|${stage}|${param}` */
export const cellKey = (crop: string, stage: string, param: string) => `${crop}|${stage}|${param}`;

const num = (n: number, p: Param) => (p.id === "ph" ? n.toFixed(1) : String(n));
export const fmtRange = (r: Range, p: Param) => `${num(r.min, p)} – ${num(r.max, p)}${p.unit ? ` ${p.unit}` : ""}`;
