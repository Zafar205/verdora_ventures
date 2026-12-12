import type { NextRequest } from "next/server";
import { setMode } from "@/lib/gateway";
import { authorize, fail, isResponse } from "@/lib/http";

export async function POST(req: NextRequest) {
  const a = await authorize(req);
  if (isResponse(a)) return a;
  const b = await req.json().catch(() => null);
  if (!b || !["manual", "rule", "ml"].includes(b.mode)) return fail(400, "Bad request");
  const r = await setMode(a, b.mode);
  return r.ok ? Response.json({ ok: true }) : fail(r.status, r.error);
}
