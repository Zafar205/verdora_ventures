import type { NextRequest } from "next/server";
import { cleanText, createCrop, deleteCrop, listCrops, renameCrop, saveChanges, sheetValues, validateChanges } from "@/lib/crops";
import { applyCropProfiles, auditConfig } from "@/lib/gateway";
import { authorize, fail, isResponse } from "@/lib/http";
import { can } from "@/lib/rbac";
import { PARAMS, SYSTEM_MAX, TITLE_MAX } from "@/lib/crop-sheet";

export const dynamic = "force-dynamic";
const edit = { action: "editProfile", page: "crops" } as const;

async function payload() {
  return { crops: await listCrops(), values: await sheetValues() };
}

export async function GET(req: NextRequest) {
  const a = await authorize(req, { page: "crops" });
  if (isResponse(a)) return a;
  return Response.json({ ...(await payload()), canEdit: can(a.role, "editProfile") });
}

/** POST { title, system }: add a crop (admin or crop specialist). */
export async function POST(req: NextRequest) {
  const a = await authorize(req, edit);
  if (isResponse(a)) return a;
  const b = await req.json().catch(() => null);
  const title = cleanText(b?.title, TITLE_MAX, "Crop name"), system = cleanText(b?.system, SYSTEM_MAX, "Growing system");
  if (typeof title !== "string") return fail(422, title.error);
  if (typeof system !== "string") return fail(422, system.error);
  const c = await createCrop(title, system, a.name);
  if ("error" in c) return fail(409, c.error);
  await auditConfig(a, `crop.${c.id}`, "add crop", "ok", `${title} (${system})`);
  return Response.json({ ok: true, id: c.id, ...(await payload()) });
}

/** PUT { crop, title?, system?, changes?: [{ stage, param, min, max }] }: rename a crop and/or edit its ranges. */
export async function PUT(req: NextRequest) {
  const a = await authorize(req, edit);
  if (isResponse(a)) return a;
  const b = await req.json().catch(() => null);
  const crops = await listCrops();
  const v = validateChanges(crops, b?.crop, b?.changes ?? []);
  if (typeof v === "string") return fail(422, v);
  const cur = crops.find((c) => c.id === v.crop)!;

  let title = cur.title, system = cur.system;
  if (b.title !== undefined || b.system !== undefined) {
    const t = cleanText(b.title ?? cur.title, TITLE_MAX, "Crop name"), s = cleanText(b.system ?? cur.system, SYSTEM_MAX, "Growing system");
    if (typeof t !== "string") return fail(422, t.error);
    if (typeof s !== "string") return fail(422, s.error);
    title = t; system = s;
  }
  if (!v.changes.length && title === cur.title && system === cur.system) return fail(422, "Nothing to save");

  if (title !== cur.title || system !== cur.system) {
    await renameCrop(v.crop, title, system, a.name);
    await auditConfig(a, `crop.${v.crop}`, "edit crop", "ok", `${cur.title} (${cur.system}) → ${title} (${system})`);
  }
  if (v.changes.length) {
    await saveChanges(v.crop, v.changes, a.name);
    const label = (id: string) => PARAMS.find((p) => p.id === id)?.label ?? id;
    await applyCropProfiles(a, v.crop, v.changes.map((c) => `${c.stage} ${label(c.param)} ${c.min}–${c.max}`).join(", ").slice(0, 300));
  }
  return Response.json({ ok: true, ...(await payload()) });
}

/** DELETE ?id=: remove a crop someone added (the three built-in crops can't be deleted). */
export async function DELETE(req: NextRequest) {
  const a = await authorize(req, edit);
  if (isResponse(a)) return a;
  const id = new URL(req.url).searchParams.get("id") ?? "";
  const cur = (await listCrops()).find((c) => c.id === id);
  if (!cur) return fail(404, "Crop not found");
  if (cur.builtin) return fail(409, "Built-in crops can't be deleted. You can rename them instead.");
  if (!(await deleteCrop(id))) return fail(404, "Crop not found");
  await auditConfig(a, `crop.${id}`, "delete crop", "ok", `${cur.title} (${cur.system})`);
  return Response.json({ ok: true, ...(await payload()) });
}
