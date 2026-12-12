import { currentUser } from "./auth/session";
import { PORTAL, can, type Page } from "./rbac";
import type { Action, Actor } from "./model";
import type { User } from "./auth/types";

export const fail = (status: number, error: string) => Response.json({ error }, { status });

/** Browsers always send Origin on cross-site POSTs; reject when it isn't this site (CSRF defence in depth with SameSite). */
export function originOk(req: Request): boolean {
  const origin = req.headers.get("origin");
  if (!origin) return true;
  try {
    const host = new URL(origin).host;
    const app = process.env.APP_URL ? new URL(process.env.APP_URL).host : null;
    return host === (req.headers.get("x-forwarded-host") ?? req.headers.get("host")) || host === app;
  } catch { return false; }
}

export type Authed = Actor & { user: User };

/**
 * Every protected route starts here. Returns the signed-in user (as an audit `Actor`) or a 401/403 Response.
 * Optionally require an RBAC action and/or portal page for the user's role. Individual limits (e.g. which actuators) are still checked by the action itself.
 */
export async function authorize(req: Request, rule: { action?: Action; page?: Page } = {}): Promise<Authed | Response> {
  if (req.method !== "GET" && req.method !== "HEAD" && !originOk(req)) return fail(403, "Cross-site request blocked");
  const user = await currentUser();
  if (!user) return fail(401, "Sign in required");
  if (rule.page && !PORTAL[user.role].pages.includes(rule.page)) return fail(403, "Your role cannot access this area");
  if (rule.action && !can(user.role, rule.action)) return fail(403, "Your role is not allowed to do this");
  return { user, role: user.role, name: user.email };
}

export const isResponse = (x: unknown): x is Response => x instanceof Response;
