// One Postgres pool and one "locked read-modify-write" helper shared by auth and the live app state.
// On Vercel every request may run on a different short-lived instance, so nothing important may live in memory:
// the gateway/surveillance state is a JSON row here, and a row lock serialises concurrent requests.
import { readFileSync } from "node:fs";
import { Pool } from "pg";
import { attachDatabasePool } from "@vercel/functions";

export const databaseUrl = () => process.env.DATABASE_URL ?? process.env.POSTGRES_URL;

const g = globalThis as unknown as { __pgPool?: Pool; __pgReady?: Promise<void>; __memState?: Map<string, string>; __memLock?: Map<string, Promise<unknown>> };

export function pool(): Pool {
  if (g.__pgPool) return g.__pgPool;
  const url = databaseUrl();
  if (!url) throw new Error("DATABASE_URL is not set");
  // Self-hosted RDS: DATABASE_CA_FILE verifies the certificate. Managed hosts (Neon, Supabase, Vercel Postgres)
  // put sslmode=require in the URL, which pg honours.
  const ca = process.env.DATABASE_CA_FILE;
  const ssl = ca ? { ca: readFileSync(ca, "utf8"), rejectUnauthorized: true } : process.env.DATABASE_SSL === "true" ? { rejectUnauthorized: true } : undefined;
  const p = new Pool({
    connectionString: url,
    ssl,
    // Many short-lived instances each hold a few connections: keep the per-instance pool small, and use your
    // provider's pooled connection string (e.g. Neon's "-pooler" host) so the total stays bounded.
    max: Number(process.env.DATABASE_POOL_MAX ?? 3),
    idleTimeoutMillis: 10_000,
    connectionTimeoutMillis: 10_000,
  });
  p.on("error", (e) => console.error("[db] idle client error", e.message));
  attachDatabasePool(p); // closes idle connections before Vercel suspends the instance (no-op elsewhere)
  return (g.__pgPool = p);
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS app_state (
  key text PRIMARY KEY,
  data jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS crops (
  id text PRIMARY KEY,
  title text NOT NULL CHECK (char_length(title) BETWEEN 1 AND 60),
  system text NOT NULL CHECK (char_length(system) BETWEEN 1 AND 40),
  builtin boolean NOT NULL DEFAULT false,
  fruiting_label text NOT NULL DEFAULT 'Fruiting stage',
  created_by text,
  updated_by text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO crops (id,title,system,builtin,fruiting_label) VALUES
  ('tomato','Tomato crop','Hydroponics',true,'Fruiting mature stage'),
  ('capsicum','Capsicum','Hydroponics',true,'Fruiting stage'),
  ('iceberg_lettuce','Ice berg lettuce','Aeroponics tower',true,'Fruiting stage')
ON CONFLICT (id) DO NOTHING;
CREATE TABLE IF NOT EXISTS crop_profiles (
  crop text NOT NULL REFERENCES crops(id) ON DELETE CASCADE,
  stage text NOT NULL CHECK (stage IN ('seedling','vegetative','flowering','fruiting')),
  param text NOT NULL,
  min_value double precision NOT NULL,
  max_value double precision NOT NULL,
  updated_by text,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (crop, stage, param),
  CHECK (min_value < max_value)
);
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'crop_profiles_crop_fkey') THEN
    ALTER TABLE crop_profiles ADD CONSTRAINT crop_profiles_crop_fkey FOREIGN KEY (crop) REFERENCES crops(id) ON DELETE CASCADE;
  END IF;
END $$;
`;

/** Creates shared tables once per instance (cheap IF NOT EXISTS), before any query touches them. */
export function ready(): Promise<void> {
  return (g.__pgReady ??= pool().query(SCHEMA).then(() => undefined).catch((e) => { g.__pgReady = undefined; throw e; }));
}

/**
 * Run `fn` against the saved JSON for `key` while holding an exclusive lock, so concurrent requests can't overwrite
 * each other. `fn` returns the new state to save (or null when nothing changed) plus the response value.
 * With no DATABASE_URL (local development) the same contract runs against process memory.
 */
export async function withState<S, R>(key: string, fn: (saved: S | null) => { next: S | null; result: R }): Promise<R> {
  if (!databaseUrl()) {
    if (process.env.NODE_ENV === "production") throw new Error("DATABASE_URL must be set in production");
    return memoryState(key, fn);
  }
  await ready();
  const client = await pool().connect();
  try {
    await client.query("BEGIN");
    await client.query("INSERT INTO app_state (key, data) VALUES ($1, 'null'::jsonb) ON CONFLICT (key) DO NOTHING", [key]);
    const row = await client.query("SELECT data FROM app_state WHERE key=$1 FOR UPDATE", [key]);
    const saved = (row.rows[0]?.data ?? null) as S | null; // jsonb 'null' parses to null: "not created yet"
    const { next, result } = fn(saved);
    if (next !== null) await client.query("UPDATE app_state SET data=$2::jsonb, updated_at=now() WHERE key=$1", [key, JSON.stringify(next)]);
    await client.query("COMMIT");
    return result;
  } catch (e) {
    await client.query("ROLLBACK").catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}

async function memoryState<S, R>(key: string, fn: (saved: S | null) => { next: S | null; result: R }): Promise<R> {
  const mem = (g.__memState ??= new Map());
  const locks = (g.__memLock ??= new Map());
  const prev = locks.get(key) ?? Promise.resolve();
  const run = prev.then(() => {
    const raw = mem.get(key);
    const { next, result } = fn(raw ? (JSON.parse(raw) as S) : null);
    if (next !== null) mem.set(key, JSON.stringify(next));
    return result;
  });
  locks.set(key, run.catch(() => {}));
  return run;
}
