import { fail, originOk } from "../http";
import { allow, clientIp } from "./ratelimit";

/** Shared preamble for the public auth endpoints: same-origin check, JSON body, optional per-IP throttle. */
export async function publicPost(req: Request, bucket: string, perIp: [number, number]) {
  if (!originOk(req)) return { error: fail(403, "Cross-site request blocked") };
  const ip = clientIp(req);
  if (ip && !(await allow(`${bucket}:ip:${ip}`, perIp[0], perIp[1]))) return { error: fail(429, "Too many attempts. Try again later.") };
  const body = await req.json().catch(() => null);
  if (!body || typeof body !== "object") return { error: fail(400, "Bad request") };
  return { body: body as Record<string, unknown> };
}

export const MIN = 60_000;
export const HOUR = 60 * MIN;
