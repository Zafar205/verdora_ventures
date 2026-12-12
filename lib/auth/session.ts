import { createHash, randomBytes } from "node:crypto";
import { cookies } from "next/headers";
import { cache } from "react";
import { authStore } from "./store";
import { strip, type User } from "./types";

export const COOKIE = "sa_session";
const TTL_MS = 7 * 24 * 3600 * 1000;

const sha = (s: string) => createHash("sha256").update(s).digest("hex");
// Browsers drop Secure cookies on plain http://, so serve over HTTPS or set COOKIE_SECURE=false knowingly.
const secure = () => (process.env.COOKIE_SECURE ? process.env.COOKIE_SECURE === "true" : process.env.NODE_ENV === "production");

export const tokenHash = sha;

export async function startSession(userId: string) {
  const token = randomBytes(32).toString("base64url");
  await (await authStore()).createSession(userId, sha(token), Date.now() + TTL_MS);
  (await cookies()).set(COOKIE, token, { httpOnly: true, sameSite: "lax", secure: secure(), path: "/", maxAge: TTL_MS / 1000 });
}

export async function endSession() {
  const jar = await cookies();
  const token = jar.get(COOKIE)?.value;
  if (token) await (await authStore()).deleteSession(sha(token));
  jar.delete(COOKIE);
}

/** The signed-in, active user for this request, or null. Checked against the database every time. */
export const currentUser = cache(async (): Promise<User | null> => {
  const token = (await cookies()).get(COOKIE)?.value;
  if (!token) return null;
  const row = await (await authStore()).getSession(sha(token));
  return row && row.status === "active" ? strip(row) : null;
});
