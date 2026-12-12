// Simulated GW-01 + backend. Everything the dashboard needs goes through the
// exported functions here, so replacing the simulator with AWS IoT Core means
// re-implementing this module (see README, "Going live").
import {
  ACTUATORS,
  METRICS,
  MIN_SWITCH_INTERVAL_S,
  NODES,
  POSITIONS,
  inPhotoperiod,
  SENSORS,
  metricOf,
  sensorKey,
  shedStats,
  type ActuatorState,
  type AlertItem,
  type AuditEntry,
  type CommandRecord,
  type MetricId,
  type OperatingMode,
  type Pos,
  type Profiles,
  type Reading,
  type Actor,
  type Role,
  type Shed,
  type Snapshot,
} from "./model";
import { withState } from "./db";
import { rangeOverrides } from "./crops";
import { can, permissionsFor } from "./rbac";
import { CROPS, DEFAULT_SECTIONS, STEP_MS as DATA_STEP_MS, _internal, advise, climateUnit, replayValue, stepOf, unitForCrop, type MlAdvice, type SectionCfg, type ShedId } from "./ml/service";
import { LOCAL_OFFSET_MIN, PROFILE_NAME } from "./ml/features";
import { LIGHT_HOURS } from "./ml/recommender";
import { planIrrigation, type IrrigationPlan } from "./ml/irrigation";
import fs from "node:fs";
import path from "node:path";

const STEP_MS = 5000;
const HISTORY_LEN = 360; // 30 min at 5 s
const ACK_DELAY_MS = 900;

interface Store {
  t: number; // last simulated time
  boot: number;
  mode: OperatingMode;
  shed: Record<Shed, Record<MetricId, number>>; // true shed-level state
  readings: Record<string, Reading>;
  history: Record<string, [number, number][]>;
  actuators: ActuatorState[];
  commands: CommandRecord[];
  alerts: Map<string, AlertItem>;
  audit: AuditEntry[];
  profiles: Profiles;
  seq: number;
  /** Crop sections per shed; the ML layer and the alert limits follow them. */
  sections: Record<Shed, SectionCfg[]>;
  /** What the actuators add on top of the recorded feed (fan cools, chiller cools the water, LED adds light). */
  offsets: Record<Shed, Record<string, number>>;
  offsetLog: Record<Shed, Map<number, Record<string, number>>>;
}

/**
 * What is persisted (Postgres row "gateway"). Readings, history and the ML offset log are derived data: they are
 * rebuilt on every request, so a request on any serverless instance sees the same control state.
 */
interface Saved {
  t: number; boot: number; savedAt: number;
  mode: OperatingMode;
  actuators: ActuatorState[];
  commands: CommandRecord[];
  alerts: AlertItem[];
  audit: AuditEntry[];
  profiles: Profiles;
  seq: number;
  sections: Record<Shed, SectionCfg[]>;
  offsets: Record<Shed, Record<string, number>>;
  /** Actuator offsets per 5-minute data step, for the ML window (one day). Older saves don't have it. */
  offsetLog?: Record<Shed, [number, Record<string, number>][]>;
}

/** Data steps of actuator history kept: the ML layer reads one day (289 steps) of readings. */
const OFFSET_LOG_STEPS = 300;

/** Longest gap we replay after idle time (83 min); older history is simply skipped. */
const MAX_CATCHUP = 1000;
const RESAVE_MS = 30_000; // refresh the saved clock at least this often so replays stay short

const rnd = (a = 1) => (Math.random() - 0.5) * 2 * a;

// Each station sees the shed slightly differently (ends vs. middle).
const OFFSET: Record<Pos, Partial<Record<MetricId, number>>> = {
  A: { temp: 0.6, humidity: -2, co2: -12, ph: 0.03, ec: -0.02, wtemp: 0.2 },
  M: {},
  B: { temp: -0.6, humidity: 2, co2: 12, ph: -0.03, ec: 0.02, wtemp: -0.2 },
};

// Light varies proportionally (never negative at night).
const LIGHT_FACTOR: Record<Pos, number> = { A: 1.06, M: 1, B: 0.94 };


// Readings replay the recorded synthetic_v2 feed (hydro_ml), looped and aligned to Pakistan time of day,
// so the dashboard and the ML layer see the same data and the demo runs with no laptop or Python.
const COL: Record<MetricId, string> = {
  temp: "air_temperature_c", humidity: "relative_humidity_pct", ppfd: "ppfd", co2: "co2_ppm",
  ph: "ph", ec: "ec_ms_cm", wtemp: "water_temperature_c",
};
const ROOT_METRICS: MetricId[] = ["ph", "ec", "wtemp"];

type CropProfiles = Record<string, Record<string, Record<string, { min: number; max: number }>>>;
let cropProfiles: CropProfiles | null = null;
const loadCropProfiles = () =>
  (cropProfiles ??= JSON.parse(fs.readFileSync(path.join(process.cwd(), "ml-data", "profiles.json"), "utf8")) as CropProfiles);

/** Edits made on the Crop profiles page (`crop|stage|column` → range); set for the duration of each request. */
let overrides: Record<string, { min: number; max: number }> = {};
const rangeOf = (crop: string, stage: string, col: string) => overrides[`${crop}|${stage}|${col}`] ?? loadCropProfiles()[crop]?.[stage]?.[col];

/** Alert limits for a shed from Verdora's crop sheet: climate where every section's range overlaps, root zone of the first section. */
function profileFor(sections: SectionCfg[]): Profiles[Shed] {
  const ranges = (sec: SectionCfg, m: MetricId) => rangeOf(PROFILE_NAME[sec.crop] ?? sec.crop, sec.stage, COL[m]);
  const limits = {} as Profiles[Shed]["limits"];
  for (const mt of METRICS) {
    const rs = (ROOT_METRICS.includes(mt.id) ? [sections[0]] : sections).map((x) => ranges(x, mt.id)).filter(Boolean) as { min: number; max: number }[];
    if (!rs.length) { limits[mt.id] = { ...mt.limits }; continue; }
    let lo = Math.max(...rs.map((r) => r.min)), hi = Math.min(...rs.map((r) => r.max));
    if (lo >= hi) { lo = Math.min(...rs.map((r) => r.min)); hi = Math.max(...rs.map((r) => r.max)); } // no overlap: the ML panel warns
    limits[mt.id] = { min: lo, max: hi };
  }
  const crops = [...new Set(sections.map((x) => CROPS[x.crop]?.label ?? x.crop))];
  const stages = [...new Set(sections.map((x) => x.stage))];
  return { crop: crops.join(" & "), stage: stages.map((x) => x[0].toUpperCase() + x.slice(1)).join(" / "), limits };
}

function defaultProfiles(sections: Record<Shed, SectionCfg[]>): Profiles {
  return { aeroponic: profileFor(sections.aeroponic), hydroponic: profileFor(sections.hydroponic) };
}

/** Recorded value for a shed metric at time t, interpolated between the 5-minute rows. */
function recorded(shed: Shed, sections: SectionCfg[], m: MetricId, t: number) {
  // Climate is the shed's own recording; the root zone is the first section's (its crop's recording), as the ML layer uses.
  const unit = ROOT_METRICS.includes(m) ? sections[0].unit : climateUnit(shed);
  const step = stepOf(t), frac = (t - step * DATA_STEP_MS) / DATA_STEP_MS;
  const a = replayValue(unit, COL[m], step), b = replayValue(unit, COL[m], step + 1);
  return a + (b - a) * frac;
}

function hydrate(saved: Saved | null, now: number): Store {
  const sections = saved?.sections ?? { aeroponic: DEFAULT_SECTIONS.aeroponic.map((x) => ({ ...x })), hydroponic: DEFAULT_SECTIONS.hydroponic.map((x) => ({ ...x })) };
  const zero = () => ({ temp: 0, humidity: 0, ppfd: 0, co2: 0, ph: 0, ec: 0, wtemp: 0 });
  const st: Store = {
    t: 0,
    boot: saved?.boot ?? now,
    mode: saved?.mode ?? "ml",
    shed: { aeroponic: zero(), hydroponic: zero() },
    readings: {},
    history: Object.fromEntries(SENSORS.map((x) => [x.key, []])),
    actuators: saved?.actuators ?? ACTUATORS.map((a) => ({ id: a.id, on: false, override: false, lastChange: now - (HISTORY_LEN + 10) * STEP_MS, source: "boot" })),
    commands: saved?.commands ?? [],
    alerts: new Map((saved?.alerts ?? []).map((a) => [a.id, a])),
    audit: saved?.audit ?? [],
    profiles: saved?.profiles ?? defaultProfiles(sections),
    seq: saved?.seq ?? 1,
    sections,
    offsets: saved ? structuredClone(saved.offsets) : { aeroponic: {}, hydroponic: {} },
    offsetLog: {
      aeroponic: new Map(saved?.offsetLog?.aeroponic ?? []),
      hydroponic: new Map(saved?.offsetLog?.hydroponic ?? []),
    },
  };
  // Each section replays its own crop's recording (older saves kept the default row's recording after a crop change).
  for (const sh of ["aeroponic", "hydroponic"] as Shed[]) for (const sec of st.sections[sh]) sec.unit = unitForCrop(sec.crop, sec.unit);
  // Rebuild the last 30 minutes quietly (no rules, no alerts, no audit) with the saved actuator states, so charts
  // and the ML window are populated; then continue for real from where the saved state left off.
  const startT = saved ? Math.max(saved.t, now - MAX_CATCHUP * STEP_MS) : now;
  let bt = startT - HISTORY_LEN * STEP_MS;
  for (let i = 0; i < HISTORY_LEN; i++) { bt += STEP_MS; step(st, bt, true); }
  st.t = startT;
  return st;
}

const toSaved = (st: Store): Saved => ({
  t: st.t, boot: st.boot, savedAt: Date.now(), mode: st.mode, actuators: st.actuators, commands: st.commands,
  alerts: [...st.alerts.values()], audit: st.audit, profiles: st.profiles, seq: st.seq, sections: st.sections, offsets: st.offsets,
  offsetLog: { aeroponic: [...st.offsetLog.aeroponic], hydroponic: [...st.offsetLog.hydroponic] },
});
/** Everything except the fast-moving clock, the decaying offsets and their log: a change here must be written back. */
const signature = (s: Saved) => JSON.stringify({ ...s, t: 0, savedAt: 0, offsets: 0, offsetLog: 0 });

/** Rounded, non-zero offsets only, so a day of history stays small in the saved state. */
function compactOffsets(o: Record<string, number>) {
  const out: Record<string, number> = {};
  for (const [k, v] of Object.entries(o)) if (Math.abs(v) > 0.005) out[k] = Number(v.toFixed(3));
  return out;
}

/**
 * Loads the saved control state under a lock, catches the simulation up to now, runs `fn`, and saves the result when
 * something changed (or the saved clock got old). Every public function below goes through this.
 */
async function run<R>(fn: (st: Store, now: number) => R): Promise<R> {
  const ov = await rangeOverrides();
  return withState<Saved, R>("gateway", (saved) => {
    overrides = ov;
    const now = Date.now();
    const st = hydrate(saved, now);
    advance(st, now);
    const result = fn(st, now);
    const next = toSaved(st);
    const dirty = !saved || signature(next) !== signature(saved) || now - saved.savedAt > RESAVE_MS;
    return { next: dirty ? next : null, result };
  });
}

const isOn = (st: Store, id: string) => st.actuators.find((a) => a.id === id)!.on;

// ---- physics + local rules -------------------------------------------------

function step(st: Store, t: number, quiet = false) {
  for (const node of NODES) {
    const v = st.shed[node.shed];
    const tag = node.shed === "aeroponic" ? "AER" : "HYD";
    const fan = isOn(st, `FAN-${tag}`);
    const lamp = isOn(st, `LGT-${tag}`);
    const chiller = isOn(st, `CHL-${tag}`);
    const o = st.offsets[node.shed];
    const decay = (k: string, r: number) => { o[k] = (o[k] ?? 0) * r; };
    // The fan pulls air temperature and humidity down; the chiller pulls the reservoir down; both relax back when off.
    // The quiet rebuild in hydrate() replays history with the saved offsets held fixed: letting the physics run there
    // would pile 30 minutes of fan or chiller effect onto the readings on every request.
    if (!quiet) {
      if (fan) { o.air_temperature_c = Math.max(-4, (o.air_temperature_c ?? 0) - 0.01); o.relative_humidity_pct = Math.max(-12, (o.relative_humidity_pct ?? 0) - 0.03); }
      else { decay("air_temperature_c", 0.995); decay("relative_humidity_pct", 0.995); }
      if (chiller) o.water_temperature_c = Math.max(-10, (o.water_temperature_c ?? 0) - 0.006);
      else decay("water_temperature_c", 0.998);
    }
    o.ppfd = lamp ? LAMP_PPFD : 0; // the LED bar adds ~120 µmol/m²/s
    const log = st.offsetLog[node.shed];
    // The quiet rebuild shows each past step with the actuator effect that was logged for it, so the station charts,
    // the ML chart and the forecaster's inputs all see the same history. Only live steps write the log.
    const eff = quiet ? (log.get(stepOf(t)) ?? o) : o;
    if (!quiet) {
      log.set(stepOf(t), compactOffsets(o));
      while (log.size > OFFSET_LOG_STEPS) log.delete(log.keys().next().value!);
    }

    for (const mt of METRICS) v[mt.id] = recorded(node.shed, st.sections[node.shed], mt.id, t) + (eff[COL[mt.id]] ?? 0);

    // Sensing + validity check (what the node does before publishing).
    for (const mt of METRICS) {
      for (const pos of POSITIONS) {
        const key = sensorKey(node.id, pos.id, mt.id);
        const base = mt.id === "ppfd" ? v.ppfd * LIGHT_FACTOR[pos.id] : v[mt.id] + (OFFSET[pos.id][mt.id] ?? 0);
        const raw = Math.max(0, base + rnd(mt.noise));
        const ok = raw >= mt.valid[0] && raw <= mt.valid[1];
        st.readings[key] = { value: ok ? raw : null, ts: t, fault: !ok };
        const h = st.history[key];
        h.push([t, ok ? +raw.toFixed(mt.decimals + 1) : NaN]);
        if (h.length > HISTORY_LEN) h.shift();
      }
    }
  }

  if (quiet) return;
  runRules(st, t);
  updateAlerts(st, t);
}

function drive(st: Store, id: string, on: boolean, t: number, source: ActuatorState["source"], reason?: string) {
  const a = st.actuators.find((x) => x.id === id)!;
  if (a.on === on) return;
  if ((t - a.lastChange) / 1000 < MIN_SWITCH_INTERVAL_S) return; // switching protection
  a.on = on;
  a.lastChange = t;
  a.source = source;
  a.reason = reason;
  // Pumps cycle all day; only the climate actuators go to the audit log, so it stays readable.
  if (reason && source === "ml" && !id.startsWith("WTR-")) {
    pushAudit(st, { ts: t, user: "ML controller", role: "admin", category: "control", target: id, action: `ML ${on ? "on" : "off"}`, outcome: "ok", detail: reason });
  }
}

function runRules(st: Store, t: number) {
  if (st.mode === "manual") return; // only people switch actuators
  const free = (id: string) => !st.actuators.find((a) => a.id === id)!.override;

  for (const node of NODES) {
    const tag = node.shed === "aeroponic" ? "AER" : "HYD";
    const lim = st.profiles[node.shed].limits;
    // Rules act on the average of the valid stations, as in the design report.
    const avg = (m: MetricId) => shedStats(st.readings, node.id, m).avg;
    const temp = avg("temp"), rh = avg("humidity"), ppfd = avg("ppfd"), wtemp = avg("wtemp");
    // ML mode: the ML setpoints, 1-hour forecasts and irrigation plans drive the actuators. If the ML layer has no
    // answer (e.g. missing data), this shed falls back to the fixed rules below.
    const ml = st.mode === "ml" ? mlTargets(st, node.shed, t) : null;
    if (ml) { mlControl(st, node.shed, tag, t, ml, { temp, rh, ppfd, wtemp }, free); continue; }

    if (wtemp != null && free(`CHL-${tag}`)) {
      if (wtemp > lim.wtemp.max - 0.5) drive(st, `CHL-${tag}`, true, t, "rule");
      else if (wtemp < (lim.wtemp.min + lim.wtemp.max) / 2) drive(st, `CHL-${tag}`, false, t, "rule");
    }

    // Row pumps run on a timed cycle: aeroponic misting 1 min in 5, hydroponic circulation 15 min in 30.
    const [onMin, periodMin] = node.shed === "aeroponic" ? [1, 5] : [15, 30];
    const running = (t / 60000) % periodMin < onMin;
    for (const r of [1, 2, 3]) {
      const id = `WTR-${tag}-R${r}`;
      if (free(id)) drive(st, id, running, t, "rule");
    }
    if (ppfd != null && free(`LGT-${tag}`)) {
      if (inPhotoperiod(t) && ppfd < lim.ppfd.min) drive(st, `LGT-${tag}`, true, t, "rule");
      else if (!inPhotoperiod(t) || ppfd > lim.ppfd.min + 150) drive(st, `LGT-${tag}`, false, t, "rule");
    }
    if (temp != null && free(`FAN-${tag}`)) {
      if (temp > lim.temp.max - 2) drive(st, `FAN-${tag}`, true, t, "rule");
      else if (temp < lim.temp.max - 4) drive(st, `FAN-${tag}`, false, t, "rule");
    }
  }
}

// ---- ML control -------------------------------------------------------------
// What the ML layer wants for one shed at one 5-minute data step: setpoints and 1-hour forecasts from the
// recommender, plus each section's irrigation plan. Computed once per step and shed, then reused by every 5 s tick.

interface Target { sp: number; f: number | null }
interface MlTargets { climate: Record<string, Target>; root: Record<string, Target>; irrigation: (IrrigationPlan | null)[] }
const mlMemo = new Map<string, MlTargets | null>();

function offsetsFor(st: Store) {
  return (s: ShedId, step: number) => {
    const log = st.offsetLog[s];
    const hit = log.get(step);
    if (hit) return hit;
    // Before the log starts (e.g. right after an upgrade) assume the earliest known actuator effect, rather than
    // dropping back to the bare recording, which would draw a cliff in the charts.
    const first = log.keys().next();
    return first.done || step > first.value ? {} : log.get(first.value)!;
  };
}

function mlTargets(st: Store, shed: Shed, t: number): MlTargets | null {
  const step = stepOf(t);
  const secs = st.sections[shed];
  const key = `${shed}|${step}|${secs.map((x) => `${x.crop}:${x.stage}`).join(",")}`;
  if (mlMemo.has(key)) return mlMemo.get(key)!;
  let out: MlTargets | null = null;
  try {
    const { frames, climateF, advice } = _internal.stepAdvice(shed, secs, step, false, offsetsFor(st));
    const six = _internal.forecastAt(frames[0], secs[0], step, ["air_temperature_c"], false, 360).air_temperature_c;
    const pick = (rows: { variable: string; setpoint: number; forecast_60min: number | null }[]) =>
      Object.fromEntries(rows.map((r) => [r.variable, { sp: r.setpoint, f: r.forecast_60min }]));
    out = {
      climate: pick(advice.climate),
      root: pick(advice.sections[0]?.setpoints ?? []), // the reservoir sensors sit in the first section, as for the alerts
      irrigation: secs.map((s, i) => planIrrigation(frames[i], s.crop, s.stage, _internal.data().profiles,
        advice.sections[i].setpoints.find((r) => r.variable === "irrigation_events_per_day")?.setpoint ?? null,
        { t1: climateF.air_temperature_c?.value, rh1: climateF.relative_humidity_pct?.value, t6: six?.value })),
    };
  } catch (e) {
    console.error("[ml-control]", (e as Error).message);
  }
  mlMemo.set(key, out);
  if (mlMemo.size > 400) mlMemo.delete(mlMemo.keys().next().value!);
  return out;
}

/** Minimum time between ML-setpoint switches per actuator kind (hard-limit switches ignore it). */
const ML_DWELL_MS: Record<string, number> = { FAN: 3 * 60000, CHL: 5 * 60000, LGT: 5 * 60000 };
/** What the grow light adds (matches the simulator; set it from the real lamp's spec when the hardware is in). */
const LAMP_PPFD = 120;
const localMin = (t: number) => (((t / 60000 + LOCAL_OFFSET_MIN) % 1440) + 1440) % 1440;
const f1 = (x: number) => x.toFixed(1);

/**
 * Turns the ML targets into switch decisions. Each actuator has an ON test and an OFF test with a gap between them
 * (hysteresis), so it doesn't chatter. The crop's hard limits still win over the ML setpoint, a manual hold still
 * wins over everything (free()), and drive() keeps the 10 s switching protection.
 */
function mlControl(st: Store, shed: Shed, tag: string, t: number, ml: MlTargets,
  r: { temp: number | null; rh: number | null; ppfd: number | null; wtemp: number | null }, free: (id: string) => boolean) {
  const lim = st.profiles[shed].limits;
  const T = ml.climate.air_temperature_c, L = ml.climate.ppfd, W = ml.root.water_temperature_c;
  // A hard-limit decision acts at once; an ML-setpoint decision also waits for a minimum dwell time, so the fan and
  // the chiller's compressor aren't cycled every few minutes around the setpoint.
  const set = (id: string, on: boolean, why: string, hard = false) => {
    if (!free(id)) return;
    const a = st.actuators.find((x) => x.id === id)!;
    if (!hard && a.on !== on && t - a.lastChange < (ML_DWELL_MS[id.slice(0, 3)] ?? 0)) return;
    drive(st, id, on, t, "ml", why);
  };
  const isOnNow = (id: string) => st.actuators.find((x) => x.id === id)!.on;

  // Fan: cools and dries the air.
  if (r.temp != null && T) {
    const fanId = `FAN-${tag}`;
    const humid = r.rh != null && r.rh > lim.humidity.max;
    if (r.temp >= lim.temp.max) set(fanId, true, `air ${f1(r.temp)} °C at or above the ${lim.temp.max} °C limit`, true);
    else if (r.temp < lim.temp.min) set(fanId, false, `air ${f1(r.temp)} °C below the ${lim.temp.min} °C limit`, true);
    else if (T.f != null && T.f > lim.temp.max && r.temp >= T.sp - 0.5) set(fanId, true, `forecast ${f1(T.f)} °C in 1 h, above the ${lim.temp.max} °C limit`);
    else if (r.temp > T.sp + 0.5) set(fanId, true, `air ${f1(r.temp)} °C above the ML setpoint ${f1(T.sp)} °C`);
    else if (humid && r.temp > lim.temp.min + 1) set(fanId, true, `humidity ${r.rh!.toFixed(0)}% above the ${lim.humidity.max}% limit`);
    else if (r.temp < T.sp - 0.5 && !humid)
      set(fanId, false, `air ${f1(r.temp)} °C back below the ML setpoint ${f1(T.sp)} °C`);
  }

  // Grow light: daytime only. Judged on the natural light (reading minus the lamp's own share), and only switched on
  // when the lamp won't push the shed over the crop's maximum.
  if (r.ppfd != null) {
    const lightId = `LGT-${tag}`;
    const target = L?.sp ?? lim.ppfd.min;
    const natural = r.ppfd - (isOnNow(lightId) ? LAMP_PPFD : 0);
    const fits = natural + LAMP_PPFD <= lim.ppfd.max;
    if (!inPhotoperiod(t)) set(lightId, false, "outside the 06:00 to 20:00 photoperiod", true);
    else if (natural < lim.ppfd.min) set(lightId, true, `daylight ${natural.toFixed(0)} below the ${lim.ppfd.min} µmol/m²/s minimum`, true);
    else if (natural < target - 30 && fits) set(lightId, true, `daylight ${natural.toFixed(0)} below the ML setpoint ${target.toFixed(0)} µmol/m²/s`);
    else if (natural >= target || !fits) set(lightId, false, !fits ? `lamp would push light over the ${lim.ppfd.max} µmol/m²/s maximum` : `daylight ${natural.toFixed(0)} reaches the ML setpoint ${target.toFixed(0)} µmol/m²/s`);
  }

  // Water chiller: cools the nutrient reservoir.
  if (r.wtemp != null && W) {
    const chlId = `CHL-${tag}`;
    if (r.wtemp >= lim.wtemp.max) set(chlId, true, `water ${f1(r.wtemp)} °C at or above the ${lim.wtemp.max} °C limit`, true);
    else if (r.wtemp <= lim.wtemp.min) set(chlId, false, `water ${f1(r.wtemp)} °C at or below the ${lim.wtemp.min} °C limit`, true);
    else if (W.f != null && W.f > lim.wtemp.max && r.wtemp >= W.sp - 0.5) set(chlId, true, `water forecast ${f1(W.f)} °C in 1 h, above the ${lim.wtemp.max} °C limit`);
    else if (r.wtemp > W.sp + 0.5) set(chlId, true, `water ${f1(r.wtemp)} °C above the ML setpoint ${f1(W.sp)} °C`);
    else if (r.wtemp < W.sp - 0.5) set(chlId, false, `water ${f1(r.wtemp)} °C back below the ML setpoint ${f1(W.sp)} °C`);
  }

  // Row pumps follow each section's irrigation plan. Rows without their own section use the last section's plan.
  const now = localMin(t), secOfDay = Math.floor(now * 60);
  for (const row of [1, 2, 3]) {
    const id = `WTR-${tag}-R${row}`;
    const plan = ml.irrigation[Math.min(row, ml.irrigation.length) - 1];
    if (!plan) continue;
    if (plan.kind === "drip" && plan.times && plan.pulseMin) {
      const hit = plan.times.find((hm) => { const [h, m] = hm.split(":").map(Number); const d = now - (h * 60 + m); return d >= 0 && d < plan.pulseMin!; });
      set(id, !!hit, hit ? `irrigation pulse ${hit} (${plan.eventsPerDay} today, ${plan.pulseMin} min each)` : "between irrigation pulses");
    } else if (plan.kind === "mist" && plan.dayIntervalMin && plan.nightIntervalMin && plan.pulseSec) {
      const hour = Math.floor(now / 60), day = hour >= LIGHT_HOURS[0] && hour < LIGHT_HOURS[1];
      const every = (day ? plan.dayIntervalMin : plan.nightIntervalMin) * 60;
      // The gateway ticks every 5 s and switching protection needs 10 s, so a mist burst lasts at least 15 s.
      const burst = Math.max(plan.pulseSec, MIN_SWITCH_INTERVAL_S + STEP_MS / 1000);
      const on = secOfDay % every < burst;
      set(id, on, on ? `mist burst (every ${every / 60} min ${day ? "by day" : "at night"})` : "between mist bursts");
    }
  }
}

function updateAlerts(st: Store, t: number) {
  const live = new Set<string>();
  const raise = (id: string, level: AlertItem["level"], sensor: string, message: string) => {
    live.add(id);
    const cur = st.alerts.get(id);
    if (cur) { cur.level = level; cur.message = message; return; }
    st.alerts.set(id, { id, level, sensor, message, since: t, acknowledged: false });
    pushAudit(st, { ts: t, user: "system", role: "admin", category: "alert", target: sensor, action: `alert: ${message}`, outcome: "ok" });
  };
  for (const node of NODES) {
    for (const mt of METRICS) {
      const where = `${node.name} · ${mt.label}`;
      for (const pos of POSITIONS) {
        if (st.readings[sensorKey(node.id, pos.id, mt.id)].fault)
          raise(`${node.id}.${pos.id}.${mt.id}:fault`, "crit", `${node.id} ${pos.label}`, `${where} sensor fault at ${pos.label.toLowerCase()}`);
      }
      const { avg, spread } = shedStats(st.readings, node.id, mt.id);
      if (avg == null) continue;
      const lim = st.profiles[node.shed].limits[mt.id];
      const f = (n: number) => n.toFixed(mt.decimals);
      if (mt.id === "ppfd" && !inPhotoperiod(t)) continue; // lights-off period
      if (avg < lim.min) raise(`${node.id}.${mt.id}:low`, "warn", node.id, `${where} low (avg ${f(avg)} ${mt.unit} < ${lim.min})`);
      else if (avg > lim.max) raise(`${node.id}.${mt.id}:high`, "warn", node.id, `${where} high (avg ${f(avg)} ${mt.unit} > ${lim.max})`);
      if (spread > mt.spread) raise(`${node.id}.${mt.id}:spread`, "warn", node.id, `${where}: stations disagree by ${f(spread)} ${mt.unit}, check sensors`);
    }
  }
  for (const id of [...st.alerts.keys()]) if (!live.has(id)) st.alerts.delete(id);
}

function advance(st: Store, now: number) {
  const n = Math.min(Math.floor((now - st.t) / STEP_MS), MAX_CATCHUP);
  for (let i = 0; i < n; i++) { st.t += STEP_MS; step(st, st.t); }
}

function pushAudit(st: Store, e: Omit<AuditEntry, "id">) {
  st.audit.unshift({ id: `a${st.seq++}`, ...e });
  if (st.audit.length > 200) st.audit.pop();
}

// ---- public API (what route handlers call) --------------------------------

export function snapshot(role: Role): Promise<Snapshot> {
  return run((st, now) => {
    for (const c of st.commands) {
      if (c.status === "sent" && now - c.ts >= ACK_DELAY_MS) { c.status = "acked"; c.ackedAt = c.ts + ACK_DELAY_MS; }
    }
    const nodes = Object.fromEntries(
      NODES.map((n, i) => [n.id, { online: true, lastSeen: st.t, rssi: -50 - i * 6 + Math.round(rnd(2)), battery: null }]),
    ) as Snapshot["nodes"];

    // Limited roles see control entries only.
    const audit = !can(role, "viewAudit")
      ? []
      : role === "admin" ? st.audit : st.audit.filter((a) => a.category === "control");

    return {
      now,
      mode: st.mode,
      gateway: {
        id: "GW-01", online: true, awsLink: true,
        uptimeS: Math.floor((now - st.boot) / 1000), buffered: 0,
        msgRate: SENSORS.length * (60000 / STEP_MS), // every sensor reports once per step
      },
      readings: { ...st.readings },
      nodes,
      actuators: st.actuators.map((a) => ({ ...a })),
      commands: st.commands.slice(0, 15),
      alerts: [...st.alerts.values()].sort((a, b) => Number(a.acknowledged) - Number(b.acknowledged) || b.since - a.since),
      audit: audit.slice(0, 40),
      profiles: st.profiles,
      permissions: permissionsFor(role),
      source: "simulator",
    };
  });
}

export function history(node: string, metric: string): Promise<Record<string, [number, number][]> | null> {
  return run((st) => {
    const out: Record<string, [number, number][]> = {};
    for (const p of POSITIONS) {
      const h = st.history[`${node}.${p.id}.${metric}`];
      if (!h) return null;
      out[p.id] = h;
    }
    return out;
  });
}

type Result = { ok: true } | { ok: false; status: number; error: string };

export function sendCommand(actor: Actor, actuatorId: string, action: "on" | "off" | "auto"): Promise<Result> {
  return run((st, now) => {
    const { role, name: user } = actor;
    const def = ACTUATORS.find((a) => a.id === actuatorId);
    if (!def) return { ok: false, status: 404, error: "Unknown actuator" };
    const a = st.actuators.find((x) => x.id === actuatorId)!;

    const reject = (status: number, error: string, outcome: AuditEntry["outcome"]): Result => {
      st.commands.unshift({ id: `c${st.seq++}`, ts: now, actuator: actuatorId, action, user, role, status: "rejected", reason: error });
      pushAudit(st, { ts: now, user, role, category: "control", target: actuatorId, action, outcome, detail: error });
      return { ok: false, status, error };
    };

    if (!can(role, "switch", def)) return reject(403, `Role "${role}" may not switch ${def.label}`, "denied");
    if (action !== "auto" && (now - a.lastChange) / 1000 < MIN_SWITCH_INTERVAL_S && a.on !== (action === "on")) {
      const wait = Math.ceil(MIN_SWITCH_INTERVAL_S - (now - a.lastChange) / 1000);
      return reject(429, `Switching protection: wait ${wait}s before changing ${def.label}`, "rejected");
    }

    if (action === "auto") { a.override = false; }
    else {
      a.override = true; // manual override takes priority over local rules
      if (a.on !== (action === "on")) { a.on = action === "on"; a.lastChange = now; }
      a.source = "manual";
    }
    st.commands.unshift({ id: `c${st.seq++}`, ts: now, actuator: actuatorId, action, user, role, status: "sent" });
    if (st.commands.length > 50) st.commands.pop();
    pushAudit(st, { ts: now, user, role, category: "control", target: actuatorId, action: action === "auto" ? "release override" : `manual ${action}`, outcome: "ok" });
    return { ok: true };
  });
}

export function setMode(actor: Actor, mode: OperatingMode): Promise<Result> {
  return run((st) => {
    const { role, name: user } = actor;
    if (!can(role, "changeMode")) {
      pushAudit(st, { ts: Date.now(), user, role, category: "config", target: "mode", action: `set ${mode}`, outcome: "denied" });
      return { ok: false, status: 403, error: "Only an admin can change the operating mode" };
    }
    st.mode = mode;
    pushAudit(st, { ts: Date.now(), user, role, category: "config", target: "mode", action: `set ${mode}`, outcome: "ok" });
    return { ok: true };
  });
}

export function setLimits(actor: Actor, shed: Shed, metric: MetricId, min: number, max: number): Promise<Result> {
  return run((st) => {
    const { role, name: user } = actor;
    const p = st.profiles[shed];
    if (!can(role, "editProfile")) {
      pushAudit(st, { ts: Date.now(), user, role, category: "config", target: `${shed}.${metric}`, action: "edit limits", outcome: "denied" });
      return { ok: false, status: 403, error: "Not allowed to edit crop profiles" };
    }
    if (!p || !metricOf(metric)) return { ok: false, status: 404, error: "Unknown shed or metric" };
    if (!Number.isFinite(min) || !Number.isFinite(max) || min >= max) return { ok: false, status: 422, error: "min must be below max" };
    p.limits[metric] = { min, max };
    pushAudit(st, { ts: Date.now(), user, role, category: "config", target: `${shed}.${metric}`, action: "edit limits", outcome: "ok", detail: `${min} – ${max}` });
    return { ok: true };
  });
}

export function ackAlert(actor: Actor, id: string): Promise<Result> {
  return run((st) => {
    const { role, name: user } = actor;
    if (!can(role, "ack")) return { ok: false, status: 403, error: "Not allowed to acknowledge alerts" };
    const al = st.alerts.get(id);
    if (!al) return { ok: false, status: 404, error: "Alert no longer active" };
    al.acknowledged = true;
    al.by = user;
    pushAudit(st, { ts: Date.now(), user, role, category: "alert", target: al.sensor, action: "acknowledge", outcome: "ok" });
    return { ok: true };
  });
}

// ---- ML advice for the dashboard panel ------------------------------------------------------

export function mlAdvice(shed: string, hours?: number): Promise<MlAdvice | null> {
  return run((st, now) => {
    if (shed !== "hydroponic" && shed !== "aeroponic") return null;
    return advise(shed, st.sections[shed], now, { hours, offsets: offsetsFor(st) });
  });
}

/** Change the crop or stage of one section (crop specialist or admin). Alert limits follow. */
export function setCrop(actor: Actor, shed: string, section: string, crop: string, stage: string): Promise<Result> {
  return run((st) => {
    const { role, name: user } = actor;
    const target = `${shed}.${section}`;
    if (!can(role, "editProfile")) {
      pushAudit(st, { ts: Date.now(), user, role, category: "config", target, action: "change crop", outcome: "denied" });
      return { ok: false, status: 403, error: "Only an admin or crop specialist can change crops" };
    }
    const secs = st.sections[shed as Shed];
    const sec = secs?.find((x) => x.id === section);
    if (!sec) return { ok: false, status: 404, error: "Unknown shed or section" };
    if (!CROPS[crop]?.stages.includes(stage)) return { ok: false, status: 422, error: "Unknown crop or stage" };
    sec.crop = crop; sec.stage = stage;
    sec.unit = unitForCrop(crop, sec.unit); // replay this crop's own recording from now on
    st.profiles[shed as Shed] = profileFor(secs);
    pushAudit(st, { ts: Date.now(), user, role, category: "config", target, action: "change crop", outcome: "ok", detail: `${CROPS[crop].label}, ${stage}` });
    return { ok: true };
  });
}

/** Lets other modules (e.g. user management) write to the shared audit log. */
export function auditConfig(actor: Actor, target: string, action: string, outcome: AuditEntry["outcome"], detail?: string): Promise<void> {
  return run((st) => { pushAudit(st, { ts: Date.now(), user: actor.name, role: actor.role, category: "config", target, action, outcome, detail }); });
}

/** After the Crop profiles page changes a crop's ranges, refresh the alert limits of every shed that grows it. */
export function applyCropProfiles(actor: Actor, crop: string, detail: string): Promise<void> {
  return run((st) => {
    for (const shed of ["aeroponic", "hydroponic"] as Shed[]) {
      if (st.sections[shed].some((x) => (PROFILE_NAME[x.crop] ?? x.crop) === crop)) st.profiles[shed] = profileFor(st.sections[shed]);
    }
    pushAudit(st, { ts: Date.now(), user: actor.name, role: actor.role, category: "config", target: `crop.${crop}`, action: "edit crop profile", outcome: "ok", detail });
  });
}
