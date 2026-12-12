import { hashPassword, passwordProblem } from "@/lib/auth/password";
import { MIN, publicPost } from "@/lib/auth/route-helpers";
import { tokenHash } from "@/lib/auth/session";
import { authStore } from "@/lib/auth/store";
import { fail } from "@/lib/http";

export async function POST(req: Request) {
  const r = await publicPost(req, "reset", [20, 15 * MIN]);
  if (r.error) return r.error;
  const { token, password } = r.body;
  if (typeof token !== "string" || token.length < 20 || token.length > 200) return fail(400, "This reset link is invalid or has expired.");
  const problem = passwordProblem(password);
  if (problem) return fail(422, problem);

  const store = await authStore();
  const userId = await store.consumeReset(tokenHash(token)); // atomic and single-use
  if (!userId) return fail(400, "This reset link is invalid or has expired. Request a new one.");

  await store.updateUser(userId, { passwordHash: await hashPassword(password as string) });
  await store.deleteUserSessions(userId); // sign out everywhere
  return Response.json({ ok: true });
}
