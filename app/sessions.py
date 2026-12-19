"""Live workout sessions: Start/End session, bilateral & unilateral L/R sets, extra sets, PR detection."""
import json
from datetime import datetime

from flask import jsonify, request

from app.database import get_adb, get_gdb
from app.hr import (
    MAX_BPM,
    MIN_BPM,
    classify_zone,
    compute_zones,
    downsample_hr_samples,
    get_user_hr_profile,
    summarize_session_hr,
)
from app.plans import create_plan_record
from app.stats import (
    compute_personal_records,
    compute_set_volume,
    set_is_completed,
    set_is_warmup,
    set_peak_duration_sec,
    set_peak_weight_and_1rm,
    set_reps_peak_and_total,
)
from core.accounts import resolve_target_user
from core.db import now_iso


def _session_is_lifting(gdb, session_id):
    """Return False only if the session has logged exercises and all of them are Cardio."""
    rows = gdb.execute(
        "SELECT e.primary_muscles_json, e.equipment_category FROM session_exercises se "
        "JOIN exercises e ON e.id = se.exercise_id WHERE se.session_id = ?",
        (session_id,),
    ).fetchall()
    if not rows:
        return True
    for r in rows:
        cat = (r["equipment_category"] or "").strip().lower()
        try:
            muscles = [str(m).strip().lower() for m in json.loads(r["primary_muscles_json"] or "[]")]
        except (TypeError, ValueError):
            muscles = []
        if cat != "cardio" and not (muscles and all(m == "cardio" for m in muscles)):
            return True
    return False


def _clean_text(v, limit=200):
    return " ".join(str(v or "").split())[:limit]


def _opt_float(v):
    if v in (None, ""):
        return None
    try:
        f = float(v)
        return max(0.0, f)
    except (TypeError, ValueError):
        return None


def _opt_int(v):
    if v in (None, ""):
        return None
    try:
        n = int(v)
        return max(0, n)
    except (TypeError, ValueError):
        return None


def _last_exercise_sets(gdb, user_id, exercise_id, exclude_session_id=None):
    """Fetch the most recent completed session's sets for `exercise_id` as a quick reference."""
    params = [user_id, exercise_id]
    extra = ""
    if exclude_session_id is not None:
        extra = " AND ws.id != ?"
        params.append(exclude_session_id)
    last_se = gdb.execute(
        "SELECT se.id, se.bar_weight_lb, se.plate_bar_weight_lb, se.plate_mode, ws.started_at FROM session_exercises se "
        "JOIN workout_sessions ws ON ws.id = se.session_id "
        f"WHERE ws.user_id = ? AND se.exercise_id = ? AND ws.ended_at IS NOT NULL{extra} "
        "ORDER BY ws.started_at DESC, se.id DESC LIMIT 1",
        params,
    ).fetchone()
    if not last_se:
        return None
    sets = gdb.execute(
        "SELECT set_number, weight_lb, reps, done, left_weight_lb, left_reps, left_done, "
        "right_weight_lb, right_reps, right_done, plate_counts_json FROM session_sets "
        "WHERE session_exercise_id = ? AND COALESCE(is_warmup, 0) = 0 ORDER BY set_number ASC",
        (last_se["id"],),
    ).fetchall()
    out_sets = []
    for r in sets:
        d = dict(r)
        d["plate_counts"] = _parse_plate_counts(d.pop("plate_counts_json", None))
        out_sets.append(d)
    return {
        "date": last_se["started_at"][:10],
        "bar_weight_lb": last_se["bar_weight_lb"],
        "plate_bar_weight_lb": last_se["plate_bar_weight_lb"],
        "plate_mode": last_se["plate_mode"],
        "sets": out_sets,
    }


def _clean_plate_counts(raw):
    """Normalize a {plate_weight: count} map from the client; returns None when empty/invalid."""
    if not isinstance(raw, dict):
        return None
    out = {}
    for k, v in list(raw.items())[:30]:
        try:
            w = float(k)
            n = int(v)
        except (TypeError, ValueError):
            continue
        if w <= 0 or n <= 0:
            continue
        key = str(int(w)) if w.is_integer() else str(round(w, 2))
        out[key] = min(n, 40)
    return out or None


def _parse_plate_counts(raw_json):
    if not raw_json:
        return None
    try:
        return _clean_plate_counts(json.loads(raw_json))
    except (TypeError, ValueError):
        return None


def _remembered_bar_weight(gdb, default_bar_w, last_perf):
    """Bar weight to start with: the one used last time for this exercise, if that bar is still around."""
    if not default_bar_w:
        return None
    last_bw = (last_perf or {}).get("bar_weight_lb")
    if last_bw is None:
        return None
    try:
        last_bw = float(last_bw)
    except (TypeError, ValueError):
        return None
    bars = gdb.execute("SELECT config_json FROM equipment WHERE category='barbell' AND available=1").fetchall()
    if not bars:
        return last_bw
    for b in bars:
        try:
            bw = max(0.0, float(json.loads(b["config_json"] or "{}").get("bar_weight") or 45.0))
        except (TypeError, ValueError):
            bw = 45.0
        if abs(bw - last_bw) < 1e-6:
            return last_bw
    return None


def _barbell_weight_for_exercise(gdb, ex_row):
    """Return the bar weight (lb) if `ex_row` uses a barbell, else None."""
    req_ids = []
    try:
        req_ids = json.loads(ex_row["required_equipment_ids_json"] or "[]")
    except (KeyError, TypeError, ValueError):
        req_ids = []

    if req_ids:
        ph = ",".join("?" for _ in req_ids)
        bar = gdb.execute(
            f"SELECT config_json FROM equipment WHERE id IN ({ph}) AND category='barbell' LIMIT 1",
            req_ids,
        ).fetchone()
        if bar:
            try:
                cfg = json.loads(bar["config_json"] or "{}")
                return max(0.0, float(cfg.get("bar_weight") or 45.0))
            except (TypeError, ValueError):
                return 45.0

    try:
        req_cats = json.loads(ex_row["required_equipment_json"] or "[]")
    except (KeyError, TypeError, ValueError):
        req_cats = []
    uses_barbell = ex_row["equipment_category"] == "barbell" or "barbell" in req_cats
    if not uses_barbell:
        return None

    bar = gdb.execute(
        "SELECT config_json FROM equipment WHERE category='barbell' ORDER BY available DESC, id ASC LIMIT 1"
    ).fetchone()
    if bar:
        try:
            cfg = json.loads(bar["config_json"] or "{}")
            return max(0.0, float(cfg.get("bar_weight") or 45.0))
        except (TypeError, ValueError):
            return 45.0
    return 45.0


def _user_names_map(adb):
    rows = adb.execute("SELECT id, username, display_name FROM accounts").fetchall()
    return {r["id"]: r["display_name"] for r in rows}


def _session_elapsed_sec(sess_row):
    """Return pause-adjusted elapsed seconds into a workout session."""
    if sess_row["ended_at"] is not None:
        return int(sess_row["duration_sec"] or 0)
    paused_at = sess_row["paused_at"] if "paused_at" in sess_row.keys() else None
    paused_sec = int(sess_row["paused_sec"] or 0) if "paused_sec" in sess_row.keys() else 0
    try:
        started_dt = datetime.fromisoformat(sess_row["started_at"])
        ref_dt = datetime.fromisoformat(paused_at) if paused_at else datetime.now()
        return max(0, int((ref_dt - started_dt).total_seconds()) - paused_sec)
    except (TypeError, ValueError):
        return 0


def _summarize_set_hr(hr_pairs, elapsed_sec, zones):
    """Summarize HR around a set's completion time: window [t-45s, t+15s] plus nearest reading within ±15s."""
    if elapsed_sec is None or not hr_pairs:
        return None
    t0 = int(elapsed_sec)
    window = [(t, bpm) for t, bpm in hr_pairs if t0 - 45 <= t <= t0 + 15]
    if not window:
        return None
    bpms = [bpm for _, bpm in window]
    peak_bpm = max(bpms)
    avg_bpm = int(round(sum(bpms) / len(bpms)))
    near = [(abs(t - t0), bpm) for t, bpm in window if abs(t - t0) <= 15]
    at_completion_bpm = min(near, key=lambda pair: pair[0])[1] if near else None
    return {
        "at_completion_bpm": at_completion_bpm,
        "peak_bpm": peak_bpm,
        "avg_bpm": avg_bpm,
        "peak_zone": classify_zone(peak_bpm, zones),
    }


def hydrate_session(gdb, adb, sess_row, *, include_last=False, include_hr_samples=False):
    names = _user_names_map(adb)
    se_rows = gdb.execute(
        "SELECT se.*, e.name AS exercise_name, e.equipment_category, e.required_equipment_json, "
        "e.required_equipment_ids_json, e.laterality, e.load_type, "
        "e.primary_muscles_json, e.secondary_muscles_json, e.notes AS exercise_notes, e.url AS exercise_url "
        "FROM session_exercises se JOIN exercises e ON e.id = se.exercise_id "
        "WHERE se.session_id = ? ORDER BY se.sort_order ASC, se.id ASC",
        (sess_row["id"],),
    ).fetchall()

    eq_rows = gdb.execute("SELECT id, name, category, config_json, available FROM equipment").fetchall()
    eq_by_id = {r["id"]: r for r in eq_rows}

    exercises = []
    running_volume = 0.0
    for se in se_rows:
        s_rows = gdb.execute(
            "SELECT * FROM session_sets WHERE session_exercise_id = ? ORDER BY set_number ASC, id ASC",
            (se["id"],),
        ).fetchall()
        sets = []
        for s in s_rows:
            vol = compute_set_volume(se["load_type"], se["laterality"], s)
            running_volume += vol
            sets.append({
                "id": s["id"],
                "set_number": s["set_number"],
                "is_extra": bool(s["is_extra"]),
                "is_warmup": set_is_warmup(s),
                "weight_lb": s["weight_lb"],
                "reps": s["reps"],
                "done": bool(s["done"]),
                "left_weight_lb": s["left_weight_lb"],
                "left_reps": s["left_reps"],
                "left_done": bool(s["left_done"]),
                "right_weight_lb": s["right_weight_lb"],
                "right_reps": s["right_reps"],
                "right_done": bool(s["right_done"]),
                "notes": s["notes"] if "notes" in s.keys() else "",
                "volume_lb": vol,
                "completed_at": s["completed_at"],
                "completed_elapsed_sec": s["completed_elapsed_sec"] if "completed_elapsed_sec" in s.keys() else None,
                "plate_counts": _parse_plate_counts(s["plate_counts_json"]) if "plate_counts_json" in s.keys() else None,
            })
        se_bar_w = se["bar_weight_lb"] if "bar_weight_lb" in se.keys() and se["bar_weight_lb"] is not None else _barbell_weight_for_exercise(gdb, se)
        try:
            req_ids = [int(x) for x in json.loads(se["required_equipment_ids_json"] or "[]")]
        except (KeyError, TypeError, ValueError):
            req_ids = []
        try:
            req_cats = json.loads(se["required_equipment_json"] or "[]")
        except (KeyError, TypeError, ValueError):
            req_cats = []
        setup_rank = {
            "barbell": 0,
            "free_weights": 0,
            "other": 0,
            "stations": 1,
            "bench": 2,
            "attachments": 3,
            "accessory": 4,
        }
        setup_rows = [
            eq_by_id[eid]
            for eid in req_ids
            if eid in eq_by_id and eq_by_id[eid]["category"] in setup_rank
        ]
        setup_rows.sort(key=lambda it: (setup_rank[it["category"]], it["name"].lower()))
        setup_items = [it["name"] for it in setup_rows]
        if se_bar_w is not None and not any(it["category"] == "barbell" for it in setup_rows):
            bar_match = next(
                (
                    it for it in eq_rows
                    if it["category"] == "barbell"
                    and abs(float(json.loads(it["config_json"] or "{}").get("bar_weight") or 45.0) - float(se_bar_w)) < 0.01
                ),
                None,
            )
            setup_items.insert(0, bar_match["name"] if bar_match else "Barbell")
        other_items = [eq_by_id[eid] for eid in req_ids if eid in eq_by_id and eq_by_id[eid]["category"] == "other"]
        if other_items:
            uses_plate_pin = any(json.loads(it["config_json"] or "{}").get("plate_loaded") is True for it in other_items)
        else:
            uses_plate_pin = se["equipment_category"] == "other" or "other" in req_cats

        # Compute discrete selectable weights for free_weights / weighted accessories / weight stacks
        avail_weights = []
        plate_bar_weight_lb = None
        default_plate_mode = False
        if se["load_type"] != "timed" and not se_bar_w and not uses_plate_pin:
            def _extract_cfg_weights(cfg):
                out = []
                for w in (cfg.get("weights") or []):
                    try:
                        fw = float(w)
                        if fw > 0:
                            out.append(fw)
                    except (TypeError, ValueError):
                        pass
                if not out and cfg.get("min") is not None and cfg.get("max") is not None:
                    try:
                        lo, hi = float(cfg["min"]), float(cfg["max"])
                        inc = max(0.5, float(cfg.get("increment") or 5))
                        cur = lo
                        while cur <= hi + 1e-6 and len(out) < 60:
                            if cur > 0:
                                out.append(round(cur, 2))
                            cur += inc
                    except (TypeError, ValueError):
                        pass
                return out

            weight_items = [
                eq_by_id[eid]
                for eid in req_ids
                if eid in eq_by_id and eq_by_id[eid]["category"] in ("free_weights", "accessory", "other")
            ]
            if not weight_items and (se["equipment_category"] == "free_weights" or "free_weights" in req_cats):
                fw_all = [it for it in eq_rows if it["category"] == "free_weights" and it["available"]]
                if se["load_type"] == "per_hand":
                    paired = [it for it in fw_all if json.loads(it["config_json"] or "{}").get("pair")]
                    weight_items = paired or fw_all
                else:
                    weight_items = fw_all
            w_set = set()
            plate_opt_cfg = None
            for it in weight_items:
                icfg = json.loads(it["config_json"] or "{}")
                w_set.update(_extract_cfg_weights(icfg))
                if plate_opt_cfg is None and it["category"] == "free_weights" and icfg.get("supports_plates") is True:
                    plate_opt_cfg = icfg
            avail_weights = sorted(w_set)

            if plate_opt_cfg is not None:
                avail_bars = [it for it in eq_rows if it["category"] == "barbell" and it["available"]]
                def_bar_id = plate_opt_cfg.get("default_bar_id")
                chosen_bar = None
                if def_bar_id is not None:
                    try:
                        bid = int(def_bar_id)
                        if bid in eq_by_id and eq_by_id[bid]["category"] == "barbell":
                            chosen_bar = eq_by_id[bid]
                    except (TypeError, ValueError):
                        pass
                saved_handle = se["plate_bar_weight_lb"] if "plate_bar_weight_lb" in se.keys() else None
                if saved_handle is not None:
                    for it in avail_bars:
                        try:
                            if abs(float(json.loads(it["config_json"] or "{}").get("bar_weight") or 45.0) - float(saved_handle)) < 1e-6:
                                chosen_bar = it
                                break
                        except (TypeError, ValueError):
                            pass
                if chosen_bar is None and avail_bars:
                    chosen_bar = avail_bars[0]
                if chosen_bar is not None:
                    try:
                        plate_bar_weight_lb = max(
                            0.0, float(json.loads(chosen_bar["config_json"] or "{}").get("bar_weight") or 45.0)
                        )
                    except (TypeError, ValueError):
                        plate_bar_weight_lb = 45.0
                else:
                    plate_bar_weight_lb = 45.0
                default_plate_mode = not avail_weights
                saved_mode = se["plate_mode"] if "plate_mode" in se.keys() else None
                if saved_mode is not None and avail_weights:
                    default_plate_mode = bool(saved_mode)

        ex_obj = {
            "id": se["id"],
            "exercise_id": se["exercise_id"],
            "exercise_name": se["exercise_name"],
            "exercise_notes": se["exercise_notes"] or "",
            "exercise_url": se["exercise_url"] or "",
            "equipment_category": se["equipment_category"],
            "setup_equipment": setup_items,
            "uses_plate_pin": bool(uses_plate_pin),
            "available_weights": avail_weights,
            "bar_weight_lb": se_bar_w,
            "plate_bar_weight_lb": plate_bar_weight_lb,
            "default_plate_mode": bool(default_plate_mode),
            "laterality": se["laterality"],
            "load_type": se["load_type"],
            "primary_muscles": json.loads(se["primary_muscles_json"] or "[]"),
            "sort_order": se["sort_order"],
            "superset_group": se["superset_group"] or "",
            "target_sets": se["target_sets"],
            "target_rep_min": se["target_rep_min"],
            "target_rep_max": se["target_rep_max"],
            "target_rest_sec": se["target_rest_sec"],
            "notes": se["notes"],
            "sets": sets,
        }
        if include_last:
            ex_obj["last_performance"] = _last_exercise_sets(
                gdb, sess_row["user_id"], se["exercise_id"], exclude_session_id=sess_row["id"]
            )
        exercises.append(ex_obj)

    paused_at = sess_row["paused_at"] if "paused_at" in sess_row.keys() else None
    paused_sec = int(sess_row["paused_sec"] or 0) if "paused_sec" in sess_row.keys() else 0
    elapsed_sec = _session_elapsed_sec(sess_row)

    try:
        hr_zones = json.loads(sess_row["hr_zones_json"] or "{}") if "hr_zones_json" in sess_row.keys() else {}
    except (TypeError, ValueError):
        hr_zones = {}

    result = {
        "id": sess_row["id"],
        "user_id": sess_row["user_id"],
        "user_name": names.get(sess_row["user_id"], f"User {sess_row['user_id']}"),
        "logged_by_user_id": sess_row["logged_by_user_id"],
        "logged_by_name": names.get(sess_row["logged_by_user_id"], ""),
        "plan_id": sess_row["plan_id"],
        "title": sess_row["title"],
        "started_at": sess_row["started_at"],
        "ended_at": sess_row["ended_at"],
        "paused_at": paused_at,
        "paused_sec": paused_sec,
        "is_paused": paused_at is not None,
        "elapsed_sec": elapsed_sec,
        "duration_sec": sess_row["duration_sec"],
        "total_volume_lb": round(running_volume, 1) if sess_row["ended_at"] is None else sess_row["total_volume_lb"],
        "avg_hr": sess_row["avg_hr"] if "avg_hr" in sess_row.keys() else None,
        "max_hr": sess_row["max_hr"] if "max_hr" in sess_row.keys() else None,
        "est_calories": sess_row["est_calories"] if "est_calories" in sess_row.keys() else None,
        "gross_calories": sess_row["gross_calories"] if "gross_calories" in sess_row.keys() else None,
        "hr_resting": sess_row["hr_resting"] if "hr_resting" in sess_row.keys() else None,
        "hr_zones": hr_zones,
        "notes": sess_row["notes"],
        "exercises": exercises,
    }
    if include_hr_samples:
        hr_rows = gdb.execute(
            "SELECT elapsed_sec, bpm FROM session_hr_samples WHERE session_id = ? ORDER BY elapsed_sec ASC, id ASC",
            (sess_row["id"],),
        ).fetchall()
        result["hr_samples"] = downsample_hr_samples(hr_rows)
        prof = get_user_hr_profile(gdb, sess_row["user_id"])
        sess_rest = result["hr_resting"] if result["hr_resting"] is not None else prof["hr_resting"]
        zones_def = compute_zones(prof["hr_max"], sess_rest, prof["age"])
        result["hr_zones_def"] = zones_def
        hr_pairs = [
            (int(r["elapsed_sec"]), int(r["bpm"]))
            for r in hr_rows
            if MIN_BPM <= int(r["bpm"]) <= MAX_BPM
        ]
        if hr_pairs:
            for ex_obj in exercises:
                for st_obj in ex_obj["sets"]:
                    set_hr = _summarize_set_hr(hr_pairs, st_obj.get("completed_elapsed_sec"), zones_def)
                    if set_hr is not None:
                        st_obj["hr"] = set_hr
    return result


def _seed_initial_sets(gdb, se_id, count, laterality, last_perf, *, bar_weight_lb=None):
    """Create initial planned sets, pre-filling weights, bar and plates from the user's previous session."""
    remembered_bar = _remembered_bar_weight(gdb, bar_weight_lb, last_perf)
    gdb.execute(
        "UPDATE session_exercises SET bar_weight_lb=?, plate_bar_weight_lb=?, plate_mode=? WHERE id=?",
        (remembered_bar, (last_perf or {}).get("plate_bar_weight_lb"), (last_perf or {}).get("plate_mode"), se_id),
    )
    if remembered_bar is not None:
        bar_weight_lb = remembered_bar
    prev_sets = (last_perf or {}).get("sets") or []
    for i in range(1, count + 1):
        prev = prev_sets[i - 1] if i - 1 < len(prev_sets) else (prev_sets[-1] if prev_sets else None)
        prev_counts = prev.get("plate_counts") if prev else None
        counts_json = json.dumps(prev_counts) if prev_counts else None
        if laterality == "unilateral":
            lw = prev["left_weight_lb"] if prev else None
            rw = prev["right_weight_lb"] if prev else lw
            if bar_weight_lb and not lw:
                lw = bar_weight_lb
            if bar_weight_lb and not rw:
                rw = bar_weight_lb
            gdb.execute(
                "INSERT INTO session_sets (session_exercise_id, set_number, is_extra, left_weight_lb, right_weight_lb, plate_counts_json) "
                "VALUES (?, ?, 0, ?, ?, ?)",
                (se_id, i, lw, rw, counts_json),
            )
        else:
            w = prev["weight_lb"] if prev else None
            if bar_weight_lb and not w:
                w = bar_weight_lb
            gdb.execute(
                "INSERT INTO session_sets (session_exercise_id, set_number, is_extra, weight_lb, plate_counts_json) "
                "VALUES (?, ?, 0, ?, ?)",
                (se_id, i, w, counts_json),
            )


def _check_session_owner(gdb, session_id, target_user_id):
    sess = gdb.execute("SELECT * FROM workout_sessions WHERE id=?", (session_id,)).fetchone()
    if not sess:
        return None, (jsonify(error="Session not found."), 404)
    if sess["user_id"] != target_user_id:
        return None, (jsonify(error="Not allowed to access this session."), 403)
    return sess, None


def _recalculate_session_volume(gdb, session_id):
    """Recompute and persist total_volume_lb for a session (used when editing completed sessions)."""
    se_rows = gdb.execute(
        "SELECT se.id, e.laterality, e.load_type "
        "FROM session_exercises se JOIN exercises e ON e.id = se.exercise_id "
        "WHERE se.session_id = ?",
        (session_id,),
    ).fetchall()
    total = 0.0
    for se in se_rows:
        s_rows = gdb.execute("SELECT * FROM session_sets WHERE session_exercise_id = ?", (se["id"],)).fetchall()
        for s in s_rows:
            if set_is_warmup(s) or not set_is_completed(se["laterality"], s):
                continue
            total += compute_set_volume(se["load_type"], se["laterality"], s)
    total = round(total, 1)
    gdb.execute("UPDATE workout_sessions SET total_volume_lb=? WHERE id=?", (total, session_id))
    return total


def finalize_session(gdb, adb, sess_row, notes=None):
    """Mark a session ended, calculate duration & total volume, and return newly achieved PRs."""
    now = now_iso()
    paused_total = int(sess_row["paused_sec"] or 0) if "paused_sec" in sess_row.keys() else 0
    paused_at = sess_row["paused_at"] if "paused_at" in sess_row.keys() else None
    try:
        started_dt = datetime.fromisoformat(sess_row["started_at"])
        ended_dt = datetime.fromisoformat(now)
        if paused_at:
            paused_total += max(0, int((ended_dt - datetime.fromisoformat(paused_at)).total_seconds()))
        duration_sec = max(1, int((ended_dt - started_dt).total_seconds()) - paused_total)
    except ValueError:
        duration_sec = 0

    se_rows = gdb.execute(
        "SELECT se.id, se.exercise_id, e.name AS exercise_name, e.laterality, e.load_type, e.equipment_category "
        "FROM session_exercises se JOIN exercises e ON e.id = se.exercise_id "
        "WHERE se.session_id = ?",
        (sess_row["id"],),
    ).fetchall()

    prev_prs = compute_personal_records(gdb, sess_row["user_id"], exclude_session_id=sess_row["id"])
    total_volume = 0.0
    new_prs = []

    for se in se_rows:
        s_rows = gdb.execute(
            "SELECT * FROM session_sets WHERE session_exercise_id = ? ORDER BY set_number ASC, id ASC", (se["id"],)
        ).fetchall()
        completed_rows = [s for s in s_rows if set_is_completed(se["laterality"], s)]
        uncompleted_ids = [s["id"] for s in s_rows if not set_is_completed(se["laterality"], s)]
        if uncompleted_ids:
            ph = ",".join("?" for _ in uncompleted_ids)
            gdb.execute(f"DELETE FROM session_sets WHERE id IN ({ph})", uncompleted_ids)
        if not completed_rows:
            gdb.execute("DELETE FROM session_exercises WHERE id = ?", (se["id"],))
            continue
        for new_num, s in enumerate(completed_rows, start=1):
            if s["set_number"] != new_num:
                gdb.execute("UPDATE session_sets SET set_number = ? WHERE id = ?", (new_num, s["id"]))

        sess_best_w = 0.0
        sess_best_1rm = 0.0
        sess_best_dur = 0
        sess_best_reps = 0
        for s in completed_rows:
            if set_is_warmup(s):
                continue
            total_volume += compute_set_volume(se["load_type"], se["laterality"], s)
            bw, est = set_peak_weight_and_1rm(se["laterality"], s)
            sess_best_w = max(sess_best_w, bw)
            sess_best_1rm = max(sess_best_1rm, est)
            if se["load_type"] == "timed":
                sess_best_dur = max(sess_best_dur, set_peak_duration_sec(se["laterality"], s))
            else:
                sess_best_reps = max(sess_best_reps, set_reps_peak_and_total(se["laterality"], s)[0])

        old = prev_prs.get(se["exercise_id"])
        if se["load_type"] == "timed":
            old_dur = old["best_duration_sec"] if old else 0
            if sess_best_dur > old_dur:
                new_prs.append({
                    "exercise_id": se["exercise_id"],
                    "exercise_name": se["exercise_name"],
                    "type": "longest_hold",
                    "value_sec": sess_best_dur,
                    "previous_sec": old_dur,
                })
        elif sess_best_w > 0:
            old_w = old["max_weight_lb"] if old else 0.0
            old_1rm = old["best_est_1rm_lb"] if old else 0.0
            if sess_best_w > old_w:
                new_prs.append({
                    "exercise_id": se["exercise_id"],
                    "exercise_name": se["exercise_name"],
                    "type": "max_weight",
                    "value_lb": sess_best_w,
                    "previous_lb": old_w,
                })
            elif sess_best_1rm > old_1rm and old is not None:
                new_prs.append({
                    "exercise_id": se["exercise_id"],
                    "exercise_name": se["exercise_name"],
                    "type": "est_1rm",
                    "value_lb": sess_best_1rm,
                    "previous_lb": old_1rm,
                })
        elif (se["load_type"] == "bodyweight" or se["equipment_category"] == "bodyweight") and sess_best_reps > 0:
            old_reps = old["max_reps"] if old else 0
            if sess_best_reps > old_reps:
                new_prs.append({
                    "exercise_id": se["exercise_id"],
                    "exercise_name": se["exercise_name"],
                    "type": "max_reps",
                    "value_reps": sess_best_reps,
                    "previous_reps": old_reps,
                })

    total_volume = round(total_volume, 1)
    final_notes = _clean_text(notes, 500) if notes is not None else sess_row["notes"]

    hr_rows = gdb.execute(
        "SELECT elapsed_sec, bpm FROM session_hr_samples WHERE session_id = ? ORDER BY elapsed_sec ASC, id ASC",
        (sess_row["id"],),
    ).fetchall()
    hr_profile = get_user_hr_profile(gdb, sess_row["user_id"])
    sess_resting = sess_row["hr_resting"] if "hr_resting" in sess_row.keys() else None
    hr_summary = summarize_session_hr(
        hr_rows,
        duration_sec,
        hr_profile,
        is_lifting=_session_is_lifting(gdb, sess_row["id"]),
        hr_resting_override=sess_resting,
    )

    gdb.execute(
        "UPDATE workout_sessions SET ended_at=?, paused_at=NULL, paused_sec=?, duration_sec=?, "
        "total_volume_lb=?, avg_hr=?, max_hr=?, est_calories=?, gross_calories=?, hr_zones_json=?, notes=? WHERE id=?",
        (
            now,
            paused_total,
            duration_sec,
            total_volume,
            hr_summary["avg_hr"],
            hr_summary["max_hr"],
            hr_summary["est_calories"],
            hr_summary["gross_calories"],
            json.dumps(hr_summary["hr_zones"]),
            final_notes,
            sess_row["id"],
        ),
    )
    gdb.commit()
    updated = gdb.execute("SELECT * FROM workout_sessions WHERE id=?", (sess_row["id"],)).fetchone()
    return hydrate_session(gdb, adb, updated, include_hr_samples=True), new_prs


def log_completed_session(gdb, adb, *, user_id, logged_by_user_id, title, duration_min=45, exercises=(), notes=""):
    """Programmatic helper (used by MCP) to log a complete workout session in one call."""
    if not exercises:
        raise ValueError("Provide at least one exercise with sets.")
    now_dt = datetime.now()
    dur_sec = max(60, int(float(duration_min or 45) * 60))
    from datetime import timedelta

    started = (now_dt - timedelta(seconds=dur_sec)).isoformat(timespec="seconds")
    cur = gdb.execute(
        "INSERT INTO workout_sessions (user_id, logged_by_user_id, title, started_at, notes) "
        "VALUES (?, ?, ?, ?, ?)",
        (user_id, logged_by_user_id, _clean_text(title or "Workout", 100), started, _clean_text(notes, 500)),
    )
    sid = cur.lastrowid
    for idx, item in enumerate(exercises):
        ex_name = _clean_text(item.get("exercise_name") or item.get("name"), 100)
        ex_id = item.get("exercise_id")
        if ex_id:
            ex = gdb.execute("SELECT * FROM exercises WHERE id=?", (int(ex_id),)).fetchone()
        else:
            ex = gdb.execute("SELECT * FROM exercises WHERE name=? COLLATE NOCASE", (ex_name,)).fetchone()
        if not ex:
            raise ValueError(f"Exercise not found: {ex_name or ex_id}")
        raw_sets = item.get("sets") or []
        ex_notes = _clean_text(item.get("notes"), 300)
        se_cur = gdb.execute(
            "INSERT INTO session_exercises (session_id, exercise_id, sort_order, target_sets, notes) "
            "VALUES (?, ?, ?, ?, ?)",
            (sid, ex["id"], idx, max(1, len(raw_sets)), ex_notes),
        )
        se_id = se_cur.lastrowid
        for s_idx, s in enumerate(raw_sets, start=1):
            s_notes = _clean_text(s.get("notes"), 200)
            if ex["laterality"] == "unilateral":
                lw = _opt_float(s.get("left_weight_lb", s.get("weight_lb")))
                rw = _opt_float(s.get("right_weight_lb", lw))
                lr = _opt_int(s.get("left_reps", s.get("reps")))
                rr = _opt_int(s.get("right_reps", lr))
                gdb.execute(
                    "INSERT INTO session_sets "
                    "(session_exercise_id, set_number, left_weight_lb, left_reps, left_done, "
                    "right_weight_lb, right_reps, right_done, done, notes, completed_at) "
                    "VALUES (?, ?, ?, ?, 1, ?, ?, 1, 1, ?, ?)",
                    (se_id, s_idx, lw, lr, rw, rr, s_notes, now_iso()),
                )
            else:
                w = _opt_float(s.get("weight_lb"))
                r = _opt_int(s.get("reps"))
                gdb.execute(
                    "INSERT INTO session_sets (session_exercise_id, set_number, weight_lb, reps, done, notes, completed_at) "
                    "VALUES (?, ?, ?, ?, 1, ?, ?)",
                    (se_id, s_idx, w, r, s_notes, now_iso()),
                )
    gdb.commit()
    sess_row = gdb.execute("SELECT * FROM workout_sessions WHERE id=?", (sid,)).fetchone()
    hydrated, prs = finalize_session(gdb, adb, sess_row, notes=notes)
    # Preserve requested duration_sec
    gdb.execute("UPDATE workout_sessions SET duration_sec=? WHERE id=?", (dur_sec, sid))
    gdb.commit()
    hydrated["duration_sec"] = dur_sec
    return hydrated, prs


def register_session_routes(app):
    @app.get("/api/sessions/active")
    def get_active_session():
        adb = get_adb()
        target_id, _actor_id, err = resolve_target_user(adb)
        if err:
            return err
        gdb = get_gdb()
        row = gdb.execute(
            "SELECT * FROM workout_sessions WHERE user_id=? AND ended_at IS NULL ORDER BY id DESC LIMIT 1",
            (target_id,),
        ).fetchone()
        if not row:
            return jsonify(active=None)
        return jsonify(active=hydrate_session(gdb, adb, row, include_last=True))

    @app.post("/api/sessions/start")
    def start_session():
        adb = get_adb()
        target_id, actor_id, err = resolve_target_user(adb)
        if err:
            return err
        gdb = get_gdb()
        existing = gdb.execute(
            "SELECT id FROM workout_sessions WHERE user_id=? AND ended_at IS NULL", (target_id,)
        ).fetchone()
        if existing:
            return jsonify(error="A workout session is already in progress. Resume or end it first."), 409

        body = request.get_json(silent=True) or {}
        plan_id = body.get("plan_id")
        day_id = body.get("day_id")
        plan = None
        chosen_day = None
        if plan_id:
            plan = gdb.execute("SELECT * FROM workout_plans WHERE id=?", (int(plan_id),)).fetchone()
            if not plan:
                return jsonify(error="Plan not found."), 404
            all_days = gdb.execute(
                "SELECT * FROM plan_days WHERE plan_id=? ORDER BY sort_order ASC, id ASC", (plan["id"],)
            ).fetchall()
            if day_id is not None:
                chosen_day = next((d for d in all_days if d["id"] == int(day_id)), None)
                if not chosen_day:
                    return jsonify(error="Plan day not found."), 404
            elif all_days:
                chosen_day = all_days[0]

            default_title = (
                f"{plan['name']} — {chosen_day['name']}"
                if (chosen_day and len(all_days) > 1)
                else plan["name"]
            )
            title = _clean_text(body.get("title") or default_title, 100)
        else:
            title = _clean_text(body.get("title") or "Custom Workout", 100)

        cur = gdb.execute(
            "INSERT INTO workout_sessions (user_id, logged_by_user_id, plan_id, plan_day_id, title, started_at) "
            "VALUES (?, ?, ?, ?, ?, ?)",
            (
                target_id,
                actor_id,
                plan["id"] if plan else None,
                chosen_day["id"] if chosen_day else None,
                title,
                now_iso(),
            ),
        )
        sid = cur.lastrowid

        if plan:
            if chosen_day:
                p_exs = gdb.execute(
                    "SELECT pe.*, e.laterality, e.equipment_category, e.required_equipment_json, e.required_equipment_ids_json "
                    "FROM plan_exercises pe JOIN exercises e ON e.id = pe.exercise_id "
                    "WHERE pe.plan_id = ? AND pe.day_id = ? ORDER BY pe.sort_order ASC, pe.id ASC",
                    (plan["id"], chosen_day["id"]),
                ).fetchall()
            else:
                p_exs = gdb.execute(
                    "SELECT pe.*, e.laterality, e.equipment_category, e.required_equipment_json, e.required_equipment_ids_json "
                    "FROM plan_exercises pe JOIN exercises e ON e.id = pe.exercise_id "
                    "WHERE pe.plan_id = ? ORDER BY pe.sort_order ASC, pe.id ASC",
                    (plan["id"],),
                ).fetchall()
            for pe in p_exs:
                se_cur = gdb.execute(
                    "INSERT INTO session_exercises "
                    "(session_id, exercise_id, sort_order, superset_group, target_sets, target_rep_min, target_rep_max, target_rest_sec, notes) "
                    "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
                    (
                        sid,
                        pe["exercise_id"],
                        pe["sort_order"],
                        pe["superset_group"],
                        pe["sets"],
                        pe["rep_min"],
                        pe["rep_max"],
                        pe["rest_sec"],
                        pe["notes"],
                    ),
                )
                last_perf = _last_exercise_sets(gdb, target_id, pe["exercise_id"], exclude_session_id=sid)
                bar_w = _barbell_weight_for_exercise(gdb, pe)
                _seed_initial_sets(gdb, se_cur.lastrowid, pe["sets"], pe["laterality"], last_perf, bar_weight_lb=bar_w)

        gdb.commit()
        sess = gdb.execute("SELECT * FROM workout_sessions WHERE id=?", (sid,)).fetchone()
        return jsonify(hydrate_session(gdb, adb, sess, include_last=True)), 201

    @app.post("/api/sessions/<int:sid>/exercises")
    def add_session_exercise(sid):
        adb = get_adb()
        target_id, _actor_id, err = resolve_target_user(adb)
        if err:
            return err
        gdb = get_gdb()
        sess, serr = _check_session_owner(gdb, sid, target_id)
        if serr:
            return serr
        if sess["ended_at"] is not None:
            return jsonify(error="Session has already ended."), 400
        body = request.get_json(silent=True) or {}
        try:
            ex_id = int(body.get("exercise_id"))
        except (TypeError, ValueError):
            return jsonify(error="Select a valid exercise."), 400
        ex = gdb.execute("SELECT * FROM exercises WHERE id=?", (ex_id,)).fetchone()
        if not ex:
            return jsonify(error="Exercise not found."), 404
        max_order = gdb.execute(
            "SELECT COALESCE(MAX(sort_order), -1) FROM session_exercises WHERE session_id=?", (sid,)
        ).fetchone()[0]
        sets_n = max(1, min(20, int(body.get("sets") or 3)))
        rep_min = max(1, min(3600, int(body.get("rep_min") or (30 if ex["load_type"] == "timed" else 8))))
        rep_max = max(rep_min, min(3600, int(body.get("rep_max") or (60 if ex["load_type"] == "timed" else 12))))
        rest_sec = max(0, min(600, int(body.get("rest_sec") or 90)))
        ss = _clean_text(body.get("superset_group"), 4).upper() or None
        se_cur = gdb.execute(
            "INSERT INTO session_exercises "
            "(session_id, exercise_id, sort_order, superset_group, target_sets, target_rep_min, target_rep_max, target_rest_sec) "
            "VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
            (sid, ex_id, max_order + 1, ss, sets_n, rep_min, rep_max, rest_sec),
        )
        last_perf = _last_exercise_sets(gdb, target_id, ex_id, exclude_session_id=sid)
        _seed_initial_sets(
            gdb, se_cur.lastrowid, sets_n, ex["laterality"], last_perf, bar_weight_lb=_barbell_weight_for_exercise(gdb, ex)
        )
        gdb.commit()
        return jsonify(hydrate_session(gdb, adb, sess, include_last=True)), 201

    @app.post("/api/sessions/<int:sid>/exercises/<int:se_id>/sets")
    def add_extra_set(sid, se_id):
        adb = get_adb()
        target_id, _actor_id, err = resolve_target_user(adb)
        if err:
            return err
        gdb = get_gdb()
        sess, serr = _check_session_owner(gdb, sid, target_id)
        if serr:
            return serr
        is_ended = sess["ended_at"] is not None
        se = gdb.execute(
            "SELECT se.*, e.laterality FROM session_exercises se JOIN exercises e ON e.id = se.exercise_id "
            "WHERE se.id=? AND se.session_id=?",
            (se_id, sid),
        ).fetchone()
        if not se:
            return jsonify(error="Exercise not found in this session."), 404
        last_set = gdb.execute(
            "SELECT * FROM session_sets WHERE session_exercise_id=? ORDER BY set_number DESC LIMIT 1",
            (se_id,),
        ).fetchone()
        next_num = (last_set["set_number"] + 1) if last_set else 1
        working_count = gdb.execute(
            "SELECT COUNT(*) FROM session_sets WHERE session_exercise_id=? AND COALESCE(is_warmup, 0)=0",
            (se_id,),
        ).fetchone()[0]
        is_extra = 1 if working_count >= se["target_sets"] else 0
        if se["laterality"] == "unilateral":
            gdb.execute(
                "INSERT INTO session_sets (session_exercise_id, set_number, is_extra, "
                "left_weight_lb, left_reps, left_done, right_weight_lb, right_reps, right_done, done, completed_at) "
                "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                (
                    se_id,
                    next_num,
                    is_extra,
                    last_set["left_weight_lb"] if last_set else None,
                    last_set["left_reps"] if last_set else None,
                    1 if is_ended else 0,
                    last_set["right_weight_lb"] if last_set else None,
                    last_set["right_reps"] if last_set else None,
                    1 if is_ended else 0,
                    1 if is_ended else 0,
                    now_iso() if is_ended else None,
                ),
            )
        else:
            gdb.execute(
                "INSERT INTO session_sets (session_exercise_id, set_number, is_extra, weight_lb, reps, done, completed_at) "
                "VALUES (?, ?, ?, ?, ?, ?, ?)",
                (
                    se_id,
                    next_num,
                    is_extra,
                    last_set["weight_lb"] if last_set else None,
                    last_set["reps"] if last_set else None,
                    1 if is_ended else 0,
                    now_iso() if is_ended else None,
                ),
            )
        if is_ended:
            _recalculate_session_volume(gdb, sid)
        gdb.commit()
        refreshed = gdb.execute("SELECT * FROM workout_sessions WHERE id=?", (sid,)).fetchone()
        return jsonify(hydrate_session(gdb, adb, refreshed, include_last=not is_ended)), 201

    @app.post("/api/sessions/<int:sid>/exercises/<int:se_id>/swap")
    def swap_session_exercise(sid, se_id):
        adb = get_adb()
        target_id, _actor_id, err = resolve_target_user(adb)
        if err:
            return err
        gdb = get_gdb()
        sess, serr = _check_session_owner(gdb, sid, target_id)
        if serr:
            return serr
        is_ended = sess["ended_at"] is not None
        se = gdb.execute(
            "SELECT se.*, e.laterality AS old_laterality FROM session_exercises se "
            "JOIN exercises e ON e.id = se.exercise_id "
            "WHERE se.id=? AND se.session_id=?",
            (se_id, sid),
        ).fetchone()
        if not se:
            return jsonify(error="Exercise not found in this session."), 404
        body = request.get_json(silent=True) or {}
        try:
            new_ex_id = int(body.get("exercise_id"))
        except (TypeError, ValueError):
            return jsonify(error="Choose a valid replacement exercise."), 400
        new_ex = gdb.execute("SELECT * FROM exercises WHERE id=?", (new_ex_id,)).fetchone()
        if not new_ex:
            return jsonify(error="Replacement exercise not found."), 404
        gdb.execute("UPDATE session_exercises SET exercise_id=? WHERE id=?", (new_ex_id, se_id))
        if is_ended:
            # Preserve logged sets when swapping in a past workout, adapting fields if laterality changed
            if se["old_laterality"] != new_ex["laterality"]:
                existing_sets = gdb.execute(
                    "SELECT * FROM session_sets WHERE session_exercise_id=?", (se_id,)
                ).fetchall()
                for st in existing_sets:
                    if new_ex["laterality"] == "unilateral":
                        if st["left_reps"] is None and st["right_reps"] is None:
                            gdb.execute(
                                "UPDATE session_sets SET left_weight_lb=?, left_reps=?, left_done=?, "
                                "right_weight_lb=?, right_reps=?, right_done=? WHERE id=?",
                                (
                                    st["weight_lb"],
                                    st["reps"],
                                    st["done"],
                                    st["weight_lb"],
                                    st["reps"],
                                    st["done"],
                                    st["id"],
                                ),
                            )
                    else:
                        if st["reps"] is None:
                            w = st["left_weight_lb"] if st["left_weight_lb"] is not None else st["right_weight_lb"]
                            r = st["left_reps"] if st["left_reps"] is not None else st["right_reps"]
                            d = 1 if (st["left_done"] or st["right_done"]) else 0
                            gdb.execute(
                                "UPDATE session_sets SET weight_lb=?, reps=?, done=? WHERE id=?",
                                (w, r, d, st["id"]),
                            )
            _recalculate_session_volume(gdb, sid)
        else:
            gdb.execute("DELETE FROM session_sets WHERE session_exercise_id=?", (se_id,))
            last_perf = _last_exercise_sets(gdb, target_id, new_ex_id, exclude_session_id=sid)
            _seed_initial_sets(
                gdb,
                se_id,
                max(1, int(se["target_sets"] or 3)),
                new_ex["laterality"],
                last_perf,
                bar_weight_lb=_barbell_weight_for_exercise(gdb, new_ex),
            )
        gdb.commit()
        refreshed = gdb.execute("SELECT * FROM workout_sessions WHERE id=?", (sid,)).fetchone()
        return jsonify(hydrate_session(gdb, adb, refreshed, include_last=not is_ended))

    @app.patch("/api/sessions/<int:sid>/exercises/<int:se_id>")
    def update_session_exercise(sid, se_id):
        adb = get_adb()
        target_id, _actor_id, err = resolve_target_user(adb)
        if err:
            return err
        gdb = get_gdb()
        sess, serr = _check_session_owner(gdb, sid, target_id)
        if serr:
            return serr
        se = gdb.execute(
            "SELECT * FROM session_exercises WHERE id=? AND session_id=?", (se_id, sid)
        ).fetchone()
        if not se:
            return jsonify(error="Exercise not found in this session."), 404
        body = request.get_json(silent=True) or {}
        notes = _clean_text(body["notes"], 300) if "notes" in body else se["notes"]
        bar_w = _opt_float(body["bar_weight_lb"]) if "bar_weight_lb" in body else (
            se["bar_weight_lb"] if "bar_weight_lb" in se.keys() else None
        )
        plate_bar_w = _opt_float(body["plate_bar_weight_lb"]) if "plate_bar_weight_lb" in body else se["plate_bar_weight_lb"]
        if "plate_mode" in body:
            plate_mode = None if body["plate_mode"] is None else (1 if body["plate_mode"] else 0)
        else:
            plate_mode = se["plate_mode"]
        gdb.execute(
            "UPDATE session_exercises SET notes=?, bar_weight_lb=?, plate_bar_weight_lb=?, plate_mode=? "
            "WHERE id=? AND session_id=?",
            (notes, bar_w, plate_bar_w, plate_mode, se_id, sid),
        )
        gdb.commit()
        return jsonify(ok=True, notes=notes, bar_weight_lb=bar_w, plate_bar_weight_lb=plate_bar_w, plate_mode=plate_mode)

    @app.patch("/api/sessions/<int:sid>/sets/<int:set_id>")
    def update_set(sid, set_id):
        adb = get_adb()
        target_id, _actor_id, err = resolve_target_user(adb)
        if err:
            return err
        gdb = get_gdb()
        sess, serr = _check_session_owner(gdb, sid, target_id)
        if serr:
            return serr
        row = gdb.execute(
            "SELECT ss.*, se.target_sets, se.bar_weight_lb AS se_bar_weight_lb, "
            "e.laterality, e.load_type, e.equipment_category, "
            "e.required_equipment_json, e.required_equipment_ids_json FROM session_sets ss "
            "JOIN session_exercises se ON se.id = ss.session_exercise_id "
            "JOIN exercises e ON e.id = se.exercise_id "
            "WHERE ss.id = ? AND se.session_id = ?",
            (set_id, sid),
        ).fetchone()
        if not row:
            return jsonify(error="Set not found."), 404

        bar_w = row["se_bar_weight_lb"] if row["se_bar_weight_lb"] is not None else _barbell_weight_for_exercise(gdb, row)
        body = request.get_json(silent=True) or {}
        cur_notes = row["notes"] if "notes" in row.keys() else ""
        notes = _clean_text(body["notes"], 200) if "notes" in body else cur_notes
        was_warmup = 1 if set_is_warmup(row) else 0
        is_warmup = (1 if body["is_warmup"] else 0) if "is_warmup" in body else was_warmup
        is_live = sess["ended_at"] is None
        cur_elapsed = row["completed_elapsed_sec"] if "completed_elapsed_sec" in row.keys() else None
        if "plate_counts" in body:
            pc = _clean_plate_counts(body["plate_counts"])
            gdb.execute(
                "UPDATE session_sets SET plate_counts_json=? WHERE id=?",
                (json.dumps(pc) if pc else None, set_id),
            )
        if row["laterality"] == "unilateral":
            lw = _opt_float(body["left_weight_lb"]) if "left_weight_lb" in body else row["left_weight_lb"]
            lr = _opt_int(body["left_reps"]) if "left_reps" in body else row["left_reps"]
            ld = (1 if body["left_done"] else 0) if "left_done" in body else row["left_done"]
            rw = _opt_float(body["right_weight_lb"]) if "right_weight_lb" in body else row["right_weight_lb"]
            rr = _opt_int(body["right_reps"]) if "right_reps" in body else row["right_reps"]
            rd = (1 if body["right_done"] else 0) if "right_done" in body else row["right_done"]
            if (ld and not row["left_done"] and (lr is None or lr <= 0)) or (
                rd and not row["right_done"] and (rr is None or rr <= 0)
            ):
                return jsonify(error="Enter reps before completing the set."), 400
            if bar_w and ld and (lw is None or lw == 0):
                lw = bar_w
            if bar_w and rd and (rw is None or rw == 0):
                rw = bar_w
            done_flag = 1 if (ld and rd) else 0
            was_both = bool(row["left_done"] and row["right_done"])
            now_both = bool(ld and rd)
            if not (ld or rd):
                completed_at = None
                completed_elapsed_sec = None
            elif now_both and not was_both:
                completed_at = now_iso()
                completed_elapsed_sec = _session_elapsed_sec(sess) if is_live else cur_elapsed
            else:
                completed_at = row["completed_at"] or now_iso()
                completed_elapsed_sec = cur_elapsed if cur_elapsed is not None else (_session_elapsed_sec(sess) if is_live else None)
            gdb.execute(
                "UPDATE session_sets SET is_warmup=?, left_weight_lb=?, left_reps=?, left_done=?, "
                "right_weight_lb=?, right_reps=?, right_done=?, done=?, notes=?, completed_at=?, completed_elapsed_sec=? WHERE id=?",
                (is_warmup, lw, lr, ld, rw, rr, rd, done_flag, notes, completed_at, completed_elapsed_sec, set_id),
            )
        else:
            w = _opt_float(body["weight_lb"]) if "weight_lb" in body else row["weight_lb"]
            r = _opt_int(body["reps"]) if "reps" in body else row["reps"]
            d = (1 if body["done"] else 0) if "done" in body else row["done"]
            if d and not row["done"] and (r is None or r <= 0):
                return jsonify(error="Enter reps before completing the set."), 400
            if bar_w and d and (w is None or w == 0):
                w = bar_w
            if not d:
                completed_at = None
                completed_elapsed_sec = None
            elif not row["done"]:
                completed_at = now_iso()
                completed_elapsed_sec = _session_elapsed_sec(sess) if is_live else cur_elapsed
            else:
                completed_at = row["completed_at"] or now_iso()
                completed_elapsed_sec = cur_elapsed
            gdb.execute(
                "UPDATE session_sets SET is_warmup=?, weight_lb=?, reps=?, done=?, notes=?, completed_at=?, completed_elapsed_sec=? WHERE id=?",
                (is_warmup, w, r, d, notes, completed_at, completed_elapsed_sec, set_id),
            )

        # Warm-up sets never count toward working sets during an active session:
        # marking a working set as warm-up always appends a replacement working set (preserving
        # any sets added via + Add Set); un-marking removes a trailing untouched working set.
        sets_changed = False
        if sess["ended_at"] is None and is_warmup != was_warmup:
            se_id = row["session_exercise_id"]
            target_sets = max(1, int(row["target_sets"] or 3))
            working_count = gdb.execute(
                "SELECT COUNT(*) FROM session_sets WHERE session_exercise_id=? AND COALESCE(is_warmup, 0)=0",
                (se_id,),
            ).fetchone()[0]
            if is_warmup == 1:
                last_st = gdb.execute(
                    "SELECT * FROM session_sets WHERE session_exercise_id=? ORDER BY set_number DESC, id DESC LIMIT 1",
                    (se_id,),
                ).fetchone()
                next_num = (last_st["set_number"] + 1) if last_st else 1
                rep_extra = 1 if working_count >= target_sets else 0
                if row["laterality"] == "unilateral":
                    lw_seed = (last_st["left_weight_lb"] if last_st else None) or bar_w
                    rw_seed = (last_st["right_weight_lb"] if last_st else None) or bar_w
                    gdb.execute(
                        "INSERT INTO session_sets (session_exercise_id, set_number, is_extra, left_weight_lb, right_weight_lb) "
                        "VALUES (?, ?, ?, ?, ?)",
                        (se_id, next_num, rep_extra, lw_seed, rw_seed),
                    )
                else:
                    w_seed = (last_st["weight_lb"] if last_st else None) or bar_w
                    gdb.execute(
                        "INSERT INTO session_sets (session_exercise_id, set_number, is_extra, weight_lb) "
                        "VALUES (?, ?, ?, ?)",
                        (se_id, next_num, rep_extra, w_seed),
                    )
                sets_changed = True
            elif is_warmup == 0:
                trailing = gdb.execute(
                    "SELECT id FROM session_sets WHERE session_exercise_id=? AND id != ? "
                    "AND COALESCE(is_warmup, 0)=0 "
                    "AND done=0 AND left_done=0 AND right_done=0 "
                    "AND reps IS NULL AND left_reps IS NULL AND right_reps IS NULL "
                    "ORDER BY set_number DESC, id DESC LIMIT 1",
                    (se_id, set_id),
                ).fetchone()
                if trailing:
                    gdb.execute("DELETE FROM session_sets WHERE id=?", (trailing["id"],))
                    sets_changed = True

        sess_vol = _recalculate_session_volume(gdb, sid) if sess["ended_at"] is not None else None
        gdb.commit()
        updated = gdb.execute("SELECT * FROM session_sets WHERE id=?", (set_id,)).fetchone()
        resp = {
            "id": updated["id"],
            "weight_lb": updated["weight_lb"],
            "left_weight_lb": updated["left_weight_lb"],
            "right_weight_lb": updated["right_weight_lb"],
            "volume_lb": compute_set_volume(row["load_type"], row["laterality"], updated),
            "is_warmup": set_is_warmup(updated),
            "done": bool(updated["done"]),
            "left_done": bool(updated["left_done"]),
            "right_done": bool(updated["right_done"]),
            "notes": updated["notes"],
            "completed_at": updated["completed_at"],
            "completed_elapsed_sec": updated["completed_elapsed_sec"] if "completed_elapsed_sec" in updated.keys() else None,
            "sets_changed": sets_changed,
        }
        if sess_vol is not None:
            resp["session_total_volume_lb"] = sess_vol
        return jsonify(resp)

    @app.delete("/api/sessions/<int:sid>/sets/<int:set_id>")
    def delete_set(sid, set_id):
        adb = get_adb()
        target_id, _actor_id, err = resolve_target_user(adb)
        if err:
            return err
        gdb = get_gdb()
        sess, serr = _check_session_owner(gdb, sid, target_id)
        if serr:
            return serr
        gdb.execute(
            "DELETE FROM session_sets WHERE id=? AND session_exercise_id IN "
            "(SELECT id FROM session_exercises WHERE session_id=?)",
            (set_id, sid),
        )
        if sess["ended_at"] is not None:
            _recalculate_session_volume(gdb, sid)
        gdb.commit()
        return "", 204

    @app.post("/api/sessions/<int:sid>/pause")
    def pause_session(sid):
        adb = get_adb()
        target_id, _actor_id, err = resolve_target_user(adb)
        if err:
            return err
        gdb = get_gdb()
        sess, serr = _check_session_owner(gdb, sid, target_id)
        if serr:
            return serr
        if sess["ended_at"] is not None:
            return jsonify(error="Session has already ended."), 400
        if sess["paused_at"] is None:
            gdb.execute("UPDATE workout_sessions SET paused_at=? WHERE id=?", (now_iso(), sid))
            gdb.commit()
        updated = gdb.execute("SELECT * FROM workout_sessions WHERE id=?", (sid,)).fetchone()
        return jsonify(hydrate_session(gdb, adb, updated, include_last=True))

    @app.post("/api/sessions/<int:sid>/resume")
    def resume_session(sid):
        adb = get_adb()
        target_id, _actor_id, err = resolve_target_user(adb)
        if err:
            return err
        gdb = get_gdb()
        sess, serr = _check_session_owner(gdb, sid, target_id)
        if serr:
            return serr
        if sess["ended_at"] is not None:
            return jsonify(error="Session has already ended."), 400
        if sess["paused_at"] is not None:
            try:
                delta = max(0, int((datetime.fromisoformat(now_iso()) - datetime.fromisoformat(sess["paused_at"])).total_seconds()))
            except ValueError:
                delta = 0
            new_paused_sec = int(sess["paused_sec"] or 0) + delta
            gdb.execute(
                "UPDATE workout_sessions SET paused_at=NULL, paused_sec=? WHERE id=?",
                (new_paused_sec, sid),
            )
            gdb.commit()
        updated = gdb.execute("SELECT * FROM workout_sessions WHERE id=?", (sid,)).fetchone()
        return jsonify(hydrate_session(gdb, adb, updated, include_last=True))

    @app.post("/api/sessions/<int:sid>/hr-samples")
    def ingest_hr_samples(sid):
        adb = get_adb()
        target_id, _actor_id, err = resolve_target_user(adb)
        if err:
            return err
        gdb = get_gdb()
        sess, serr = _check_session_owner(gdb, sid, target_id)
        if serr:
            return serr
        if sess["ended_at"] is not None:
            return jsonify(error="Session has already ended."), 400
        body = request.get_json(silent=True) or {}
        raw_samples = body.get("samples")
        if not isinstance(raw_samples, list):
            return jsonify(error="samples must be a list."), 400
        now = now_iso()
        rows_to_insert = []
        for item in raw_samples[:500]:
            if not isinstance(item, dict):
                continue
            try:
                t = max(0, int(item.get("elapsed_sec", 0)))
                bpm = int(round(float(item.get("bpm", 0))))
            except (TypeError, ValueError):
                continue
            if MIN_BPM <= bpm <= MAX_BPM:
                rows_to_insert.append((sid, t, bpm, now))
        if rows_to_insert:
            gdb.executemany(
                "INSERT INTO session_hr_samples (session_id, elapsed_sec, bpm, recorded_at) VALUES (?, ?, ?, ?)",
                rows_to_insert,
            )
            gdb.commit()
        return jsonify(inserted=len(rows_to_insert))

    @app.post("/api/sessions/<int:sid>/recalculate-hr")
    def recalculate_session_hr(sid):
        adb = get_adb()
        target_id, _actor_id, err = resolve_target_user(adb)
        if err:
            return err
        gdb = get_gdb()
        sess, serr = _check_session_owner(gdb, sid, target_id)
        if serr:
            return serr
        body = request.get_json(silent=True) or {}
        hr_profile = get_user_hr_profile(gdb, sess["user_id"])

        sess_resting = sess["hr_resting"] if "hr_resting" in sess.keys() else None
        if "hr_resting" in body:
            raw_rest = body.get("hr_resting")
            if raw_rest is None or raw_rest == "":
                sess_resting = None
            else:
                try:
                    rv = int(round(float(raw_rest)))
                except (TypeError, ValueError):
                    return jsonify(error="Resting HR must be a whole number."), 400
                if rv < 30 or rv > 120:
                    return jsonify(error="Resting HR must be between 30 and 120."), 400
                if rv >= hr_profile["effective_hr_max"] - 20:
                    return jsonify(error="Resting HR must be at least 20 bpm below Max HR."), 400
                sess_resting = rv

        hr_rows = gdb.execute(
            "SELECT elapsed_sec, bpm FROM session_hr_samples WHERE session_id = ? ORDER BY elapsed_sec ASC, id ASC",
            (sid,),
        ).fetchall()
        if not hr_rows:
            return jsonify(error="No heart rate samples recorded for this session."), 400

        hr_summary = summarize_session_hr(
            hr_rows,
            sess["duration_sec"],
            hr_profile,
            is_lifting=_session_is_lifting(gdb, sid),
            hr_resting_override=sess_resting,
        )
        gdb.execute(
            "UPDATE workout_sessions SET avg_hr=?, max_hr=?, est_calories=?, gross_calories=?, "
            "hr_resting=?, hr_zones_json=? WHERE id=?",
            (
                hr_summary["avg_hr"],
                hr_summary["max_hr"],
                hr_summary["est_calories"],
                hr_summary["gross_calories"],
                sess_resting,
                json.dumps(hr_summary["hr_zones"]),
                sid,
            ),
        )
        gdb.commit()
        updated = gdb.execute("SELECT * FROM workout_sessions WHERE id=?", (sid,)).fetchone()
        return jsonify(session=hydrate_session(gdb, adb, updated, include_hr_samples=True))

    @app.post("/api/sessions/<int:sid>/end")
    def end_session(sid):
        adb = get_adb()
        target_id, _actor_id, err = resolve_target_user(adb)
        if err:
            return err
        gdb = get_gdb()
        sess, serr = _check_session_owner(gdb, sid, target_id)
        if serr:
            return serr
        if sess["ended_at"] is not None:
            return jsonify(error="Session has already ended."), 400
        body = request.get_json(silent=True) or {}
        hydrated, new_prs = finalize_session(gdb, adb, sess, notes=body.get("notes"))
        return jsonify(session=hydrated, new_prs=new_prs)

    @app.get("/api/sessions/history")
    def session_history():
        adb = get_adb()
        target_id, _actor_id, err = resolve_target_user(adb)
        if err:
            return err
        gdb = get_gdb()
        names = _user_names_map(adb)
        limit = max(1, min(100, int(request.args.get("limit", 30))))
        rows = gdb.execute(
            "SELECT * FROM workout_sessions WHERE user_id=? AND ended_at IS NOT NULL "
            "ORDER BY started_at DESC LIMIT ?",
            (target_id, limit),
        ).fetchall()
        out = []
        for r in rows:
            ex_count = gdb.execute(
                "SELECT COUNT(*) FROM session_exercises WHERE session_id=?", (r["id"],)
            ).fetchone()[0]
            set_count = gdb.execute(
                "SELECT COUNT(*) FROM session_sets ss "
                "JOIN session_exercises se ON se.id = ss.session_exercise_id "
                "WHERE se.session_id=? AND COALESCE(ss.is_warmup, 0)=0 "
                "AND (ss.done=1 OR ss.left_done=1 OR ss.right_done=1)",
                (r["id"],),
            ).fetchone()[0]
            out.append({
                "id": r["id"],
                "title": r["title"],
                "started_at": r["started_at"],
                "ended_at": r["ended_at"],
                "duration_sec": r["duration_sec"],
                "total_volume_lb": r["total_volume_lb"],
                "avg_hr": r["avg_hr"] if "avg_hr" in r.keys() else None,
                "max_hr": r["max_hr"] if "max_hr" in r.keys() else None,
                "est_calories": r["est_calories"] if "est_calories" in r.keys() else None,
                "exercise_count": ex_count,
                "set_count": set_count,
                "logged_by_user_id": r["logged_by_user_id"],
                "logged_by_name": names.get(r["logged_by_user_id"], ""),
                "notes": r["notes"],
            })
        return jsonify(sessions=out)

    @app.get("/api/sessions/<int:sid>")
    def get_session_detail(sid):
        adb = get_adb()
        target_id, _actor_id, err = resolve_target_user(adb)
        if err:
            return err
        gdb = get_gdb()
        sess, serr = _check_session_owner(gdb, sid, target_id)
        if serr:
            return serr
        return jsonify(hydrate_session(gdb, adb, sess, include_hr_samples=True))

    @app.patch("/api/sessions/<int:sid>")
    def update_session_meta(sid):
        adb = get_adb()
        target_id, _actor_id, err = resolve_target_user(adb)
        if err:
            return err
        gdb = get_gdb()
        sess, serr = _check_session_owner(gdb, sid, target_id)
        if serr:
            return serr
        body = request.get_json(silent=True) or {}
        title = _clean_text(body.get("title", sess["title"]), 100) or sess["title"]
        notes = _clean_text(body.get("notes", sess["notes"]), 500)
        gdb.execute("UPDATE workout_sessions SET title=?, notes=? WHERE id=?", (title, notes, sid))
        gdb.commit()
        updated = gdb.execute("SELECT * FROM workout_sessions WHERE id=?", (sid,)).fetchone()
        return jsonify(hydrate_session(gdb, adb, updated))

    @app.post("/api/sessions/<int:sid>/save-as-plan")
    def save_session_as_plan(sid):
        adb = get_adb()
        target_id, _actor_id, err = resolve_target_user(adb)
        if err:
            return err
        gdb = get_gdb()
        sess, serr = _check_session_owner(gdb, sid, target_id)
        if serr:
            return serr
        body = request.get_json(silent=True) or {}
        plan_name = _clean_text(body.get("name") or sess["title"], 100) or "Saved Workout"
        se_rows = gdb.execute(
            "SELECT se.*, e.laterality FROM session_exercises se "
            "JOIN exercises e ON e.id = se.exercise_id "
            "WHERE se.session_id=? ORDER BY se.sort_order ASC, se.id ASC",
            (sid,),
        ).fetchall()
        if not se_rows:
            return jsonify(error="This session has no exercises to save."), 400
        exercises_payload = []
        for se in se_rows:
            s_rows = gdb.execute(
                "SELECT * FROM session_sets WHERE session_exercise_id=? ORDER BY set_number ASC", (se["id"],)
            ).fetchall()
            completed_working = [
                s for s in s_rows if not set_is_warmup(s) and set_is_completed(se["laterality"], s)
            ]
            working_sets = [s for s in s_rows if not set_is_warmup(s)]
            set_count = max(1, len(completed_working) or len(working_sets) or len(s_rows) or int(se["target_sets"] or 3))
            exercises_payload.append({
                "exercise_id": se["exercise_id"],
                "superset_group": se["superset_group"] or "",
                "sets": set_count,
                "rep_min": int(se["target_rep_min"] or 8),
                "rep_max": int(se["target_rep_max"] or 12),
                "rest_sec": int(se["target_rest_sec"] if se["target_rest_sec"] is not None else 90),
                "notes": se["notes"] or "",
            })
        try:
            plan = create_plan_record(
                gdb,
                {"name": plan_name, "description": "", "exercises": exercises_payload},
                owner_user_id=target_id,
                is_template=False,
            )
            return jsonify(plan), 201
        except ValueError as e:
            return jsonify(error=str(e)), 400

    @app.delete("/api/sessions/<int:sid>")
    def delete_session(sid):
        adb = get_adb()
        target_id, _actor_id, err = resolve_target_user(adb)
        if err:
            return err
        gdb = get_gdb()
        _sess, serr = _check_session_owner(gdb, sid, target_id)
        if serr:
            return serr
        gdb.execute("DELETE FROM workout_sessions WHERE id=?", (sid,))
        gdb.commit()
        return "", 204
