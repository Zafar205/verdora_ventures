// Runs the simulated gateway for a day in each mode and reports how often each shed stays inside its crop limits.
// Usage: npx tsx scripts/sim-control.ts [hours]
import { METRICS, NODES, shedStats } from "../lib/model";
const H = Number(process.argv[2] ?? 24);
const realNow = Date.now.bind(Date);
let fake = Date.UTC(2026, 11, 12, 19, 0); // midnight Pakistan time
Date.now = () => fake;
const admin = { role: "admin" as const, name: "sim", id: "sim" } as never;
async function main() {
  const gw = await import("../lib/gateway");
  for (const mode of ["rule", "ml"] as const) {
    fake = Date.UTC(2026, 11, 12 + (mode === "ml" ? 14 : 0), 19, 0); // same replay day (the feed loops every 14 days)
    await gw.setMode(admin, mode);
    const inR: Record<string, [number, number]> = {}; const flips: Record<string, number> = {}; const onT: Record<string, number> = {};
    const prev: Record<string, boolean> = {}; let slow = 0;
    for (let k = 0; k < H * 12; k++) {
      fake += 5 * 60000;
      const t0 = realNow(); const s = await gw.snapshot("admin"); slow = Math.max(slow, realNow() - t0);
      for (const n of NODES) for (const m of METRICS) {
        const { avg } = shedStats(s.readings, n.id, m.id); if (avg == null) continue;
        const lim = s.profiles[n.shed].limits[m.id]; const key = `${n.id}.${m.id}`;
        if (m.id === "ppfd" || m.id === "co2") { const h = (new Date(fake).getUTCHours() + 5) % 24; if (h < 6 || h >= 20) continue; }
        const e = (inR[key] ??= [0, 0]); e[1]++; if (avg >= lim.min && avg <= lim.max) e[0]++;
      }
      for (const a of s.actuators) { if (prev[a.id] !== undefined && prev[a.id] !== a.on) flips[a.id] = (flips[a.id] ?? 0) + 1; prev[a.id] = a.on; if (a.on) onT[a.id] = (onT[a.id] ?? 0) + 1; }
      if (k === 12 * 14) console.log(mode, "sample 14:00 PKT", s.actuators.filter((a) => !a.id.startsWith("WTR")).map((a) => `${a.id}=${a.on ? "on" : "off"}${a.reason ? ` (${a.reason})` : ""}`).join("\n  "));
    }
    console.log(`\n== mode ${mode}: % of 5-min samples inside crop limits (slowest request ${slow} ms)`);
    for (const [k, [a, b]] of Object.entries(inR)) if (!k.endsWith(".co2") && !k.endsWith(".ph") && !k.endsWith(".ec")) console.log(k.padEnd(16), `${Math.round((100 * a) / b)}%`);
    console.log("on-time (samples) / flips:", Object.keys(onT).concat(Object.keys(flips)).filter((v, i, x) => x.indexOf(v) === i).sort().map((id) => `${id} ${onT[id] ?? 0}/${flips[id] ?? 0}`).join(", "));
  }
  const s = await gw.snapshot("admin");
  console.log("\nML audit entries:", s.audit.filter((a) => a.user === "ML controller").slice(0, 6).map((a) => `${a.target} ${a.action}: ${a.detail}`).join("\n  "));
}
main();
