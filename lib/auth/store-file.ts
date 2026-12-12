// Development-only store: a JSON file. Not for production (no locking, single process).
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { dirname } from "node:path";
import { strip, type AuthStore, type UserRow } from "./types";

interface Db {
  users: UserRow[];
  sessions: { tokenHash: string; userId: string; expiresAt: number }[];
  resets: { tokenHash: string; userId: string; expiresAt: number; used: boolean }[];
  rates?: Record<string, number[]>;
}

export function createFileStore(path: string): AuthStore {
  const load = (): Db => (existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : { users: [], sessions: [], resets: [] });
  const save = (d: Db) => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, JSON.stringify(d, null, 2), { mode: 0o600 }); };
  const mutate = <T,>(fn: (d: Db) => T): T => { const d = load(); const r = fn(d); save(d); return r; };

  return {
    async createUser(u) {
      return mutate((d) => {
        if (d.users.some((x) => x.email === u.email)) return null;
        const row: UserRow = { id: randomUUID(), ...u, createdAt: Date.now(), lastLoginAt: null };
        d.users.push(row);
        return row;
      });
    },
    async findByEmail(email) { return load().users.find((u) => u.email === email) ?? null; },
    async findById(id) { return load().users.find((u) => u.id === id) ?? null; },
    async listUsers() { return load().users.map(strip); },
    async updateUser(id, patch) {
      return mutate((d) => { const u = d.users.find((x) => x.id === id); if (!u) return null; Object.assign(u, patch); return u; });
    },
    async deleteUser(id) {
      mutate((d) => { d.users = d.users.filter((u) => u.id !== id); d.sessions = d.sessions.filter((s) => s.userId !== id); d.resets = d.resets.filter((r) => r.userId !== id); });
    },
    async countActiveAdmins() { return load().users.filter((u) => u.role === "admin" && u.status === "active").length; },

    async createSession(userId, tokenHash, expiresAt) { mutate((d) => { d.sessions.push({ tokenHash, userId, expiresAt }); }); },
    async getSession(tokenHash) {
      const d = load();
      const s = d.sessions.find((x) => x.tokenHash === tokenHash && x.expiresAt > Date.now());
      return s ? d.users.find((u) => u.id === s.userId) ?? null : null;
    },
    async deleteSession(tokenHash) { mutate((d) => { d.sessions = d.sessions.filter((s) => s.tokenHash !== tokenHash); }); },
    async deleteUserSessions(userId) { mutate((d) => { d.sessions = d.sessions.filter((s) => s.userId !== userId); }); },

    async createReset(userId, tokenHash, expiresAt) {
      mutate((d) => { d.resets = d.resets.filter((r) => r.userId !== userId); d.resets.push({ tokenHash, userId, expiresAt, used: false }); });
    },
    async consumeReset(tokenHash) {
      return mutate((d) => {
        const r = d.resets.find((x) => x.tokenHash === tokenHash && !x.used && x.expiresAt > Date.now());
        if (!r) return null;
        r.used = true;
        return r.userId;
      });
    },
    async rateCount(key, windowMs) { const n = Date.now(); return (load().rates?.[key] ?? []).filter((t) => n - t < windowMs).length; },
    async rateAdd(key) { mutate((d) => { ((d.rates ??= {})[key] ??= []).push(Date.now()); }); },
    async rateClear(key) { mutate((d) => { if (d.rates) delete d.rates[key]; }); },
    async purgeExpired() {
      mutate((d) => { const n = Date.now(); d.sessions = d.sessions.filter((s) => s.expiresAt > n); d.resets = d.resets.filter((r) => !r.used && r.expiresAt > n); });
    },
  };
}
