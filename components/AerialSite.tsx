"use client";
// Bird's-eye site plan of the two sheds at Thatta: a drawn, schematic top-down view (not to scale).
// Roofs are drawn translucent so the tower and bucket rows show through, and the actuators light up live:
// row pumps glow blue, grow lights wash the shed amber, fans spin, chillers glow cyan.
import type { Level, NodeId, Snapshot } from "@/lib/model";

/** Stage is 1600 x 1200 (4:3), drawn whole inside the map panel. Shed rectangles in stage units. */
export const STAGE = { w: 1600, h: 1200 };
export const SHED_BOX: Record<NodeId, { x: number; y: number; w: number; h: number }> = {
  "AER-01": { x: 190, y: 230, w: 500, h: 700 },
  "HYD-01": { x: 910, y: 230, w: 500, h: 700 },
};

const TONE: Record<Level, string> = { ok: "var(--accent)", warn: "var(--warn)", crit: "var(--crit)" };

export default function AerialSite({ snap, selected, levels, onSelect }: {
  snap: Snapshot; selected: NodeId; levels: Record<NodeId, Level>; onSelect: (n: NodeId) => void;
}) {
  const on = (id: string) => snap.actuators.find((a) => a.id === id)?.on ?? false;
  const tag = (n: NodeId) => (n === "AER-01" ? "AER" : "HYD");

  return (
    <svg viewBox="0 0 1600 1200" preserveAspectRatio="xMidYMid meet" className="aerial size-full overflow-visible" role="img"
      aria-label="Bird's-eye site plan of the aeroponic shed (left) and the hydroponic shed (right)">
      <defs>
        <pattern id="sand" width="22" height="22" patternUnits="userSpaceOnUse" patternTransform="rotate(18)">
          <circle cx="4" cy="6" r="1.1" fill="var(--site-grain)" />
          <circle cx="15" cy="16" r="0.8" fill="var(--site-grain)" />
        </pattern>
        <pattern id="panels" width="38" height="10" patternUnits="userSpaceOnUse">
          <line x1="0" y1="0" x2="0" y2="10" stroke="var(--site-frame)" strokeWidth="1.4" />
        </pattern>
        <radialGradient id="tree" cx="40%" cy="35%" r="70%">
          <stop offset="0%" stopColor="var(--site-tree-hi)" />
          <stop offset="100%" stopColor="var(--site-tree)" />
        </radialGradient>
        <linearGradient id="tank" x1="0" x2="0" y1="0" y2="1">
          <stop offset="0%" stopColor="#6f9fd8" />
          <stop offset="100%" stopColor="#2f5f9e" />
        </linearGradient>
        <filter id="soft" x="-30%" y="-30%" width="160%" height="160%"><feGaussianBlur stdDeviation="10" /></filter>
        <filter id="shadow" x="-10%" y="-10%" width="130%" height="130%"><feDropShadow dx="10" dy="14" stdDeviation="10" floodColor="#000" floodOpacity="0.35" /></filter>
      </defs>

      {/* Ground, access track and the plot boundary */}
      <rect x="-800" y="-800" width="3200" height="2800" fill="url(#sand)" />
      <path d="M-800 1060 C 400 1030, 1200 1090, 2400 1050 L2400 1130 C 1200 1160, 400 1110, -800 1140 Z" fill="var(--site-track)" />
      <rect x="60" y="60" width="1480" height="1100" rx="18" fill="none" stroke="var(--site-frame)" strokeDasharray="10 10" opacity="0.5" />

      {/* Water tanks between the sheds */}
      <g filter="url(#shadow)">
        {[[735, 720], [800, 720], [735, 800], [800, 800], [767, 880]].map(([x, y], i) => (
          <g key={i}>
            <rect x={x} y={y} width="56" height="68" rx="26" fill="url(#tank)" />
            <ellipse cx={x + 28} cy={y + 18} rx="18" ry="8" fill="#9ec3ee" opacity="0.6" />
          </g>
        ))}
      </g>
      <text x="795" y="705" textAnchor="middle" className="aerial-label">Water tanks</text>

      {/* Gateway GW-01 between the sheds */}
      <g transform="translate(800 420)">
        <rect x="-22" y="-16" width="44" height="32" rx="6" fill="var(--panel-solid)" stroke="var(--info)" strokeWidth="2" />
        <path d="M-8 -2a12 12 0 0 1 16 0M-4 3a6 6 0 0 1 8 0" stroke="var(--info)" strokeWidth="2" fill="none" strokeLinecap="round" />
        <circle r="1.8" cy="7" fill="var(--info)" />
        <text y="38" textAnchor="middle" className="aerial-label">GW-01</text>
      </g>

      {(["AER-01", "HYD-01"] as NodeId[]).map((n) => {
        const b = SHED_BOX[n];
        const t = tag(n);
        const sel = selected === n;
        const lamp = on(`LGT-${t}`), fan = on(`FAN-${t}`), chill = on(`CHL-${t}`);
        const rows = ([1, 2, 3] as const).map((r) => on(`WTR-${t}-R${r}`));
        const rowX = [b.x + b.w * 0.2, b.x + b.w * 0.5, b.x + b.w * 0.8];
        const lv = levels[n];
        return (
          <g key={n} className={`shed-hit cursor-pointer ${sel ? "is-selected" : ""}`} onClick={() => onSelect(n)}
            role="button" tabIndex={0} aria-pressed={sel}
            aria-label={`${n === "AER-01" ? "Aeroponic shed" : "Hydroponic shed"}: show details`}
            onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onSelect(n); } }}>
            {/* footprint + shadow */}
            <rect x={b.x} y={b.y} width={b.w} height={b.h} rx="6" fill="var(--site-floor)" filter="url(#shadow)" />
            {/* interior */}
            {n === "AER-01"
              ? rowX.map((x, r) => (
                  <g key={r}>
                    {rows[r] && <rect x={x - 30} y={b.y + 40} width="60" height={b.h - 80} rx="30" fill="var(--info)" opacity="0.28" filter="url(#soft)" />}
                    <line x1={x} x2={x} y1={b.y + 40} y2={b.y + b.h - 40} stroke={rows[r] ? "var(--info)" : "var(--site-pipe)"} strokeWidth="3" opacity="0.8" />
                    {Array.from({ length: 10 }, (_, k) => (
                      <g key={k} transform={`translate(${x} ${b.y + 75 + k * 61})`}>
                        <circle r="17" fill="var(--site-tower)" stroke="var(--site-frame)" strokeWidth="1.5" />
                        {[0, 60, 120, 180, 240, 300].map((a) => <circle key={a} cx={11 * Math.cos((a * Math.PI) / 180)} cy={11 * Math.sin((a * Math.PI) / 180)} r="4.2" fill="var(--site-leaf)" />)}
                        <circle r="4" fill="var(--site-leaf-hi)" />
                      </g>
                    ))}
                  </g>
                ))
              : rowX.map((x, r) => (
                  <g key={r}>
                    {rows[r] && <rect x={x - 34} y={b.y + 40} width="68" height={b.h - 80} rx="20" fill="var(--info)" opacity="0.28" filter="url(#soft)" />}
                    <rect x={x - 22} y={b.y + 40} width="44" height={b.h - 80} rx="4" fill="none" stroke={rows[r] ? "var(--info)" : "var(--site-pipe)"} strokeWidth="2" opacity="0.7" />
                    {Array.from({ length: 14 }, (_, k) => (
                      <g key={k} transform={`translate(${x} ${b.y + 64 + k * 44})`}>
                        <rect x="-13" y="-13" width="26" height="26" rx="5" fill="var(--site-bucket)" />
                        <circle r="10" fill={r === 1 ? "var(--site-leaf-alt)" : "var(--site-leaf)"} />
                        <circle cx={r === 1 ? 3 : -3} cy="-2" r="3.2" fill={r === 1 ? "#d9a53a" : "#e0604c"} />
                      </g>
                    ))}
                  </g>
                ))}
            {/* grow-light wash */}
            {lamp && <rect x={b.x + 10} y={b.y + 10} width={b.w - 20} height={b.h - 20} fill="var(--amber)" opacity="0.18" filter="url(#soft)" />}
            {/* translucent polycarbonate roof: two slopes with a ridge along the long axis */}
            <rect x={b.x} y={b.y} width={b.w / 2} height={b.h} fill="var(--site-roof-a)" />
            <rect x={b.x + b.w / 2} y={b.y} width={b.w / 2} height={b.h} fill="var(--site-roof-b)" />
            <rect x={b.x} y={b.y} width={b.w} height={b.h} fill="url(#panels)" opacity="0.6" />
            {Array.from({ length: 9 }, (_, k) => <line key={k} x1={b.x} x2={b.x + b.w} y1={b.y + ((k + 1) * b.h) / 10} y2={b.y + ((k + 1) * b.h) / 10} stroke="var(--site-frame)" strokeWidth="1.5" opacity="0.7" />)}
            <line x1={b.x + b.w / 2} x2={b.x + b.w / 2} y1={b.y} y2={b.y + b.h} stroke="var(--site-ridge)" strokeWidth="4" />
            {/* hover / focus highlight, then outline: selection + alert level */}
            <rect className="shed-hover" x={b.x - 8} y={b.y - 8} width={b.w + 16} height={b.h + 16} rx="12" fill="none" stroke="var(--amber)" strokeWidth="3" />
            <rect x={b.x} y={b.y} width={b.w} height={b.h} rx="6" fill="none" stroke={sel ? "var(--amber)" : TONE[lv]} strokeWidth={sel ? 5 : 2.5} opacity={sel ? 1 : 0.7} />
            {/* exhaust fans in the front gable */}
            {[b.x + b.w * 0.3, b.x + b.w * 0.7].map((fx, i) => (
              <g key={i} transform={`translate(${fx} ${b.y + b.h + 2})`}>
                <rect x="-26" y="-6" width="52" height="22" rx="3" fill="var(--panel-solid)" stroke="var(--site-frame)" />
                <g transform="translate(0 5)"><g className={fan ? "fan-spin" : ""}>
                  {[0, 120, 240].map((a) => <ellipse key={a} rx="3" ry="8" transform={`rotate(${a}) translate(0 -5)`} fill={fan ? "var(--accent)" : "var(--muted)"} />)}
                </g></g>
              </g>
            ))}
            {/* reservoir + water chiller at the side of the shed */}
            <g transform={`translate(${n === "AER-01" ? b.x - 70 : b.x + b.w + 70} ${b.y + b.h - 70})`}>
              {chill && <circle r="48" fill="#5fd3e8" opacity="0.35" filter="url(#soft)" />}
              <rect x="-30" y="-30" width="60" height="60" rx="10" fill="var(--panel-solid)" stroke={chill ? "#5fd3e8" : "var(--site-frame)"} strokeWidth="2.5" />
              <path d="M0 -17V17M-15 -8.5 15 8.5M15 -8.5 -15 8.5" stroke={chill ? "#5fd3e8" : "var(--muted)"} strokeWidth="2.5" strokeLinecap="round" />
              <text y="50" textAnchor="middle" className="aerial-label">Chiller{chill ? " · on" : ""}</text>
            </g>
            <text x={b.x + b.w / 2} y={b.y + b.h + 50} textAnchor="middle" className="aerial-label">
              {n === "AER-01" ? "Aeroponic towers · 3 rows" : "Dutch buckets · rows 1–3"}
            </text>
          </g>
        );
      })}

      {/* compass + honesty note */}
      <g transform="translate(1490 1000)" opacity="0.8">
        <circle r="22" fill="var(--panel-solid)" stroke="var(--site-frame)" />
        <path d="M0 -15 6 4 0 0 -6 4Z" fill="var(--amber)" />
        <text y="-28" textAnchor="middle" className="aerial-label">N</text>
      </g>
      <text x="1540" y="1185" textAnchor="end" className="aerial-label" opacity="0.8">Schematic plan, not to scale · north assumed</text>
    </svg>
  );
}

/** Pin positions (percent of the stage) at each shed's roof centre. */
export const AERIAL_PIN = Object.fromEntries(
  Object.entries(SHED_BOX).map(([id, b]) => [id, { x: ((b.x + b.w / 2) / 1600) * 100, y: ((b.y + b.h * 0.45) / 1200) * 100 }]),
) as Record<NodeId, { x: number; y: number }>;

