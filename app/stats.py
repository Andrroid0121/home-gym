"""Workout volume math, Personal Records (PRs), muscle group usage, calendar, CSV export, and analytics."""
import calendar as _cal
import csv
import io
import json
from datetime import date, datetime, timedelta

from flask import Response, jsonify, request

from app.database import get_adb, get_gdb, now_iso
from app.gym_equipment import MUSCLE_GROUPS
from core.accounts import resolve_target_user

VALID_EXERCISE_METRICS = {
    "best_est_1rm_lb",
    "best_weight_lb",
    "total_volume_lb",
    "best_set_volume_lb",
    "max_reps",
    "total_reps",
    "best_duration_sec",
    "total_duration_sec",
}


VALID_WORKOUT_METRICS = {
    "volume_lb",
    "avg_hr",
    "est_calories",
}


def default_exercise_metric(load_type):
    if load_type == "timed":
        return "best_duration_sec"
    if load_type == "bodyweight":
        return "max_reps"
    return "best_weight_lb"


def set_is_warmup(s):
    try:
        return bool(s["is_warmup"])
    except (KeyError, IndexError, TypeError):
        return False


def compute_set_volume(load_type, laterality, s):
    """Compute total weight lifted (lbs) for a single working set row (dict or sqlite3.Row).

    Warm-up sets return 0.0 so they never skew working-set stats.
    - unilateral: sums completed Left (left_weight * left_reps) + completed Right (right_weight * right_reps).
    - bilateral + per_hand (simultaneous dumbbells): weight * 2 * reps when done.
    - bilateral + total/bodyweight: weight * reps when done.
    """
    if set_is_warmup(s) or load_type == "timed":
        return 0.0
    if laterality == "unilateral":
        vol = 0.0
        if s["left_done"]:
            vol += float(s["left_weight_lb"] or 0) * int(s["left_reps"] or 0)
        if s["right_done"]:
            vol += float(s["right_weight_lb"] or 0) * int(s["right_reps"] or 0)
        return round(vol, 2)
    if not s["done"]:
        return 0.0
    w = float(s["weight_lb"] or 0)
    r = int(s["reps"] or 0)
    mult = 2.0 if load_type == "per_hand" else 1.0
    return round(w * mult * r, 2)


def set_is_completed(laterality, s):
    if laterality == "unilateral":
        return bool(s["left_done"] or s["right_done"])
    return bool(s["done"])


def set_peak_duration_sec(laterality, s):
    """Return peak hold duration (in seconds, stored in reps/left_reps/right_reps) for a completed timed set."""
    best = 0
    if laterality == "unilateral":
        if s["left_done"] and s["left_reps"] is not None:
            best = max(best, int(s["left_reps"] or 0))
        if s["right_done"] and s["right_reps"] is not None:
            best = max(best, int(s["right_reps"] or 0))
    elif s["done"] and s["reps"] is not None:
        best = max(best, int(s["reps"] or 0))
    return max(0, best)


def set_total_duration_sec(laterality, s):
    """Return total hold duration (in seconds) across completed side(s) for a timed set."""
    total = 0
    if laterality == "unilateral":
        if s["left_done"] and s["left_reps"] is not None:
            total += max(0, int(s["left_reps"] or 0))
        if s["right_done"] and s["right_reps"] is not None:
            total += max(0, int(s["right_reps"] or 0))
    elif s["done"] and s["reps"] is not None:
        total += max(0, int(s["reps"] or 0))
    return total


def set_reps_peak_and_total(laterality, s):
    """Return (peak_reps, total_reps) for a completed non-timed set."""
    if laterality == "unilateral":
        vals = []
        if s["left_done"] and s["left_reps"] is not None:
            vals.append(max(0, int(s["left_reps"] or 0)))
        if s["right_done"] and s["right_reps"] is not None:
            vals.append(max(0, int(s["right_reps"] or 0)))
        return (max(vals) if vals else 0), sum(vals)
    if s["done"] and s["reps"] is not None:
        r = max(0, int(s["reps"] or 0))
        return r, r
    return 0, 0


def set_peak_weight_and_1rm(laterality, s):
    """Return (best_weight_lb, est_1rm_lb) for a completed set."""
    candidates = []
    if laterality == "unilateral":
        if s["left_done"] and s["left_weight_lb"] is not None:
            candidates.append((float(s["left_weight_lb"]), int(s["left_reps"] or 0)))
        if s["right_done"] and s["right_weight_lb"] is not None:
            candidates.append((float(s["right_weight_lb"]), int(s["right_reps"] or 0)))
    elif s["done"] and s["weight_lb"] is not None:
        candidates.append((float(s["weight_lb"]), int(s["reps"] or 0)))

    best_w = 0.0
    best_1rm = 0.0
    for w, r in candidates:
        if w > best_w:
            best_w = w
        if w > 0 and r > 0:
            est = w if r == 1 else w * (1.0 + r / 30.0)
            if est > best_1rm:
                best_1rm = est
    return round(best_w, 2), round(best_1rm, 1)


def _cutoff_iso(days):
    if not days or days <= 0:
        return None
    return (datetime.now() - timedelta(days=days)).isoformat(timespec="seconds")


def compute_stats_overview(gdb, user_id, days=30):
    cutoff = _cutoff_iso(days)
    params = [user_id]
    where = "user_id = ? AND ended_at IS NOT NULL"
    if cutoff:
        where += " AND started_at >= ?"
        params.append(cutoff)

    rows = gdb.execute(
        f"SELECT id, title, started_at, ended_at, duration_sec, total_volume_lb "
        f"FROM workout_sessions WHERE {where} ORDER BY started_at ASC",
        params,
    ).fetchall()

    total_sessions = len(rows)
    total_duration_sec = sum(int(r["duration_sec"] or 0) for r in rows)
    total_volume_lb = round(sum(float(r["total_volume_lb"] or 0) for r in rows), 1)
    avg_duration_sec = int(total_duration_sec / total_sessions) if total_sessions else 0
    avg_volume_per_session = round(total_volume_lb / total_sessions, 1) if total_sessions else 0.0

    # Count completed working sets (excluding warm-ups) & exercises across sessions in this window
    if rows:
        sids = [r["id"] for r in rows]
        ph = ",".join("?" for _ in sids)
        row_counts = gdb.execute(
            f"SELECT COUNT(*) AS sets_cnt, COUNT(DISTINCT se.id) AS ex_cnt "
            f"FROM session_sets ss "
            f"JOIN session_exercises se ON se.id = ss.session_exercise_id "
            f"WHERE se.session_id IN ({ph}) AND COALESCE(ss.is_warmup, 0) = 0 "
            f"AND (ss.done = 1 OR ss.left_done = 1 OR ss.right_done = 1)",
            sids,
        ).fetchone()
        total_working_sets = int(row_counts["sets_cnt"] or 0)
        total_working_exercises = int(row_counts["ex_cnt"] or 0)
    else:
        total_working_sets = 0
        total_working_exercises = 0

    sets_per_session = round(total_working_sets / total_sessions, 1) if total_sessions else 0.0
    exercises_per_session = round(total_working_exercises / total_sessions, 1) if total_sessions else 0.0

    # Average per-week & per-month pacing over the selected window
    if not rows:
        avg_hours_per_week = 0.0
        avg_hours_per_month = 0.0
        sessions_per_week = 0.0
        sets_per_week = 0.0
    else:
        if days and days > 0:
            weeks = max(1.0, days / 7.0)
        else:
            try:
                first_d = date.fromisoformat(rows[0]["started_at"][:10])
                span_days = max(7, (date.today() - first_d).days + 1)
            except ValueError:
                span_days = 7
            weeks = span_days / 7.0
        avg_hours_per_week = round((total_duration_sec / 3600.0) / weeks, 1)
        avg_hours_per_month = round((total_duration_sec / 3600.0) / max(1.0, weeks / 4.345), 1)
        sessions_per_week = round(total_sessions / weeks, 1)
        sets_per_week = round(total_working_sets / weeks, 1)

    series = [
        {
            "id": r["id"],
            "title": r["title"],
            "date": r["started_at"][:10],
            "volume_lb": round(float(r["total_volume_lb"] or 0), 1),
            "duration_sec": int(r["duration_sec"] or 0),
        }
        for r in rows[-20:]
    ]

    return {
        "days": days,
        "total_sessions": total_sessions,
        "sessions_per_week": sessions_per_week,
        "total_duration_sec": total_duration_sec,
        "avg_duration_sec": avg_duration_sec,
        "total_working_sets": total_working_sets,
        "sets_per_week": sets_per_week,
        "sets_per_session": sets_per_session,
        "exercises_per_session": exercises_per_session,
        "total_volume_lb": total_volume_lb,
        "avg_volume_per_session": avg_volume_per_session,
        "avg_hours_per_week": avg_hours_per_week,
        "avg_hours_per_month": avg_hours_per_month,
        "recent_series": series,
    }


def compute_personal_records(gdb, user_id, *, exclude_session_id=None):
    """Return dict[exercise_id] -> PR stats across completed sessions for `user_id`."""
    params = [user_id]
    extra = ""
    if exclude_session_id is not None:
        extra = " AND ws.id != ?"
        params.append(exclude_session_id)

    rows = gdb.execute(
        "SELECT ws.id AS session_id, ws.started_at, e.id AS exercise_id, e.name AS exercise_name, "
        "e.laterality, e.load_type, e.equipment_category, e.primary_muscles_json, e.secondary_muscles_json, ss.* "
        "FROM session_sets ss "
        "JOIN session_exercises se ON se.id = ss.session_exercise_id "
        "JOIN workout_sessions ws ON ws.id = se.session_id "
        "JOIN exercises e ON e.id = se.exercise_id "
        f"WHERE ws.user_id = ? AND ws.ended_at IS NOT NULL{extra} "
        "ORDER BY ws.started_at ASC, ss.id ASC",
        params,
    ).fetchall()

    prs = {}
    sess_vol = {}
    for r in rows:
        if set_is_warmup(r) or not set_is_completed(r["laterality"], r):
            continue
        eid = r["exercise_id"]
        best_w, est_1rm = set_peak_weight_and_1rm(r["laterality"], r)
        best_dur = set_peak_duration_sec(r["laterality"], r) if r["load_type"] == "timed" else 0
        peak_reps = 0 if r["load_type"] == "timed" else set_reps_peak_and_total(r["laterality"], r)[0]
        vol = compute_set_volume(r["load_type"], r["laterality"], r)
        rec = prs.setdefault(
            eid,
            {
                "exercise_id": eid,
                "exercise_name": r["exercise_name"],
                "equipment_category": r["equipment_category"],
                "laterality": r["laterality"],
                "load_type": r["load_type"],
                "primary_muscles": json.loads(r["primary_muscles_json"] or "[]"),
                "secondary_muscles": json.loads(r["secondary_muscles_json"] or "[]"),
                "max_weight_lb": 0.0,
                "max_weight_date": None,
                "best_est_1rm_lb": 0.0,
                "best_est_1rm_date": None,
                "best_set_volume_lb": 0.0,
                "best_set_volume_date": None,
                "best_session_volume_lb": 0.0,
                "max_reps": 0,
                "max_reps_date": None,
                "best_duration_sec": 0,
                "best_duration_date": None,
                "total_sets": 0,
            },
        )
        rec["total_sets"] += 1
        d = r["started_at"][:10]
        if best_w > rec["max_weight_lb"]:
            rec["max_weight_lb"] = best_w
            rec["max_weight_date"] = d
        if est_1rm > rec["best_est_1rm_lb"]:
            rec["best_est_1rm_lb"] = est_1rm
            rec["best_est_1rm_date"] = d
        if vol > rec["best_set_volume_lb"]:
            rec["best_set_volume_lb"] = vol
            rec["best_set_volume_date"] = d
        if vol > 0:
            sv_key = (eid, r["session_id"])
            sess_vol[sv_key] = round(sess_vol.get(sv_key, 0.0) + vol, 1)
            if sess_vol[sv_key] > rec["best_session_volume_lb"]:
                rec["best_session_volume_lb"] = sess_vol[sv_key]
        if peak_reps > rec["max_reps"]:
            rec["max_reps"] = peak_reps
            rec["max_reps_date"] = d
        if best_dur > rec["best_duration_sec"]:
            rec["best_duration_sec"] = best_dur
            rec["best_duration_date"] = d

    return prs


def compute_muscle_usage(gdb, user_id, days=30):
    cutoff = _cutoff_iso(days)
    params = [user_id]
    where = "ws.user_id = ? AND ws.ended_at IS NOT NULL"
    if cutoff:
        where += " AND ws.started_at >= ?"
        params.append(cutoff)

    rows = gdb.execute(
        "SELECT e.laterality, e.load_type, e.primary_muscles_json, e.secondary_muscles_json, ss.* "
        "FROM session_sets ss "
        "JOIN session_exercises se ON se.id = ss.session_exercise_id "
        "JOIN workout_sessions ws ON ws.id = se.session_id "
        "JOIN exercises e ON e.id = se.exercise_id "
        f"WHERE {where}",
        params,
    ).fetchall()

    usage = {m: {"muscle": m, "sets": 0.0, "volume_lb": 0.0} for m in MUSCLE_GROUPS}
    for r in rows:
        if set_is_warmup(r) or not set_is_completed(r["laterality"], r):
            continue
        vol = compute_set_volume(r["load_type"], r["laterality"], r)
        prim = json.loads(r["primary_muscles_json"] or "[]")
        sec = json.loads(r["secondary_muscles_json"] or "[]")
        for m in prim:
            if m in usage:
                usage[m]["sets"] = round(usage[m]["sets"] + 1.0, 1)
                usage[m]["volume_lb"] = round(usage[m]["volume_lb"] + vol, 1)
        for m in sec:
            if m in usage:
                usage[m]["sets"] = round(usage[m]["sets"] + 0.5, 1)
                usage[m]["volume_lb"] = round(usage[m]["volume_lb"] + vol * 0.5, 1)

    return sorted(usage.values(), key=lambda x: (-x["sets"], x["muscle"]))


def compute_exercise_history(gdb, user_id, exercise_id, days=0):
    ex = gdb.execute("SELECT * FROM exercises WHERE id=?", (exercise_id,)).fetchone()
    if not ex:
        return None
    cutoff = _cutoff_iso(days)
    params = [user_id, exercise_id]
    where = "ws.user_id = ? AND ws.ended_at IS NOT NULL AND se.exercise_id = ?"
    if cutoff:
        where += " AND ws.started_at >= ?"
        params.append(cutoff)
    rows = gdb.execute(
        "SELECT ws.id AS session_id, ws.title, ws.started_at, ss.* "
        "FROM session_sets ss "
        "JOIN session_exercises se ON se.id = ss.session_exercise_id "
        "JOIN workout_sessions ws ON ws.id = se.session_id "
        f"WHERE {where} "
        "ORDER BY ws.started_at ASC, ws.id ASC, ss.set_number ASC",
        params,
    ).fetchall()

    by_sess = {}
    order = []
    for r in rows:
        if set_is_warmup(r) or not set_is_completed(ex["laterality"], r):
            continue
        sid = r["session_id"]
        if sid not in by_sess:
            by_sess[sid] = {
                "session_id": sid,
                "title": r["title"],
                "date": r["started_at"][:10],
                "best_weight_lb": 0.0,
                "best_est_1rm_lb": 0.0,
                "best_set_volume_lb": 0.0,
                "max_reps": 0,
                "total_reps": 0,
                "best_duration_sec": 0,
                "total_duration_sec": 0,
                "total_volume_lb": 0.0,
                "completed_sets": 0,
            }
            order.append(sid)
        entry = by_sess[sid]
        bw, est = set_peak_weight_and_1rm(ex["laterality"], r)
        is_timed = ex["load_type"] == "timed"
        dur = set_peak_duration_sec(ex["laterality"], r) if is_timed else 0
        tot_dur = set_total_duration_sec(ex["laterality"], r) if is_timed else 0
        peak_reps, tot_reps = (0, 0) if is_timed else set_reps_peak_and_total(ex["laterality"], r)
        vol = compute_set_volume(ex["load_type"], ex["laterality"], r)
        entry["best_weight_lb"] = max(entry["best_weight_lb"], bw)
        entry["best_est_1rm_lb"] = max(entry["best_est_1rm_lb"], est)
        entry["best_set_volume_lb"] = max(entry["best_set_volume_lb"], vol)
        entry["max_reps"] = max(entry["max_reps"], peak_reps)
        entry["total_reps"] += tot_reps
        entry["best_duration_sec"] = max(entry["best_duration_sec"], dur)
        entry["total_duration_sec"] += tot_dur
        entry["total_volume_lb"] = round(entry["total_volume_lb"] + vol, 1)
        entry["completed_sets"] += 1

    return {
        "exercise_id": ex["id"],
        "exercise_name": ex["name"],
        "laterality": ex["laterality"],
        "load_type": ex["load_type"],
        "points": [by_sess[sid] for sid in order],
    }


def compute_muscle_history(gdb, user_id, muscle, days=30):
    if muscle not in MUSCLE_GROUPS:
        return None
    cutoff = _cutoff_iso(days)
    params = [user_id]
    where = "ws.user_id = ? AND ws.ended_at IS NOT NULL"
    if cutoff:
        where += " AND ws.started_at >= ?"
        params.append(cutoff)

    rows = gdb.execute(
        "SELECT ws.id AS session_id, ws.title, ws.started_at, e.laterality, e.load_type, "
        "e.primary_muscles_json, e.secondary_muscles_json, ss.* "
        "FROM session_sets ss "
        "JOIN session_exercises se ON se.id = ss.session_exercise_id "
        "JOIN workout_sessions ws ON ws.id = se.session_id "
        "JOIN exercises e ON e.id = se.exercise_id "
        f"WHERE {where} ORDER BY ws.started_at ASC, ss.id ASC",
        params,
    ).fetchall()

    by_sess = {}
    order = []
    for r in rows:
        if set_is_warmup(r) or not set_is_completed(r["laterality"], r):
            continue
        prim = json.loads(r["primary_muscles_json"] or "[]")
        sec = json.loads(r["secondary_muscles_json"] or "[]")
        weight = 1.0 if muscle in prim else (0.5 if muscle in sec else 0.0)
        if weight == 0.0:
            continue
        sid = r["session_id"]
        if sid not in by_sess:
            by_sess[sid] = {
                "session_id": sid,
                "title": r["title"],
                "date": r["started_at"][:10],
                "volume_lb": 0.0,
                "sets": 0.0,
            }
            order.append(sid)
        vol = compute_set_volume(r["load_type"], r["laterality"], r)
        by_sess[sid]["volume_lb"] = round(by_sess[sid]["volume_lb"] + vol * weight, 1)
        by_sess[sid]["sets"] = round(by_sess[sid]["sets"] + weight, 1)

    return {
        "muscle": muscle,
        "days": days,
        "points": [by_sess[sid] for sid in order],
    }


def compute_workout_calendar(gdb, user_id, year, month):
    """Return completed sessions for (year, month) grouped by day, plus active weekly streak."""
    month_prefix = f"{year:04d}-{month:02d}"
    rows = gdb.execute(
        "SELECT id, title, started_at, duration_sec, total_volume_lb "
        "FROM workout_sessions "
        "WHERE user_id = ? AND ended_at IS NOT NULL AND substr(started_at, 1, 7) = ? "
        "ORDER BY started_at ASC",
        (user_id, month_prefix),
    ).fetchall()

    days_map = {}
    for r in rows:
        d = r["started_at"][:10]
        days_map.setdefault(d, []).append({
            "id": r["id"],
            "title": r["title"],
            "duration_sec": int(r["duration_sec"] or 0),
            "total_volume_lb": round(float(r["total_volume_lb"] or 0), 1),
        })

    # Compute active weekly streak (consecutive ISO weeks with >= 1 workout)
    all_dates = gdb.execute(
        "SELECT DISTINCT substr(started_at, 1, 10) AS d FROM workout_sessions "
        "WHERE user_id = ? AND ended_at IS NOT NULL ORDER BY d DESC",
        (user_id,),
    ).fetchall()
    trained_weeks = set()
    for r in all_dates:
        try:
            dt = date.fromisoformat(r["d"])
            # Start of ISO week (Monday)
            trained_weeks.add(dt - timedelta(days=dt.weekday()))
        except ValueError:
            continue

    today = date.today()
    cur_week = today - timedelta(days=today.weekday())
    weekly_streak = 0
    check_w = cur_week if cur_week in trained_weeks else (cur_week - timedelta(days=7))
    while check_w in trained_weeks:
        weekly_streak += 1
        check_w -= timedelta(days=7)

    first_weekday, num_days = _cal.monthrange(year, month)
    # Convert Monday=0..Sunday=6 to Sunday=0..Saturday=6 for standard calendar grid
    start_dow = (first_weekday + 1) % 7

    return {
        "year": year,
        "month": month,
        "num_days": num_days,
        "start_dow": start_dow,
        "days": days_map,
        "trained_days_in_month": len(days_map),
        "sessions_in_month": len(rows),
        "weekly_streak": weekly_streak,
    }


def build_workouts_csv(gdb, user_id):
    """Build CSV export of all completed workouts and sets for `user_id`."""
    rows = gdb.execute(
        "SELECT ws.id AS session_id, ws.title, ws.started_at, ws.duration_sec, "
        "e.name AS exercise_name, e.laterality, e.load_type, ss.* "
        "FROM workout_sessions ws "
        "JOIN session_exercises se ON se.session_id = ws.id "
        "JOIN exercises e ON e.id = se.exercise_id "
        "JOIN session_sets ss ON ss.session_exercise_id = se.id "
        "WHERE ws.user_id = ? AND ws.ended_at IS NOT NULL "
        "ORDER BY ws.started_at DESC, se.sort_order ASC, ss.set_number ASC",
        (user_id,),
    ).fetchall()

    buf = io.StringIO()
    writer = csv.writer(buf)
    writer.writerow([
        "date",
        "session_id",
        "session_title",
        "duration_min",
        "exercise",
        "set_number",
        "warmup",
        "laterality",
        "load_type",
        "weight_lb",
        "reps",
        "left_weight_lb",
        "left_reps",
        "right_weight_lb",
        "right_reps",
        "volume_lb",
        "notes",
    ])
    for r in rows:
        if not set_is_completed(r["laterality"], r):
            continue
        vol = compute_set_volume(r["load_type"], r["laterality"], r)
        dur_min = round(int(r["duration_sec"] or 0) / 60.0, 1)
        writer.writerow([
            r["started_at"][:10],
            r["session_id"],
            r["title"],
            dur_min,
            r["exercise_name"],
            r["set_number"],
            "yes" if set_is_warmup(r) else "no",
            r["laterality"],
            r["load_type"],
            "" if r["weight_lb"] is None else r["weight_lb"],
            "" if r["reps"] is None else r["reps"],
            "" if r["left_weight_lb"] is None else r["left_weight_lb"],
            "" if r["left_reps"] is None else r["left_reps"],
            "" if r["right_weight_lb"] is None else r["right_weight_lb"],
            "" if r["right_reps"] is None else r["right_reps"],
            vol,
            r["notes"] if "notes" in r.keys() else "",
        ])
    return buf.getvalue()


def compute_workout_day_trends(gdb, user_id, days=30):
    """Group completed sessions into apples-to-apples workout-day trend series.

    Prioritizes the user's current Active Plan days (matching sessions across copies/deleted copies),
    followed by other logged workout titles.
    """
    cutoff = _cutoff_iso(days)
    params = [user_id]
    where = "user_id = ? AND ended_at IS NOT NULL"
    if cutoff:
        where += " AND started_at >= ?"
        params.append(cutoff)

    sess_rows = gdb.execute(
        f"SELECT id, plan_id, plan_day_id, title, started_at, duration_sec, total_volume_lb, "
        f"avg_hr, max_hr, est_calories "
        f"FROM workout_sessions WHERE {where} ORDER BY started_at ASC, id ASC",
        params,
    ).fetchall()

    # Pre-count completed working sets (excluding warm-ups) per session
    sets_by_sid = {}
    if sess_rows:
        sids = [r["id"] for r in sess_rows]
        ph = ",".join("?" for _ in sids)
        for sr in gdb.execute(
            f"SELECT se.session_id, COUNT(*) AS cnt FROM session_sets ss "
            f"JOIN session_exercises se ON se.id = ss.session_exercise_id "
            f"WHERE se.session_id IN ({ph}) AND COALESCE(ss.is_warmup, 0) = 0 "
            f"AND (ss.done = 1 OR ss.left_done = 1 OR ss.right_done = 1) "
            f"GROUP BY se.session_id",
            sids,
        ).fetchall():
            sets_by_sid[sr["session_id"]] = int(sr["cnt"])

    # Load user's Active Plan (if set)
    active_plan_name = None
    active_buckets = []
    day_id_to_bucket = {}
    title_to_bucket = {}

    pref = gdb.execute(
        "SELECT active_plan_id FROM user_preferences WHERE user_id = ?", (user_id,)
    ).fetchone()
    if pref and pref["active_plan_id"] is not None:
        plan = gdb.execute("SELECT * FROM workout_plans WHERE id = ?", (pref["active_plan_id"],)).fetchone()
        if plan:
            active_plan_name = plan["name"]
            p_days = gdb.execute(
                "SELECT * FROM plan_days WHERE plan_id = ? ORDER BY sort_order ASC, id ASC",
                (plan["id"],),
            ).fetchall()
            if len(p_days) > 1:
                for d in p_days:
                    b = {
                        "key": f"day:{d['id']}",
                        "label": d["name"],
                        "plan_name": plan["name"],
                        "group": "active",
                        "points": [],
                    }
                    active_buckets.append(b)
                    day_id_to_bucket[d["id"]] = b
                    title_to_bucket[f"{plan['name']} — {d['name']}".lower()] = b
            else:
                b = {
                    "key": f"plan:{plan['id']}",
                    "label": plan["name"],
                    "plan_name": None,
                    "group": "active",
                    "points": [],
                }
                active_buckets.append(b)
                if p_days:
                    day_id_to_bucket[p_days[0]["id"]] = b
                title_to_bucket[plan["name"].lower()] = b

    other_buckets = {}
    for r in sess_rows:
        pt = {
            "id": r["id"],
            "date": r["started_at"][:10],
            "title": r["title"],
            "volume_lb": round(float(r["total_volume_lb"] or 0), 1),
            "duration_min": round(int(r["duration_sec"] or 0) / 60.0, 1),
            "working_sets": sets_by_sid.get(r["id"], 0),
            "avg_hr": r["avg_hr"],
            "max_hr": r["max_hr"],
            "est_calories": r["est_calories"],
        }
        t_low = (r["title"] or "").strip().lower()
        target = day_id_to_bucket.get(r["plan_day_id"]) or title_to_bucket.get(t_low)
        if target is not None:
            target["points"].append(pt)
        else:
            key = f"title:{t_low}"
            if key not in other_buckets:
                raw_title = (r["title"] or "Workout").strip()
                if " — " in raw_title:
                    p_name, d_label = raw_title.split(" — ", 1)
                    b_label = d_label.strip() or raw_title
                    b_plan = p_name.strip() or None
                else:
                    b_label = raw_title
                    b_plan = None
                other_buckets[key] = {
                    "key": key,
                    "label": b_label,
                    "plan_name": b_plan,
                    "group": "other",
                    "points": [],
                }
            other_buckets[key]["points"].append(pt)

    other_sorted = sorted(
        other_buckets.values(),
        key=lambda b: (-len(b["points"]), b["label"].lower()),
    )

    return {
        "days": days,
        "active_plan_name": active_plan_name,
        "workouts": active_buckets + other_sorted,
    }


def compute_hr_stats(gdb, user_id, days=30):
    """Aggregate heart rate metrics, cumulative time-in-zones, and session trend points for a date range."""
    pref = gdb.execute(
        "SELECT hr_enabled FROM user_preferences WHERE user_id = ?", (user_id,)
    ).fetchone()
    hr_enabled = bool(pref["hr_enabled"]) if pref and "hr_enabled" in pref.keys() else False
    if not hr_enabled:
        return {
            "days": days,
            "hr_enabled": False,
            "session_count": 0,
            "avg_hr": None,
            "peak_hr": None,
            "total_calories": 0,
            "avg_calories": 0,
            "hr_zones": {},
            "points": [],
        }

    cutoff = _cutoff_iso(days)
    params = [user_id]
    where = "user_id = ? AND ended_at IS NOT NULL AND avg_hr IS NOT NULL"
    if cutoff:
        where += " AND started_at >= ?"
        params.append(cutoff)

    rows = gdb.execute(
        f"SELECT id, title, started_at, avg_hr, max_hr, est_calories, hr_zones_json "
        f"FROM workout_sessions WHERE {where} ORDER BY started_at ASC, id ASC",
        params,
    ).fetchall()

    if not rows:
        return {
            "days": days,
            "hr_enabled": True,
            "session_count": 0,
            "avg_hr": None,
            "peak_hr": None,
            "total_calories": 0,
            "avg_calories": 0,
            "hr_zones": {},
            "points": [],
        }

    avg_hrs = [int(r["avg_hr"]) for r in rows if r["avg_hr"] is not None]
    max_hrs = [int(r["max_hr"]) for r in rows if r["max_hr"] is not None]
    cals = [int(r["est_calories"]) for r in rows if r["est_calories"] is not None]

    cum_zones = {"z1": 0, "z2": 0, "z3": 0, "z4": 0, "z5": 0}
    points = []
    for r in rows:
        try:
            zmap = json.loads(r["hr_zones_json"] or "{}")
        except (TypeError, ValueError):
            zmap = {}
        for k in cum_zones:
            cum_zones[k] += int(zmap.get(k) or 0)
        points.append({
            "id": r["id"],
            "date": r["started_at"][:10],
            "title": r["title"],
            "avg_hr": r["avg_hr"],
            "max_hr": r["max_hr"],
            "est_calories": r["est_calories"],
        })

    total_cal = sum(cals)
    return {
        "days": days,
        "hr_enabled": True,
        "session_count": len(rows),
        "avg_hr": int(round(sum(avg_hrs) / len(avg_hrs))) if avg_hrs else None,
        "peak_hr": max(max_hrs) if max_hrs else None,
        "total_calories": total_cal,
        "avg_calories": int(round(total_cal / len(cals))) if cals else 0,
        "hr_zones": cum_zones,
        "points": points,
    }


def compute_tracked_exercises(gdb, user_id, days=30):
    """Return user's pinned/tracked exercises with all-time PR summaries and windowed trend points."""
    rows = gdb.execute(
        "SELECT ut.exercise_id, ut.metric, ut.sort_order, e.name, e.load_type, e.laterality, "
        "e.equipment_category, e.primary_muscles_json, e.secondary_muscles_json "
        "FROM user_tracked_exercises ut "
        "JOIN exercises e ON e.id = ut.exercise_id "
        "WHERE ut.user_id = ? "
        "ORDER BY ut.sort_order ASC, ut.created_at ASC",
        (user_id,),
    ).fetchall()

    prs_map = compute_personal_records(gdb, user_id)

    # Count distinct completed sessions per exercise for the Add Exercise picker
    logged_counts = {}
    for cr in gdb.execute(
        "SELECT se.exercise_id, COUNT(DISTINCT ws.id) AS cnt "
        "FROM session_exercises se "
        "JOIN workout_sessions ws ON ws.id = se.session_id "
        "JOIN session_sets ss ON ss.session_exercise_id = se.id "
        "WHERE ws.user_id = ? AND ws.ended_at IS NOT NULL "
        "AND COALESCE(ss.is_warmup, 0) = 0 "
        "AND (ss.done = 1 OR ss.left_done = 1 OR ss.right_done = 1) "
        "GROUP BY se.exercise_id",
        (user_id,),
    ).fetchall():
        logged_counts[str(cr["exercise_id"])] = int(cr["cnt"])

    items = []
    for r in rows:
        eid = r["exercise_id"]
        hist = compute_exercise_history(gdb, user_id, eid, days=days)
        pr = prs_map.get(eid)
        metric = r["metric"] if r["metric"] in VALID_EXERCISE_METRICS else default_exercise_metric(r["load_type"])
        items.append({
            "exercise_id": eid,
            "exercise_name": r["name"],
            "load_type": r["load_type"],
            "laterality": r["laterality"],
            "equipment_category": r["equipment_category"],
            "primary_muscles": json.loads(r["primary_muscles_json"] or "[]"),
            "secondary_muscles": json.loads(r["secondary_muscles_json"] or "[]"),
            "metric": metric,
            "pr": {
                "max_weight_lb": pr["max_weight_lb"] if pr else 0.0,
                "best_est_1rm_lb": pr["best_est_1rm_lb"] if pr else 0.0,
                "best_set_volume_lb": pr["best_set_volume_lb"] if pr else 0.0,
                "best_session_volume_lb": pr["best_session_volume_lb"] if pr else 0.0,
                "max_reps": pr["max_reps"] if pr else 0,
                "best_duration_sec": pr["best_duration_sec"] if pr else 0,
                "total_sets": pr["total_sets"] if pr else 0,
            },
            "points": hist["points"] if hist else [],
        })

    return {
        "days": days,
        "exercises": items,
        "logged_counts": logged_counts,
    }


def compute_tracked_workouts(gdb, user_id, days=30):
    """Return user's pinned/tracked workouts with windowed trend points and all available workouts to pin."""
    rows = gdb.execute(
        "SELECT workout_key, metric, sort_order FROM user_tracked_workouts "
        "WHERE user_id = ? ORDER BY sort_order ASC, created_at ASC",
        (user_id,),
    ).fetchall()

    all_time = compute_workout_day_trends(gdb, user_id, days=0)["workouts"]
    windowed = all_time if (not days or days <= 0) else compute_workout_day_trends(gdb, user_id, days=days)["workouts"]

    all_by_key = {w["key"]: w for w in all_time}
    win_by_key = {w["key"]: w for w in windowed}

    pinned = []
    for r in rows:
        key = r["workout_key"]
        all_w = all_by_key.get(key)
        win_w = win_by_key.get(key)
        if not all_w and not win_w:
            continue
        label = (win_w or all_w)["label"]
        plan_name = (win_w or all_w).get("plan_name")
        pts = (win_w["points"] if win_w else [])
        all_pts = (all_w["points"] if all_w else pts)
        best_vol = max((float(p.get("volume_lb") or 0) for p in all_pts), default=0.0)
        metric = r["metric"] if r["metric"] in VALID_WORKOUT_METRICS else "volume_lb"
        pinned.append({
            "key": key,
            "label": label,
            "plan_name": plan_name,
            "metric": metric,
            "total_sessions": len(all_pts),
            "best_volume_lb": round(best_vol, 1),
            "points": pts,
        })

    available = [
        {
            "key": w["key"],
            "label": w["label"],
            "plan_name": w.get("plan_name"),
            "group": w["group"],
            "session_count": len(w["points"]),
            "has_volume": any(float(p.get("volume_lb") or 0) > 0 for p in w["points"]),
            "has_hr": any(float(p.get("avg_hr") or 0) > 0 for p in w["points"]),
        }
        for w in all_time
        if w["points"]
    ]

    return {
        "days": days,
        "workouts": pinned,
        "available": available,
    }


def register_stats_routes(app):
    @app.get("/api/stats/overview")
    def api_stats_overview():
        target_id, _actor_id, err = resolve_target_user(get_adb())
        if err:
            return err
        try:
            days = int(request.args.get("days", 30))
        except ValueError:
            days = 30
        return jsonify(compute_stats_overview(get_gdb(), target_id, days=days))

    @app.get("/api/stats/prs")
    def api_stats_prs():
        target_id, _actor_id, err = resolve_target_user(get_adb())
        if err:
            return err
        prs = compute_personal_records(get_gdb(), target_id)
        items = sorted(prs.values(), key=lambda r: (-r["max_weight_lb"], r["exercise_name"].lower()))
        return jsonify(prs=items)

    @app.get("/api/stats/muscles")
    def api_stats_muscles():
        target_id, _actor_id, err = resolve_target_user(get_adb())
        if err:
            return err
        try:
            days = int(request.args.get("days", 30))
        except ValueError:
            days = 30
        return jsonify(days=days, muscles=compute_muscle_usage(get_gdb(), target_id, days=days))

    @app.get("/api/stats/exercise/<int:exercise_id>")
    def api_stats_exercise(exercise_id):
        target_id, _actor_id, err = resolve_target_user(get_adb())
        if err:
            return err
        try:
            days = int(request.args.get("days", 0))
        except ValueError:
            days = 0
        data = compute_exercise_history(get_gdb(), target_id, exercise_id, days=days)
        if data is None:
            return jsonify(error="Exercise not found."), 404
        return jsonify(data)

    @app.get("/api/stats/muscle/<muscle>")
    def api_stats_muscle(muscle):
        target_id, _actor_id, err = resolve_target_user(get_adb())
        if err:
            return err
        try:
            days = int(request.args.get("days", 30))
        except ValueError:
            days = 30
        data = compute_muscle_history(get_gdb(), target_id, muscle, days=days)
        if data is None:
            return jsonify(error="Unknown muscle group."), 404
        return jsonify(data)

    @app.get("/api/stats/calendar")
    def api_stats_calendar():
        target_id, _actor_id, err = resolve_target_user(get_adb())
        if err:
            return err
        today = date.today()
        try:
            year = int(request.args.get("year", today.year))
            month = int(request.args.get("month", today.month))
            if not (2000 <= year <= 2100 and 1 <= month <= 12):
                raise ValueError
        except ValueError:
            year, month = today.year, today.month
        return jsonify(compute_workout_calendar(get_gdb(), target_id, year, month))

    @app.get("/api/stats/workout-days")
    def api_stats_workout_days():
        target_id, _actor_id, err = resolve_target_user(get_adb())
        if err:
            return err
        try:
            days = int(request.args.get("days", 30))
        except ValueError:
            days = 30
        return jsonify(compute_workout_day_trends(get_gdb(), target_id, days=days))

    @app.get("/api/stats/heart-rate")
    def api_stats_heart_rate():
        target_id, _actor_id, err = resolve_target_user(get_adb())
        if err:
            return err
        try:
            days = int(request.args.get("days", 30))
        except ValueError:
            days = 30
        return jsonify(compute_hr_stats(get_gdb(), target_id, days=days))

    @app.get("/api/stats/tracked-exercises")
    def api_stats_tracked_exercises_list():
        target_id, _actor_id, err = resolve_target_user(get_adb())
        if err:
            return err
        try:
            days = int(request.args.get("days", 30))
        except ValueError:
            days = 30
        return jsonify(compute_tracked_exercises(get_gdb(), target_id, days=days))

    @app.post("/api/stats/tracked-exercises")
    def api_stats_tracked_exercises_add():
        target_id, _actor_id, err = resolve_target_user(get_adb())
        if err:
            return err
        body = request.get_json(silent=True) or {}
        try:
            exercise_id = int(body.get("exercise_id"))
        except (TypeError, ValueError):
            return jsonify(error="exercise_id is required."), 400
        gdb = get_gdb()
        ex = gdb.execute("SELECT id, load_type FROM exercises WHERE id=?", (exercise_id,)).fetchone()
        if not ex:
            return jsonify(error="Exercise not found."), 404
        metric = body.get("metric")
        if metric not in VALID_EXERCISE_METRICS:
            metric = default_exercise_metric(ex["load_type"])
        max_order = gdb.execute(
            "SELECT COALESCE(MAX(sort_order), -1) FROM user_tracked_exercises WHERE user_id=?",
            (target_id,),
        ).fetchone()[0]
        gdb.execute(
            "INSERT OR IGNORE INTO user_tracked_exercises (user_id, exercise_id, metric, sort_order, created_at) "
            "VALUES (?, ?, ?, ?, ?)",
            (target_id, exercise_id, metric, max_order + 1, now_iso()),
        )
        gdb.commit()
        return jsonify(ok=True, exercise_id=exercise_id, metric=metric), 201

    @app.patch("/api/stats/tracked-exercises/<int:exercise_id>")
    def api_stats_tracked_exercises_update(exercise_id):
        target_id, _actor_id, err = resolve_target_user(get_adb())
        if err:
            return err
        body = request.get_json(silent=True) or {}
        metric = body.get("metric")
        if metric not in VALID_EXERCISE_METRICS:
            return jsonify(error="Invalid metric."), 400
        gdb = get_gdb()
        cur = gdb.execute(
            "UPDATE user_tracked_exercises SET metric=? WHERE user_id=? AND exercise_id=?",
            (metric, target_id, exercise_id),
        )
        if cur.rowcount == 0:
            return jsonify(error="Tracked exercise not found."), 404
        gdb.commit()
        return jsonify(ok=True, exercise_id=exercise_id, metric=metric)

    @app.delete("/api/stats/tracked-exercises/<int:exercise_id>")
    def api_stats_tracked_exercises_delete(exercise_id):
        target_id, _actor_id, err = resolve_target_user(get_adb())
        if err:
            return err
        gdb = get_gdb()
        gdb.execute(
            "DELETE FROM user_tracked_exercises WHERE user_id=? AND exercise_id=?",
            (target_id, exercise_id),
        )
        gdb.commit()
        return jsonify(ok=True)

    @app.put("/api/stats/tracked-exercises/order")
    def api_stats_tracked_exercises_reorder():
        target_id, _actor_id, err = resolve_target_user(get_adb())
        if err:
            return err
        body = request.get_json(silent=True) or {}
        raw_ids = body.get("exercise_ids")
        if not isinstance(raw_ids, list):
            return jsonify(error="exercise_ids list is required."), 400
        gdb = get_gdb()
        for idx, raw_eid in enumerate(raw_ids):
            try:
                eid = int(raw_eid)
            except (TypeError, ValueError):
                continue
            gdb.execute(
                "UPDATE user_tracked_exercises SET sort_order=? WHERE user_id=? AND exercise_id=?",
                (idx, target_id, eid),
            )
        gdb.commit()
        return jsonify(ok=True)

    @app.get("/api/stats/tracked-workouts")
    def api_stats_tracked_workouts_list():
        target_id, _actor_id, err = resolve_target_user(get_adb())
        if err:
            return err
        try:
            days = int(request.args.get("days", 30))
        except ValueError:
            days = 30
        return jsonify(compute_tracked_workouts(get_gdb(), target_id, days=days))

    @app.post("/api/stats/tracked-workouts")
    def api_stats_tracked_workouts_add():
        target_id, _actor_id, err = resolve_target_user(get_adb())
        if err:
            return err
        body = request.get_json(silent=True) or {}
        workout_key = (body.get("workout_key") or "").strip()
        if not workout_key:
            return jsonify(error="workout_key is required."), 400
        metric = body.get("metric")
        if metric not in VALID_WORKOUT_METRICS:
            metric = "volume_lb"
        gdb = get_gdb()
        max_order = gdb.execute(
            "SELECT COALESCE(MAX(sort_order), -1) FROM user_tracked_workouts WHERE user_id=?",
            (target_id,),
        ).fetchone()[0]
        gdb.execute(
            "INSERT OR IGNORE INTO user_tracked_workouts (user_id, workout_key, metric, sort_order, created_at) "
            "VALUES (?, ?, ?, ?, ?)",
            (target_id, workout_key, metric, max_order + 1, now_iso()),
        )
        gdb.commit()
        return jsonify(ok=True, workout_key=workout_key, metric=metric), 201

    @app.patch("/api/stats/tracked-workouts")
    def api_stats_tracked_workouts_update():
        target_id, _actor_id, err = resolve_target_user(get_adb())
        if err:
            return err
        body = request.get_json(silent=True) or {}
        workout_key = (body.get("workout_key") or "").strip()
        metric = body.get("metric")
        if not workout_key:
            return jsonify(error="workout_key is required."), 400
        if metric not in VALID_WORKOUT_METRICS:
            return jsonify(error="Invalid metric."), 400
        gdb = get_gdb()
        cur = gdb.execute(
            "UPDATE user_tracked_workouts SET metric=? WHERE user_id=? AND workout_key=?",
            (metric, target_id, workout_key),
        )
        if cur.rowcount == 0:
            return jsonify(error="Tracked workout not found."), 404
        gdb.commit()
        return jsonify(ok=True, workout_key=workout_key, metric=metric)

    @app.delete("/api/stats/tracked-workouts")
    def api_stats_tracked_workouts_delete():
        target_id, _actor_id, err = resolve_target_user(get_adb())
        if err:
            return err
        body = request.get_json(silent=True) or {}
        workout_key = (body.get("workout_key") or request.args.get("workout_key") or "").strip()
        if not workout_key:
            return jsonify(error="workout_key is required."), 400
        gdb = get_gdb()
        gdb.execute(
            "DELETE FROM user_tracked_workouts WHERE user_id=? AND workout_key=?",
            (target_id, workout_key),
        )
        gdb.commit()
        return jsonify(ok=True)

    @app.put("/api/stats/tracked-workouts/order")
    def api_stats_tracked_workouts_reorder():
        target_id, _actor_id, err = resolve_target_user(get_adb())
        if err:
            return err
        body = request.get_json(silent=True) or {}
        raw_keys = body.get("workout_keys")
        if not isinstance(raw_keys, list):
            return jsonify(error="workout_keys list is required."), 400
        gdb = get_gdb()
        for idx, raw_k in enumerate(raw_keys):
            k = str(raw_k or "").strip()
            if not k:
                continue
            gdb.execute(
                "UPDATE user_tracked_workouts SET sort_order=? WHERE user_id=? AND workout_key=?",
                (idx, target_id, k),
            )
        gdb.commit()
        return jsonify(ok=True)

    @app.get("/api/export/workouts.csv")
    def api_export_workouts_csv():
        target_id, _actor_id, err = resolve_target_user(get_adb())
        if err:
            return err
        csv_text = build_workouts_csv(get_gdb(), target_id)
        return Response(
            csv_text,
            mimetype="text/csv; charset=utf-8",
            headers={"Content-Disposition": 'attachment; filename="home-gym-workouts.csv"'},
        )
