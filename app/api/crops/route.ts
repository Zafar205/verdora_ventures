import type { NextRequest } from "next/server";
import { saveChanges, sheetValues, validateChanges } from "@/lib/crops";
import { applyCropProfiles } from "@/lib/gateway";
import { authorize, fail, isResponse } from "@/lib/http";
import { can } from "@/lib/rbac";
import { PARAMS } from "@/lib/crop-sheet";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const a = await authorize(req, { page: "crops" });
  if (isResponse(a)) return a;
  return Response.json({ values: await sheetValues(), canEdit: can(a.role, "editProfile") });
}

/** PUT { crop, changes: [{ stage, param, min, max }] }: admin or crop specialist only. */
export async function PUT(req: NextRequest) {
  const a = await authorize(req, { action: "editProfile", page: "crops" });
  if (isResponse(a)) return a;
  const b = await req.json().catch(() => null);
  const v = validateChanges(b?.crop, b?.changes);
  if (typeof v === "string") return fail(422, v);
  await saveChanges(v.crop, v.changes, a.name);
  const label = (id: string) => PARAMS.find((p) => p.id === id)?.label ?? id;
  await applyCropProfiles(a, v.crop, v.changes.map((c) => `${c.stage} ${label(c.param)} ${c.min}–${c.max}`).join(", ").slice(0, 300));
  return Response.json({ ok: true, values: await sheetValues() });
}
