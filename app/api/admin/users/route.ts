import type { NextRequest } from "next/server";
import { auditConfig } from "@/lib/gateway";
import { authStore } from "@/lib/auth/store";
import { authorize, fail, isResponse } from "@/lib/http";
import { ROLES } from "@/lib/rbac";

export const dynamic = "force-dynamic";

const rule = { action: "manageUsers", page: "users" } as const;

export async function GET(req: NextRequest) {
  const a = await authorize(req, rule);
  if (isResponse(a)) return a;
  return Response.json({ me: a.user.id, users: await (await authStore()).listUsers() });
}

/** PATCH { id, role?, status? } — status: "active" approves/enables, "disabled" blocks and signs the user out. */
export async function PATCH(req: NextRequest) {
  const a = await authorize(req, rule);
  if (isResponse(a)) return a;
  const b = await req.json().catch(() => null);
  if (!b || typeof b.id !== "string") return fail(400, "Bad request");
  if (b.id === a.user.id) return fail(409, "You can't change your own role or status. Ask another admin.");
  if (b.role !== undefined && !ROLES.some((r) => r.id === b.role)) return fail(422, "Unknown role");
  if (b.status !== undefined && !["active", "disabled"].includes(b.status)) return fail(422, "Unknown status");

  const store = await authStore();
  const target = await store.findById(b.id);
  if (!target) return fail(404, "User not found");
  const updated = await store.updateUser(b.id, { ...(b.role && { role: b.role }), ...(b.status && { status: b.status }) });
  if (b.status === "disabled" || (b.role && b.role !== target.role)) await store.deleteUserSessions(b.id);
  if (b.role && b.role !== target.role) await auditConfig(a, `user:${target.email}`, "change role", "ok", `${target.role} → ${b.role}`);
  if (b.status && b.status !== target.status)
    await auditConfig(a, `user:${target.email}`, b.status === "active" ? (target.status === "pending" ? "approve user" : "enable user") : "disable user", "ok");
  return Response.json({ ok: true, role: updated?.role, status: updated?.status });
}

export async function DELETE(req: NextRequest) {
  const a = await authorize(req, rule);
  if (isResponse(a)) return a;
  const id = req.nextUrl.searchParams.get("id") ?? "";
  if (id === a.user.id) return fail(409, "You can't delete your own account.");
  const store = await authStore();
  const target = await store.findById(id);
  if (!target) return fail(404, "User not found");
  await store.deleteUser(id);
  await auditConfig(a, `user:${target.email}`, "delete user", "ok");
  return Response.json({ ok: true });
}
