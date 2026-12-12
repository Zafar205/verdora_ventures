// Editable crop requirements (Verdora's "Basic crops requirements" sheet), stored in the crop_profiles table.
// Defaults come from ml-data/profiles.json; a row in the table overrides one cell.
import fs from "node:fs";
import path from "node:path";
import { databaseUrl, pool, ready, withState } from "./db";
import { PARAMS, SHEET, cellKey, type CellValue, type Range } from "./crop-sheet";

type Defaults = Record<string, Record<string, Record<string, Range>>>;
let defaults: Defaults | null = null;
const baseline = () => (defaults ??= JSON.parse(fs.readFileSync(path.join(process.cwd(), "ml-data", "profiles.json"), "utf8")) as Defaults);

function defaultCells(): Record<string, CellValue> {
  const out: Record<string, CellValue> = {};
  for (const c of SHEET) for (const s of c.stages) for (const p of PARAMS) {
    const r = baseline()[c.crop]?.[s.id]?.[p.id];
    if (r) out[cellKey(c.crop, s.id, p.id)] = { min: r.min, max: r.max };
  }
  return out;
}

interface Row { crop: string; stage: string; param: string; min_value: number; max_value: number; updated_by: string | null; updated_at: Date }
let seeded = false;

async function pgRows(): Promise<Row[]> {
  await ready();
  if (!seeded) {
    // First start: write the sheet's values into the table so it can be read and edited in the database too.
    const cells = defaultCells();
    for (const [k, v] of Object.entries(cells)) {
      const [crop, stage, param] = k.split("|");
      await pool().query("INSERT INTO crop_profiles (crop,stage,param,min_value,max_value,updated_by) VALUES ($1,$2,$3,$4,$5,'seed') ON CONFLICT DO NOTHING", [crop, stage, param, v.min, v.max]);
    }
    seeded = true;
  }
  return (await pool().query("SELECT crop,stage,param,min_value,max_value,updated_by,updated_at FROM crop_profiles")).rows;
}

/** All sheet cells with their current values. */
export async function sheetValues(): Promise<Record<string, CellValue>> {
  const cells = defaultCells();
  if (databaseUrl()) {
    for (const r of await pgRows()) cells[cellKey(r.crop, r.stage, r.param)] = { min: r.min_value, max: r.max_value, by: r.updated_by ?? undefined, at: new Date(r.updated_at).getTime() };
  } else {
    const saved = await withState<Record<string, CellValue>, Record<string, CellValue>>("crop_profiles", (s) => ({ next: null, result: s ?? {} }));
    Object.assign(cells, saved);
  }
  return cells;
}

/** Just the ranges, keyed `${crop}|${stage}|${param}`, for the gateway's alert limits. */
export async function rangeOverrides(): Promise<Record<string, Range>> {
  const v = await sheetValues();
  return Object.fromEntries(Object.entries(v).map(([k, c]) => [k, { min: c.min, max: c.max }]));
}

export interface Change { stage: string; param: string; min: number; max: number }

export function validateChanges(crop: unknown, changes: unknown): { crop: string; changes: Change[] } | string {
  const sheet = SHEET.find((c) => c.crop === crop);
  if (!sheet) return "Unknown crop";
  if (!Array.isArray(changes) || !changes.length || changes.length > 64) return "Nothing to save";
  const out: Change[] = [];
  for (const c of changes) {
    const p = PARAMS.find((x) => x.id === c?.param);
    if (!p || !sheet.stages.some((s) => s.id === c?.stage)) return "Unknown stage or parameter";
    const min = Number(c.min), max = Number(c.max);
    if (!Number.isFinite(min) || !Number.isFinite(max)) return `${p.label}: enter numbers`;
    if (min >= max) return `${p.label} (${c.stage}): the minimum must be below the maximum`;
    if (min < p.lo || max > p.hi) return `${p.label}: values must be between ${p.lo} and ${p.hi}`;
    out.push({ stage: c.stage, param: p.id, min, max });
  }
  return { crop: sheet.crop, changes: out };
}

export async function saveChanges(crop: string, changes: Change[], by: string): Promise<void> {
  if (databaseUrl()) {
    await ready();
    await pgRows(); // make sure the table is seeded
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
    return;
  }
  await withState<Record<string, CellValue>, void>("crop_profiles", (s) => {
    const next = { ...(s ?? {}) };
    for (const c of changes) next[cellKey(crop, c.stage, c.param)] = { min: c.min, max: c.max, by, at: Date.now() };
    return { next, result: undefined };
  });
}
