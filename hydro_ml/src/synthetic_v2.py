"""Simulate the two sheds in Thatta (5-minute steps, fixed seed).

The hydroponic shed holds cherry tomato and capsicum, the aeroponic shed holds iceberg lettuce. Each
shed has one climate (air temperature, RH, CO2, PPFD) and each crop its own nutrient reservoir (pH,
EC, water temperature). On/off controllers with hysteresis act on the stage limits in
crop_profiles.csv. Their states are the "expert policy" labels: the actuator value in a row is the
decision made from that row's readings, and it acts during the following 5 minutes.

The weather is a rough approximation of Thatta from January to May, not station data.
"""
import numpy as np
import pandas as pd

from common import CLIMATE_COLS, ROOT_ZONE_COLS, to_schema
from crop_profiles import parse_profiles

SEED = 42
START = pd.Timestamp("2025-01-15", tz="Asia/Karachi")     # same season as the partner's lettuce record
STEPS_PER_DAY = 288
DT = 5 / 60                                               # hours

# crop: (name in crop_profiles, {stage: days}). Tomato and capsicum as in synthetic_v1; lettuce
# follows the partner record: transplanting 10, vegetative 30, head initiation 5, formation to harvest 15.
CROPS = {
    "cherry_tomato": ("tomato", {"seedling": 15, "vegetative": 25, "flowering": 25, "fruiting": 44}),
    "capsicum": ("capsicum", {"seedling": 15, "vegetative": 25, "flowering": 25, "fruiting": 44}),
    "iceberg_lettuce": ("iceberg_lettuce", {"seedling": 10, "vegetative": 30, "flowering": 5, "fruiting": 15}),
}
WATER_USE = {"cherry_tomato": 1.0, "capsicum": 0.8, "iceberg_lettuce": 0.5}      # relative to tomato
# shed: (crops, share of sunlight reaching the crop, PPFD added by the grow light).
# AGC4 lamps at 100% give 194-200 umol/m2/s. Lettuce needs less light, so we assume a denser
# shade net and a weaker lamp there.
SHEDS = {"hydroponic": (["cherry_tomato", "capsicum"], 0.28, 195), "aeroponic": (["iceberg_lettuce"], 0.16, 90)}
DAYS = max(sum(stages.values()) for _, stages in CROPS.values())

HYSTERESIS = 0.2            # switch off 20% of the range inside the limit that switched it on
LIGHT_HOURS = (6, 20)       # local time in which grow light and CO2 dosing are allowed
OUTSIDE_CO2 = 420
TAP_WATER_EC = 0.4

# Monthly outside means, January to May, approximate.
MONTH_DAY = [15, 45, 74, 105, 135]                       # middle of each month
MONTH_TEMP = [18, 21, 26, 30, 32]
MONTH_RH = [50, 52, 56, 60, 66]

SENSOR_NOISE = {"air_temperature_c": 0.08, "relative_humidity_pct": 0.4, "co2_ppm": 8, "ppfd": 2,
                "ph": 0.03, "ec_ms_cm": 0.02, "water_temperature_c": 0.08}
DECIMALS = {"air_temperature_c": 1, "relative_humidity_pct": 1, "co2_ppm": 0, "ppfd": 0,
            "ph": 2, "ec_ms_cm": 2, "water_temperature_c": 1}
STUCK_PER_DAY, DROPOUT_PER_DAY = 1 / 40, 1 / 15           # per sensor


def ar1(rng, n, hours, sd):
    """Noise with standard deviation sd and correlation time `hours`."""
    keep = np.exp(-DT / hours)
    shocks = rng.normal(0, sd * np.sqrt(1 - keep**2), n)
    out = np.empty(n)
    value = rng.normal(0, sd)
    for i in range(n):
        value = keep * value + shocks[i]
        out[i] = value
    return out


def saturation(temp):
    """Water vapour the air can hold, g/m3."""
    return 216.7 * 6.112 * np.exp(17.62 * temp / (243.12 + temp)) / (273.15 + temp)


def wet_bulb(temp, rh):
    """Stull (2011) approximation, degC."""
    return (temp * np.arctan(0.151977 * np.sqrt(rh + 8.313659)) + np.arctan(temp + rh)
            - np.arctan(rh - 1.676331) + 0.00391838 * rh**1.5 * np.arctan(0.023101 * rh) - 4.686035)


def simulate_weather(rng, local):
    n = len(local)
    hour = (local.hour + local.minute / 60).to_numpy()
    day = (local.dayofyear - 1 + hour / 24).to_numpy()
    swing = np.cos(2 * np.pi * (hour - 15) / 24)                       # warmest at 15:00
    temp = np.interp(day, MONTH_DAY, MONTH_TEMP) + 6.5 * swing + ar1(rng, n, 48, 1.5) + ar1(rng, n, 1, 0.2)
    rh = np.interp(day, MONTH_DAY, MONTH_RH) - 18 * swing + ar1(rng, n, 36, 7) + ar1(rng, n, 1, 0.8)
    latitude, decl = np.radians(24.7), np.radians(-23.44) * np.cos(2 * np.pi * (day + 10) / 365)
    elevation = np.sin(latitude) * np.sin(decl) + np.cos(latitude) * np.cos(decl) * np.cos(np.pi * (hour - 12.5) / 12)
    cloud = np.clip(0.85 + ar1(rng, n, 30, 0.12) + ar1(rng, n, 0.3, 0.16), 0.2, 1.0)
    radiation = 1000 * np.clip(elevation, 0, None) ** 1.15 * cloud
    return temp, np.clip(rh, 12, 99), radiation


def limits_by_day(profiles, crop):
    """Arrays of stage name and of (min, max) per variable, one entry per growth day."""
    name, stages = CROPS[crop]
    stage = np.repeat(list(stages), list(stages.values()))
    table = profiles[profiles["crop"] == name].set_index(["variable", "stage"])[["min", "max"]]
    variables = table.index.get_level_values("variable").unique()
    return stage, {v: table.loc[v].loc[stage].to_numpy() for v in variables}


def shared_limits(limits):
    """Limits the shed aims at: the overlap of its crops' limits, or their average if they do not overlap."""
    def combine(pairs):
        low, high = max(p[0] for p in pairs), min(p[1] for p in pairs)
        return np.array([low, high]) if low < high else np.mean(pairs, axis=0)
    days = max(len(lim["ph"]) for lim in limits.values())
    return {v: [combine([lim[v][day] for lim in limits.values() if day < len(lim[v])]) for day in range(days)]
            for v in CLIMATE_COLS}


def above(value, low, high, was_on):
    """Actuator that lowers a variable: on above max, off once safely back inside."""
    return value > high - HYSTERESIS * (high - low) if was_on else value > high


def below(value, low, high, was_on):
    """Actuator that raises a variable: on below min, off once safely back inside."""
    return value < low + HYSTERESIS * (high - low) if was_on else value < low


def simulate_climate(rng, local, weather, limits, sun_share, lamp_ppfd):
    n = len(limits["ppfd"]) * STEPS_PER_DAY
    out_temp, out_rh, radiation = (w[:n] for w in weather)
    out_vapour = out_rh / 100 * saturation(out_temp)
    pad_temp = out_temp - 0.7 * (out_temp - wet_bulb(out_temp, out_rh))       # 70% efficient wet pad
    pad_vapour = np.minimum(out_vapour + 0.43 * (out_temp - pad_temp), saturation(pad_temp))
    noise = {c: rng.normal(0, SENSOR_NOISE[c], n) for c in CLIMATE_COLS}
    air_mixing, co2_mixing = rng.normal(0, 0.08, n), rng.normal(0, 10, n)
    hours = local.hour.to_numpy()
    sun_ppfd = radiation * 2.06 * sun_share                                   # cover plus shade net
    sensed = {c: np.empty(n) for c in CLIMATE_COLS}
    acts = {a: np.zeros(n) for a in ["fan_on", "cooling_pad_on", "lamps_pct", "co2_dosing_on"]}
    temp, mass, vapour, co2 = 18.0, 19.0, 11.0, 450.0
    fan = pad = lamp = dose = hot = humid = False

    for i in range(n):
        day = i // STEPS_PER_DAY
        canopy = min(1.0, 0.1 + day / 50)                                     # leaf area, 0 to 1
        ppfd = sun_ppfd[i] + lamp_ppfd * lamp
        rh = min(100.0, 100 * vapour / saturation(temp))
        truth = {"air_temperature_c": temp, "relative_humidity_pct": rh, "co2_ppm": co2, "ppfd": ppfd}
        now = {c: truth[c] + noise[c][i] for c in CLIMATE_COLS}
        now["relative_humidity_pct"] = min(now["relative_humidity_pct"], 100.0)
        now["ppfd"] = max(now["ppfd"], 0.0)

        # Expert policy
        t_low, t_high = limits["air_temperature_c"][day]
        h_low, h_high = limits["relative_humidity_pct"][day]
        c_low, c_high = limits["co2_ppm"][day]
        p_low, p_high = limits["ppfd"][day]
        lit = LIGHT_HOURS[0] <= hours[i] < LIGHT_HOURS[1]
        hot = above(now["air_temperature_c"], t_low, t_high, hot)
        humid = (above(now["relative_humidity_pct"], h_low, h_high, humid)
                 and now["air_temperature_c"] > t_low)                        # do not chill the shed to dry it
        fan = hot or humid
        pad = hot and out_temp[i] > t_low and now["relative_humidity_pct"] < 90
        sun_now = now["ppfd"] - lamp_ppfd * lamp
        lamp = bool(lit and below(sun_now, p_low, p_high, lamp))
        dose = bool(lit and not fan and below(now["co2_ppm"], c_low, c_high, dose))
        for c in CLIMATE_COLS:
            sensed[c][i] = now[c]
        acts["fan_on"][i], acts["cooling_pad_on"][i] = fan, pad
        acts["lamps_pct"][i], acts["co2_dosing_on"][i] = 100 * lamp, dose

        # Physics over the next 5 minutes: each state relaxes towards its equilibrium
        leak, vent, ground = 0.8, 5.0 * fan, 0.8                              # exchanges per hour
        in_temp, in_vapour = (pad_temp[i], pad_vapour[i]) if pad else (out_temp[i], out_vapour[i])
        light = sun_ppfd[i] + lamp_ppfd * lamp
        transpiration = canopy * (0.4 + light / 70) * (1 - rh / 105)          # g/m3/h, before scaling
        rate = leak + vent + ground
        heat = 0.012 * sun_share / 0.28 * radiation[i] + 1.5 * lamp - 1.2 * transpiration
        target = (leak * out_temp[i] + vent * in_temp + ground * mass + heat) / rate
        temp = target + (temp - target) * np.exp(-rate * DT) + air_mixing[i]
        mass += (temp - mass) * DT / 20
        rate = leak + vent
        target = (leak * out_vapour[i] + vent * in_vapour + 4 * transpiration) / rate
        vapour = min(target + (vapour - target) * np.exp(-rate * DT), saturation(temp))
        growth = canopy * (90 * light / (light + 250) - 12)                   # ppm/h taken up, negative at night
        target = OUTSIDE_CO2 + (1000 * dose - growth) / rate
        co2 = target + (co2 - target) * np.exp(-rate * DT) + co2_mixing[i]
    return sensed, acts


def simulate_reservoir(rng, crop, local, climate, limits):
    """Nutrient tank of one section. Plants drink water faster than salts, so EC creeps up."""
    n = len(limits["ph"]) * STEPS_PER_DAY
    noise = {c: rng.normal(0, SENSOR_NOISE[c], n) for c in ROOT_ZONE_COLS}
    ph_drift = 0.10 + ar1(rng, n, 24, 0.60)                                   # pH units per day, mostly upwards
    tank_offset = ar1(rng, n, 10, 2.0)                                        # sun on pipes, refills, etc.
    air, rh, ppfd = (climate[c] for c in ["air_temperature_c", "relative_humidity_pct", "ppfd"])
    hours, minutes = local.hour.to_numpy(), local.minute.to_numpy()
    sensed = {c: np.empty(n) for c in ROOT_ZONE_COLS}
    acts = {a: np.zeros(n) for a in ["circulation_pump_on", "acid_pump_on", "base_pump_on",
                                     "nutrient_pump_on", "water_valve_on"]}
    events = np.full(n, np.nan)
    ph, ec, water, volume = 5.8, limits["ec_ms_cm"][0].mean(), 19.0, 1.0
    acid = base = feed = refill = dilute = False

    for i in range(n):
        day = i // STEPS_PER_DAY
        now = {"ph": ph + noise["ph"][i], "ec_ms_cm": ec + noise["ec_ms_cm"][i],
               "water_temperature_c": water + noise["water_temperature_c"][i]}

        # Expert policy
        acid = above(now["ph"], *limits["ph"][day], acid)
        base = below(now["ph"], *limits["ph"][day], base)
        feed = below(now["ec_ms_cm"], *limits["ec_ms_cm"][day], feed)
        dilute = above(now["ec_ms_cm"], *limits["ec_ms_cm"][day], dilute)
        refill = volume < (0.99 if refill else 0.85)                          # float switch
        valve = refill or dilute
        if "irrigation_events_per_day" in limits:                             # drip: n events of 15 min, 06-18 h
            events[i] = round(limits["irrigation_events_per_day"][day].mean())
            since_six = (hours[i] - 6) * 60 + minutes[i]
            pump = 0 <= since_six < 720 and since_six % (720 / events[i]) < 15
        else:                                                                 # aeroponic tower: 5 min in every 15
            pump = minutes[i] % 15 == 0
        for c in ROOT_ZONE_COLS:
            sensed[c][i] = now[c]
        for name, state in zip(acts, [pump, acid, base, feed, valve]):
            acts[name][i] = state

        # Physics over the next 5 minutes
        canopy = min(1.0, 0.15 + 1.2 * day / len(limits["ph"]))
        dryness = max(0.1, 1 - rh[i] / 100)
        drunk = WATER_USE[crop] * canopy * (0.0008 + 0.012 * ppfd[i] / 400 * dryness / 0.35) * DT * 1.5
        salts = ec * volume - 0.6 * ec * drunk                                # salts taken up at 60% of tank strength
        volume -= drunk
        if valve:
            added = 0.02
            overflow = max(0.0, volume + added - 1.0)
            salts += added * TAP_WATER_EC - overflow * salts / volume
            volume += added - overflow
            ph += 0.02 * (7.6 - ph)                                           # tap water is alkaline
        ec = salts / volume + 0.04 * feed
        ph += ph_drift[i] * (0.4 + 0.6 * canopy) / STEPS_PER_DAY - 0.04 * acid + 0.04 * base - 0.004 * feed
        target = air[i] - 1.5 + tank_offset[i]
        water += (target - water) * (0.25 if pump else 0.08) * DT
    return sensed, acts, events


def add_faults(rng, values):
    """Return the recorded signal and a mask of rows where the sensor is stuck."""
    n = len(values)
    recorded, stuck = values.copy(), np.zeros(n, dtype=bool)
    for start in np.flatnonzero(rng.random(n) < STUCK_PER_DAY / STEPS_PER_DAY):
        end = min(n, start + rng.integers(12, 145))                           # 1 to 12 hours
        recorded[start:end], stuck[start:end] = values[start], True
    for start in np.flatnonzero(rng.random(n) < DROPOUT_PER_DAY / STEPS_PER_DAY):
        recorded[start:start + rng.integers(1, 13)] = np.nan                  # 5 to 60 minutes
    return recorded, stuck


def load():
    rng = np.random.default_rng(SEED)
    profiles = parse_profiles()
    local = pd.date_range(START, periods=DAYS * STEPS_PER_DAY, freq="5min")
    by_crop = {crop: limits_by_day(profiles, crop) for crop in CROPS}
    weather = simulate_weather(rng, local)
    parts = []
    for shed, (crops, sun_share, lamp_ppfd) in SHEDS.items():
        climate, climate_acts = simulate_climate(rng, local, weather, shared_limits({c: by_crop[c][1] for c in crops}),
                                                 sun_share, lamp_ppfd)
        recorded, climate_stuck = {}, np.zeros(len(climate["ppfd"]), dtype=bool)
        for c in CLIMATE_COLS:                        # one set of climate sensors per shed
            recorded[c], stuck = add_faults(rng, climate[c])
            climate_stuck |= stuck
        for crop in crops:
            stage, limits = by_crop[crop]
            root, root_acts, events = simulate_reservoir(rng, crop, local, climate, limits)
            n = len(events)
            suspect = climate_stuck[:n].copy()
            df = pd.DataFrame({"timestamp": local[:n].tz_convert("UTC")})
            df = df.assign(**{k: v[:n] for k, v in {**recorded, **climate_acts}.items()}, **root_acts)
            for c in ROOT_ZONE_COLS:
                df[c], stuck = add_faults(rng, root[c])
                suspect |= stuck
            growth_day = np.arange(n) // STEPS_PER_DAY
            df = df.assign(source="synthetic_v2", unit_id=f"{crop}_1", shed=shed, crop=crop, stage=stage[growth_day],
                           growth_day=growth_day + 1, suspect_sensor=suspect, irrigation_events_per_day=events,
                           outside_temp_c=weather[0][:n], outside_rh=weather[1][:n],
                           outside_radiation=weather[2][:n], outside_ppfd=2.06 * weather[2][:n])
            parts.append(df.round({**DECIMALS, "outside_temp_c": 1, "outside_rh": 1,
                                   "outside_radiation": 0, "outside_ppfd": 0}))
    return to_schema(pd.concat(parts, ignore_index=True))


def range_report(df):
    """Mean, spread and % of time inside the stage limits. CO2 and PPFD count 09:00-16:00 local only."""
    profiles = parse_profiles()
    local_hour = df["timestamp"].dt.tz_convert("Asia/Karachi").dt.hour
    rows = []
    for crop, (name, _) in CROPS.items():
        for variable in CLIMATE_COLS + ROOT_ZONE_COLS:
            part = df[(df["crop"] == crop) & ((variable not in ("ppfd", "co2_ppm")) | local_hour.between(9, 15))]
            lim = profiles[(profiles["crop"] == name) & (profiles["variable"] == variable)].set_index("stage")
            low, high = part["stage"].map(lim["min"]).astype(float), part["stage"].map(lim["max"]).astype(float)
            x = part[variable]
            ok = x.notna()
            rows.append((crop, variable, x.mean(), x.quantile(0.01), x.quantile(0.99), low.min(), high.max(),
                         100 * (x < low)[ok].mean(), 100 * x.between(low, high)[ok].mean(), 100 * (x > high)[ok].mean()))
    return pd.DataFrame(rows, columns=["crop", "variable", "mean", "p1", "p99", "target_min", "target_max",
                                       "%below", "%in_range", "%above"]).round(2)


if __name__ == "__main__":
    print(range_report(load()).to_string(index=False))
