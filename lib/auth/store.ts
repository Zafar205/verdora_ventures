import { hashPassword, passwordProblem, validEmail } from "./password";
import { createFileStore } from "./store-file";
import { databaseUrl } from "../db";
import { createPgStore } from "./store-pg";
import type { AuthStore } from "./types";

const g = globalThis as unknown as { __authStore?: Promise<AuthStore> };

/** Postgres when DATABASE_URL is set; a JSON file in development otherwise. */
export function authStore(): Promise<AuthStore> {
  return (g.__authStore ??= init().catch((e) => { g.__authStore = undefined; throw e; }));
}

async function init(): Promise<AuthStore> {
  let store: AuthStore;
  if (databaseUrl()) store = await createPgStore();
  else if (process.env.NODE_ENV === "production") throw new Error("DATABASE_URL must be set in production (auth needs a real database)");
  else {
    console.warn("[auth] DATABASE_URL not set: using .data/auth.json (development only)");
    store = createFileStore(".data/auth.json");
  }
  await bootstrapAdmin(store);
  await store.purgeExpired();
  return store;
}

/**
 * Creates the first admin from BOOTSTRAP_ADMIN_EMAIL / BOOTSTRAP_ADMIN_PASSWORD, only while no active admin exists.
 * Remove the password from the environment after the first start.
 */
async function bootstrapAdmin(store: AuthStore) {
  const email = process.env.BOOTSTRAP_ADMIN_EMAIL?.trim().toLowerCase();
  const pw = process.env.BOOTSTRAP_ADMIN_PASSWORD;
  if (!email || !pw || (await store.countActiveAdmins()) > 0) return;
  if (!validEmail(email) || passwordProblem(pw, email)) {
    console.error("[auth] BOOTSTRAP_ADMIN_* ignored: invalid email or weak password");
    return;
  }
  const existing = await store.findByEmail(email);
  if (existing) await store.updateUser(existing.id, { role: "admin", status: "active", passwordHash: await hashPassword(pw) });
  else await store.createUser({ email, name: "Administrator", passwordHash: await hashPassword(pw), role: "admin", status: "active" });
  console.log(`[auth] bootstrap admin ready: ${email}`);
}
