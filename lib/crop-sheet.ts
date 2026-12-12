// The layout of Verdora's "Basic crops requirements" sheet. Safe to import from the browser.
export interface Param { id: string; label: string; unit: string; lo: number; hi: number; step: number }

/** The four parameters on the sheet. `id` is the column name used by the crop profile data (ml-data/profiles.json). */
export const PARAMS: Param[] = [
  { id: "air_temperature_c", label: "Temperature", unit: "°C", lo: -10, hi: 60, step: 0.5 },
  { id: "relative_humidity_pct", label: "Relative humidity", unit: "%", lo: 0, hi: 100, step: 1 },
  { id: "ph", label: "pH", unit: "", lo: 0, hi: 14, step: 0.1 },
  { id: "water_temperature_c", label: "Water temperature", unit: "°C", lo: 0, hi: 45, step: 0.5 },
];

export interface CropSheet { crop: string; title: string; system: string; stages: { id: string; label: string }[] }

const S = (fruit: string) => [
  { id: "seedling", label: "Seedling stage" },
  { id: "vegetative", label: "Vegetative stage" },
  { id: "flowering", label: "Flowering stage" },
  { id: "fruiting", label: fruit },
];

export const SHEET: CropSheet[] = [
  { crop: "tomato", title: "Tomato crop", system: "Hydroponics", stages: S("Fruiting mature stage") },
  { crop: "capsicum", title: "Capsicum", system: "Hydroponics", stages: S("Fruiting stage") },
  { crop: "iceberg_lettuce", title: "Ice berg lettuce", system: "Aeroponics tower", stages: S("Fruiting stage") },
];

export interface Range { min: number; max: number }
export interface CellValue extends Range { by?: string; at?: number }
/** key = `${crop}|${stage}|${param}` */
export const cellKey = (crop: string, stage: string, param: string) => `${crop}|${stage}|${param}`;

const num = (n: number, p: Param) => (p.id === "ph" ? n.toFixed(1) : String(n));
export const fmtRange = (r: Range, p: Param) => `${num(r.min, p)} – ${num(r.max, p)}${p.unit ? ` ${p.unit}` : ""}`;
