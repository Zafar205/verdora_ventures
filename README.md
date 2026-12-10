# Sustain Agro — Control Dashboard

Next.js dashboard for the two water-only sheds (aeroponic `AER-01`, hydroponic `HYD-01`), each with
three rows. Every shed has three sensor stations (front end, middle, back end), and each station has:

- climate sensors: air temperature, humidity, PPFD (PAR) and CO2
- nutrient-solution sensors: pH, EC and water temperature

(Earlier wireframes showed soil moisture and NPK. The SDS (assumption A8) and Verdora's crop requirements sheet
replaced those with pH, EC and water temperature, and lux with PPFD.)

Default crop profiles are the vegetative-stage limits from the partner sheet: iceberg lettuce in the aeroponic shed,
tomato and capsicum (where their ranges overlap) in the Dutch-bucket hydroponic shed.

The headline value per shed is the average of the valid stations; an alert fires if the stations
disagree by more than a per-metric limit (likely a bad sensor). Actuators per shed: three row water
pumps (misting in aeroponic, circulation in hydroponic), a fan and a grow light. The dashboard also has
alerts, crop-profile limits, command history and an audit log.

```bash
npm run dev   # http://localhost:3000
```

## Dashboard layout

The home page is a site map: the real photo of the two sheds (`public/sheds/site.jpg`, from Project Deliverable
Document 1) with a pin per shed. Click a pin (or the AER-01 / HYD-01 switch) to load that shed on the right: metric
cards with 30-minute sparklines, a pH/EC ring for the nutrient solution, actuator switches, the 30-minute station
trend and the activity log. Pin positions are in `PIN` at the top of `components/Dashboard.tsx`.

## Current state: simulated gateway

There is no hardware or AWS link yet, so `lib/gateway.ts` simulates GW-01. Readings replay a recorded fortnight of the
hydro_ml `synthetic_v2` data (`ml-data/replay.json`: cherry tomato + capsicum rows for HYD-01, iceberg lettuce for AER-01),
looped and aligned to Pakistan time of day, with station offsets and noise on top. Actuators act on top of the recording:
the fan cools the air and dries it, the grow light adds ~120 µmol/m²/s and the **water chiller** cools the reservoir.
Local rules (in rule and ML-advisory mode): timed row-pump cycles, grow light below the PPFD minimum during 06:00–20:00,
fan above the temperature limit, chiller above the water-temperature limit; switching protection; manual override beats rules.
The UI only talks to the `/api/*` routes.

| Route | Purpose |
| --- | --- |
| `GET /api/state` | Full snapshot (readings, actuators, alerts, audit, permissions) |
| `GET /api/history?node=AER-01&metric=temp` | Last 30 min for the 3 stations |
| `POST /api/commands` | `{actuator, action: "on" \| "off" \| "auto"}` |
| `POST /api/mode` | `{mode: "manual" \| "ml"}` (admin only; ML is advisory: rules keep control) |
| `GET /api/ml?shed=hydroponic&hours=6` | ML forecasts, setpoints, top-3 reasons, warnings, chart series |
| `POST /api/crop` | `{shed, section, crop, stage}` (admin or crop specialist) |
| `POST /api/profile` | `{shed, metric, min, max}` crop-profile limits |
| `POST /api/alerts` | `{id}` acknowledge |

Role permissions (`lib/rbac.ts`) mirror the report's access matrix and are enforced in the API, not
just by hiding buttons. The role is currently taken from an `x-role` header chosen in the UI —
**demo auth only**; replace with a verified session/JWT (e.g. Cognito) in `lib/http.ts`.

## ML advisory layer (`lib/ml/`, `components/MlPanel.tsx`)

The hydro_ml models run **inside this Next.js app**, in TypeScript, so there is no Python server to host:

- `ml-data/*_60.json`, `*_360.json`: the served `synthetic_v2` models from `hydro_ml/models/registry.json`
  (HistGradientBoosting, XGBoost and the Ridge pipeline), exported as plain trees by `scripts/export_models.py`.
- `lib/ml/features.ts`: the SDS Table 14 feature vector (port of `features.py`), from one day of 5-minute rows.
- `lib/ml/trees.ts`: tree/linear evaluation and path-dependent TreeSHAP; `lib/ml/explain.ts`: the top-3 reasons.
- `lib/ml/recommender.ts`: setpoints per shed and section, area-weighted climate compromise, crop-clash warnings.
- `lib/ml/service.ts`: replay feed, forecasts, and the "actual vs forecast made 1 h earlier vs setpoint" series.

Checked against the Python service: `scripts/export_replay.py` writes reference answers and
`npx tsx scripts/check-ml.ts <fixtures.json> <rows>` compares features, forecasts, setpoints, advice and SHAP reasons
(42 of 42 cases identical, Dec 2026). Re-run both export scripts after retraining:

```bash
cd ../hydro_ml && .venv/bin/python ../verdora_ventures/scripts/export_models.py . ../verdora_ventures/ml-data
.venv/bin/python ../verdora_ventures/scripts/export_replay.py . ../verdora_ventures/ml-data 289   # also writes fixtures
```

Differences from `service.py`: the TS layer sends 289 rows (one day) instead of 18, so "minutes since an actuator
switched" can reach the 1440-minute cap it had in training; short pH/EC/water-temperature dropouts in the replay
window are interpolated. The crop switch changes the models' limits and stage, but the replay still plays the recorded
crop's readings. Advisory only: nothing switches from ML on its own.

On Vercel the store is in memory per server instance, so manual switches, crop changes and the audit log can reset
when an instance is recycled. Fine for a demo; persist them (e.g. Postgres) before real use.

## Going live

Re-implement the exported functions of `lib/gateway.ts` against real infrastructure; routes and UI stay as is:

- `snapshot` / `history`: read latest + history from PostgreSQL (fed by AWS IoT Core rule → ingestion service).
- `sendCommand`: publish to a command topic (e.g. `site/zone/node/cmd`), mark the command `acked` when
  the gateway's acknowledgement arrives (the simulator fakes this after ~0.9 s).
- Persist the audit log and profiles in PostgreSQL; the in-memory store here resets on restart.
- Replace polling with a WebSocket/SSE push if update latency matters.
- Sensor positions, metrics, actuators and default limits live in `lib/model.ts`; adjust once exact sensor
  models and actuator wiring are confirmed.

## Surveillance (`/surveillance`)

Four cameras (entrance + interior per shed), an anomaly list and a detection log. Anomalies:

- **Door left open**: warning after 60 s, critical after 5 min.
- **Round check missed**: no completed round in a shed within 60 min (constants in `lib/surveillance.ts`).

The demo starts with the hydroponic round overdue so the alert is visible. The nav badge counts unacknowledged alerts on every page.

**Camera feeds:** set any of `CAM_AER_DOOR_URL`, `CAM_AER_INT_URL`, `CAM_HYD_DOOR_URL`, `CAM_HYD_INT_URL`
in `.env.local` to an MJPEG/snapshot image URL or an `.mp4`/`.webm` URL. Without one, a simulated feed is shown.
RTSP/HLS must be converted first (e.g. MediaMTX or go2rtc to MJPEG/WebRTC). Don't put camera passwords in these
URLs, because the browser receives them; put a proxy in front.

**Connecting your computer-vision service:** have it POST detections as they happen:

```bash
curl -X POST http://localhost:3000/api/surveillance/events \
  -H "x-cv-token: $SURVEILLANCE_TOKEN" -H "content-type: application/json" \
  -d '{"type":"round_completed","shed":"aeroponic","camera":"CAM-AER-INT","confidence":0.92}'
```

`type` is one of `person_detected`, `round_completed`, `door_open`, `door_closed`. Set `SURVEILLANCE_TOKEN` in
`.env.local`. Your CV code decides what counts as a "round" (e.g. a person passing all three rows) and sends
`round_completed`; this app only tracks the timing. In development, operators can also simulate events from the
page; that path is disabled in production builds.
