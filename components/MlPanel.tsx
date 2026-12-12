"use client";
import { useCallback, useEffect, useMemo, useState } from "react";
import { ACTUATORS, type NodeDef, type Role, type Snapshot } from "@/lib/model";
import { can } from "@/lib/rbac";
import type { AdviceRow, MlAdvice, SeriesSet } from "@/lib/ml/service";
import type { IrrigationPlan } from "@/lib/ml/irrigation";
import { Card, Pill } from "./ui";

type Act = (path: string, body: unknown, okMsg: string) => Promise<void>;

const VAR: Record<string, { label: string; unit: string; dec: number }> = {
  air_temperature_c: { label: "Air temperature", unit: "°C", dec: 1 },
  relative_humidity_pct: { label: "Humidity", unit: "%", dec: 0 },
  co2_ppm: { label: "CO₂", unit: "ppm", dec: 0 },
  ppfd: { label: "Light (PPFD)", unit: "µmol/m²/s", dec: 0 },
  ph: { label: "pH", unit: "", dec: 2 },
  ec_ms_cm: { label: "EC", unit: "mS/cm", dec: 2 },
  water_temperature_c: { label: "Water temperature", unit: "°C", dec: 1 },
  irrigation_events_per_day: { label: "Irrigation", unit: "/day", dec: 0 },
};
const CROP_LABEL: Record<string, string> = { cherry_tomato: "Cherry tomato", capsicum: "Capsicum", iceberg_lettuce: "Iceberg lettuce" };
const CROP_STAGES: Record<string, string[]> = {
  cherry_tomato: ["seedling", "vegetative", "flowering", "fruiting"],
  capsicum: ["seedling", "vegetative", "flowering", "fruiting"],
  iceberg_lettuce: ["seedling", "vegetative", "flowering"],
};
const stageLabel = (crop: string, s: string) => (crop === "iceberg_lettuce" && s === "flowering" ? "Head formation" : s[0].toUpperCase() + s.slice(1));

/** Which actuator would carry out the advice. Only fan, grow light and chiller exist in the dashboard today. */
function suggestion(variable: string, gap: number | null, scoreNow: number | null, tag: string): { text: string; actuator?: string } | null {
  if (gap == null || Math.abs(gap) < 1e-9 || (scoreNow != null && scoreNow >= 0.999)) return null; // already in the optimal band
  const up = gap > 0;
  switch (variable) {
    case "air_temperature_c": return up ? { text: "Close vents, stop the fan" } : { text: "Run the ventilation fan", actuator: `FAN-${tag}` };
    case "relative_humidity_pct": return up ? { text: "Misting / fogging" } : { text: "Run the ventilation fan", actuator: `FAN-${tag}` };
    case "co2_ppm": return up ? { text: "CO₂ dosing (not installed yet)" } : { text: "Ventilate", actuator: `FAN-${tag}` };
    case "ppfd": return up ? { text: "Switch on the grow light", actuator: `LGT-${tag}` } : { text: "Dim or shade" };
    case "ph": return { text: up ? "Base dosing pump" : "Acid dosing pump" };
    case "ec_ms_cm": return { text: up ? "Nutrient dosing pump" : "Top up with fresh water" };
    case "water_temperature_c": return up ? { text: "Reservoir heater (not installed)" } : { text: "Run the water chiller", actuator: `CHL-${tag}` };
    default: return null;
  }
}

function useAdvice(shed: string, refreshKey: number) {
  const [data, setData] = useState<MlAdvice | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    const load = () => fetch(`/api/ml?shed=${shed}&hours=6`, { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((d: MlAdvice) => { if (live) { setData(d); setErr(null); } })
      .catch(() => { if (live) setErr("ML layer not reachable"); });
    load();
    const id = setInterval(load, 10000);
    return () => { live = false; clearInterval(id); };
  }, [shed, refreshKey]);
  return { data: data?.shed === shed ? data : null, err };
}

export default function MlPanel({ node, snap, role, act }: { node: NodeDef; snap: Snapshot; role: Role; act: Act }) {
  const [refresh, setRefresh] = useState(0);
  const { data, err } = useAdvice(node.shed, refresh);
  const [chartKey, setChartKey] = useState("air_temperature_c");
  const tag = node.shed === "aeroponic" ? "AER" : "HYD";
  const canEdit = snap.permissions.editProfile;

  const changeCrop = useCallback(async (section: string, crop: string, stage: string) => {
    await act("/api/crop", { shed: node.shed, section, crop, stage }, `Section set to ${CROP_LABEL[crop]}, ${stage}`);
    setRefresh((r) => r + 1);
  }, [act, node.shed]);

  const rows = useMemo(() => {
    if (!data) return [];
    return [
      ...data.climate.map((r) => ({ key: r.variable, where: "Shed climate", row: r })),
      ...data.sections.flatMap((s) => s.setpoints.map((r) => ({ key: `${s.id}.${r.variable}`, where: `${s.label} · ${CROP_LABEL[s.crop] ?? s.crop}`, row: r }))),
    ];
  }, [data]);
  const chartable = rows.filter((r) => data?.series[r.key]);
  const activeKey = chartable.some((r) => r.key === chartKey) ? chartKey : chartable[0]?.key;
  const active = rows.find((r) => r.key === activeKey);

  return (
    <Card title={snap.mode === "ml" ? "ML control" : "ML advice"} right={
      <div className="flex flex-wrap items-center justify-end gap-2 text-xs text-muted">
        {data && <span className="num">Pakistan time {data.localTime} · replaying synthetic data from {new Date(data.replayDate).toLocaleDateString([], { day: "numeric", month: "short", year: "numeric", timeZone: "Asia/Karachi" })}</span>}
        <Pill tone={snap.mode === "ml" ? "ok" : "muted"}>{snap.mode === "ml" ? "Switching actuators automatically" : "Advice only in this mode"}</Pill>
      </div>
    }>
      {!data ? (
        <p className="px-4 py-10 text-center text-sm text-muted">{err ?? "Running the forecasters…"}</p>
      ) : (
        <div className="space-y-4 p-4">
          {data.warnings.length > 0 && (
            <ul className="space-y-1.5">
              {data.warnings.map((w, i) => (
                <li key={i} className={`rounded-xl border px-3 py-2 text-sm ${w.type === "night" ? "border-line bg-panel2 text-muted" : "border-crit/40 bg-crit/10 text-crit"}`}>
                  {w.type !== "night" && <strong className="mr-1">Crop clash.</strong>}{Object.entries(CROP_LABEL).reduce((m, [id, label]) => m.replaceAll(id, label), w.message.replace("Crops incompatible in one shed: ", ""))}
                </li>
              ))}
            </ul>
          )}

          <div className="flex flex-wrap gap-3">
            {data.sections.map((s) => (
              <div key={s.id} className="flex flex-wrap items-center gap-2 rounded-xl border border-line bg-panel2 px-3 py-2 text-sm">
                <span className="font-medium">{s.label}</span>
                <select aria-label={`${s.label} crop`} disabled={!canEdit} value={s.crop}
                  onChange={(e) => { const c = e.target.value; changeCrop(s.id, c, CROP_STAGES[c].includes(s.stage) ? s.stage : "vegetative"); }}
                  className="chip field rounded-full px-3 py-1 disabled:cursor-not-allowed disabled:opacity-70">
                  {Object.keys(CROP_LABEL).map((c) => <option key={c} value={c}>{CROP_LABEL[c]}</option>)}
                </select>
                <select aria-label={`${s.label} stage`} disabled={!canEdit} value={s.stage}
                  onChange={(e) => changeCrop(s.id, s.crop, e.target.value)}
                  className="chip field rounded-full px-3 py-1 disabled:cursor-not-allowed disabled:opacity-70">
                  {CROP_STAGES[s.crop].map((st) => <option key={st} value={st}>{stageLabel(s.crop, st)}</option>)}
                </select>
                <span className="text-xs text-muted">{s.area_m2} m²{s.daysInStage != null ? ` · day ${s.daysInStage} of stage` : ""}</span>
                {s.dataCrop !== s.crop && <span className="text-xs text-warn" title="The replay still plays the recorded row; the models now use the new crop's limits and stage.">readings still from the recorded {CROP_LABEL[s.dataCrop]} row</span>}
              </div>
            ))}
            {!canEdit && <span className="self-center text-xs text-muted">Crop changes: admin or crop specialist</span>}
          </div>

          {active && data.series[active.key] && (
            <div>
              <div role="tablist" aria-label="Chart variable" className="mb-3 flex flex-wrap gap-1.5">
                {chartable.map((r) => (
                  <button key={r.key} role="tab" aria-selected={r.key === activeKey} onClick={() => setChartKey(r.key)}
                    className={`chip rounded-full px-3 py-1.5 text-xs font-medium ${r.key === activeKey ? "chip-on" : ""}`}>
                    {VAR[r.row.variable].label}{r.key.includes(".") ? ` · ${r.where.split(" · ")[0]}` : ""}
                  </button>
                ))}
              </div>
              <ForecastChart s={data.series[active.key]} v={VAR[active.row.variable]} now={data.step * 5 * 60000} />
            </div>
          )}

          <div>
            <h3 className="mb-2 text-sm font-semibold">Irrigation schedule</h3>
            <div className="grid gap-3 md:grid-cols-2">
              {data.sections.map((sec) => sec.irrigation && (
                <IrrigationCard key={sec.id} label={sec.label} crop={CROP_LABEL[sec.crop] ?? sec.crop} stage={stageLabel(sec.crop, sec.stage)} plan={sec.irrigation} localTime={data.localTime} />
              ))}
            </div>
          </div>

          <div className="grid gap-3 md:grid-cols-2 min-[1720px]:grid-cols-3">
            {rows.map(({ key, where, row }) => (
              <AdviceCard key={key} where={where} row={row} selected={key === activeKey} onSelect={data.series[key] ? () => setChartKey(key) : undefined}
                sug={suggestion(row.variable, row.gap, row.score_now, tag)} snap={snap} role={role} act={act} />
            ))}
          </div>

          <p className="text-xs leading-relaxed text-muted">
            Forecasts come from the trained hydro_ml XGBoost models (one per measurement), run inside this app.
            Each model beat a &ldquo;no change&rdquo; forecast on held-out weeks of synthetic data, by the percentage shown, but none is validated on Verdora&rsquo;s own sensors yet.
            Setpoints come from the company ranges; the optimal band inside each range is our assumption. In ML control mode the fan, grow light, water chiller and row pumps follow these setpoints, the 1-hour forecasts and the irrigation plans automatically. The crop limits, manual holds and 10 s switching protection always win. In Manual or Rules mode this is advice only.
            {data.forecast6h?.value != null && <> 6-hour air temperature forecast: <span className="num text-fg">{data.forecast6h.value.toFixed(1)} °C</span>.</>}
          </p>
        </div>
      )}
    </Card>
  );
}

function AdviceCard({ where, row, selected, onSelect, sug, snap, role, act }: {
  where: string; row: AdviceRow; selected: boolean; onSelect?: () => void;
  sug: { text: string; actuator?: string } | null; snap: Snapshot; role: Role; act: Act;
}) {
  const v = VAR[row.variable];
  const f = (x: number | null | undefined) => (x == null ? "—" : x.toFixed(v.dec));
  const off = row.score_now != null && row.score_now < 0.5;
  const def = sug?.actuator ? ACTUATORS.find((a) => a.id === sug.actuator) : undefined;
  const state = def ? snap.actuators.find((a) => a.id === def.id) : undefined;
  const maxEffect = Math.max(...(row.reasons ?? []).map((r) => Math.abs(r.effect)), 1e-9);
  return (
    <div className={`rounded-2xl border bg-panel2 p-3 transition-colors ${selected ? "border-accent/60" : "border-line"}`}>
      <button onClick={onSelect} disabled={!onSelect} className="flex w-full items-baseline gap-2 text-left disabled:cursor-default">
        <span className="mr-auto">
          <span className="block text-sm font-medium">{v.label}</span>
          <span className="block text-xs text-muted">{where}</span>
        </span>
        {row.model && row.model !== "persistence"
          ? <Pill tone="info">{row.model}{row.gain != null ? ` · ${row.gain > 0 ? "+" : ""}${row.gain}% vs no change` : ""}</Pill>
          : row.model === "persistence" ? <Pill>no change</Pill> : <Pill>rule</Pill>}
      </button>
      <div className="num mt-2 grid grid-cols-3 gap-2 text-center">
        <Stat label="Now" value={f(row.current)} unit={v.unit} tone={off ? "text-warn" : ""} />
        <Stat label="In 1 h" value={f(row.forecast_60min)} unit={v.unit} tone="text-info" />
        <Stat label="Setpoint" value={f(row.setpoint)} unit={v.unit} tone="text-amber" />
      </div>
      <p className="mt-2 text-sm">{row.advice}</p>
      {row.allowed_range && <p className="num text-xs text-muted">Company range {row.allowed_range[0]}–{row.allowed_range[1]} {v.unit}</p>}
      {sug && (
        <div className="mt-2 flex flex-wrap items-center gap-2 text-xs">
          <span className="text-muted">Suggested action:</span><span className="font-medium">{sug.text}</span>
          {def && state && can(role, "switch", def) && (
            state.on
              ? <span className="text-ok">{def.label} is on</span>
              : <button onClick={() => act("/api/commands", { actuator: def.id, action: "on" }, `${def.label}: turned on`)}
                  className="rounded-full border border-accent/50 px-2.5 py-0.5 font-medium text-accent hover:bg-accentsoft">Switch {def.label.toLowerCase()} on</button>
          )}
        </div>
      )}
      {row.reasons && row.reasons.length > 0 && (
        <details className="mt-2 group" open={selected}>
          <summary className="cursor-pointer text-xs text-muted select-none hover:text-fg">Why this forecast (top 3 SHAP reasons)</summary>
          <ul className="mt-1.5 space-y-1.5">
            {row.reasons.map((r, i) => (
              <li key={i} className="text-xs leading-snug">
                <span className="mb-0.5 block h-1 rounded-full" style={{ width: `${Math.max(6, (Math.abs(r.effect) / maxEffect) * 100)}%`, background: r.effect > 0 ? "var(--info)" : "var(--series3)" }} />
                {r.text}
              </li>
            ))}
          </ul>
        </details>
      )}
      {row.note && <p className="mt-1 text-xs text-muted">{row.note}</p>}
    </div>
  );
}

function Stat({ label, value, unit, tone }: { label: string; value: string; unit: string; tone: string }) {
  return (
    <div className="rounded-xl bg-panelsolid/40 px-1 py-1.5">
      <div className="text-[11px] text-muted">{label}</div>
      <div className={`text-lg leading-tight font-semibold ${tone}`}>{value}</div>
      <div className="text-[10px] text-muted">{unit || " "}</div>
    </div>
  );
}

/** Actual vs the forecast made an hour earlier vs the setpoint, over the last hours plus the hour ahead. */
function ForecastChart({ s, v, now }: { s: SeriesSet; v: { label: string; unit: string; dec: number }; now: number }) {
  const W = 960, H = 240, L = 54, R = 12, T = 12, B = 26;
  const [hover, setHover] = useState<number | null>(null);
  const pts = [...s.actual, ...s.forecast, ...s.setpoint].filter((p) => Number.isFinite(p[1]));
  if (pts.length < 4) return <div className="grid h-[240px] place-items-center text-sm text-muted">Collecting data…</div>;
  const t0 = Math.min(...pts.map((p) => p[0])), t1 = Math.max(...pts.map((p) => p[0]));
  let lo = Math.min(...pts.map((p) => p[1]), ...(s.limits ? [s.limits[0]] : []));
  let hi = Math.max(...pts.map((p) => p[1]), ...(s.limits ? [s.limits[1]] : []));
  const pad = (hi - lo) * 0.08 || 1; lo -= pad; hi += pad;
  const x = (t: number) => L + ((t - t0) / (t1 - t0 || 1)) * (W - L - R);
  const y = (val: number) => T + (1 - (val - lo) / (hi - lo)) * (H - T - B);
  const line = (p: [number, number][], stepped = false) => p.filter((q) => Number.isFinite(q[1])).map((q, i) =>
    i === 0 ? `M${x(q[0]).toFixed(1)},${y(q[1]).toFixed(1)}` : stepped ? `H${x(q[0]).toFixed(1)}V${y(q[1]).toFixed(1)}` : `L${x(q[0]).toFixed(1)},${y(q[1]).toFixed(1)}`).join("");
  const ticks = Array.from({ length: 5 }, (_, i) => lo + ((hi - lo) * i) / 4);
  const hours = [] as number[];
  for (let t = Math.ceil(t0 / 3600000) * 3600000; t <= t1; t += 3600000) hours.push(t);
  const fmtT = (t: number) => new Date(t).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "Asia/Karachi" });
  const near = (arr: [number, number][], t: number) => arr.reduce<[number, number] | null>((b, p) => (!b || Math.abs(p[0] - t) < Math.abs(b[0] - t) ? p : b), null);
  // Error of the hour-ahead forecasts where the actual value is known.
  const errs = s.forecast.filter(([t]) => t <= now).map(([t, f]) => { const a = near(s.actual, t); return a && Math.abs(a[0] - t) < 1000 ? Math.abs(a[1] - f) : NaN; }).filter(Number.isFinite);
  const mae = errs.length ? errs.reduce((a, b) => a + b, 0) / errs.length : null;
  const hv = hover == null ? null : { t: hover, a: near(s.actual, hover), f: near(s.forecast, hover), sp: near(s.setpoint, hover) };

  return (
    <div className="plot-light rounded-xl p-3">
      <div className="mb-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted">
        <span className="flex items-center gap-1.5"><span className="h-0.5 w-4 rounded" style={{ background: "var(--chart-a)" }} />actual</span>
        <span className="flex items-center gap-1.5"><span className="h-0.5 w-4 rounded border-t-2 border-dashed" style={{ borderColor: "var(--chart-b)" }} />forecast made 1 h earlier</span>
        <span className="flex items-center gap-1.5"><span className="h-0.5 w-4 rounded" style={{ background: "var(--chart-sp)" }} />setpoint</span>
        {s.limits && <span className="flex items-center gap-1.5"><span className="h-2.5 w-4 rounded-sm bg-accent/15" />company range</span>}
        {mae != null && <span className="num ml-auto">hour-ahead error on screen: {mae.toFixed(v.dec + 1)} {v.unit}</span>}
      </div>
      <svg viewBox={`0 0 ${W} ${H}`} className="h-auto w-full" role="img" aria-label={`${v.label}: actual, forecast and setpoint`}
        onPointerMove={(e) => { const r = (e.currentTarget as SVGSVGElement).getBoundingClientRect(); const px = ((e.clientX - r.left) / r.width) * W; setHover(t0 + ((px - L) / (W - L - R)) * (t1 - t0)); }}
        onPointerLeave={() => setHover(null)}>
        <rect x={L} y={T} width={W - L - R} height={H - T - B} rx="6" fill="var(--chart-surface)" />
        {s.limits && <rect x={L} width={W - L - R} y={y(Math.min(hi, s.limits[1]))} height={Math.max(0, y(Math.max(lo, s.limits[0])) - y(Math.min(hi, s.limits[1])))} fill="var(--accent)" className="chart-band" />}
        {ticks.map((tk, i) => (
          <g key={i}>
            <line x1={L} x2={W - R} y1={y(tk)} y2={y(tk)} stroke="var(--chart-grid)" />
            <text x={L - 6} y={y(tk) + 4} textAnchor="end" fontSize="11" fill="var(--chart-text)" className="num">{tk.toFixed(hi - lo < 2 ? v.dec + 1 : v.dec)}</text>
          </g>
        ))}
        {hours.map((t) => <text key={t} x={x(t)} y={H - 6} textAnchor="middle" fontSize="11" fill="var(--chart-text)" className="num">{fmtT(t)}</text>)}
        <rect x={x(now)} width={Math.max(0, x(t1) - x(now))} y={T} height={H - T - B} fill="var(--chart-b)" opacity="0.12" />
        <line x1={x(now)} x2={x(now)} y1={T} y2={H - B} stroke="var(--muted)" strokeDasharray="3 3" />
        <text x={x(now) + 4} y={T + 11} fontSize="11" fill="var(--chart-text)">now</text>
        <path d={line(s.setpoint, true)} fill="none" stroke="var(--chart-sp)" strokeWidth="2" vectorEffect="non-scaling-stroke" />
        <path d={line(s.forecast)} fill="none" stroke="var(--chart-b)" strokeWidth="2" strokeDasharray="5 4" vectorEffect="non-scaling-stroke" />
        <path d={line(s.actual)} fill="none" stroke="var(--chart-a)" strokeWidth="2.6" vectorEffect="non-scaling-stroke" />
        {hv && hv.t >= t0 && hv.t <= t1 && (
          <g pointerEvents="none">
            <line x1={x(hv.t)} x2={x(hv.t)} y1={T} y2={H - B} stroke="var(--muted)" opacity="0.5" />
            <rect x={Math.min(x(hv.t) + 8, W - R - 170)} y={T + 4} width="164" height="64" rx="8" fill="var(--panel-solid)" stroke="var(--chart-grid)" />
            <text x={Math.min(x(hv.t) + 16, W - R - 162)} y={T + 20} fontSize="11" fill="var(--chart-text)">{fmtT(hv.t)}</text>
            {[["actual", hv.a, "var(--chart-a)"], ["forecast", hv.f, "var(--chart-b)"], ["setpoint", hv.sp, "var(--chart-sp)"]].map(([lab, p, col], i) => (
              <text key={i} x={Math.min(x(hv.t) + 16, W - R - 162)} y={T + 35 + i * 14} fontSize="11" fill={col as string} className="num">
                {lab as string}: {p && Math.abs((p as [number, number])[0] - hv.t) < 6 * 60000 ? (p as [number, number])[1].toFixed(v.dec + (v.dec < 2 ? 1 : 0)) : "—"}
              </text>
            ))}
          </g>
        )}
      </svg>
    </div>
  );
}

const toMin = (t: string) => { const [h, m] = t.split(":").map(Number); return h * 60 + m; };

/** One section's irrigation plan: pulses on a 24 h line (drip) or the misting cycle (aeroponics). */
function IrrigationCard({ label, crop, stage, plan, localTime }: { label: string; crop: string; stage: string; plan: IrrigationPlan; localTime: string }) {
  const now = toMin(localTime);
  const demandPct = Math.round((plan.demand - 1) * 100);
  return (
    <div className="rounded-2xl border border-line bg-panel2 p-3">
      <div className="flex flex-wrap items-baseline gap-x-2">
        <span className="text-sm font-medium">{label} · {crop}</span>
        <span className="text-xs text-muted">{stage}</span>
        <span className="ml-auto"><Pill>rule + forecast</Pill></span>
      </div>
      {plan.kind === "drip" ? (
        <>
          <div className="mt-2 flex flex-wrap items-baseline gap-x-4 gap-y-1">
            <span><span className="num text-2xl font-semibold">{plan.eventsPerDay}</span> <span className="text-sm text-muted">pulses today · {plan.pulseMin} min each</span></span>
            <span className="text-sm">Next: <span className="num font-semibold text-accent">{plan.next ?? `tomorrow ${plan.times?.[0] ?? ""}`}</span></span>
          </div>
          <div className="relative mt-3 h-8" aria-label={`Pulse times: ${plan.times?.join(", ")}`}>
            <div className="absolute inset-x-0 top-3 h-2 rounded-full bg-track" />
            <div className="absolute top-3 h-2 rounded-l-full bg-black/15" style={{ left: 0, width: `${(6 / 24) * 100}%` }} />
            <div className="absolute top-3 h-2 rounded-r-full bg-black/15" style={{ left: `${(19 / 24) * 100}%`, right: 0 }} />
            {plan.times?.map((t) => {
              const m = toMin(t), done = m <= now, isNext = t === plan.next;
              return <span key={t} title={t} className={`absolute top-1.5 h-5 w-1.5 -translate-x-1/2 rounded-full ${isNext ? "bg-accent ring-2 ring-accent/40" : done ? "bg-muted/60" : "bg-fg/80"}`} style={{ left: `${(m / 1440) * 100}%` }} />;
            })}
            <span className="absolute top-0 h-8 w-px bg-warn" style={{ left: `${(now / 1440) * 100}%` }} title={`now ${localTime}`} />
          </div>
          <div className="num flex justify-between text-[11px] text-muted"><span>00:00</span><span>06:00</span><span>12:00</span><span>18:00</span><span>24:00</span></div>
          <div className="num mt-2 flex flex-wrap gap-1.5 text-xs">
            {plan.times?.map((t) => <span key={t} className={`rounded-full border px-2 py-0.5 ${t === plan.next ? "border-accent bg-accentsoft text-accent" : toMin(t) <= now ? "border-line text-muted line-through" : "border-line"}`}>{t}</span>)}
          </div>
          <p className="mt-2 text-xs text-muted">
            Company range {plan.range?.[0]}–{plan.range?.[1]}/day; {plan.baseEvents} on a typical day,{" "}
            {demandPct === 0 ? "today is typical" : `today's demand is ${Math.abs(demandPct)}% ${demandPct > 0 ? "higher" : "lower"}`}: {plan.drivers}.
          </p>
        </>
      ) : (
        <>
          <div className="mt-2 flex flex-wrap items-baseline gap-x-4 gap-y-1">
            <span><span className="num text-2xl font-semibold">{plan.pulseSec} s</span> <span className="text-sm text-muted">mist every</span> <span className="num text-lg font-semibold">{plan.dayIntervalMin} min</span> <span className="text-sm text-muted">by day</span></span>
            <span className="text-sm text-muted">every <span className="num text-fg">{plan.nightIntervalMin} min</span> at night</span>
          </div>
          <p className="mt-2 text-xs text-muted">
            {demandPct === 0 ? "Today is a typical day" : `Today's demand is ${Math.abs(demandPct)}% ${demandPct > 0 ? "higher" : "lower"} than typical`}: {plan.drivers}.
          </p>
        </>
      )}
      <p className="mt-1 text-xs text-muted">{plan.basis} Assumed: {plan.assumed.join(" ")}</p>
    </div>
  );
}
