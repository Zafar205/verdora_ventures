"use client";
import { useCallback, useEffect, useMemo, useState } from "react";
import { ACTUATORS, METRICS, NODES, inPhotoperiod, metricOf, shedStats, type ActuatorDef, type AlertItem, type Level, type MetricDef, type MetricId, type NodeDef, type NodeId, type OperatingMode, type Role, type Snapshot } from "@/lib/model";
import { PORTAL, can } from "@/lib/rbac";
import { useRole } from "./AppShell";
import { Card, Pill, fmtTime, fmtUptime, levelColor } from "./ui";
import { Sparkline, TrendChart, averageSeries, type Series } from "./TrendChart";
import MlPanel from "./MlPanel";
import AerialSite, { AERIAL_PIN } from "./AerialSite";
import AerialPhoto, { PHOTO, PHOTO_PIN } from "./AerialPhoto";

const POLL_MS = 2000;

/** Label side and detail photo per shed. Pin positions come from the aerial render (PHOTO_PIN) or the drawn plan (AERIAL_PIN). Upper/left shed = AER-01 (assumed). */
const PIN: Record<NodeId, { x: number; y: number; side: "center" | "end"; photo: string; photoAlt: string }> = {
  "AER-01": { x: 35, y: 47, side: "center", photo: "/sheds/aeroponic.jpg", photoAlt: "Aeroponic towers inside the shed" },
  "HYD-01": { x: 73.5, y: 48, side: "center", photo: "/sheds/hydroponic.jpg", photoAlt: "Hydroponic shed from outside" },
};

const CARD_METRICS: MetricId[] = ["temp", "humidity", "ppfd", "co2", "wtemp"];
const TONE: Record<Level, string> = { ok: "var(--accent)", warn: "var(--warn)", crit: "var(--crit)" };
const MODE_LABEL: Record<OperatingMode, string> = { manual: "Manual", rule: "Rules", ml: "ML control" };
const MODE_HINT: Record<OperatingMode, string> = {
  manual: "Only people switch actuators.",
  rule: "Fixed local rules switch actuators (thermostat-style limits and pump timers).",
  ml: "Actuators switch automatically from the sensor readings, the ML setpoints, the 1-hour forecasts and the irrigation plans. Crop limits and manual holds still win.",
};

/** Brighter variants for lines and rings, so charts stand out from the olive cards in dark mode. */
const CHART_TONE: Record<Level, string> = { ok: "var(--chart-ok)", warn: "var(--chart-warn)", crit: "var(--chart-crit)" };
const unitOf = (m: MetricDef) => (m.unit ? ` ${m.unit}` : "");

/** Alerts the gateway currently raises for one shed (and optionally one metric). The server decides; the UI only reflects it. */
function alertsFor(snap: Snapshot, node: NodeId, metric?: MetricId): AlertItem[] {
  return snap.alerts.filter((a) => {
    const [where, kind] = a.id.split(":");
    if (!kind) return false;
    const parts = where.split(".");
    if (parts[0] !== node) return false;
    return !metric || parts[parts.length - 1] === metric;
  });
}
const levelOfAlerts = (al: AlertItem[]): Level => (al.some((a) => a.level === "crit") ? "crit" : al.length ? "warn" : "ok");

/** Last 30 min for every metric of one shed, refreshed every few polls. */
function useShedHistory(node: NodeId, tick: number) {
  const [data, setData] = useState<{ node: NodeId; series: Partial<Record<MetricId, Series>> } | null>(null);
  useEffect(() => {
    let live = true;
    Promise.all(
      METRICS.map((m) =>
        fetch(`/api/history?node=${node}&metric=${m.id}`, { cache: "no-store" })
          .then((r) => (r.ok ? r.json() : null))
          .then((d: Series | null) => [m.id, d] as const)
          .catch(() => [m.id, null] as const),
      ),
    ).then((rows) => {
      if (!live) return;
      setData({ node, series: Object.fromEntries(rows.filter(([, d]) => d).map(([k, d]) => [k, d])) });
    });
    return () => { live = false; };
  }, [node, tick]);
  return data?.node === node ? data.series : {};
}

/** 0 → 1 over `ms` after mount (eased), so values count up from zero when a shed is opened. */
function useIntro(ms = 1000) {
  const [p, setP] = useState(0);
  useEffect(() => {
    let raf = 0;
    const t0 = performance.now();
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const f = (t: number) => {
      const k = reduce ? 1 : Math.min(1, (t - t0) / ms);
      setP(1 - Math.pow(1 - k, 3));
      if (k < 1) raf = requestAnimationFrame(f);
    };
    raf = requestAnimationFrame(f);
    return () => cancelAnimationFrame(raf);
  }, [ms]);
  return p;
}

export default function Dashboard() {
  const { role } = useRole();
  const [snap, setSnap] = useState<Snapshot | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [toast, setToast] = useState<{ msg: string; bad: boolean } | null>(null);
  const [nodeId, setNodeId] = useState<NodeId>("AER-01");
  const [metric, setMetric] = useState<MetricId>("temp");
  const [tab, setTab] = useState<"alerts" | "commands" | "audit" | "profiles">("alerts");
  const [tick, setTick] = useState(0);
  const history = useShedHistory(nodeId, Math.floor(tick / 3));

  const api = useCallback(
    async (path: string, body?: unknown) => {
      const res = await fetch(path, {
        method: body ? "POST" : "GET",
        headers: body ? { "content-type": "application/json" } : undefined,
        body: body ? JSON.stringify(body) : undefined,
        cache: "no-store",
      });
      if (res.status === 401) window.location.href = "/login"; // session expired
      const data = await res.json().catch(() => ({}));
      return { ok: res.ok, data };
    },
    [],
  );

  const refresh = useCallback(async () => {
    try {
      const r = await api("/api/state");
      if (r.ok) { setSnap(r.data); setErr(null); setTick((t) => t + 1); } else setErr("Backend error");
    } catch { setErr("Cannot reach backend"); }
  }, [api]);

  useEffect(() => {
    const first = setTimeout(refresh, 0);
    const id = setInterval(refresh, POLL_MS);
    return () => { clearTimeout(first); clearInterval(id); };
  }, [refresh]);

  const act = async (path: string, body: unknown, okMsg: string) => {
    const r = await api(path, body);
    setToast({ msg: r.ok ? okMsg : r.data.error ?? "Failed", bad: !r.ok });
    setTimeout(() => setToast(null), 3500);
    refresh();
  };

  const node = NODES.find((n) => n.id === nodeId)!;
  const limitsFor = useCallback(
    (id: MetricId) => snap?.profiles[node.shed].limits[id] ?? metricOf(id).limits,
    [snap, node.shed],
  );
  const unacked = snap?.alerts.filter((a) => !a.acknowledged).length ?? 0;
  const portal = PORTAL[role];
  const activeTab = portal.tabs.includes(tab) ? tab : portal.tabs[0];

  return (
    <div className="mx-auto w-full max-w-[1720px] px-4 pt-5 pb-12 sm:px-6">
      {err && <div role="alert" className="mb-4 rounded-xl border border-crit/40 bg-crit/10 px-4 py-2 text-sm text-crit">{err}. Showing the last known values.</div>}

      {!snap ? (
        <p className="py-24 text-center text-muted">Connecting to gateway…</p>
      ) : (
        <>
          <div className="grid items-start gap-5 xl:grid-cols-[minmax(0,1.2fr)_minmax(460px,1fr)]">
            <SiteMap snap={snap} selected={nodeId} onSelect={(n) => {
              setNodeId(n);
              // On narrow screens the details sit below the map: bring them into view.
              if (window.matchMedia("(max-width: 1279px)").matches) document.getElementById("shed-details")?.scrollIntoView({ behavior: "smooth", block: "start" });
            }} />

            <div id="shed-details" className="min-w-0 scroll-mt-24 space-y-4">
              <ShedHeader node={node} snap={snap} role={role} onSelect={setNodeId} act={act} />

              <div className="grid grid-cols-2 gap-3">
                {CARD_METRICS.map((id) => (
                  <MetricCard key={`${nodeId}-${id}`} metric={metricOf(id)} snap={snap} node={node} limits={limitsFor(id)}
                    series={history[id]} selected={metric === id} onSelect={() => setMetric(id)} />
                ))}
                <NutrientRing key={nodeId} snap={snap} node={node} limits={{ ph: limitsFor("ph"), ec: limitsFor("ec") }} selected={metric} onSelect={setMetric} />
              </div>

              <ActuatorPanel node={node} snap={snap} role={role} act={act} />
            </div>
          </div>

          <div className="mt-5 grid gap-5">
            <MlPanel node={node} snap={snap} role={role} act={act} />

            <Card title="Last 30 minutes" right={
              <div role="radiogroup" aria-label="Measurement" className="flex flex-wrap justify-end gap-1">
                {METRICS.map((m) => (
                  <button key={m.id} role="radio" aria-checked={metric === m.id} onClick={() => setMetric(m.id)}
                    className={`rounded-full px-2.5 py-1 text-xs font-medium transition-colors ${metric === m.id ? "bg-accentsoft text-accent" : "text-muted hover:text-fg"}`}>
                    {m.label}
                  </button>
                ))}
              </div>
            }>
              <div className="px-4 pt-3 pb-4">
                <div className="mb-2 text-sm text-muted">
                  {node.name}, {metricOf(metric).label}{metricOf(metric).unit && ` (${metricOf(metric).unit})`} at the three stations. Target {limitsFor(metric).min}–{limitsFor(metric).max}{unitOf(metricOf(metric))}.
                </div>
                <TrendChart key={`${nodeId}-${metric}`} data={history[metric]} metric={metricOf(metric)} limits={limitsFor(metric)} />
              </div>
            </Card>

            {activeTab && <Card title={portal.tabs.length === 1 ? "Alerts" : "Activity"} right={portal.tabs.length > 1 &&
              <div role="tablist" className="flex flex-wrap justify-end gap-1 text-xs">
                {portal.tabs.map((t) => (
                  <button key={t} role="tab" aria-selected={activeTab === t} onClick={() => setTab(t)}
                    className={`chip rounded-full px-3 py-1 font-medium ${activeTab === t ? "chip-on" : ""}`}>
                    {t === "alerts" ? `Alerts${unacked ? ` (${unacked})` : ""}` : t === "profiles" ? "Crop profiles" : t === "audit" ? "Audit log" : "Commands"}
                  </button>
                ))}
              </div>
            }>
              <div className="max-h-[360px] overflow-auto">
                {activeTab === "alerts" && <AlertsTab snap={snap} act={act} />}
                {activeTab === "commands" && <CommandsTab snap={snap} />}
                {activeTab === "audit" && <AuditTab snap={snap} />}
                {activeTab === "profiles" && <ProfilesTab snap={snap} act={act} />}
              </div>
            </Card>}
          </div>
        </>
      )}

      {toast && (
        <div role="status" className={`fixed bottom-5 left-1/2 z-50 -translate-x-1/2 rounded-xl border px-4 py-2 text-sm shadow-lg ${toast.bad ? "border-crit/40 bg-panelsolid text-crit" : "border-line bg-panelsolid text-fg"}`}>
          {toast.msg}
        </div>
      )}
    </div>
  );
}

type Act = (path: string, body: unknown, okMsg: string) => Promise<void>;

// ---- Site map ---------------------------------------------------------------

function SiteMap({ snap, selected, onSelect }: { snap: Snapshot; selected: NodeId; onSelect: (n: NodeId) => void }) {
  const node = NODES.find((n) => n.id === selected)!;
  const nd = snap.nodes[selected];
  const profile = snap.profiles[node.shed];
  const pumps = ACTUATORS.filter((a) => a.node === selected && a.kind === "water");
  const running = pumps.filter((a) => snap.actuators.find((x) => x.id === a.id)?.on).length;
  const time = new Date(snap.now).toLocaleString([], { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
  const levels = Object.fromEntries(NODES.map((n) => [n.id, levelOfAlerts(alertsFor(snap, n.id))])) as Record<NodeId, Level>;
  // Aerial render by default; the drawn plan stays as a fallback.
  const [view, setView] = useState<"photo" | "plan">("photo");

  return (
    <section aria-label="Site map"
      className="glass site-ground relative aspect-square w-full overflow-hidden rounded-3xl sm:aspect-[16/10] xl:sticky xl:top-[84px] xl:aspect-auto xl:h-[calc(100dvh-108px)] xl:max-h-[820px] xl:min-h-[600px]"
      style={{ containerType: "size" }}>
      {view === "photo" ? <>
        <div className="photo-backdrop pointer-events-none absolute inset-0" />
        {/* The aerial render drawn whole inside the panel, so the shed outlines and pins stay on the sheds at any size. */}
        <div className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2"
          style={{ width: `min(100cqw, calc(100cqh * ${PHOTO.w} / ${PHOTO.h}))`, height: `min(100cqh, calc(100cqw * ${PHOTO.h} / ${PHOTO.w}))` }}>
          <AerialPhoto snap={snap} selected={selected} onSelect={onSelect} levels={levels} />
          {NODES.map((n) => <ShedPin key={n.id} node={n} snap={snap} pos={PHOTO_PIN[n.id]} selected={selected === n.id} onSelect={() => onSelect(n.id)} />)}
        </div>
      </> : (
        /* Fallback: the drawn 4:3 plan. */
        <div className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2"
          style={{ width: "min(100cqw, calc(100cqh * 4 / 3))", height: "min(100cqh, calc(100cqw * 3 / 4))" }}>
          <AerialSite snap={snap} selected={selected} onSelect={onSelect} levels={levels} />
          <div className="aerial-shade pointer-events-none absolute inset-0" />
          {NODES.map((n) => <ShedPin key={n.id} node={n} snap={snap} pos={AERIAL_PIN[n.id]} selected={selected === n.id} onSelect={() => onSelect(n.id)} />)}
        </div>
      )}

      <div role="radiogroup" aria-label="Map view" className="glass absolute top-4 right-4 flex rounded-full p-0.5 text-xs">
        {(["photo", "plan"] as const).map((v) => (
          <button key={v} role="radio" aria-checked={view === v} onClick={() => setView(v)}
            className={`rounded-full px-3 py-1 font-medium transition-colors ${view === v ? "bg-accent text-bg" : "text-muted hover:text-fg"}`}>
            {v === "photo" ? "Aerial" : "Plan"}
          </button>
        ))}
      </div>

      <div className="absolute top-4 left-4 hidden flex-wrap items-center gap-2 text-xs sm:flex">
        <span className="glass rounded-full px-3 py-1.5 font-medium">{time}</span>
        <span className="glass flex items-center gap-1.5 rounded-full px-3 py-1.5">
          <span className={`size-1.5 rounded-full ${snap.gateway.online ? "bg-ok" : "bg-crit"}`} />
          GW-01 {snap.gateway.online ? "online" : "offline"} · {snap.gateway.msgRate} msg/min · up {fmtUptime(snap.gateway.uptimeS)}
        </span>
        {snap.source === "simulator" && <span className="glass rounded-full px-3 py-1.5 text-info">Simulated data</span>}
      </div>

      <div className="glass absolute right-4 bottom-4 left-4 hidden max-w-[460px] sm:flex items-center gap-4 rounded-2xl p-3">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={PIN[selected].photo} alt={PIN[selected].photoAlt} className="size-20 shrink-0 rounded-xl object-cover sm:size-24" />
        <div className="min-w-0 text-sm">
          <div className="font-semibold">{node.name} <span className="font-normal text-muted">· {node.id}</span></div>
          <div className="text-muted">{node.system}</div>
          <div className="mt-1.5 flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted">
            <span><span className="text-fg">{profile.crop}</span>, {profile.stage.toLowerCase()} stage</span>
            <span className="num">{nd.online ? `${nd.rssi} dBm` : "offline"}</span>
            <span>{running} of {pumps.length} row pumps running</span>
          </div>
        </div>
      </div>
    </section>
  );
}

function ShedPin({ node, snap, pos, selected, onSelect }: { node: NodeDef; snap: Snapshot; pos: { x: number; y: number; down?: boolean }; selected: boolean; onSelect: () => void }) {
  const al = alertsFor(snap, node.id);
  const lv = levelOfAlerts(al);
  const { side } = PIN[node.id];
  const { x, y, down } = pos;
  return (
    <button onClick={onSelect} aria-pressed={selected} aria-label={`${node.name}, ${snap.profiles[node.shed].crop}. ${al.length ? `${al.length} alerts` : "All readings in range"}`}
      className="group absolute -translate-x-1/2 -translate-y-1/2" style={{ left: `${x}%`, top: `${y}%` }}>
      <span className="relative block size-4">
        {selected && <span className="pin-pulse absolute inset-0 rounded-full bg-amber" />}
        <span className={`absolute inset-0 rounded-full border-2 border-bg ${selected ? "bg-amber" : "bg-amber/70"} shadow-[0_0_0_4px_rgb(217_178_106/0.3)]`} />
      </span>
      <span className={`absolute ${down ? "top-full" : "bottom-full"} left-1/2 h-9 w-px -translate-x-1/2 ${selected ? "bg-amber/80" : "bg-amber/40"}`} />
      <span className={`glass absolute ${down ? "top-[calc(100%+36px)]" : "bottom-[calc(100%+36px)]"} ${side === "end" ? "right-[-12px]" : "left-1/2 -translate-x-1/2"} rounded-xl px-3 py-2 text-left whitespace-nowrap transition-opacity ${selected ? "opacity-100" : "hidden opacity-75 group-hover:opacity-100 sm:block"}`}>
        <span className="block text-sm font-semibold">{node.id} · {snap.profiles[node.shed].crop}</span>
        <span className="mt-1 flex items-center gap-1.5 text-xs text-muted">
          <span className="size-1.5 rounded-full" style={{ background: TONE[lv] }} />
          {al.length ? `${al.length} alert${al.length > 1 ? "s" : ""}` : "All readings in range"}
        </span>
      </span>
    </button>
  );
}

// ---- Right column -------------------------------------------------------------

function ShedHeader({ node, snap, role, onSelect, act }: { node: NodeDef; snap: Snapshot; role: Role; onSelect: (n: NodeId) => void; act: Act }) {
  const p = snap.profiles[node.shed];
  return (
    <div className="glass flex flex-wrap items-center gap-x-4 gap-y-3 rounded-2xl px-4 py-3">
      <div className="mr-auto min-w-0">
        <h1 className="text-xl font-semibold tracking-tight">{node.name}</h1>
        <p className="text-sm text-muted">{p.crop} · {p.stage.toLowerCase()} stage</p>
      </div>
      <div role="radiogroup" aria-label="Shed" className="flex rounded-full border border-line bg-panel2 p-0.5 text-sm">
        {NODES.map((n) => (
          <button key={n.id} role="radio" aria-checked={n.id === node.id} onClick={() => onSelect(n.id)}
            className={`rounded-full px-3 py-1 font-medium transition-colors ${n.id === node.id ? "bg-accent text-bg" : "text-muted hover:text-fg"}`}>{n.id}</button>
        ))}
      </div>
      {!PORTAL[role].modeControl ? (
        <span className="rounded-full border border-line bg-panel2 px-3 py-1 text-sm text-muted">{MODE_LABEL[snap.mode]} mode</span>
      ) : <div role="radiogroup" aria-label="Operating mode" className="flex rounded-full border border-line bg-panel2 p-0.5 text-sm">
        {(["manual", "rule", "ml"] as OperatingMode[]).map((m) => (
          <button key={m} role="radio" aria-checked={snap.mode === m}
            disabled={!snap.permissions.changeMode}
            title={!snap.permissions.changeMode ? "Admin only" : MODE_HINT[m]}
            onClick={() => act("/api/mode", { mode: m }, `Mode set to ${MODE_LABEL[m]}`)}
            className={`rounded-full px-3 py-1 font-medium transition-colors disabled:cursor-not-allowed ${snap.mode === m ? "bg-accentsoft text-accent" : "text-muted enabled:hover:text-fg disabled:opacity-50"}`}>
            {MODE_LABEL[m]}
          </button>
        ))}
      </div>}
    </div>
  );
}

function MetricCard({ metric, snap, node, limits, series, selected, onSelect }: {
  metric: MetricDef; snap: Snapshot; node: NodeDef; limits: { min: number; max: number };
  series: Series | undefined; selected: boolean; onSelect: () => void;
}) {
  const { avg } = shedStats(snap.readings, node.id, metric.id);
  const al = alertsFor(snap, node.id, metric.id);
  const lv = avg == null ? "crit" : levelOfAlerts(al);
  const avgSeries = useMemo(() => averageSeries(series), [series]);
  const intro = useIntro();
  return (
    <button onClick={onSelect} aria-pressed={selected}
      className={`glass flex flex-col rounded-2xl p-3.5 text-left transition-colors ${selected ? "ring-1 ring-accent/60" : "hover:border-accent/40"}`}>
      <span className="flex items-center gap-2 text-sm text-muted">
        <MetricIcon id={metric.id} />
        <span className="mr-auto truncate">{metric.label}</span>
        {lv !== "ok" && <span className="size-2 rounded-full" style={{ background: TONE[lv] }} aria-label={al[0]?.message ?? "No valid reading"} />}
      </span>
      <span className="mt-2 flex items-baseline gap-1">
        <span className={`num text-[32px] leading-none font-semibold tracking-tight ${lv === "ok" ? "" : levelColor[lv]}`}>{avg == null ? "—" : (avg * intro).toFixed(metric.decimals)}</span>
        <span className="text-sm text-muted">{metric.unit}</span>
      </span>
      <span className="num mt-1 text-xs text-muted">
        {metric.id === "ppfd" && !inPhotoperiod(snap.now) ? "Night: lights off until 06:00" : `Target ${limits.min}–${limits.max}${unitOf(metric)}`}
      </span>
      <span className="mt-2"><Sparkline data={avgSeries} limits={limits} tone={CHART_TONE[lv]} /></span>
    </button>
  );
}

/** pH and EC of the nutrient solution, each as a ring against its target band. */
function NutrientRing({ snap, node, limits, selected, onSelect }: {
  snap: Snapshot; node: NodeDef; limits: { ph: { min: number; max: number }; ec: { min: number; max: number } };
  selected: MetricId; onSelect: (m: MetricId) => void;
}) {
  const rings = [
    { id: "ec" as const, r: 44, scale: [0, Math.max(3, limits.ec.max * 1.6)] as const },
    { id: "ph" as const, r: 32, scale: [4, 8] as const },
  ];
  const intro = useIntro();
  const C = (r: number) => 2 * Math.PI * r;
  const frac = (v: number, [lo, hi]: readonly [number, number]) => Math.min(1, Math.max(0, (v - lo) / (hi - lo)));
  return (
    <div className="glass col-span-2 flex flex-col rounded-2xl p-3.5 sm:col-span-1">
      <span className="text-sm text-muted">Nutrient solution</span>
      <div className="mt-2 flex items-center gap-3">
        <svg viewBox="0 0 100 100" className="size-[92px] shrink-0 -rotate-90" aria-hidden>
          {rings.map(({ id, r, scale }) => {
            const avg = shedStats(snap.readings, node.id, id).avg;
            const lv = avg == null ? "crit" : levelOfAlerts(alertsFor(snap, node.id, id));
            const lim = limits[id];
            const a = frac(lim.min, scale), b = frac(lim.max, scale), v = avg == null ? 0 : frac(avg, scale) * intro;
            return (
              <g key={id} fill="none" strokeWidth="7">
                <circle cx="50" cy="50" r={r} stroke="var(--chart-track)" />
                <circle cx="50" cy="50" r={r} stroke="var(--accent)" strokeOpacity="0.4" strokeDasharray={`${(b - a) * C(r)} ${C(r)}`} strokeDashoffset={-a * C(r)} />
                <circle cx="50" cy="50" r={r} stroke={CHART_TONE[lv]} strokeWidth="3.4" strokeLinecap="round" strokeDasharray={`${v * C(r)} ${C(r)}`} />
                <circle cx={50 + r * Math.cos(v * 2 * Math.PI)} cy={50 + r * Math.sin(v * 2 * Math.PI)} r="4" fill={CHART_TONE[lv]} stroke="var(--panel-solid)" strokeWidth="1.5" />
              </g>
            );
          })}
        </svg>
        <ul className="min-w-0 flex-1 space-y-2">
          {rings.map(({ id }) => {
            const m = metricOf(id);
            const avg = shedStats(snap.readings, node.id, id).avg;
            const lv = avg == null ? "crit" : levelOfAlerts(alertsFor(snap, node.id, id));
            return (
              <li key={id}>
                <button onClick={() => onSelect(id)} aria-pressed={selected === id} className="w-full rounded-lg px-1.5 py-1 text-left hover:bg-panel2">
                  <span className="flex items-baseline gap-1">
                    <span className="text-xs text-muted">{id === "ec" ? "EC (outer)" : "pH (inner)"}</span>
                  </span>
                  <span className="flex items-baseline gap-1">
                    <span className={`num text-xl font-semibold ${lv === "ok" ? "" : levelColor[lv]}`}>{avg == null ? "—" : (avg * intro).toFixed(m.decimals)}</span>
                    <span className="text-xs text-muted">{m.unit}</span>
                  </span>
                  <span className="num block text-xs whitespace-nowrap text-muted">Target {limits[id].min}–{limits[id].max}</span>
                </button>
              </li>
            );
          })}
        </ul>
      </div>
    </div>
  );
}

function ActuatorPanel({ node, snap, role, act }: { node: NodeDef; snap: Snapshot; role: Role; act: Act }) {
  // Each role only sees the actuators it is allowed to switch (e.g. a crop specialist gets the misting pumps).
  const acts = ACTUATORS.filter((a) => a.node === node.id && can(role, "switch", a));
  if (!acts.length) return null;
  return (
    <Card title="Actuators" right={<span className="text-xs text-muted">Manual switching holds until you return it to auto</span>}>
      <ul className="divide-y divide-line">
        {acts.map((a) => <ActuatorRow key={a.id} def={a} state={snap.actuators.find((x) => x.id === a.id)!} snap={snap} role={role} act={act} />)}
      </ul>
    </Card>
  );
}

function ActuatorRow({ def, state, snap, role, act }: { def: ActuatorDef; state: Snapshot["actuators"][number]; snap: Snapshot; role: Role; act: Act }) {
  // The server re-checks every command; this only decides whether to offer the controls.
  const allowed = can(role, "switch", def);
  const lastCmd = snap.commands.find((c) => c.actuator === def.id && c.status !== "rejected");
  const pending = lastCmd?.status === "sent";
  const send = (action: "on" | "off" | "auto") => act("/api/commands", { actuator: def.id, action }, `${def.label}: ${action === "auto" ? "returned to auto" : `turned ${action}`}`);
  const status = pending ? "Sending…" : state.override ? "Manual hold" : state.source === "ml" ? "ML control" : state.source === "rule" ? "Following rules" : "Auto";
  const why = !state.override && (state.source === "ml" || state.source === "rule") ? state.reason : undefined;

  return (
    <li className="flex items-center gap-3 px-4 py-2.5">
      <span className={`grid size-8 shrink-0 place-items-center rounded-lg ${state.on ? "bg-accentsoft text-accent" : "bg-panel2 text-muted"}`}><ActuatorIcon kind={def.kind} /></span>
      <div className="mr-auto min-w-0">
        <div className="truncate text-sm font-medium">{def.label}</div>
        <div className="text-xs text-muted">{def.id} · <span className={state.override ? "text-warn" : state.source === "ml" ? "text-accent" : ""}>{status}</span></div>
        {why && <div className="truncate text-xs text-muted" title={why}>{why}</div>}
      </div>
      {state.override && allowed && (
        <button onClick={() => send("auto")} className="rounded-full border border-line px-2.5 py-1 text-xs font-medium text-muted hover:text-fg">Return to auto</button>
      )}
      <button role="switch" aria-checked={state.on} aria-label={`${def.label} ${state.on ? "on" : "off"}`} disabled={!allowed}
        title={!allowed ? "Your role cannot switch this actuator" : undefined}
        onClick={() => send(state.on ? "off" : "on")}
        className={`relative h-6 w-11 shrink-0 rounded-full transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${state.on ? "bg-accent" : "bg-track"}`}>
        <span className={`absolute top-0.5 left-0.5 size-5 rounded-full bg-white shadow transition-transform ${state.on ? "translate-x-5" : ""}`} />
      </button>
    </li>
  );
}

// ---- Icons (inline, stroke-only) --------------------------------------------

const Ico = ({ children }: { children: React.ReactNode }) => (
  <svg viewBox="0 0 24 24" className="size-4 shrink-0" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>{children}</svg>
);

function MetricIcon({ id }: { id: MetricId }) {
  switch (id) {
    case "temp": return <Ico><path d="M10 14V5a2 2 0 1 1 4 0v9a4 4 0 1 1-4 0Z" /></Ico>;
    case "humidity": return <Ico><path d="M12 3s6 6.5 6 11a6 6 0 0 1-12 0c0-4.5 6-11 6-11Z" /></Ico>;
    case "ppfd": return <Ico><circle cx="12" cy="12" r="4" /><path d="M12 2v2M12 20v2M2 12h2M20 12h2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" /></Ico>;
    case "co2": return <Ico><path d="M7 18a4 4 0 0 1-.6-8A6 6 0 0 1 18 9a4.5 4.5 0 0 1-1 9H7Z" /></Ico>;
    case "wtemp": return <Ico><path d="M8 13V5a2 2 0 1 1 4 0v8a3.5 3.5 0 1 1-4 0Z" /><path d="M15 8c1.5 0 1.5 1 3 1s1.5-1 3-1M15 13c1.5 0 1.5 1 3 1s1.5-1 3-1" /></Ico>;
    default: return <Ico><circle cx="12" cy="12" r="8" /></Ico>;
  }
}

function ActuatorIcon({ kind }: { kind: ActuatorDef["kind"] }) {
  if (kind === "fan") return <Ico><circle cx="12" cy="12" r="1.5" /><path d="M12 10.5C11 6 13 3 16 4s1 5-2.5 6.5M13.5 12.8c3.4 3 3.2 6.6.2 7.2s-4.2-3.6-2.6-7M10.6 11.6C6.2 12.4 3.5 10.4 4.4 7.6s4.9-1.4 6.6 2" /></Ico>;
  if (kind === "chiller") return <Ico><path d="M12 3v18M5.5 6.5l13 11M18.5 6.5l-13 11M9 4.5 12 7l3-2.5M9 19.5 12 17l3 2.5" /></Ico>;
  if (kind === "light") return <Ico><path d="M9 18h6M10 21h4M12 3a6 6 0 0 0-3.5 10.9c.6.5 1 1.2 1 2.1h5c0-.9.4-1.6 1-2.1A6 6 0 0 0 12 3Z" /></Ico>;
  return <Ico><path d="M12 3s5 5.5 5 9.5a5 5 0 0 1-10 0C7 8.5 12 3 12 3Z" /></Ico>;
}

const Empty = ({ children }: { children: React.ReactNode }) => <p className="px-4 py-8 text-center text-sm text-muted">{children}</p>;

function AlertsTab({ snap, act }: { snap: Snapshot; act: Act }) {
  if (!snap.alerts.length) return <Empty>All readings are within their crop-profile limits.</Empty>;
  return (
    <ul className="divide-y divide-line">
      {snap.alerts.map((a) => (
        <li key={a.id} className={`flex items-center gap-3 px-4 py-2.5 text-sm ${a.acknowledged ? "opacity-60" : ""}`}>
          <span className={`size-2 rounded-full ${a.level === "crit" ? "bg-crit" : "bg-warn"}`} />
          <span className="mr-auto">{a.message}<span className="ml-2 text-xs text-muted">{a.sensor} · since {fmtTime(a.since)}</span></span>
          {a.acknowledged ? <span className="text-xs text-muted">ack by {a.by}</span> : snap.permissions.ack && (
            <button onClick={() => act("/api/alerts", { id: a.id }, "Alert acknowledged")}
              className="rounded-md border border-line px-2.5 py-1 text-xs font-medium enabled:hover:bg-panel2 disabled:opacity-40">Acknowledge</button>
          )}
        </li>
      ))}
    </ul>
  );
}

function CommandsTab({ snap }: { snap: Snapshot }) {
  if (!snap.commands.length) return <Empty>No commands sent yet. Use the actuator controls above.</Empty>;
  return (
    <table className="w-full text-left text-sm">
      <thead className="sticky top-0 bg-panelsolid text-xs text-muted"><tr><th className="px-4 py-2 font-medium">Time</th><th className="font-medium">Actuator</th><th className="font-medium">Command</th><th className="font-medium">By</th><th className="px-4 font-medium">Status</th></tr></thead>
      <tbody className="divide-y divide-line">
        {snap.commands.map((c) => (
          <tr key={c.id}>
            <td className="num px-4 py-2 text-muted">{fmtTime(c.ts)}</td><td>{c.actuator}</td><td className="uppercase">{c.action}</td><td>{c.user}</td>
            <td className="px-4">{c.status === "rejected" ? <Pill tone="crit" >{c.reason}</Pill> : <Pill tone={c.status === "acked" ? "ok" : "muted"}>{c.status === "acked" ? "acknowledged by GW-01" : "sent"}</Pill>}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function AuditTab({ snap }: { snap: Snapshot }) {
  if (!snap.permissions.viewAudit) return <Empty>Your role cannot view the audit log.</Empty>;
  if (!snap.audit.length) return <Empty>No entries yet.</Empty>;
  return (
    <table className="w-full text-left text-sm">
      <thead className="sticky top-0 bg-panelsolid text-xs text-muted"><tr><th className="px-4 py-2 font-medium">Time</th><th className="font-medium">User</th><th className="font-medium">Target</th><th className="font-medium">Action</th><th className="px-4 font-medium">Outcome</th></tr></thead>
      <tbody className="divide-y divide-line">
        {snap.audit.map((a) => (
          <tr key={a.id}>
            <td className="num px-4 py-2 text-muted">{fmtTime(a.ts)}</td><td>{a.user}</td><td>{a.target}</td>
            <td>{a.action}{a.detail && <span className="text-muted"> · {a.detail}</span>}</td>
            <td className="px-4"><Pill tone={a.outcome === "ok" ? "ok" : a.outcome === "denied" ? "crit" : "warn"}>{a.outcome}</Pill></td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function ProfilesTab({ snap, act }: { snap: Snapshot; act: Act }) {
  const [draft, setDraft] = useState<Record<string, { min: string; max: string }>>({});
  const editable = snap.permissions.editProfile;
  return (
    <div>
      {!editable && <p className="border-b border-line px-4 py-2 text-xs text-muted">Read-only: only admins and crop specialists can edit profiles.</p>}
      <table className="w-full text-left text-sm">
        <thead className="sticky top-0 bg-panelsolid text-xs text-muted"><tr><th className="px-4 py-2 font-medium">Shed</th><th className="font-medium">Measurement</th><th className="font-medium">Min</th><th className="font-medium">Max</th><th className="px-4" /></tr></thead>
        <tbody className="divide-y divide-line">
          {NODES.flatMap((n) => METRICS.map((m) => {
            const lim = snap.profiles[n.shed].limits[m.id];
            const key = `${n.shed}.${m.id}`;
            const d = draft[key];
            const dirty = d && (d.min !== String(lim.min) || d.max !== String(lim.max));
            return (
              <tr key={key}>
                <td className="px-4 py-1.5">{n.name} <span className="text-xs text-muted">({snap.profiles[n.shed].crop})</span></td>
                <td>{m.label}{m.unit && <span className="text-xs text-muted"> ({m.unit})</span>}</td>
                {(["min", "max"] as const).map((f) => (
                  <td key={f}>
                    <input type="number" step="any" disabled={!editable} aria-label={`${n.name} ${m.label} ${f}`}
                      value={d?.[f] ?? String(lim[f])}
                      onChange={(e) => setDraft((s) => ({ ...s, [key]: { ...{ min: String(lim.min), max: String(lim.max) }, ...s[key], [f]: e.target.value } }))}
                      className="num w-24 rounded-md border border-line bg-panel2 px-2 py-1 disabled:opacity-60" />
                  </td>
                ))}
                <td className="px-4 text-right">
                  {dirty && (
                    <button onClick={() => { act("/api/profile", { shed: n.shed, metric: m.id, min: Number(d.min), max: Number(d.max) }, "Limits updated"); setDraft((s) => { const x = { ...s }; delete x[key]; return x; }); }}
                      className="rounded-md bg-accent px-2.5 py-1 text-xs font-medium text-bg">Save</button>
                  )}
                </td>
              </tr>
            );
          }))}
        </tbody>
      </table>
    </div>
  );
}
