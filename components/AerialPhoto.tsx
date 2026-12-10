"use client";
// Aerial render of the two sheds (cropped from the revamp mockup), with clickable shed outlines on top.
// The outlines are hand-traced on the 600 x 580 image, so they only line up with this exact picture.
import type { Level, NodeId, Snapshot } from "@/lib/model";

export const PHOTO = { w: 600, h: 580, src: "/sheds/site-aerial.jpg" };

/** Upper shed = AER-01, lower shed = HYD-01 (as labelled in the mockup). Points in image pixels. */
const OUTLINE: Record<NodeId, string> = {
  "AER-01": "30,240 318,22 414,106 414,152 130,372 34,278",
  "HYD-01": "156,394 455,150 556,240 554,278 262,526 160,428",
};

/** Pin spots on each roof (percent of the image). They also cover what is left of the mockup's old pins. */
export const PHOTO_PIN: Record<NodeId, { x: number; y: number; down?: boolean }> = {
  "AER-01": { x: (373 / 600) * 100, y: (93 / 580) * 100, down: true },
  "HYD-01": { x: (441 / 600) * 100, y: (332 / 580) * 100 },
};

const TONE: Record<Level, string> = { ok: "var(--accent)", warn: "var(--warn)", crit: "var(--crit)" };

export default function AerialPhoto({ snap, selected, levels, onSelect }: {
  snap: Snapshot; selected: NodeId; levels: Record<NodeId, Level>; onSelect: (n: NodeId) => void;
}) {
  const on = (id: string) => snap.actuators.find((a) => a.id === id)?.on ?? false;
  return (
    <>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={PHOTO.src} alt="Aerial view of the two glass sheds" className="absolute inset-0 size-full select-none" draggable={false} />
      <svg viewBox={`0 0 ${PHOTO.w} ${PHOTO.h}`} className="absolute inset-0 size-full" aria-label="Sheds">
        <defs>
          <filter id="glow" x="-20%" y="-20%" width="140%" height="140%"><feGaussianBlur stdDeviation="6" /></filter>
        </defs>
        {(Object.keys(OUTLINE) as NodeId[]).map((id) => {
          const tag = id === "AER-01" ? "AER" : "HYD";
          const lit = on(`LGT-${tag}`);
          const lv = levels[id];
          const sel = id === selected;
          return (
            <g key={id} role="button" tabIndex={0} aria-pressed={sel} aria-label={`Show ${id} details`}
              className={`shed-hit photo-shed cursor-pointer ${sel ? "is-selected" : ""}`}
              onClick={() => onSelect(id)}
              onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onSelect(id); } }}>
              {lit && <polygon points={OUTLINE[id]} fill="rgb(255 196 90 / 0.22)" filter="url(#glow)" />}
              <polygon className="shed-fill" points={OUTLINE[id]} />
              <polygon className="shed-edge" points={OUTLINE[id]} fill="none"
                stroke={sel ? "var(--amber)" : lv === "ok" ? "rgb(255 255 255 / 0.55)" : TONE[lv]}
                strokeWidth={sel ? 2.5 : 1.5} strokeLinejoin="round" />
            </g>
          );
        })}
      </svg>
      <span className="pointer-events-none absolute right-2 bottom-1 text-[10px] text-white/70 drop-shadow">Concept render, not a live camera</span>
    </>
  );
}
