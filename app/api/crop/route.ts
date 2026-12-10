import type { NextRequest } from "next/server";
import { setCrop } from "@/lib/gateway";
import { fail, roleOf } from "@/lib/http";

/** POST /api/crop { shed, section, crop, stage } (admin or crop specialist). */
export async function POST(req: NextRequest) {
  const b = await req.json().catch(() => null);
  if (!b || ["shed", "section", "crop", "stage"].some((k) => typeof b[k] !== "string")) return fail(400, "Bad request");
  const r = setCrop(roleOf(req), b.shed, b.section, b.crop, b.stage);
  return r.ok ? Response.json({ ok: true }) : fail(r.status, r.error);
}
