import { hashPassword, passwordProblem, verifyPassword } from "@/lib/auth/password";
import { startSession } from "@/lib/auth/session";
import { authStore } from "@/lib/auth/store";
import { authorize, fail, isResponse } from "@/lib/http";
import { allow } from "@/lib/auth/ratelimit";

/** Change your own password. Signs out other sessions and keeps this one. */
export async function POST(req: Request) {
  const a = await authorize(req);
  if (isResponse(a)) return a;
  const b = await req.json().catch(() => null);
  if (!b || typeof b.current !== "string" || typeof b.next !== "string") return fail(400, "Bad request");
  if (!(await allow(`pw:${a.user.id}`, 8, 15 * 60_000))) return fail(429, "Too many attempts. Try again later.");

  const store = await authStore();
  const row = await store.findById(a.user.id);
  if (!row || !(await verifyPassword(b.current, row.passwordHash))) return fail(403, "Current password is incorrect");
  const problem = passwordProblem(b.next, row.email);
  if (problem) return fail(422, problem);
  if (b.next === b.current) return fail(422, "Choose a different password");

  await store.updateUser(row.id, { passwordHash: await hashPassword(b.next) });
  await store.deleteUserSessions(row.id);
  await startSession(row.id);
  return Response.json({ ok: true });
}
