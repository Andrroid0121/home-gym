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


def effective_hr_max(hr_max=None, age=None):
    """Resolve effective max HR from explicit hr_max, age (220 - age), or default 190."""
    if hr_max is not None:
        return max(100, min(230, int(hr_max)))
    if age is not None:
        return max(120, min(220, 220 - int(age)))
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


def estimate_calories(avg_hr, duration_sec, *, age=None, weight_lb=None, sex=""):
    """Estimate calories burned using Keytel et al. (2005) HR-based equation."""
    if not avg_hr or not duration_sec or duration_sec <= 0:
        return 0
    mins = float(duration_sec) / 60.0
    hr = float(avg_hr)
    a = float(age) if age is not None else 35.0
    w_kg = (float(weight_lb) if weight_lb is not None else 170.0) * 0.45359237

    kcal_m = ((-55.0969 + 0.6309 * hr + 0.1988 * w_kg + 0.2017 * a) / 4.184) * mins
    kcal_f = ((-20.4022 + 0.4472 * hr - 0.1263 * w_kg + 0.0740 * a) / 4.184) * mins

    s = (sex or "").strip().lower()
    if s == "male":
        kcal = kcal_m
    elif s == "female":
        kcal = kcal_f
    else:
        kcal = (kcal_m + kcal_f) / 2.0
    return max(0, int(round(kcal)))


def get_user_hr_profile(gdb, user_id):
    """Fetch per-user HR opt-in setting, profile fields, and computed zones."""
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
    return {
        "hr_enabled": hr_enabled,
        "hr_max": hr_max,
        "effective_hr_max": eff_max,
        "hr_resting": hr_resting,
        "age": age,
        "body_weight_lb": body_weight_lb,
        "sex": sex,
        "zone_method": "hrr" if (hr_resting is not None and 30 <= int(hr_resting) <= eff_max - 20) else "pct_max",
        "zones": zones,
    }


def summarize_session_hr(samples, duration_sec, profile):
    """Compute avg_hr, max_hr, est_calories, and seconds per zone from HR sample rows."""
    valid = [
        (int(s["elapsed_sec"]), int(s["bpm"]))
        for s in (samples or [])
        if MIN_BPM <= int(s["bpm"]) <= MAX_BPM
    ]
    if not valid:
        return {"avg_hr": None, "max_hr": None, "est_calories": None, "hr_zones": {}}

    valid.sort(key=lambda pair: pair[0])
    bpms = [b for _, b in valid]
    avg_hr = int(round(sum(bpms) / len(bpms)))
    max_hr = max(bpms)

    zones = (profile or {}).get("zones") or compute_zones()
    zone_sec = {"z1": 0, "z2": 0, "z3": 0, "z4": 0, "z5": 0}
    for i, (t, b) in enumerate(valid):
        if i + 1 < len(valid):
            dt = max(1, min(30, valid[i + 1][0] - t))
        else:
            dt = 5
        z = classify_zone(b, zones)
        if 1 <= z <= 5:
            zone_sec[f"z{z}"] += dt

    eff_dur = int(duration_sec or 0)
    if eff_dur <= 0:
        eff_dur = max(5, valid[-1][0] - valid[0][0] + 5)

    est_cal = estimate_calories(
        avg_hr,
        eff_dur,
        age=(profile or {}).get("age"),
        weight_lb=(profile or {}).get("body_weight_lb"),
        sex=(profile or {}).get("sex", ""),
    )
    return {
        "avg_hr": avg_hr,
        "max_hr": max_hr,
        "est_calories": est_cal,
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
