"use client";
import { useCallback, useEffect, useState } from "react";
import { PARAMS, SHEET, cellKey, fmtRange, type CellValue, type CropSheet } from "@/lib/crop-sheet";
import { Card, Pill } from "./ui";

type Draft = Record<string, { min: string; max: string }>;

export default function CropProfiles() {
  const [values, setValues] = useState<Record<string, CellValue> | null>(null);
  const [canEdit, setCanEdit] = useState(false);
  const [msg, setMsg] = useState<{ text: string; bad: boolean } | null>(null);

  const load = useCallback(async () => {
    const r = await fetch("/api/crops", { cache: "no-store" });
    if (r.status === 401) { window.location.href = "/login"; return; }
    if (!r.ok) { setMsg({ text: "Could not load crop profiles", bad: true }); return; }
    const d = await r.json();
    setValues(d.values); setCanEdit(d.canEdit);
  }, []);
  useEffect(() => { const t = setTimeout(load, 0); return () => clearTimeout(t); }, [load]);

  return (
    <div className="mx-auto w-full max-w-[1200px] space-y-5 px-4 pt-6 pb-12 sm:px-6">
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="mr-auto text-lg font-semibold tracking-tight">Crop profiles</h1>
        <Pill tone={canEdit ? "ok" : "muted"}>{canEdit ? "You can edit" : "Read-only"}</Pill>
      </div>
      <p className="text-sm text-muted">Basic growing requirements per crop and growth stage. Saving a change updates the alert limits of any shed growing that crop and is recorded in the audit log.</p>
      {msg && <p role={msg.bad ? "alert" : "status"} className={`rounded-xl border px-3 py-2 text-sm ${msg.bad ? "border-crit/40 bg-crit/10 text-crit" : "border-line bg-accentsoft"}`}>{msg.text}</p>}
      {!values ? <Card><p className="px-4 py-10 text-center text-muted">Loading…</p></Card> : SHEET.map((c) => (
        <CropTable key={c.crop} sheet={c} values={values} canEdit={canEdit} onSaved={(v) => { setValues(v); setMsg({ text: `${c.title} saved`, bad: false }); }} onError={(text) => setMsg({ text, bad: true })} />
      ))}
    </div>
  );
}

function CropTable({ sheet, values, canEdit, onSaved, onError }: {
  sheet: CropSheet; values: Record<string, CellValue>; canEdit: boolean;
  onSaved: (v: Record<string, CellValue>) => void; onError: (t: string) => void;
}) {
  const [draft, setDraft] = useState<Draft | null>(null);
  const [busy, setBusy] = useState(false);
  const editing = draft !== null;

  const start = () => setDraft(Object.fromEntries(sheet.stages.flatMap((s) => PARAMS.map((p) => {
    const v = values[cellKey(sheet.crop, s.id, p.id)];
    return [cellKey(sheet.crop, s.id, p.id), { min: String(v?.min ?? ""), max: String(v?.max ?? "") }];
  }))));
  const set = (k: string, f: "min" | "max", v: string) => setDraft((d) => d && { ...d, [k]: { ...d[k], [f]: v } });

  async function save() {
    if (!draft) return;
    const changes = sheet.stages.flatMap((s) => PARAMS.flatMap((p) => {
      const k = cellKey(sheet.crop, s.id, p.id), cur = values[k], d = draft[k];
      return cur && (Number(d.min) !== cur.min || Number(d.max) !== cur.max) || !cur ? [{ stage: s.id, param: p.id, min: d.min, max: d.max }] : [];
    }));
    if (!changes.length) { setDraft(null); return; }
    setBusy(true);
    const r = await fetch("/api/crops", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ crop: sheet.crop, changes }) });
    const d = await r.json().catch(() => ({}));
    setBusy(false);
    if (r.status === 401) { window.location.href = "/login"; return; }
    if (!r.ok) { onError(d.error ?? "Save failed"); return; }
    setDraft(null);
    onSaved(d.values);
  }

  const inp = "num w-[4.25rem] rounded-md border border-line bg-panel2 px-2 py-1 text-sm";
  return (
    <Card
      title={`Basic parameters for ${sheet.title} (${sheet.system})`}
      right={canEdit && (editing ? (
        <span className="flex gap-2">
          <button onClick={() => setDraft(null)} disabled={busy} className="rounded-full border border-line px-3 py-1 text-xs text-muted hover:text-fg">Cancel</button>
          <button onClick={save} disabled={busy} className="rounded-full bg-accent px-3 py-1 text-xs font-semibold text-bg disabled:opacity-60">{busy ? "Saving…" : "Save changes"}</button>
        </span>
      ) : <button onClick={start} className="rounded-full border border-line px-3 py-1 text-xs hover:text-accent">Edit</button>)}
    >
      <div className="overflow-x-auto">
        <table className="w-full min-w-[640px] text-left text-sm">
          <thead className="text-xs text-muted">
            <tr><th className="px-4 py-2.5 font-medium">Parameters</th>{sheet.stages.map((s) => <th key={s.id} className="py-2.5 pr-4 font-medium">{s.label}</th>)}</tr>
          </thead>
          <tbody className="divide-y divide-line">
            {PARAMS.map((p) => (
              <tr key={p.id}>
                <td className="px-4 py-3 font-medium">{p.label}{p.unit && <span className="text-xs font-normal text-muted"> ({p.unit})</span>}</td>
                {sheet.stages.map((s) => {
                  const k = cellKey(sheet.crop, s.id, p.id), v = values[k], d = draft?.[k];
                  return (
                    <td key={s.id} className="py-2 pr-4">
                      {editing && d ? (
                        <span className="flex items-center gap-1">
                          <input type="number" step={p.step} value={d.min} onChange={(e) => set(k, "min", e.target.value)} aria-label={`${p.label} minimum, ${s.label}`} className={inp} />
                          <span className="text-muted">–</span>
                          <input type="number" step={p.step} value={d.max} onChange={(e) => set(k, "max", e.target.value)} aria-label={`${p.label} maximum, ${s.label}`} className={inp} />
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
  );
}
