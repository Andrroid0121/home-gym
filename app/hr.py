"""Heart rate profile, zone calculations, calorie estimation, and API routes."""
from flask import jsonify, request

from app.database import get_adb, get_gdb
from core.accounts import resolve_target_user

ZONE_DEFS = (
    (1, "Warm-up", 0.50, 0.60, "#94a3b8"),
    (2, "Easy", 0.60, 0.70, "#60a5fa"),
    (3, "Aerobic", 0.70, 0.80, "#22c55e"),
    (4, "Threshold", 0.80, 0.90, "#f59e0b"),
    (5, "Max", 0.90, 1.00, "#ef4444"),
)

MIN_BPM = 30
MAX_BPM = 240
LIFTING_ACTIVE_MULTIPLIER = 0.85
REST_FLOOR_METS = 1.5
RESTING_KCAL_PER_KG_HR = 1.05


def effective_hr_max(hr_max=None, age=None):
    """Resolve effective max HR from explicit hr_max, Tanaka (208 - 0.7 * age), or default 190."""
    if hr_max is not None:
        return max(100, min(230, int(hr_max)))
    if age is not None:
        return max(120, min(220, int(round(208.0 - 0.7 * float(age)))))
    return 190


def compute_zones(hr_max=None, hr_resting=None, age=None):
    """Return 5 HR zone definitions using Karvonen HRR if hr_resting is set, else % of max HR."""
    mx = effective_hr_max(hr_max, age)
    use_hrr = hr_resting is not None and 30 <= int(hr_resting) <= mx - 20
    rest = int(hr_resting) if use_hrr else 0

    def _bound(pct):
        if use_hrr:
            return int(round(rest + pct * (mx - rest)))
        return int(round(pct * mx))

    zones = []
    for num, name, lo_pct, hi_pct, color in ZONE_DEFS:
        lo_bpm = _bound(lo_pct)
        hi_bpm = mx if num == 5 else max(lo_bpm + 1, _bound(hi_pct))
        zones.append({
            "zone": num,
            "name": name,
            "min_bpm": lo_bpm,
            "max_bpm": hi_bpm,
            "color": color,
        })
    return zones


def classify_zone(bpm, zones):
    """Return zone number 1..5 for a BPM value, or 0 if below Zone 1."""
    if bpm is None or not zones:
        return 0
    b = int(bpm)
    if b < zones[0]["min_bpm"]:
        return 0
    for z in zones:
        if b < z["max_bpm"]:
            return z["zone"]
    return 5


def resting_kcal_per_min(weight_lb=None):
    """Baseline resting metabolic burn rate (~1.0 MET = 1.05 kcal/kg/hr)."""
    w_kg = (float(weight_lb) if weight_lb is not None else 170.0) * 0.45359237
    return (RESTING_KCAL_PER_KG_HR * w_kg) / 60.0


def keytel_gross_kcal_per_min(hr, *, age=None, weight_lb=None, sex=""):
    """Raw Keytel et al. (2005) gross kcal/min for a given heart rate."""
    a = float(age) if age is not None else 35.0
    w_kg = (float(weight_lb) if weight_lb is not None else 170.0) * 0.45359237
    hr_f = float(hr)

    kcal_m = (-55.0969 + 0.6309 * hr_f + 0.1988 * w_kg + 0.2017 * a) / 4.184
    kcal_f = (-20.4022 + 0.4472 * hr_f - 0.1263 * w_kg + 0.0740 * a) / 4.184

    s = (sex or "").strip().lower()
    if s == "male":
        return kcal_m
    if s == "female":
        return kcal_f
    return (kcal_m + kcal_f) / 2.0


def _low_hr_threshold(hr_resting=None):
    if hr_resting is not None:
        return max(90, min(115, int(hr_resting) + 30))
    return 95


def estimate_bucket_calories(
    bpm,
    dt_sec,
    *,
    age=None,
    weight_lb=None,
    sex="",
    hr_resting=None,
    is_lifting=True,
):
    """Return (active_kcal, gross_kcal) for a single HR bucket using Keytel + low-HR rest floor + lifting adjustment."""
    if not bpm or not dt_sec or dt_sec <= 0:
        return 0.0, 0.0
    mins = float(dt_sec) / 60.0
    rest_rate = resting_kcal_per_min(weight_lb)
    floor_gross_rate = rest_rate * REST_FLOOR_METS
    threshold = _low_hr_threshold(hr_resting)

    if float(bpm) < threshold:
        raw_gross_rate = floor_gross_rate
    else:
        raw_gross_rate = max(floor_gross_rate, keytel_gross_kcal_per_min(bpm, age=age, weight_lb=weight_lb, sex=sex))

    raw_active_rate = max(0.0, raw_gross_rate - rest_rate)
    mult = LIFTING_ACTIVE_MULTIPLIER if is_lifting else 1.0
    active_rate = raw_active_rate * mult
    gross_rate = rest_rate + active_rate
    return active_rate * mins, gross_rate * mins


def estimate_calories(
    avg_hr,
    duration_sec,
    *,
    age=None,
    weight_lb=None,
    sex="",
    hr_resting=None,
    is_lifting=True,
    active_only=True,
):
    """Estimate calories burned for a constant HR over duration_sec (active or gross)."""
    if not avg_hr or not duration_sec or duration_sec <= 0:
        return 0
    active_kcal, gross_kcal = estimate_bucket_calories(
        avg_hr,
        duration_sec,
        age=age,
        weight_lb=weight_lb,
        sex=sex,
        hr_resting=hr_resting,
        is_lifting=is_lifting,
    )
    return max(0, int(round(active_kcal if active_only else gross_kcal)))


def get_user_hr_profile(gdb, user_id):
    """Fetch per-user HR opt-in setting, profile fields, recorded peak HR, and computed zones."""
    row = gdb.execute(
        "SELECT hr_enabled, hr_max, hr_resting, age, body_weight_lb, sex "
        "FROM user_preferences WHERE user_id = ?",
        (user_id,),
    ).fetchone()
    hr_enabled = bool(row["hr_enabled"]) if row and "hr_enabled" in row.keys() else False
    hr_max = row["hr_max"] if row and "hr_max" in row.keys() else None
    hr_resting = row["hr_resting"] if row and "hr_resting" in row.keys() else None
    age = row["age"] if row and "age" in row.keys() else None
    body_weight_lb = row["body_weight_lb"] if row and "body_weight_lb" in row.keys() else None
    sex = (row["sex"] or "") if row and "sex" in row.keys() else ""
    eff_max = effective_hr_max(hr_max, age)
    zones = compute_zones(hr_max, hr_resting, age)
    peak_row = gdb.execute(
        "SELECT MAX(max_hr) AS peak FROM workout_sessions WHERE user_id = ? AND max_hr IS NOT NULL",
        (user_id,),
    ).fetchone()
    recorded_peak_hr = int(peak_row["peak"]) if peak_row and peak_row["peak"] is not None else None
    return {
        "hr_enabled": hr_enabled,
        "hr_max": hr_max,
        "effective_hr_max": eff_max,
        "recorded_peak_hr": recorded_peak_hr,
        "hr_resting": hr_resting,
        "age": age,
        "body_weight_lb": body_weight_lb,
        "sex": sex,
        "zone_method": "hrr" if (hr_resting is not None and 30 <= int(hr_resting) <= eff_max - 20) else "pct_max",
        "zones": zones,
    }


def summarize_session_hr(samples, duration_sec, profile, *, is_lifting=True, hr_resting_override=None):
    """Compute avg_hr, max_hr, active est_calories, gross_calories, and seconds per zone from HR sample rows."""
    valid = [
        (int(s["elapsed_sec"]), int(s["bpm"]))
        for s in (samples or [])
        if MIN_BPM <= int(s["bpm"]) <= MAX_BPM
    ]
    if not valid:
        return {
            "avg_hr": None,
            "max_hr": None,
            "est_calories": None,
            "gross_calories": None,
            "hr_zones": {},
        }

    valid.sort(key=lambda pair: pair[0])
    bpms = [b for _, b in valid]
    avg_hr = int(round(sum(bpms) / len(bpms)))
    max_hr = max(bpms)

    prof = profile or {}
    eff_resting = hr_resting_override if hr_resting_override is not None else prof.get("hr_resting")
    zones = compute_zones(prof.get("hr_max"), eff_resting, prof.get("age"))

    zone_sec = {"z1": 0, "z2": 0, "z3": 0, "z4": 0, "z5": 0}
    total_active = 0.0
    total_gross = 0.0
    for i, (t, b) in enumerate(valid):
        if i + 1 < len(valid):
            dt = max(1, min(30, valid[i + 1][0] - t))
        else:
            dt = 5
        z = classify_zone(b, zones)
        if 1 <= z <= 5:
            zone_sec[f"z{z}"] += dt
        a_kcal, g_kcal = estimate_bucket_calories(
            b,
            dt,
            age=prof.get("age"),
            weight_lb=prof.get("body_weight_lb"),
            sex=prof.get("sex", ""),
            hr_resting=eff_resting,
            is_lifting=is_lifting,
        )
        total_active += a_kcal
        total_gross += g_kcal

    return {
        "avg_hr": avg_hr,
        "max_hr": max_hr,
        "est_calories": max(0, int(round(total_active))),
        "gross_calories": max(0, int(round(total_gross))),
        "hr_zones": zone_sec,
    }


def downsample_hr_samples(samples, max_points=180):
    """Downsample HR sample rows to at most max_points [{t, bpm}] for chart rendering."""
    pts = [
        {"t": int(s["elapsed_sec"]), "bpm": int(s["bpm"])}
        for s in (samples or [])
        if MIN_BPM <= int(s["bpm"]) <= MAX_BPM
    ]
    n = len(pts)
    if n <= max_points:
        return pts
    step = n / float(max_points)
    out = []
    for i in range(max_points):
        lo = int(i * step)
        hi = max(lo + 1, int((i + 1) * step))
        chunk = pts[lo:hi]
        if not chunk:
            continue
        avg_t = int(round(sum(c["t"] for c in chunk) / len(chunk)))
        avg_b = int(round(sum(c["bpm"] for c in chunk) / len(chunk)))
        out.append({"t": avg_t, "bpm": avg_b})
    return out


def _parse_opt_int(val, lo, hi, label):
    if val is None or val == "":
        return None, None
    try:
        iv = int(round(float(val)))
    except (TypeError, ValueError):
        return None, f"{label} must be a whole number."
    if iv < lo or iv > hi:
        return None, f"{label} must be between {lo} and {hi}."
    return iv, None


def _parse_opt_float(val, lo, hi, label):
    if val is None or val == "":
        return None, None
    try:
        fv = round(float(val), 1)
    except (TypeError, ValueError):
        return None, f"{label} must be a number."
    if fv < lo or fv > hi:
        return None, f"{label} must be between {lo} and {hi}."
    return fv, None


def register_hr_routes(app):
    @app.get("/api/hr/profile")
    def get_hr_profile():
        adb = get_adb()
        target_id, _actor_id, err = resolve_target_user(adb)
        if err:
            return err
        gdb = get_gdb()
        return jsonify(get_user_hr_profile(gdb, target_id))

    @app.put("/api/hr/profile")
    def update_hr_profile():
        adb = get_adb()
        target_id, _actor_id, err = resolve_target_user(adb)
        if err:
            return err
        body = request.get_json(silent=True) or {}
        gdb = get_gdb()
        cur = get_user_hr_profile(gdb, target_id)

        hr_enabled = bool(body["hr_enabled"]) if "hr_enabled" in body else cur["hr_enabled"]
        hr_max, e1 = _parse_opt_int(body["hr_max"], 100, 230, "Max HR") if "hr_max" in body else (cur["hr_max"], None)
        if e1:
            return jsonify(error=e1), 400
        hr_resting, e2 = _parse_opt_int(body["hr_resting"], 30, 120, "Resting HR") if "hr_resting" in body else (cur["hr_resting"], None)
        if e2:
            return jsonify(error=e2), 400
        age, e3 = _parse_opt_int(body["age"], 10, 110, "Age") if "age" in body else (cur["age"], None)
        if e3:
            return jsonify(error=e3), 400
        body_weight_lb, e4 = _parse_opt_float(body["body_weight_lb"], 50, 600, "Body weight") if "body_weight_lb" in body else (cur["body_weight_lb"], None)
        if e4:
            return jsonify(error=e4), 400
        sex = str(body["sex"]).strip().lower() if "sex" in body else cur["sex"]
        if sex not in ("", "male", "female"):
            return jsonify(error="Sex must be 'male', 'female', or blank."), 400

        eff_max = effective_hr_max(hr_max, age)
        if hr_resting is not None and hr_resting >= eff_max - 20:
            return jsonify(error="Resting HR must be at least 20 bpm below Max HR."), 400

        gdb.execute(
            "INSERT INTO user_preferences (user_id, hr_enabled, hr_max, hr_resting, age, body_weight_lb, sex) "
            "VALUES (?, ?, ?, ?, ?, ?, ?) "
            "ON CONFLICT(user_id) DO UPDATE SET "
            "hr_enabled=excluded.hr_enabled, hr_max=excluded.hr_max, hr_resting=excluded.hr_resting, "
            "age=excluded.age, body_weight_lb=excluded.body_weight_lb, sex=excluded.sex",
            (target_id, 1 if hr_enabled else 0, hr_max, hr_resting, age, body_weight_lb, sex),
        )
        gdb.commit()
        return jsonify(get_user_hr_profile(gdb, target_id))
