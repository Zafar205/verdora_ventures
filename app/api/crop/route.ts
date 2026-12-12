import type { NextRequest } from "next/server";
import { setCrop } from "@/lib/gateway";
import { authorize, fail, isResponse } from "@/lib/http";

/** POST /api/crop { shed, section, crop, stage } (admin or crop specialist). */
export async function POST(req: NextRequest) {
  const a = await authorize(req);
  if (isResponse(a)) return a;
  const b = await req.json().catch(() => null);
  if (!b || ["shed", "section", "crop", "stage"].some((k) => typeof b[k] !== "string")) return fail(400, "Bad request");
  const r = await setCrop(a, b.shed, b.section, b.crop, b.stage);
  return r.ok ? Response.json({ ok: true }) : fail(r.status, r.error);
}
