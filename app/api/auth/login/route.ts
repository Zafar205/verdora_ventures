import { dummyHash, validEmail, verifyPassword } from "@/lib/auth/password";
import { publicPost, MIN } from "@/lib/auth/route-helpers";
import { clearHits, recordHit, tooMany } from "@/lib/auth/ratelimit";
import { startSession } from "@/lib/auth/session";
import { authStore } from "@/lib/auth/store";
import { fail } from "@/lib/http";

export async function POST(req: Request) {
  const r = await publicPost(req, "login", [30, 15 * MIN]);
  if (r.error) return r.error;
  const email = typeof r.body.email === "string" ? r.body.email.trim().toLowerCase() : "";
  const password = r.body.password;
  if (!validEmail(email) || typeof password !== "string" || password.length > 128) return fail(401, "Incorrect email or password");
  // Only failed attempts count, so signing in normally never locks you out.
  const key = `login:email:${email}`;
  if (await tooMany(key, 8, 15 * MIN)) return fail(429, "Too many failed attempts for this account. Try again in 15 minutes.");

  const store = await authStore();
  const user = await store.findByEmail(email);
  // Always run a hash comparison so a missing account takes as long as a wrong password.
  const ok = await verifyPassword(password, user?.passwordHash ?? (await dummyHash()));
  if (!user || !ok) { await recordHit(key); return fail(401, "Incorrect email or password"); }
  await clearHits(key);

  if (user.status === "pending") return fail(403, "Your account is waiting for administrator approval.");
  if (user.status === "disabled") return fail(403, "This account has been disabled. Contact an administrator.");

  await store.updateUser(user.id, { lastLoginAt: Date.now() });
  await startSession(user.id);
  return Response.json({ ok: true });
}
