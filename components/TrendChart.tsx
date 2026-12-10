"use client";
import { useEffect, useRef, useState } from "react";
import { POSITIONS, type MetricDef } from "@/lib/model";

export type Pt = [number, number];
export type Series = Record<string, Pt[]>;

const COLORS: Record<string, string> = { A: "var(--chart-a)", M: "var(--chart-b)", B: "var(--chart-c)" };

/** Mean of the valid stations at each sample (NaN when none are valid). */
export function averageSeries(s: Series | undefined): Pt[] {
  const a = s?.A ?? [];
  return a.map(([t], i) => {
    const vals = POSITIONS.map((p) => s?.[p.id]?.[i]?.[1]).filter((v): v is number => v != null && Number.isFinite(v));
    return [t, vals.length ? vals.reduce((x, y) => x + y, 0) / vals.length : NaN];
  });
}

function linePath(pts: Pt[], x: (t: number) => number, y: (v: number) => number) {
  let d = "", pen = false; // break the line across sensor-fault gaps
  for (const [t, v] of pts) {
    if (!Number.isFinite(v)) { pen = false; continue; }
    d += `${pen ? "L" : "M"}${x(t).toFixed(1)},${y(v).toFixed(1)}`;
    pen = true;
  }
  return d;
}

/** Small average-only line with the target band, for the metric cards. It draws itself in when first shown. */
export function Sparkline({ data, limits, tone }: { data: Pt[]; limits: { min: number; max: number }; tone: string }) {
  const W = 160, H = 44;
  const vals = data.map((p) => p[1]).filter(Number.isFinite);
  if (vals.length < 4) return <div className="h-11" />;
  // Scale to the data so short-term movement is visible; the band shows only where it overlaps.
  let lo = Math.min(...vals), hi = Math.max(...vals);
  const pad = Math.max((hi - lo) * 0.25, (limits.max - limits.min) * 0.08, 1e-6); lo -= pad; hi += pad;
  const t0 = data[0][0], t1 = data[data.length - 1][0];
  const x = (t: number) => ((t - t0) / (t1 - t0 || 1)) * W;
  const y = (v: number) => 2 + (1 - (v - lo) / (hi - lo)) * (H - 4);
  const d = linePath(data, x, y);
  const last = [...data].reverse().find((p) => Number.isFinite(p[1]));
  return (
    <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className="h-11 w-full overflow-visible" aria-hidden>
      <rect x={0} width={W} y={y(Math.min(limits.max, hi))} height={Math.max(0, y(Math.max(limits.min, lo)) - y(Math.min(limits.max, hi)))} fill="var(--accent)" className="chart-band" />
      <path d={`${d}L${W},${H}L0,${H}Z`} fill={tone} opacity="0.26" className="fade-in" />
      <path d={d} pathLength={1} fill="none" stroke={tone} strokeWidth="2.2" strokeLinejoin="round" vectorEffect="non-scaling-stroke" className="draw-in" />
      {last && <circle cx={x(last[0])} cy={y(last[1])} r="2.6" fill={tone} className="fade-in-late" />}
    </svg>
  );
}

type View = [number, number]; // visible window as fractions of the 30-minute history
const FULL: View = [0, 1];
const MIN_SPAN = 1 / 30; // one minute

function zoomAround([a, b]: View, factor: number, at: number): View {
  const span = Math.min(1, Math.max(MIN_SPAN, (b - a) * factor));
  const focus = a + (b - a) * at;
  let na = focus - span * at, nb = na + span;
  if (na < 0) { nb -= na; na = 0; }
  if (nb > 1) { na -= nb - 1; nb = 1; }
  return [Math.max(0, na), Math.min(1, nb)];
}

/**
 * The 30-minute station chart. Zoom with the buttons, the mouse wheel or a trackpad pinch;
 * drag to pan; double-click to reset. The y-axis rescales to whatever is in view.
 */
export function TrendChart({ data, metric, limits }: { data: Series | undefined; metric: MetricDef; limits: { min: number; max: number } }) {
  const W = 960, H = 260, L = 54, R = 12, T = 12, B = 26;
  const [view, setView] = useState<View>(FULL);
  const svgRef = useRef<SVGSVGElement>(null);
  const drag = useRef<{ x: number; view: View } | null>(null);

  // Wheel / pinch zoom needs a non-passive listener so the page doesn't scroll at the same time.
  useEffect(() => {
    const el = svgRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const r = el.getBoundingClientRect();
      const at = Math.min(1, Math.max(0, ((e.clientX - r.left) / r.width * W - L) / (W - L - R)));
      const factor = Math.exp(e.deltaY * (e.ctrlKey ? 0.01 : 0.0025));
      setView((v) => zoomAround(v, factor, at));
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  });

  const all = data ? POSITIONS.flatMap((p) => data[p.id] ?? []) : [];
  if (!data || all.filter((p) => Number.isFinite(p[1])).length < 6) return <div className="grid h-[260px] place-items-center text-sm text-muted">Collecting data…</div>;

  const T0 = data.A[0][0], T1 = data.A[data.A.length - 1][0], span = T1 - T0 || 1;
  const t0 = T0 + view[0] * span, t1 = T0 + view[1] * span;
  const zoomed = view[1] - view[0] < 0.999;
  const visible = all.filter(([t, v]) => t >= t0 && t <= t1 && Number.isFinite(v)).map((p) => p[1]);
  const vals = visible.length ? visible : all.map((p) => p[1]).filter(Number.isFinite);

  // Full view keeps the target band in frame; zoomed views fit the data so small changes are readable.
  let lo = Math.min(...vals, ...(zoomed ? [] : [limits.min])), hi = Math.max(...vals, ...(zoomed ? [] : [limits.max]));
  const pad = (hi - lo) * 0.1 || Math.max(Math.abs(hi) * 0.01, 0.01);
  lo -= pad; hi += pad;
  const x = (t: number) => L + ((t - t0) / (t1 - t0 || 1)) * (W - L - R);
  const y = (v: number) => T + (1 - (v - lo) / (hi - lo)) * (H - T - B);
  const fmt = (n: number) => n.toFixed(hi - lo < 1 ? metric.decimals + 1 : metric.decimals);
  const ticks = Array.from({ length: 5 }, (_, i) => lo + ((hi - lo) * i) / 4);
  const xticks = Array.from({ length: 5 }, (_, i) => t0 + ((t1 - t0) * i) / 4);
  const ago = (t: number) => { const m = (T1 - t) / 60000; return m < 0.05 ? "now" : m < 10 ? `−${m.toFixed(1)} min` : `−${Math.round(m)} min`; };
  const clip = `clip-${metric.id}`;
  const windowMin = ((t1 - t0) / 60000);

  const onPointerDown = (e: React.PointerEvent) => { drag.current = { x: e.clientX, view }; (e.target as Element).setPointerCapture?.(e.pointerId); };
  const onPointerMove = (e: React.PointerEvent) => {
    const d = drag.current; const el = svgRef.current;
    if (!d || !el) return;
    const r = el.getBoundingClientRect();
    const frac = ((e.clientX - d.x) / r.width) * W / (W - L - R) * (d.view[1] - d.view[0]);
    let a = d.view[0] - frac, b = d.view[1] - frac;
    if (a < 0) { b -= a; a = 0; }
    if (b > 1) { a -= b - 1; b = 1; }
    setView([a, b]);
  };
  const endDrag = () => { drag.current = null; };

  const btn = "grid size-7 place-items-center rounded-full border border-line bg-panel2 text-muted transition-colors hover:text-fg disabled:opacity-40";

  return (
    <div className="plot-light rounded-xl p-3">
      <div className="mb-2 flex flex-wrap items-center gap-x-4 gap-y-2 text-xs text-muted">
        {POSITIONS.map((p) => (
          <span key={p.id} className="flex items-center gap-1.5">
            <span className="h-0.5 w-4 rounded" style={{ background: COLORS[p.id] }} />{p.label}
          </span>
        ))}
        <span className="flex items-center gap-1.5"><span className="h-2.5 w-4 rounded-sm bg-accent/15" />target range</span>
        <span className="ml-auto flex items-center gap-1.5">
          <span className="num mr-1">{zoomed ? `${windowMin < 10 ? windowMin.toFixed(1) : Math.round(windowMin)} min in view` : "30 min"}</span>
          <button className={btn} aria-label="Zoom out" disabled={!zoomed} onClick={() => setView((v) => zoomAround(v, 2, 0.5))}>−</button>
          <button className={btn} aria-label="Zoom in" disabled={view[1] - view[0] <= MIN_SPAN + 1e-6} onClick={() => setView((v) => zoomAround(v, 0.5, 0.5))}>+</button>
          <button className={`${btn} w-auto px-2.5`} disabled={!zoomed} onClick={() => setView(FULL)}>Reset</button>
        </span>
      </div>
      <svg ref={svgRef} viewBox={`0 0 ${W} ${H}`} className={`w-full touch-none select-none ${zoomed ? "cursor-grab active:cursor-grabbing" : "cursor-zoom-in"}`}
        role="img" aria-label={`${metric.label} at three stations, ${Math.round(windowMin)} minutes in view`}
        onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={endDrag} onPointerCancel={endDrag} onDoubleClick={() => setView(FULL)}>
        <defs><clipPath id={clip}><rect x={L} y={0} width={W - L - R} height={H - B} /></clipPath></defs>
        <rect x={L} y={T} width={W - L - R} height={H - T - B} rx="6" fill="var(--chart-surface)" />
        <rect x={L} width={W - L - R} y={y(Math.min(limits.max, hi))} height={Math.max(0, y(Math.max(limits.min, lo)) - y(Math.min(limits.max, hi)))} fill="var(--accent)" className="chart-band" />
        {ticks.map((v, i) => (
          <g key={i}>
            <line x1={L} x2={W - R} y1={y(v)} y2={y(v)} stroke="var(--chart-grid)" />
            <text x={L - 8} y={y(v) + 4} textAnchor="end" fontSize="12" fill="var(--chart-text)" className="num">{fmt(v)}</text>
          </g>
        ))}
        {[limits.min, limits.max].filter((v) => v > lo && v < hi).map((v, i) => (
          <line key={i} x1={L} x2={W - R} y1={y(v)} y2={y(v)} stroke="var(--chart-ok)" strokeOpacity="0.85" strokeDasharray="3 5" />
        ))}
        <g clipPath={`url(#${clip})`}>
          {POSITIONS.map((p) => (
            <path key={p.id} d={linePath(data[p.id], x, y)} pathLength={1} fill="none" stroke={COLORS[p.id]} strokeWidth="2.6" strokeLinejoin="round" strokeLinecap="round" className="draw-in" />
          ))}
        </g>
        {xticks.map((t, i) => (
          <text key={i} x={x(t)} y={H - 6} textAnchor={i === 0 ? "start" : i === 4 ? "end" : "middle"} fontSize="12" fill="var(--chart-text)">{ago(t)}</text>
        ))}
      </svg>
      <p className="mt-1 text-xs text-muted">Scroll or pinch on the chart to zoom, drag to pan, double-click to reset.</p>
    </div>
  );
}
