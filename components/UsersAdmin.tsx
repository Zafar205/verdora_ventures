"use client";
import { useCallback, useEffect, useState } from "react";
import type { User } from "@/lib/auth/types";
import { ROLES } from "@/lib/rbac";
import type { Role } from "@/lib/model";
import { Card, Pill } from "./ui";

const when = (t: number | null) => (t ? new Date(t).toLocaleString([], { dateStyle: "medium", timeStyle: "short" }) : "never");

export default function UsersAdmin() {
  const [users, setUsers] = useState<User[] | null>(null);
  const [me, setMe] = useState("");
  const [msg, setMsg] = useState<{ text: string; bad: boolean } | null>(null);
  const [confirming, setConfirming] = useState<string | null>(null);

  const load = useCallback(async () => {
    const r = await fetch("/api/admin/users", { cache: "no-store" });
    if (r.status === 401) { window.location.href = "/login"; return; }
    if (!r.ok) { setMsg({ text: "Could not load users", bad: true }); return; }
    const d = await r.json();
    setUsers(d.users); setMe(d.me);
  }, []);
  useEffect(() => { const t = setTimeout(load, 0); return () => clearTimeout(t); }, [load]);

  async function change(id: string, patch: { role?: Role; status?: "active" | "disabled" }, ok: string) {
    const r = await fetch("/api/admin/users", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ id, ...patch }) });
    setMsg(r.ok ? { text: ok, bad: false } : { text: (await r.json().catch(() => ({}))).error ?? "Failed", bad: true });
    load();
  }
  async function remove(id: string) {
    const r = await fetch(`/api/admin/users?id=${encodeURIComponent(id)}`, { method: "DELETE" });
    setConfirming(null);
    setMsg(r.ok ? { text: "User deleted", bad: false } : { text: (await r.json().catch(() => ({}))).error ?? "Failed", bad: true });
    load();
  }

  const pending = users?.filter((u) => u.status === "pending").length ?? 0;

  return (
    <div className="mx-auto w-full max-w-[1200px] space-y-4 px-4 pt-6 pb-12 sm:px-6">
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="mr-auto text-lg font-semibold tracking-tight">Users &amp; roles</h1>
        {pending > 0 && <Pill tone="warn">{pending} waiting for approval</Pill>}
      </div>
      {msg && <p role={msg.bad ? "alert" : "status"} className={`rounded-xl border px-3 py-2 text-sm ${msg.bad ? "border-crit/40 bg-crit/10 text-crit" : "border-line bg-accentsoft"}`}>{msg.text}</p>}

      <Card>
        {!users ? <p className="px-4 py-10 text-center text-muted">Loading…</p> : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="text-xs text-muted">
                <tr><th className="px-4 py-2.5 font-medium">User</th><th className="font-medium">Role</th><th className="font-medium">Status</th><th className="font-medium">Last sign-in</th><th className="px-4 text-right font-medium">Actions</th></tr>
              </thead>
              <tbody className="divide-y divide-line">
                {users.map((u) => {
                  const self = u.id === me;
                  return (
                    <tr key={u.id}>
                      <td className="px-4 py-3"><div className="font-medium">{u.name}{self && <span className="ml-2 text-xs text-muted">(you)</span>}</div><div className="text-xs text-muted">{u.email}</div></td>
                      <td>
                        <select aria-label={`Role for ${u.email}`} value={u.role} disabled={self}
                          onChange={(e) => change(u.id, { role: e.target.value as Role }, `${u.name} is now ${ROLES.find((r) => r.id === e.target.value)?.label}`)}
                          className="chip field rounded-full px-3 py-1.5 disabled:opacity-60">
                          {ROLES.map((r) => <option key={r.id} value={r.id}>{r.label}</option>)}
                        </select>
                      </td>
                      <td><Pill tone={u.status === "active" ? "ok" : u.status === "pending" ? "warn" : "crit"}>{u.status}</Pill></td>
                      <td className="text-muted">{when(u.lastLoginAt)}</td>
                      <td className="px-4">
                        <div className="flex flex-wrap justify-end gap-1.5">
                          {u.status === "pending" && <button onClick={() => change(u.id, { status: "active" }, `${u.name} approved`)} className="chip chip-on rounded-full px-3 py-1 text-xs font-medium">Approve</button>}
                          {u.status === "active" && !self && <button onClick={() => change(u.id, { status: "disabled" }, `${u.name} disabled and signed out`)} className="chip rounded-full px-3 py-1 text-xs font-medium">Disable</button>}
                          {u.status === "disabled" && <button onClick={() => change(u.id, { status: "active" }, `${u.name} re-enabled`)} className="chip rounded-full px-3 py-1 text-xs font-medium">Enable</button>}
                          {!self && (confirming === u.id
                            ? <><button onClick={() => remove(u.id)} className="rounded-full bg-crit px-3 py-1 text-xs font-semibold text-bg">Confirm delete</button><button onClick={() => setConfirming(null)} className="chip rounded-full px-3 py-1 text-xs font-medium">Cancel</button></>
                            : <button onClick={() => setConfirming(u.id)} className="chip rounded-full px-3 py-1 text-xs font-medium text-crit">Delete</button>)}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Card>
      <p className="text-xs text-muted">New sign-ups start as viewers. Role changes and disabling take effect immediately and sign the user out. You can&apos;t change your own role or status.</p>
    </div>
  );
}
