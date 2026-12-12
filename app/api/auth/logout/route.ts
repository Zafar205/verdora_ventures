import { endSession } from "@/lib/auth/session";
import { fail, originOk } from "@/lib/http";

export async function POST(req: Request) {
  if (!originOk(req)) return fail(403, "Cross-site request blocked");
  await endSession();
  return Response.json({ ok: true });
}
