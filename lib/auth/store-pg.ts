import { pool as sharedPool, ready } from "../db";
import { randomUUID } from "node:crypto";
import { strip, type AuthStore, type UserRow } from "./types";

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id uuid PRIMARY KEY,
  email text NOT NULL UNIQUE,
  name text NOT NULL,
  password_hash text NOT NULL,
  role text NOT NULL CHECK (role IN ('admin','operator','specialist','technician','viewer')),
  status text NOT NULL CHECK (status IN ('pending','active','disabled')),
  created_at timestamptz NOT NULL DEFAULT now(),
  last_login_at timestamptz
);
CREATE TABLE IF NOT EXISTS sessions (
  token_hash text PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS sessions_user_idx ON sessions(user_id);
CREATE TABLE IF NOT EXISTS password_resets (
  token_hash text PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL,
  used_at timestamptz
);
CREATE TABLE IF NOT EXISTS rate_hits (
  key text NOT NULL,
  ts timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS rate_hits_key_idx ON rate_hits(key, ts);`;

const row = (r: Record<string, unknown>): UserRow => ({
  id: r.id as string,
  email: r.email as string,
  name: r.name as string,
  role: r.role as UserRow["role"],
  status: r.status as UserRow["status"],
  passwordHash: r.password_hash as string,
  createdAt: new Date(r.created_at as string).getTime(),
  lastLoginAt: r.last_login_at ? new Date(r.last_login_at as string).getTime() : null,
});

const COLS: Record<string, string> = { name: "name", role: "role", status: "status", passwordHash: "password_hash", lastLoginAt: "last_login_at" };

export async function createPgStore(): Promise<AuthStore> {
  const pool = sharedPool();
  await ready();
  await pool.query(SCHEMA);
  const q = pool.query.bind(pool);

  const store: AuthStore = {
    async createUser(u) {
      const r = await q(
        `INSERT INTO users (id,email,name,password_hash,role,status) VALUES ($1,$2,$3,$4,$5,$6)
         ON CONFLICT (email) DO NOTHING RETURNING *`,
        [randomUUID(), u.email, u.name, u.passwordHash, u.role, u.status],
      );
      return r.rows[0] ? row(r.rows[0]) : null;
    },
    async findByEmail(email) { const r = await q("SELECT * FROM users WHERE email=$1", [email]); return r.rows[0] ? row(r.rows[0]) : null; },
    async findById(id) { const r = await q("SELECT * FROM users WHERE id=$1", [id]); return r.rows[0] ? row(r.rows[0]) : null; },
    async listUsers() {
      const r = await q("SELECT * FROM users ORDER BY created_at");
      return r.rows.map((x) => strip(row(x)));
    },
    async updateUser(id, patch) {
      const keys = Object.keys(patch) as (keyof typeof patch)[];
      if (!keys.length) return store.findById(id);
      const sets = keys.map((k, i) => `${COLS[k]}=$${i + 2}`);
      const vals = keys.map((k) => (k === "lastLoginAt" ? (patch[k] == null ? null : new Date(patch[k] as number)) : patch[k]));
      const r = await q(`UPDATE users SET ${sets.join(",")} WHERE id=$1 RETURNING *`, [id, ...vals]);
      return r.rows[0] ? row(r.rows[0]) : null;
    },
    async deleteUser(id) { await q("DELETE FROM users WHERE id=$1", [id]); },
    async countActiveAdmins() { const r = await q("SELECT count(*)::int AS n FROM users WHERE role='admin' AND status='active'"); return r.rows[0].n; },

    async createSession(userId, tokenHash, expiresAt) {
      await q("INSERT INTO sessions (token_hash,user_id,expires_at) VALUES ($1,$2,$3)", [tokenHash, userId, new Date(expiresAt)]);
    },
    async getSession(tokenHash) {
      const r = await q(
        `SELECT u.* FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token_hash=$1 AND s.expires_at>now()`,
        [tokenHash],
      );
      return r.rows[0] ? row(r.rows[0]) : null;
    },
    async deleteSession(tokenHash) { await q("DELETE FROM sessions WHERE token_hash=$1", [tokenHash]); },
    async deleteUserSessions(userId) { await q("DELETE FROM sessions WHERE user_id=$1", [userId]); },

    async createReset(userId, tokenHash, expiresAt) {
      await q("DELETE FROM password_resets WHERE user_id=$1", [userId]); // only the newest link works
      await q("INSERT INTO password_resets (token_hash,user_id,expires_at) VALUES ($1,$2,$3)", [tokenHash, userId, new Date(expiresAt)]);
    },
    async consumeReset(tokenHash) {
      const r = await q(
        "UPDATE password_resets SET used_at=now() WHERE token_hash=$1 AND used_at IS NULL AND expires_at>now() RETURNING user_id",
        [tokenHash],
      );
      return r.rows[0]?.user_id ?? null;
    },
    async rateCount(key, windowMs) {
      const r = await q("SELECT count(*)::int AS n FROM rate_hits WHERE key=$1 AND ts > now() - ($2 * interval '1 millisecond')", [key, windowMs]);
      return r.rows[0].n;
    },
    async rateAdd(key) { await q("INSERT INTO rate_hits (key) VALUES ($1)", [key]); },
    async rateClear(key) { await q("DELETE FROM rate_hits WHERE key=$1", [key]); },
    async purgeExpired() {
      await q("DELETE FROM rate_hits WHERE ts < now() - interval '1 day'");
      await q("DELETE FROM sessions WHERE expires_at<now()");
      await q("DELETE FROM password_resets WHERE expires_at<now() OR used_at IS NOT NULL");
    },
  };
  return store;
}
