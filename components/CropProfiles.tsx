"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { PARAMS, SYSTEM_MAX, SYSTEM_SUGGESTIONS, TITLE_MAX, cellKey, fmtRange, stagesOf, type CellValue, type Crop } from "@/lib/crop-sheet";
import { Card, Pill } from "./ui";

type Data = { crops: Crop[]; values: Record<string, CellValue> };
type Draft = { title: string; system: string; cells: Record<string, { min: string; max: string }> };
type Notify = (text: string, bad?: boolean) => void;

const inp = "num rounded-md border border-line bg-panel2 px-2 py-1 text-sm";
const btn = "rounded-full border border-line px-3 py-1 text-xs hover:text-accent disabled:opacity-60";

async function call(method: string, body?: unknown, query = "") {
  const r = await fetch(`/api/crops${query}`, { method, headers: body ? { "content-type": "application/json" } : undefined, body: body ? JSON.stringify(body) : undefined });
  if (r.status === 401) { window.location.href = "/login"; return { ok: false as const, error: "Signed out" }; }
  const d = await r.json().catch(() => ({}));
  return r.ok ? { ok: true as const, data: d } : { ok: false as const, error: (d.error as string) ?? "Request failed" };
}

export default function CropProfiles() {
  const [data, setData] = useState<Data | null>(null);
  const [canEdit, setCanEdit] = useState(false);
  const [msg, setMsg] = useState<{ text: string; bad: boolean } | null>(null);
  const [adding, setAdding] = useState(false);
  const [fresh, setFresh] = useState<string | null>(null);
  const notify: Notify = (text, bad = false) => setMsg({ text, bad });

  const load = useCallback(async () => {
    const r = await fetch("/api/crops", { cache: "no-store" });
    if (r.status === 401) { window.location.href = "/login"; return; }
    if (!r.ok) { setMsg({ text: "Could not load crop profiles", bad: true }); return; }
    const d = await r.json();
    setData({ crops: d.crops, values: d.values }); setCanEdit(d.canEdit);
  }, []);
  useEffect(() => { const t = setTimeout(load, 0); return () => clearTimeout(t); }, [load]);

  return (
    <div className="mx-auto w-full max-w-[1200px] space-y-5 px-4 pt-6 pb-12 sm:px-6">
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="mr-auto text-lg font-semibold tracking-tight">Crop profiles</h1>
        <Pill tone={canEdit ? "ok" : "muted"}>{canEdit ? "You can edit" : "Read-only"}</Pill>
        {canEdit && !adding && <button onClick={() => setAdding(true)} className="rounded-full bg-accent px-3.5 py-1.5 text-xs font-semibold text-bg">+ Add crop</button>}
      </div>
      <p className="text-sm text-muted">Basic growing requirements per crop and growth stage. Saving a change to Tomato, Capsicum or Ice berg lettuce updates the alert limits of any shed growing that crop. Every change is recorded in the audit log.</p>
      {msg && <p role={msg.bad ? "alert" : "status"} className={`rounded-xl border px-3 py-2 text-sm ${msg.bad ? "border-crit/40 bg-crit/10 text-crit" : "border-line bg-accentsoft"}`}>{msg.text}</p>}

      {adding && <AddCrop onCancel={() => setAdding(false)} notify={notify} onAdded={(d, id) => { setData({ crops: d.crops, values: d.values }); setAdding(false); setFresh(id); notify("Crop added. Set its requirements below and press Save changes."); }} />}

      {!data ? <Card><p className="px-4 py-10 text-center text-muted">Loading…</p></Card> : data.crops.map((c) => (
        <CropTable key={c.id} crop={c} values={data.values} canEdit={canEdit} startEditing={fresh === c.id} notify={notify}
          onChanged={(d, text) => { setData({ crops: d.crops, values: d.values }); if (fresh === c.id) setFresh(null); notify(text); }} />
      ))}
      <datalist id="crop-systems">{SYSTEM_SUGGESTIONS.map((s) => <option key={s} value={s} />)}</datalist>
    </div>
  );
}

function AddCrop({ onCancel, onAdded, notify }: { onCancel: () => void; onAdded: (d: Data, id: string) => void; notify: Notify }) {
  const [title, setTitle] = useState("");
  const [system, setSystem] = useState("Hydroponics");
  const [busy, setBusy] = useState(false);
  async function create(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    const r = await call("POST", { title, system });
    setBusy(false);
    if (r.ok) onAdded(r.data, r.data.id); else notify(r.error, true);
  }
  return (
    <Card title="Add a crop">
      <form onSubmit={create} className="flex flex-wrap items-end gap-3 p-4">
        <label className="text-sm"><span className="mb-1 block text-xs text-muted">Crop name</span>
          <input autoFocus required maxLength={TITLE_MAX} value={title} onChange={(e) => setTitle(e.target.value)} placeholder="e.g. Strawberry" className={`${inp} w-56`} /></label>
        <label className="text-sm"><span className="mb-1 block text-xs text-muted">Growing system</span>
          <input required list="crop-systems" maxLength={SYSTEM_MAX} value={system} onChange={(e) => setSystem(e.target.value)} className={`${inp} w-48`} /></label>
        <button disabled={busy || !title.trim()} className="rounded-full bg-accent px-4 py-1.5 text-sm font-semibold text-bg disabled:opacity-60">{busy ? "Adding…" : "Add crop"}</button>
        <button type="button" onClick={onCancel} className={btn}>Cancel</button>
      </form>
    </Card>
  );
}

function CropTable({ crop, values, canEdit, startEditing, notify, onChanged }: {
  crop: Crop; values: Record<string, CellValue>; canEdit: boolean; startEditing: boolean; notify: Notify;
  onChanged: (d: Data, text: string) => void;
}) {
  const stages = stagesOf(crop);
  const makeDraft = (): Draft => ({
    title: crop.title, system: crop.system,
    cells: Object.fromEntries(stages.flatMap((s) => PARAMS.map((p) => {
      const v = values[cellKey(crop.id, s.id, p.id)];
      return [cellKey(crop.id, s.id, p.id), { min: String(v?.min ?? ""), max: String(v?.max ?? "") }];
    }))),
  });
  const [draft, setDraft] = useState<Draft | null>(() => (startEditing ? makeDraft() : null));
  const [busy, setBusy] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const editing = draft !== null;
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => { if (startEditing) box.current?.scrollIntoView({ behavior: "smooth", block: "start" }); }, [startEditing]);
  const setCell = (k: string, f: "min" | "max", v: string) => setDraft((d) => d && { ...d, cells: { ...d.cells, [k]: { ...d.cells[k], [f]: v } } });

  async function save() {
    if (!draft) return;
    const changes = stages.flatMap((s) => PARAMS.flatMap((p) => {
      const k = cellKey(crop.id, s.id, p.id), cur = values[k], d = draft.cells[k];
      return !cur || Number(d.min) !== cur.min || Number(d.max) !== cur.max || d.min === "" || d.max === "" ? [{ stage: s.id, param: p.id, min: d.min, max: d.max }] : [];
    }));
    const renamed = draft.title !== crop.title || draft.system !== crop.system;
    if (!changes.length && !renamed) { setDraft(null); return; }
    setBusy(true);
    const r = await call("PUT", { crop: crop.id, ...(renamed && { title: draft.title, system: draft.system }), changes });
    setBusy(false);
    if (!r.ok) { notify(r.error, true); return; }
    setDraft(null);
    onChanged(r.data, `${draft.title.trim() || crop.title} saved`);
  }

  async function remove() {
    setBusy(true);
    const r = await call("DELETE", undefined, `?id=${encodeURIComponent(crop.id)}`);
    setBusy(false);
    if (!r.ok) { notify(r.error, true); setConfirmDelete(false); return; }
    onChanged(r.data, `${crop.title} deleted`);
  }

  return (
    <div ref={box} className="scroll-mt-20">
    <Card
      title={`Basic parameters for ${crop.title} (${crop.system})`}
      right={canEdit && (editing ? (
        <span className="flex gap-2">
          <button onClick={() => { setDraft(null); setConfirmDelete(false); }} disabled={busy} className={`${btn} text-muted`}>Cancel</button>
          <button onClick={save} disabled={busy} className="rounded-full bg-accent px-3 py-1 text-xs font-semibold text-bg disabled:opacity-60">{busy ? "Saving…" : "Save changes"}</button>
        </span>
      ) : <button onClick={() => setDraft(makeDraft())} className={btn}>Edit</button>)}
    >
      {draft && (
        <div className="flex flex-wrap items-end gap-3 border-b border-line px-4 py-3">
          <label className="text-sm"><span className="mb-1 block text-xs text-muted">Crop name</span>
            <input maxLength={TITLE_MAX} value={draft.title} onChange={(e) => setDraft({ ...draft, title: e.target.value })} className={`${inp} w-56`} /></label>
          <label className="text-sm"><span className="mb-1 block text-xs text-muted">Growing system</span>
            <input list="crop-systems" maxLength={SYSTEM_MAX} value={draft.system} onChange={(e) => setDraft({ ...draft, system: e.target.value })} className={`${inp} w-48`} /></label>
          <span className="ml-auto">
            {crop.builtin ? <span className="text-xs text-muted">Built-in crop: it can be renamed but not deleted</span>
              : confirmDelete ? (
                <span className="flex items-center gap-2 text-xs"><span className="text-crit">Delete this crop and its values?</span>
                  <button onClick={remove} disabled={busy} className="rounded-full bg-crit px-3 py-1 font-semibold text-bg">Delete</button>
                  <button onClick={() => setConfirmDelete(false)} className={btn}>Keep</button></span>
              ) : <button onClick={() => setConfirmDelete(true)} className={`${btn} text-crit`}>Delete crop</button>}
          </span>
        </div>
      )}
      <div className="overflow-x-auto">
        <table className="w-full min-w-[640px] text-left text-sm">
          <thead className="text-xs text-muted">
            <tr><th className="px-4 py-2.5 font-medium">Parameters</th>{stages.map((s) => <th key={s.id} className="py-2.5 pr-4 font-medium">{s.label}</th>)}</tr>
          </thead>
          <tbody className="divide-y divide-line">
            {PARAMS.map((p) => (
              <tr key={p.id}>
                <td className="px-4 py-3 font-medium">{p.label}{p.unit && <span className="text-xs font-normal text-muted"> ({p.unit})</span>}</td>
                {stages.map((s) => {
                  const k = cellKey(crop.id, s.id, p.id), v = values[k], d = draft?.cells[k];
                  return (
                    <td key={s.id} className="py-2 pr-4">
                      {editing && d ? (
                        <span className="flex items-center gap-1">
                          <input type="number" step={p.step} value={d.min} onChange={(e) => setCell(k, "min", e.target.value)} aria-label={`${p.label} minimum, ${s.label}`} className={`${inp} w-[4.25rem]`} />
                          <span className="text-muted">–</span>
                          <input type="number" step={p.step} value={d.max} onChange={(e) => setCell(k, "max", e.target.value)} aria-label={`${p.label} maximum, ${s.label}`} className={`${inp} w-[4.25rem]`} />
                        </span>
                      ) : <span className="num" title={v?.by && v.by !== "seed" ? `Edited by ${v.by}` : undefined}>{v ? fmtRange(v, p) : "–"}</span>}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Card>
    </div>
  );
}
