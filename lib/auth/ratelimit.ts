// Rate limits live in the auth database so they hold across Vercel's many short-lived instances.
import { authStore } from "./store";

/** Returns true when the action is allowed (and records it). */
export async function allow(key: string, max: number, windowMs: number): Promise<boolean> {
  const s = await authStore();
  if ((await s.rateCount(key, windowMs)) >= max) return false;
  await s.rateAdd(key);
  return true;
}

/** For failure-only limits: is the key over budget? (does not record anything) */
export async function tooMany(key: string, max: number, windowMs: number): Promise<boolean> {
  return (await (await authStore()).rateCount(key, windowMs)) >= max;
}
export async function recordHit(key: string) { await (await authStore()).rateAdd(key); }
export async function clearHits(key: string) { await (await authStore()).rateClear(key); }

/**
 * Client IP, only where the platform's headers can be trusted: Vercel overwrites x-real-ip / x-forwarded-for,
 * and TRUST_PROXY=true asserts the same for your own reverse proxy. Elsewhere clients could spoof it.
 */
export function clientIp(req: Request): string | null {
  if (process.env.VERCEL) return req.headers.get("x-real-ip") || req.headers.get("x-forwarded-for")?.split(",")[0].trim() || null;
  if (process.env.TRUST_PROXY !== "true") return null;
  return req.headers.get("x-forwarded-for")?.split(",")[0].trim() || null;
}
