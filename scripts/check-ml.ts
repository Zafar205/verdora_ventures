// Compares the TypeScript ML layer with reference answers from the Python service.
// Usage: npx tsx scripts/check-ml.ts <fixtures.json> <history rows>
import fs from "node:fs";
import { _internal, DEFAULT_SECTIONS, type SectionCfg, type ShedId } from "../lib/ml/service";
import { CLIMATE, ROOT } from "../lib/ml/features";

const fx = JSON.parse(fs.readFileSync(process.argv[2], "utf8"));
const H = Number(process.argv[3] ?? 18);
const N = 14 * 288;
let worstFeat = 0, worstF: Record<string, number> = {}, textDiff = 0, spDiff = 0, n = 0;
for (const c of fx) {
  const shed: ShedId = c.response.shed;
  const sections: SectionCfg[] = c.sections.map((s: any, i: number) => ({ ...DEFAULT_SECTIONS[shed][i], ...s }));
  const S = c.step - 60 + 1000 * N;
  const frames = sections.map((s) => _internal.frameFor(shed, sections, s, S, H));
  sections.forEach((s, i) => {
    const ref = c.features[s.id];
    const tsF = _internal.lastRowFeatures(frames[i], s.crop, s.stage, c.response.sections[i] ? (c.sections[i] as any).days ?? null : null, _internal.data().profiles);
    for (const [k, v] of Object.entries(ref)) {
      if (k === "days_in_stage") continue;
      const a = tsF[k], b = v as number | null;
      if (b == null && Number.isNaN(a)) continue;
      const d = Math.abs(a - (b ?? NaN)) / Math.max(1, Math.abs(b ?? 0));
      if (!(d < 1e-5)) { if (n < 15) console.log("feature", c.scenario, c.step, s.id, k, a, b); n++; }
      if (Number.isFinite(d)) worstFeat = Math.max(worstFeat, d);
    }
  });
  const { climateF, sectionF, advice } = _internal.stepAdvice(shed, sections, S, true);
  // stepAdvice uses HISTORY_ROWS; redo forecasts with H rows for the comparison
  const cf = _internal.forecastAt(frames[0], sections[0], S, CLIMATE, true);
  const sf = sections.map((s, i) => _internal.forecastAt(frames[i], s, S, ROOT, true));
  const cmp = (name: string, mine: any, ref: any) => {
    const d = Math.abs((mine.value ?? 0) - (ref.forecast_60min ?? 0));
    worstF[name] = Math.max(worstF[name] ?? 0, d);
    const rt = (mine.reasons ?? []).map((r: any) => r.text), rr = ref.reasons ?? [];
    if (JSON.stringify(rt) !== JSON.stringify(rr)) { textDiff++; if (textDiff < 8) console.log("reasons", c.scenario, c.step, name, "\n  ts:", rt, "\n  py:", rr); }
  };
  for (const r of c.response.climate) cmp(r.variable, cf[r.variable], r);
  c.response.sections.forEach((s: any, i: number) => { for (const r of s.setpoints) if (sf[i][r.variable]) cmp(r.variable, sf[i][r.variable], r); });
  // setpoints/advice (recommender independent of history length except current values)
  const mine = [...advice.climate, ...advice.sections.flatMap((s) => s.setpoints)];
  const ref = [...c.response.climate, ...c.response.sections.flatMap((s: any) => s.setpoints)];
  for (const r of ref) {
    const m = mine.find((x) => x.variable === r.variable && (r.variable in climateF || true));
  }
  const refW = c.response.warnings.map((w: any) => w.message).filter((m: string) => !m.startsWith("Night"));
  const myW = advice.warnings.map((w) => w.message);
  if (JSON.stringify(refW) !== JSON.stringify(myW)) { console.log("warnings differ", refW, myW); spDiff++; }
  // compare setpoints by position
  const flatRef = [...c.response.climate.map((r: any) => ["c", r]), ...c.response.sections.flatMap((s: any, i: number) => s.setpoints.map((r: any) => [i, r]))];
  const flatMine = [...advice.climate.map((r) => ["c", r]), ...advice.sections.flatMap((s, i) => s.setpoints.map((r) => [i, r]))];
  flatRef.forEach(([, r]: any, j: number) => {
    const m: any = flatMine[j]?.[1];
    if (!m || Math.abs(m.setpoint - r.setpoint) > 1e-6 || m.advice.split(" Forecast")[0] !== r.advice.split(" Forecast")[0]) {
      spDiff++; if (spDiff < 8) console.log("setpoint", c.scenario, c.step, r.variable, m?.setpoint, r.setpoint, "|", m?.advice, "|", r.advice);
    }
  });
}
console.log({ cases: fx.length, featureMismatches: n, worstFeat, worstForecastAbsDiff: worstF, reasonTextDiffs: textDiff, setpointDiffs: spDiff });
