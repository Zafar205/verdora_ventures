import { hashPassword, passwordProblem, validEmail } from "@/lib/auth/password";
import { allow } from "@/lib/auth/ratelimit";
import { HOUR, publicPost } from "@/lib/auth/route-helpers";
import { startSession } from "@/lib/auth/session";
import { authStore } from "@/lib/auth/store";
import { fail } from "@/lib/http";

/**
 * SIGNUP_MODE=approval (default): new accounts are viewers and cannot sign in until an admin approves them.
 * SIGNUP_MODE=open: new accounts are active viewers immediately. SIGNUP_MODE=closed: only admins create accounts.
 * Nobody can choose their own role here; admins assign roles afterwards.
 */
export async function POST(req: Request) {
  const mode = process.env.SIGNUP_MODE ?? "approval";
  if (mode === "closed") return fail(403, "Sign-up is disabled. Ask an administrator for an account.");
  const r = await publicPost(req, "signup", [10, HOUR]);
  if (r.error) return r.error;

  const name = typeof r.body.name === "string" ? r.body.name.trim() : "";
  const email = typeof r.body.email === "string" ? r.body.email.trim().toLowerCase() : "";
  if (name.length < 1 || name.length > 80) return fail(422, "Enter your name");
  if (!validEmail(email)) return fail(422, "Enter a valid email address");
  const problem = passwordProblem(r.body.password, email);
  if (problem) return fail(422, problem);
  if (!(await allow(`signup:email:${email}`, 3, HOUR))) return fail(429, "Too many attempts. Try again later.");

  const passwordHash = await hashPassword(r.body.password as string);
  const open = mode === "open";
  const user = await (await authStore()).createUser({ email, name, passwordHash, role: "viewer", status: open ? "active" : "pending" });

  // A duplicate email gets the same answer as a new one, so this form can't be used to discover who has an account.
  if (user && open) { await startSession(user.id); return Response.json({ ok: true, signedIn: true }); }
  return Response.json({
    ok: true,
    signedIn: false,
    message: open
      ? "If this email is new, your account is ready. Sign in to continue."
      : "Request received. An administrator needs to approve your account before you can sign in.",
  });
}
