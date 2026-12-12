// Irrigation schedule per crop section. This is NOT a learned model: none of our datasets record irrigation
// events together with their outcome, so there is nothing to train on. It starts from Verdora's events-per-day
// range for the crop and stage (crop sheet), or the recommender's setpoint inside it, and scales it with the
// day's water demand estimated from light (PPFD) and vapour pressure deficit (VPD). The 1 h and 6 h ML
// forecasts shift the hours ahead. Pulses are spread so that each one covers an equal share of the day's demand.
import { LOCAL_OFFSET_MIN, PROFILE_NAME, type Frame, type Profiles } from "./features";

export interface IrrigationPlan {
  kind: "drip" | "mist";
  /** Relative water demand today, 1 = a typical day for this crop and stage. */
  demand: number;
  drivers: string;
  basis: string;
  assumed: string[];
  // drip (Dutch buckets)
  eventsPerDay?: number;
  baseEvents?: number;
  range?: [number, number];
  times?: string[];
  next?: string | null;
  pulseMin?: number;
  // mist (aeroponic towers)
  dayIntervalMin?: number;
  nightIntervalMin?: number;
  pulseSec?: number;
}

const STEP_MIN = 5;
/** Saturation vapour pressure (kPa), Tetens. VPD = es * (1 - RH). */
export const vpd = (t: number, rh: number) => 0.6108 * Math.exp((17.27 * t) / (t + 237.3)) * (1 - rh / 100);
const VPD_REF = 0.8; // kPa: a comfortable greenhouse VPD
const DRIP_PULSE_MIN = 3; // ASSUMED: typical Dutch bucket pulse of 2-5 min
const MIST = { day: 5, night: 15, pulseSec: 10 }; // ASSUMED aeroponic cycle: 10 s mist every 5 min by day, 15 min at night

const pad = (n: number) => String(n).padStart(2, "0");
const hhmm = (min: number) => `${pad(Math.floor(min / 60) % 24)}:${pad(Math.round(min % 60))}`;

/**
 * @param fr        the section's last day of readings (5-minute rows, newest last)
 * @param setpoint  the recommender's events/day inside the company range, if it gave one
 * @param shift     expected change ahead from the ML forecasts: air temperature (°C) and RH (%) at +1 h and +6 h
 */
export function planIrrigation(fr: Frame, crop: string, stage: string, profiles: Profiles, setpoint: number | null,
  shift: { t1?: number | null; rh1?: number | null; t6?: number | null }): IrrigationPlan | null {
  const prof = profiles[PROFILE_NAME[crop] ?? crop]?.[stage];
  if (!prof) return null;
  const n = fr.ts.length;
  const T = fr.cols.air_temperature_c, RH = fr.cols.relative_humidity_pct, L = fr.cols.ppfd;
  const nowMs = fr.ts[n - 1];
  const nowMin = (((nowMs / 60000 + LOCAL_OFFSET_MIN) % 1440) + 1440) % 1440;

  // One demand value per 5-minute slot of the local day. Past slots come from today's readings; slots ahead come
  // from the same time yesterday (the recording is daily-periodic), shifted by the ML forecasts for the next 6 h.
  const slots = 1440 / STEP_MIN;
  const pplRef = prof.ppfd?.mid ?? 300;
  const demandAt = new Array<number>(slots).fill(0);
  let lightSum = 0, vpdSum = 0, daySlots = 0;
  for (let k = 0; k < slots; k++) {
    const slotMin = k * STEP_MIN;
    let back = Math.round((nowMin - slotMin) / STEP_MIN); // rows back from now
    const ahead = back < 0;
    if (ahead) back += slots; // same slot yesterday
    const j = n - 1 - back;
    if (j < 0) continue;
    let t = T[j], rh = RH[j];
    const l = L[j];
    if (ahead) {
      const minsAhead = (slotMin - nowMin + 1440) % 1440;
      const nowT = T[n - 1], nowRh = RH[n - 1];
      if (minsAhead <= 60 && shift.t1 != null) t += shift.t1 - nowT;
      else if (minsAhead <= 360 && shift.t6 != null) t += shift.t6 - nowT;
      if (minsAhead <= 60 && shift.rh1 != null) rh += shift.rh1 - nowRh;
    }
    if ([t, rh, l].some((v) => v == null || Number.isNaN(v))) continue;
    if (l < 20) continue; // night: plants barely transpire
    const d = 0.6 * (l / pplRef) + 0.4 * (vpd(t, rh) / VPD_REF);
    demandAt[k] = d;
    lightSum += l; vpdSum += vpd(t, rh); daySlots++;
  }
  const demand = daySlots ? Math.min(1.6, Math.max(0.5, demandAt.reduce((a, b) => a + b, 0) / daySlots)) : 1;
  const meanLight = daySlots ? lightSum / daySlots : 0, meanVpd = daySlots ? vpdSum / daySlots : 0;
  const drivers = `${meanLight >= pplRef ? "bright" : "dim"} day (light ${Math.round(meanLight)} vs ${Math.round(pplRef)} µmol/m²/s typical), ` +
    `${meanVpd >= VPD_REF ? "dry" : "humid"} air (VPD ${meanVpd.toFixed(2)} kPa vs ${VPD_REF})`;

  const irr = prof.irrigation_events_per_day;
  if (!irr) {
    // Aeroponic towers: the sheet gives no events/day, so a misting cycle scaled by demand (assumed numbers).
    const day = Math.min(10, Math.max(3, Math.round(MIST.day / demand)));
    return {
      kind: "mist", demand: Number(demand.toFixed(2)), drivers,
      dayIntervalMin: day, nightIntervalMin: MIST.night, pulseSec: MIST.pulseSec,
      basis: "Misting cycle scaled by today's light and VPD. Verdora's sheet gives no irrigation count for lettuce.",
      assumed: ["Base cycle of 10 s mist every 5 min by day and every 15 min at night (typical aeroponics, not Verdora's numbers)."],
    };
  }

  const base = setpoint ?? irr.mid;
  const events = Math.max(irr.min, Math.min(irr.max, Math.round(base * demand)));
  // Place pulse k where the running demand reaches (k - 0.5) / events of the day's total.
  const total = demandAt.reduce((a, b) => a + b, 0);
  const times: number[] = [];
  if (total > 0) {
    let acc = 0, k = 0;
    for (let s = 0; s < slots && k < events; s++) {
      acc += demandAt[s];
      while (k < events && acc >= ((k + 0.5) / events) * total) { times.push(s * STEP_MIN); k++; }
    }
  } else {
    for (let k = 0; k < events; k++) times.push(360 + Math.round(((k + 0.5) * 720) / events / STEP_MIN) * STEP_MIN);
  }
  const next = times.find((m) => m > nowMin);
  return {
    kind: "drip", demand: Number(demand.toFixed(2)), drivers,
    eventsPerDay: events, baseEvents: base, range: [irr.min, irr.max],
    times: times.map(hhmm), next: next != null ? hhmm(next) : null, pulseMin: DRIP_PULSE_MIN,
    basis: "Verdora's events/day for this crop and stage, scaled by today's light and VPD; pulses spaced by water demand, so more of them fall in the bright, dry hours.",
    assumed: [`Pulse length of ${DRIP_PULSE_MIN} min (typical for Dutch buckets; set Verdora's real value when known).`],
  };
}
