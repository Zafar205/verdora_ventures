import { randomBytes } from "node:crypto";
import { after } from "next/server";
import { sendResetEmail } from "@/lib/auth/mailer";
import { validEmail } from "@/lib/auth/password";
import { allow } from "@/lib/auth/ratelimit";
import { HOUR, publicPost } from "@/lib/auth/route-helpers";
import { tokenHash } from "@/lib/auth/session";
import { appUrl } from "@/lib/auth/url";
import { authStore } from "@/lib/auth/store";
import { fail } from "@/lib/http";

const GENERIC = { ok: true, message: "If an account exists for that email, a reset link is on its way. It is valid for 1 hour." };

export async function POST(req: Request) {
  const r = await publicPost(req, "forgot", [10, HOUR]);
  if (r.error) return r.error;
  const email = typeof r.body.email === "string" ? r.body.email.trim().toLowerCase() : "";
  if (!validEmail(email)) return Response.json(GENERIC);
  if (!(await allow(`forgot:email:${email}`, 3, HOUR))) return fail(429, "Too many requests. Try again later.");

  // The link's host comes from configuration, never from request headers (prevents reset-link poisoning).
  const base = appUrl(req);

  // Work happens after the response so the reply time doesn't reveal whether the account exists.
  after(async () => {
    try {
      const store = await authStore();
      const user = await store.findByEmail(email);
      if (!user || user.status !== "active") return;
      if (!base) { console.error("[auth] APP_URL is not set: cannot build a password reset link"); return; }
      const token = randomBytes(32).toString("base64url");
      await store.createReset(user.id, tokenHash(token), Date.now() + HOUR);
      await sendResetEmail(user.email, `${base}/reset-password?token=${token}`);
    } catch (e) {
      console.error("[auth] forgot-password failed", e);
    }
  });
  return Response.json(GENERIC);
}
