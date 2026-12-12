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
| `POST /api/mode` | `{mode: "manual" \| "rule" \| "ml"}` (admin only; see "Operating modes") |
| `GET /api/ml?shed=hydroponic&hours=6` | ML forecasts, setpoints, top-3 reasons, warnings, chart series |
| `POST /api/crop` | `{shed, section, crop, stage}` (admin or crop specialist) |
| `POST /api/profile` | `{shed, metric, min, max}` crop-profile limits |
| `POST /api/alerts` | `{id}` acknowledge |

Role permissions (`lib/rbac.ts`) mirror the report's access matrix and are enforced in the API, not
just by hiding buttons. The role is currently taken from an `x-role` header chosen in the UI —
**demo auth only**; replace with a verified session/JWT (e.g. Cognito) in `lib/http.ts`.

## Operating modes

- **Manual:** only people switch actuators.
- **Rules:** fixed thermostat-style rules: fan near the temperature maximum, chiller near the water maximum, grow light
  below the PPFD minimum in daytime, row pumps on a timer (aeroponic 1 min in 5, hydroponic 15 min in 30).
- **ML control (default):** actuators switch automatically from the sensor averages plus the ML layer, recomputed every
  5-minute data step (`mlControl` in `lib/gateway.ts`):
  - fan: on above the ML air-temperature setpoint + 0.5 °C, when the 1-hour forecast crosses the maximum, or when
    humidity is over its maximum; off below setpoint − 0.5 °C;
  - grow light (06:00–20:00): judged on daylight (reading minus the lamp's ~120 µmol/m²/s), on below the ML PPFD
    setpoint only if the lamp won't push light over the crop maximum;
  - water chiller: on above the ML water setpoint + 0.5 °C or when the 1-hour forecast crosses the maximum;
  - row pumps: follow each section's irrigation plan (drip pulses at the planned times, or the aeroponic mist cycle).

  Safety: crop hard limits act at once and beat the ML setpoint, a manual hold beats everything, switching protection
  (10 s) always applies, and the fan, light and chiller keep a 3–5 minute minimum dwell between ML setpoint switches.
  If the ML layer can't answer for a shed, that shed falls back to the Rules mode. Every ML switch of a fan, light or
  chiller goes to the audit log with its reason, and the dashboard shows the reason under each actuator.
  `npx tsx scripts/sim-control.ts 24` replays a day in Rules and in ML control and prints time inside the crop limits.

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

## Authentication & roles

Sign-up, login, forgot/reset password, change password and role-based access, all enforced on the server.

- **Users** live in PostgreSQL (`DATABASE_URL`; tables are created on first start).
  In development, leave it unset and users go to a local file, `.data/auth.json` (git-ignored).
- **Sessions** are random tokens in an `HttpOnly`, `SameSite=Lax` cookie; only a SHA-256 hash is stored, so a
  database leak can't be replayed. Role or status changes and password resets take effect on the next request.
- **Passwords** use scrypt (Node built-in); minimum 10 characters with letters and numbers.
- **First admin:** set `BOOTSTRAP_ADMIN_EMAIL` and `BOOTSTRAP_ADMIN_PASSWORD` for the first start, then remove the
  password. A dev admin is already in the git-ignored `.env.local`.
- **Sign-up** (`SIGNUP_MODE`): `approval` (default, new accounts are viewers and wait for an admin), `open`, or `closed`.
  Nobody picks their own role; admins assign roles at **Users** (`/admin/users`).
- **Access:** every API route calls `authorize()` (`lib/http.ts`); pages call `requirePage()`. `proxy.ts` only does an
  optimistic redirect to `/login`. Which pages a role sees is `PORTAL` in `lib/rbac.ts`; which actions it can do is `MATRIX`.
- **Brute force:** 8 failed logins per account per 15 minutes; sign-up and reset requests are throttled too.
  Counters are stored in the database, so they hold across serverless instances.
- **Password reset email:** set `SMTP_*` (AWS SES SMTP credentials work) and `APP_URL`. Without SMTP, links print to the
  server log in development only.

### Deploying on EC2 with RDS (recommended for this project)

Your RDS instance only accepts connections from the EC2 instance it was created with, so the app runs **on that EC2
instance** and talks to RDS over the private network. nginx terminates HTTPS in front of it. Files are in `deploy/ec2/`.

**One-time AWS setup**

1. **Elastic IP:** the instance's auto-assigned public IP changes when it is stopped and started. EC2 → Elastic IPs →
   Allocate → Associate with the instance, then use that address.
2. **Domain + HTTPS:** point a DNS A record at the Elastic IP. Browsers drop the login cookie on plain `http://`, so a
   certificate is required (certbot, below, is free). No domain? `13-48-85-61.sslip.io` (your IP with dashes) resolves to
   the IP and works with certbot.
3. **EC2 security group:** allow inbound 80 and 443 from anywhere and 22 (SSH) from your IP only. Do **not** open 3000.
   The RDS security group already allows the EC2 instance on 5432.

**On the instance** (`ssh -i your-key.pem ec2-user@<elastic-ip>`)

```bash
sudo dnf install -y git nginx nodejs20 nodejs20-npm   # Amazon Linux 2023; any Node >= 20.9 works
git clone git@github.com:Zafar205/verdora_ventures.git sustain_agro && cd sustain_agro
curl -o ~/global-bundle.pem https://truststore.pki.rds.amazonaws.com/global/global-bundle.pem
cp .env.example .env.local && chmod 600 .env.local && nano .env.local     # see below
sudo cp deploy/ec2/sustain-agro.service /etc/systemd/system/ && sudo systemctl daemon-reload
sudo cp deploy/ec2/nginx.conf /etc/nginx/conf.d/sustain-agro.conf          # edit server_name first
sudo systemctl enable --now nginx
sudo dnf install -y certbot python3-certbot-nginx && sudo certbot --nginx -d YOUR.DOMAIN
bash deploy/ec2/deploy.sh && sudo systemctl enable sustain-agro
```

`.env.local` on the server:

```
DATABASE_URL=postgres://postgres:YOUR_RDS_PASSWORD@verdora-database.cn6ww4geebgp.eu-north-1.rds.amazonaws.com:5432/postgres
DATABASE_CA_FILE=/home/ec2-user/global-bundle.pem
BOOTSTRAP_ADMIN_EMAIL=you@example.com
BOOTSTRAP_ADMIN_PASSWORD=a-long-passphrase-with-1-number
APP_URL=https://YOUR.DOMAIN
TRUST_PROXY=true
SURVEILLANCE_TOKEN=a-long-random-string
# SMTP_* for password-reset emails (AWS SES SMTP credentials work), see .env.example
```

Don't add `?sslmode=...` to `DATABASE_URL` when using `DATABASE_CA_FILE`: the URL setting would override the certificate
check. After the first sign-in, delete `BOOTSTRAP_ADMIN_PASSWORD` and restart (`sudo systemctl restart sustain-agro`).
Update later with `bash deploy/ec2/deploy.sh`. Logs: `journalctl -u sustain-agro -f`.

**Developing on your laptop:** RDS is not reachable from the internet, and an SSH tunnel to `localhost` fails
certificate verification (the certificate names the RDS host). Leave `DATABASE_URL` unset locally; the app then uses an
in-memory state and a local file for users.

### Alternative: Vercel

Everything that must be shared between requests (users, sessions, rate limits, gateway/actuator state, audit log,
surveillance events) lives in Postgres, because Vercel runs each request on a short-lived instance with no shared
memory and a read-only disk. Without `DATABASE_URL` the app refuses to start in production.

1. **Create a database Vercel can reach.** Your RDS instance sits inside a private AWS network, so Vercel's servers
   can't connect to it. Use **Neon** (Vercel dashboard → Storage → Create → Neon, free tier) and connect it to the
   project; it injects `DATABASE_URL` for you. Pick the region closest to your functions. Use the *pooled*
   connection string (host contains `-pooler`).
2. **Import the repo** at vercel.com/new (framework: Next.js, nothing else to configure).
3. **Set environment variables** (Project → Settings → Environment Variables), see `.env.example`:
   - `BOOTSTRAP_ADMIN_EMAIL` and `BOOTSTRAP_ADMIN_PASSWORD`: creates the first admin on first start. Deploy, sign
     in, then **delete the password variable** and redeploy.
   - `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `MAIL_FROM`: needed for password-reset emails
     (AWS SES SMTP credentials work). Without SMTP, reset emails are not sent in production.
   - `SURVEILLANCE_TOKEN`: shared secret for your CV service's `x-cv-token` header.
   - Optional: `SIGNUP_MODE`, `APP_URL` (custom domain; otherwise the Vercel URL is used).
4. **Deploy.** Tables are created on first request. HTTPS and Secure cookies are automatic.

Things worth knowing on Vercel:

- The simulated gateway is rebuilt from the saved control state on each request (about 30 ms), so every user sees the
  same actuators, commands and audit log. Real gateway data later replaces it (see "Going live").
- Passwords reset and sign-in limits are stored in the database, so they hold across instances.
- Stay on Neon's free tier? It sleeps when idle, so the first request after a quiet period can take a second or two.
- Preview deployments get their own URL and share whatever `DATABASE_URL` you give them. Point previews at a separate
  Neon branch/database if you don't want test sign-ups in production data.
- If you'd rather keep RDS, it must be publicly accessible with SSL (and Vercel has no fixed IPs to allow-list), so
  Neon or Supabase is the safer choice.
