// Editable crop requirements (Verdora's "Basic crops requirements" sheet).
// Tables: crops (name + growing system) and crop_profiles (one min/max per crop, stage and parameter).
// Built-in crops start from ml-data/profiles.json; a row in crop_profiles overrides one cell.
import fs from "node:fs";
import path from "node:path";
import { databaseUrl, pool, ready, withState } from "./db";
import { BUILTIN_CROPS, NEW_CROP_DEFAULTS, PARAMS, STAGES, cellKey, type CellValue, type Crop, type Range } from "./crop-sheet";

const MAX_CROPS = 30;

type Defaults = Record<string, Record<string, Record<string, Range>>>;
let defaults: Defaults | null = null;
const baseline = () => (defaults ??= JSON.parse(fs.readFileSync(path.join(process.cwd(), "ml-data", "profiles.json"), "utf8")) as Defaults);

function builtinCells(): Record<string, CellValue> {
  const out: Record<string, CellValue> = {};
  for (const c of BUILTIN_CROPS) for (const s of STAGES) for (const p of PARAMS) {
    const r = baseline()[c.id]?.[s]?.[p.id];
    if (r) out[cellKey(c.id, s, p.id)] = { min: r.min, max: r.max };
  }
  return out;
}
const newCropCells = (id: string): [string, Range][] =>
  STAGES.flatMap((s) => PARAMS.map((p) => [cellKey(id, s, p.id), { min: NEW_CROP_DEFAULTS[p.id][0], max: NEW_CROP_DEFAULTS[p.id][1] }] as [string, Range]));

// ---- development fallback (no DATABASE_URL): everything in process memory ---------------------------

interface Mem { crops: Crop[]; cells: Record<string, CellValue> }
const memFresh = (): Mem => ({ crops: BUILTIN_CROPS.map((c) => ({ ...c })), cells: {} });
const mem = <R>(fn: (m: Mem) => { next: Mem | null; result: R }) => withState<Mem, R>("crops", (s) => fn(s ?? memFresh()));

// ---- Postgres -------------------------------------------------------------------------------------

let seeded = false;
async function pgSeed() {
  await ready();
  if (seeded) return;
  for (const [k, v] of Object.entries(builtinCells())) {
    const [crop, stage, param] = k.split("|");
    await pool().query("INSERT INTO crop_profiles (crop,stage,param,min_value,max_value,updated_by) VALUES ($1,$2,$3,$4,$5,'seed') ON CONFLICT DO NOTHING", [crop, stage, param, v.min, v.max]);
  }
  seeded = true;
}
const toCrop = (r: { id: string; title: string; system: string; builtin: boolean; fruiting_label: string }): Crop =>
  ({ id: r.id, title: r.title, system: r.system, builtin: r.builtin, fruitingLabel: r.fruiting_label });

// ---- reads ----------------------------------------------------------------------------------------

export async function listCrops(): Promise<Crop[]> {
  if (!databaseUrl()) return mem((m) => ({ next: null, result: m.crops }));
  await pgSeed();
  return (await pool().query("SELECT id,title,system,builtin,fruiting_label FROM crops ORDER BY builtin DESC, created_at, id")).rows.map(toCrop);
}

/** Every cell of every crop. */
export async function sheetValues(): Promise<Record<string, CellValue>> {
  if (!databaseUrl()) return mem((m) => ({ next: null, result: { ...builtinCells(), ...m.cells } }));
  await pgSeed();
  const out: Record<string, CellValue> = {};
  for (const r of (await pool().query("SELECT crop,stage,param,min_value,max_value,updated_by,updated_at FROM crop_profiles")).rows)
    out[cellKey(r.crop, r.stage, r.param)] = { min: r.min_value, max: r.max_value, by: r.updated_by ?? undefined, at: new Date(r.updated_at).getTime() };
  return out;
}

/** Just the ranges, for the gateway's alert limits. */
export async function rangeOverrides(): Promise<Record<string, Range>> {
  return Object.fromEntries(Object.entries(await sheetValues()).map(([k, c]) => [k, { min: c.min, max: c.max }]));
}

// ---- validation -----------------------------------------------------------------------------------

export interface Change { stage: string; param: string; min: number; max: number }

export function cleanText(v: unknown, max: number, what: string): string | { error: string } {
  if (typeof v !== "string") return { error: `${what} is required` };
  const t = v.replace(/\s+/g, " ").trim();
  if (!t) return { error: `${what} is required` };
  if (t.length > max) return { error: `${what} must be at most ${max} characters` };
  if (/[<>\u0000-\u001f]/.test(t)) return { error: `${what} contains characters that aren't allowed` };
  return t;
}

export function validateChanges(crops: Crop[], crop: unknown, changes: unknown): { crop: string; changes: Change[] } | string {
  if (!crops.some((c) => c.id === crop)) return "Unknown crop";
  if (!Array.isArray(changes) || changes.length > 64) return "Nothing to save";
  const out: Change[] = [];
  for (const c of changes) {
    const p = PARAMS.find((x) => x.id === c?.param);
    if (!p || !(STAGES as readonly string[]).includes(c?.stage)) return "Unknown stage or parameter";
    const min = Number(c.min), max = Number(c.max);
    if (c.min === "" || c.max === "" || !Number.isFinite(min) || !Number.isFinite(max)) return `${p.label}: enter numbers`;
    if (min >= max) return `${p.label} (${c.stage}): the minimum must be below the maximum`;
    if (min < p.lo || max > p.hi) return `${p.label}: values must be between ${p.lo} and ${p.hi}`;
    out.push({ stage: c.stage, param: p.id, min, max });
  }
  return { crop: crops.find((c) => c.id === crop)!.id, changes: out };
}

// ---- writes ---------------------------------------------------------------------------------------

export async function saveChanges(crop: string, changes: Change[], by: string): Promise<void> {
  if (!changes.length) return;
  if (!databaseUrl()) {
    await mem((m) => { for (const c of changes) m.cells[cellKey(crop, c.stage, c.param)] = { min: c.min, max: c.max, by, at: Date.now() }; return { next: m, result: undefined }; });
    return;
  }
  await pgSeed();
  const client = await pool().connect();
  try {
    await client.query("BEGIN");
    for (const c of changes) {
      await client.query(
        `INSERT INTO crop_profiles (crop,stage,param,min_value,max_value,updated_by,updated_at) VALUES ($1,$2,$3,$4,$5,$6,now())
         ON CONFLICT (crop,stage,param) DO UPDATE SET min_value=EXCLUDED.min_value, max_value=EXCLUDED.max_value, updated_by=EXCLUDED.updated_by, updated_at=now()`,
        [crop, c.stage, c.param, c.min, c.max, by],
      );
    }
    await client.query("COMMIT");
  } catch (e) { await client.query("ROLLBACK").catch(() => {}); throw e; } finally { client.release(); }
}

export async function renameCrop(id: string, title: string, system: string, by: string): Promise<boolean> {
  if (!databaseUrl()) return mem((m) => {
    const c = m.crops.find((x) => x.id === id); if (!c) return { next: null, result: false };
    c.title = title; c.system = system; return { next: m, result: true };
  });
  await pgSeed();
  const r = await pool().query("UPDATE crops SET title=$2, system=$3, updated_by=$4, updated_at=now() WHERE id=$1", [id, title, system, by]);
  return (r.rowCount ?? 0) > 0;
}

const slug = (t: string) => t.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 32) || "crop";

export async function createCrop(title: string, system: string, by: string): Promise<Crop | { error: string }> {
  const existing = await listCrops();
  if (existing.length >= MAX_CROPS) return { error: `At most ${MAX_CROPS} crops` };
  let id = `c_${slug(title)}`, n = 2;
  while (existing.some((c) => c.id === id)) id = `c_${slug(title)}_${n++}`;
  const crop: Crop = { id, title, system, builtin: false, fruitingLabel: "Fruiting stage" };
  if (!databaseUrl()) {
    await mem((m) => { m.crops.push(crop); for (const [k, v] of newCropCells(id)) m.cells[k] = { ...v, by, at: Date.now() }; return { next: m, result: undefined }; });
    return crop;
  }
  const client = await pool().connect();
  try {
    await client.query("BEGIN");
    await client.query("INSERT INTO crops (id,title,system,builtin,fruiting_label,created_by,updated_by) VALUES ($1,$2,$3,false,$4,$5,$5)", [id, title, system, crop.fruitingLabel, by]);
    for (const [k, v] of newCropCells(id)) {
      const [, stage, param] = k.split("|");
      await client.query("INSERT INTO crop_profiles (crop,stage,param,min_value,max_value,updated_by) VALUES ($1,$2,$3,$4,$5,$6)", [id, stage, param, v.min, v.max, by]);
    }
    await client.query("COMMIT");
  } catch (e) { await client.query("ROLLBACK").catch(() => {}); throw e; } finally { client.release(); }
  return crop;
}

/** Only crops someone added can be deleted; the built-ins feed the greenhouse's alert limits. */
export async function deleteCrop(id: string): Promise<boolean> {
  if (!databaseUrl()) return mem((m) => {
    const c = m.crops.find((x) => x.id === id);
    if (!c || c.builtin) return { next: null, result: false };
    m.crops = m.crops.filter((x) => x.id !== id);
    for (const k of Object.keys(m.cells)) if (k.startsWith(`${id}|`)) delete m.cells[k];
    return { next: m, result: true };
  });
  await pgSeed();
  const r = await pool().query("DELETE FROM crops WHERE id=$1 AND builtin=false", [id]); // profile rows go with it (ON DELETE CASCADE)
  return (r.rowCount ?? 0) > 0;
}
