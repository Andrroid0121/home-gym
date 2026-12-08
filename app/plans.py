"""Workout plans, supersets, global match-all defaults, and Admin Plan Library downloads."""
import json

from flask import g, jsonify, request

from app.database import get_adb, get_gdb
from core.accounts import resolve_target_user
from core.db import now_iso


def _clean_text(v, limit=200):
    return " ".join(str(v or "").split())[:limit]


def _clean_multiline(v, limit=400):
    lines = [line.strip() for line in str(v or "").replace("\r\n", "\n").split("\n")]
    return "\n".join(lines).strip()[:limit]


def _clamp_int(v, default, lo, hi):
    try:
        n = int(v)
    except (TypeError, ValueError):
        return default
    return max(lo, min(hi, n))


def _ex_row_dict(r):
    return {
        "id": r["id"],
        "day_id": r["day_id"] if "day_id" in r.keys() else None,
        "exercise_id": r["exercise_id"],
        "exercise_name": r["exercise_name"],
        "equipment_category": r["equipment_category"],
        "laterality": r["laterality"],
        "load_type": r["load_type"],
        "primary_muscles": json.loads(r["primary_muscles_json"] or "[]"),
        "sort_order": r["sort_order"],
        "superset_group": r["superset_group"] or "",
        "sets": r["sets"],
        "rep_min": r["rep_min"],
        "rep_max": r["rep_max"],
        "rest_sec": r["rest_sec"],
        "notes": r["notes"],
    }


def _estimate_day_stats(exercises, *, gdb=None, user_id=None, plan_id=None, day_id=None):
    """Estimate total sets and workout duration (in minutes) for a list of plan exercises.

    Uses a superset-, unilateral-, and timed-aware formula, calibrated with the user's
    actual past session durations for that plan/day when available.
    """
    total_sets = sum(max(0, int(e.get("sets") or 0)) for e in exercises)
    if not exercises:
        return {"total_sets": 0, "est_minutes": 0}

    # Group exercises by superset_group while preserving standalone exercises individually
    groups = []
    ss_map = {}
    for e in exercises:
        ss = (e.get("superset_group") or "").strip().upper()
        if ss:
            if ss not in ss_map:
                grp = []
                ss_map[ss] = grp
                groups.append((True, grp))
            ss_map[ss].append(e)
        else:
            groups.append((False, [e]))

    formula_sec = 0.0
    for is_ss, grp in groups:
        work_total = 0.0
        for e in grp:
            sets = max(1, int(e.get("sets") or 3))
            rmin = int(e.get("rep_min") or 8)
            rmax = int(e.get("rep_max") or rmin)
            avg_r = (rmin + rmax) / 2.0
            is_uni = e.get("laterality") == "unilateral"
            if e.get("load_type") == "timed":
                set_work = max(10.0, avg_r * (2.0 if is_uni else 1.0) + (10.0 if is_uni else 0.0))
            else:
                set_work = max(15.0, avg_r * 3.5 * (1.85 if is_uni else 1.0))
            work_total += sets * set_work

        if is_ss and len(grp) > 1:
            rounds = max(max(1, int(e.get("sets") or 3)) for e in grp)
            rest_sec = max(int(e.get("rest_sec") or 90) for e in grp)
            rest_total = max(0, rounds - 1) * rest_sec + rounds * (len(grp) - 1) * 15
            setup_total = sum(75 if e.get("equipment_category") in ("barbell", "loading_pin") else 45 for e in grp)
        else:
            e = grp[0]
            sets = max(1, int(e.get("sets") or 3))
            rest_sec = int(e.get("rest_sec") or 90)
            rest_total = max(0, sets - 1) * rest_sec
            setup_total = 90 if e.get("equipment_category") in ("barbell", "loading_pin") else 60

        formula_sec += work_total + rest_total + setup_total

    est_sec = formula_sec

    # Calibrate with user's actual historical durations for this plan/day (ignoring <3m test runs)
    if gdb is not None and user_id is not None and plan_id is not None:
        if day_id is not None:
            hist = gdb.execute(
                "SELECT duration_sec FROM workout_sessions "
                "WHERE user_id=? AND plan_id=? AND plan_day_id=? AND ended_at IS NOT NULL AND duration_sec >= 180 "
                "ORDER BY started_at DESC LIMIT 5",
                (user_id, plan_id, day_id),
            ).fetchall()
        else:
            hist = gdb.execute(
                "SELECT duration_sec FROM workout_sessions "
                "WHERE user_id=? AND plan_id=? AND ended_at IS NOT NULL AND duration_sec >= 180 "
                "ORDER BY started_at DESC LIMIT 5",
                (user_id, plan_id),
            ).fetchall()
        if hist:
            avg_hist = sum(int(r["duration_sec"]) for r in hist) / len(hist)
            est_sec = avg_hist if len(hist) >= 2 else (avg_hist * 0.7 + formula_sec * 0.3)

    if est_sec < 900:
        est_min = max(1, int(round(est_sec / 60.0)))
    else:
        est_min = max(5, int(round(est_sec / 300.0) * 5))
    return {"total_sets": total_sets, "est_minutes": est_min}


def hydrate_plan(gdb, plan_row, *, user_id=None):
    day_rows = gdb.execute(
        "SELECT * FROM plan_days WHERE plan_id = ? ORDER BY sort_order ASC, id ASC",
        (plan_row["id"],),
    ).fetchall()
    ex_rows = gdb.execute(
        "SELECT pe.*, e.name AS exercise_name, e.equipment_category, e.laterality, e.load_type, "
        "e.primary_muscles_json, e.secondary_muscles_json "
        "FROM plan_exercises pe JOIN exercises e ON e.id = pe.exercise_id "
        "WHERE pe.plan_id = ? ORDER BY pe.sort_order ASC, pe.id ASC",
        (plan_row["id"],),
    ).fetchall()

    exercises = [_ex_row_dict(r) for r in ex_rows]
    by_day = {}
    for ex in exercises:
        by_day.setdefault(ex["day_id"], []).append(ex)

    days = []
    if day_rows:
        for d in day_rows:
            d_exs = by_day.get(d["id"], [])
            # Attach any legacy NULL day_id exercises to the first day
            if not days and None in by_day:
                d_exs = d_exs + by_day[None]
            stats = _estimate_day_stats(
                d_exs, gdb=gdb, user_id=user_id, plan_id=plan_row["id"], day_id=d["id"]
            )
            days.append({
                "id": d["id"],
                "name": d["name"],
                "sort_order": d["sort_order"],
                "total_sets": stats["total_sets"],
                "est_minutes": stats["est_minutes"],
                "exercises": d_exs,
            })
    else:
        stats = _estimate_day_stats(
            exercises, gdb=gdb, user_id=user_id, plan_id=plan_row["id"], day_id=None
        )
        days.append({
            "id": None,
            "name": "Day 1",
            "sort_order": 0,
            "total_sets": stats["total_sets"],
            "est_minutes": stats["est_minutes"],
            "exercises": exercises,
        })

    # Compute next_day_id for multi-day rotation if user_id is known.
    # Matches direct sessions of this plan, sessions of its source template / copies,
    # and sessions of deleted copies via "<Plan Name> — <Day Name>" title matching.
    next_day_id = None
    if user_id is not None and len(days) > 1 and days[0]["id"] is not None:
        day_ids = [d["id"] for d in days]
        related_plan_ids = {plan_row["id"]}
        if plan_row["source_plan_id"]:
            related_plan_ids.add(plan_row["source_plan_id"])
        for c in gdb.execute(
            "SELECT id FROM workout_plans WHERE source_plan_id = ?", (plan_row["id"],)
        ).fetchall():
            related_plan_ids.add(c["id"])

        title_to_idx = {f"{plan_row['name']} — {d['name']}".lower(): i for i, d in enumerate(days)}
        name_to_idx = {d["name"].lower(): i for i, d in enumerate(days)}

        id_ph = ",".join("?" for _ in related_plan_ids)
        title_ph = ",".join("?" for _ in title_to_idx)
        last_sess = gdb.execute(
            f"SELECT ws.plan_id, ws.plan_day_id, ws.title, pd.name AS day_name, pd.sort_order AS day_order "
            f"FROM workout_sessions ws "
            f"LEFT JOIN plan_days pd ON pd.id = ws.plan_day_id "
            f"WHERE ws.user_id = ? AND ws.ended_at IS NOT NULL "
            f"AND (ws.plan_id IN ({id_ph}) OR LOWER(ws.title) IN ({title_ph})) "
            f"ORDER BY ws.started_at DESC, ws.id DESC LIMIT 1",
            [user_id, *related_plan_ids, *title_to_idx.keys()],
        ).fetchone()

        matched_idx = None
        if last_sess:
            if last_sess["plan_day_id"] in day_ids:
                matched_idx = day_ids.index(last_sess["plan_day_id"])
            elif last_sess["title"] and last_sess["title"].lower() in title_to_idx:
                matched_idx = title_to_idx[last_sess["title"].lower()]
            elif last_sess["day_name"] and last_sess["day_name"].lower() in name_to_idx:
                matched_idx = name_to_idx[last_sess["day_name"].lower()]
            elif last_sess["day_order"] is not None and 0 <= int(last_sess["day_order"]) < len(days):
                matched_idx = int(last_sess["day_order"])

        next_day_id = day_ids[(matched_idx + 1) % len(days)] if matched_idx is not None else day_ids[0]

    return {
        "id": plan_row["id"],
        "name": plan_row["name"],
        "description": plan_row["description"],
        "owner_user_id": plan_row["owner_user_id"],
        "is_template": bool(plan_row["is_template"]),
        "source_plan_id": plan_row["source_plan_id"],
        "default_sets": plan_row["default_sets"],
        "default_rep_min": plan_row["default_rep_min"],
        "default_rep_max": plan_row["default_rep_max"],
        "default_rest_sec": plan_row["default_rest_sec"],
        "match_sets": bool(plan_row["match_sets"]),
        "match_reps": bool(plan_row["match_reps"]),
        "match_rest": bool(plan_row["match_rest"]),
        "created_at": plan_row["created_at"],
        "updated_at": plan_row["updated_at"],
        "total_sets": sum(d["total_sets"] for d in days),
        "est_minutes": days[0]["est_minutes"] if len(days) == 1 else (
            round(sum(d["est_minutes"] for d in days) / len(days)) if days else 0
        ),
        "days": days,
        "next_day_id": next_day_id,
        "exercises": exercises,
    }


def _normalize_day_exercises(gdb, raw_items, d_sets, d_rmin, d_rmax, d_rest, m_sets, m_reps, m_rest):
    if not isinstance(raw_items, list) or not raw_items:
        raise ValueError("Add at least one exercise to each day.")
    normalized = []
    for idx, item in enumerate(raw_items):
        ex_id = item.get("exercise_id")
        try:
            ex_id = int(ex_id)
        except (TypeError, ValueError):
            raise ValueError("Each plan item must specify a valid exercise_id.") from None
        if not gdb.execute("SELECT 1 FROM exercises WHERE id=?", (ex_id,)).fetchone():
            raise ValueError(f"Exercise {ex_id} not found.")
        sets = d_sets if m_sets else _clamp_int(item.get("sets"), d_sets, 1, 20)
        rep_min = d_rmin if m_reps else _clamp_int(item.get("rep_min"), d_rmin, 1, 3600)
        rep_max = d_rmax if m_reps else _clamp_int(item.get("rep_max"), max(rep_min, d_rmax), rep_min, 3600)
        rest_sec = d_rest if m_rest else _clamp_int(item.get("rest_sec"), d_rest, 0, 600)
        ss = _clean_text(item.get("superset_group"), 4).upper() or None
        notes = _clean_text(item.get("notes"), 240)
        normalized.append((ex_id, idx, ss, sets, rep_min, rep_max, rest_sec, notes))
    return normalized


def _normalize_plan_days(gdb, body, d_sets, d_rmin, d_rmax, d_rest, m_sets, m_reps, m_rest):
    """Accept either `days: [{name, exercises}]` or legacy flat `exercises: [...]`."""
    raw_days = body.get("days")
    if raw_days is not None:
        if not isinstance(raw_days, list) or not raw_days:
            raise ValueError("Add at least one day to the plan.")
        out = []
        for idx, d in enumerate(raw_days):
            d_name = _clean_text(d.get("name"), 60) or f"Day {idx + 1}"
            items = _normalize_day_exercises(
                gdb, d.get("exercises") or [], d_sets, d_rmin, d_rmax, d_rest, m_sets, m_reps, m_rest
            )
            out.append((d_name, idx, items))
        return out
    items = _normalize_day_exercises(
        gdb, body.get("exercises") or [], d_sets, d_rmin, d_rmax, d_rest, m_sets, m_reps, m_rest
    )
    return [("Day 1", 0, items)]


def _write_plan_days(gdb, plan_id, normalized_days):
    gdb.execute("DELETE FROM plan_exercises WHERE plan_id=?", (plan_id,))
    gdb.execute("DELETE FROM plan_days WHERE plan_id=?", (plan_id,))
    for d_name, d_order, items in normalized_days:
        cur = gdb.execute(
            "INSERT INTO plan_days (plan_id, sort_order, name) VALUES (?, ?, ?)",
            (plan_id, d_order, d_name),
        )
        day_id = cur.lastrowid
        for ex_id, sort_order, ss, sets, rmin, rmax, rest_sec, notes in items:
            gdb.execute(
                "INSERT INTO plan_exercises "
                "(plan_id, day_id, exercise_id, sort_order, superset_group, sets, rep_min, rep_max, rest_sec, notes) "
                "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                (plan_id, day_id, ex_id, sort_order, ss, sets, rmin, rmax, rest_sec, notes),
            )


def create_plan_record(gdb, body, *, owner_user_id, is_template=False):
    name = _clean_text(body.get("name"), 100)
    if not name:
        raise ValueError("Plan name is required.")
    description = _clean_multiline(body.get("description"), 400)
    d_sets = _clamp_int(body.get("default_sets"), 3, 1, 20)
    d_rmin = _clamp_int(body.get("default_rep_min"), 8, 1, 300)
    d_rmax = _clamp_int(body.get("default_rep_max"), max(d_rmin, 12), d_rmin, 300)
    d_rest = _clamp_int(body.get("default_rest_sec"), 90, 0, 600)
    m_sets = 1 if body.get("match_sets") else 0
    m_reps = 1 if body.get("match_reps") else 0
    m_rest = 1 if body.get("match_rest") else 0

    days = _normalize_plan_days(gdb, body, d_sets, d_rmin, d_rmax, d_rest, m_sets, m_reps, m_rest)
    now = now_iso()
    cur = gdb.execute(
        "INSERT INTO workout_plans "
        "(name, description, owner_user_id, is_template, default_sets, default_rep_min, default_rep_max, "
        "default_rest_sec, match_sets, match_reps, match_rest, created_at, updated_at) "
        "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        (
            name,
            description,
            None if is_template else owner_user_id,
            1 if is_template else 0,
            d_sets,
            d_rmin,
            d_rmax,
            d_rest,
            m_sets,
            m_reps,
            m_rest,
            now,
            now,
        ),
    )
    pid = cur.lastrowid
    _write_plan_days(gdb, pid, days)
    gdb.commit()
    row = gdb.execute("SELECT * FROM workout_plans WHERE id=?", (pid,)).fetchone()
    return hydrate_plan(gdb, row, user_id=owner_user_id)


def download_plan_for_user(gdb, template_id, target_user_id):
    tpl = gdb.execute(
        "SELECT * FROM workout_plans WHERE id=? AND is_template=1", (template_id,)
    ).fetchone()
    if not tpl:
        raise LookupError("Gym library plan not found.")
    now = now_iso()
    cur = gdb.execute(
        "INSERT INTO workout_plans "
        "(name, description, owner_user_id, is_template, source_plan_id, default_sets, default_rep_min, "
        "default_rep_max, default_rest_sec, match_sets, match_reps, match_rest, created_at, updated_at) "
        "VALUES (?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        (
            tpl["name"],
            tpl["description"],
            target_user_id,
            tpl["id"],
            tpl["default_sets"],
            tpl["default_rep_min"],
            tpl["default_rep_max"],
            tpl["default_rest_sec"],
            tpl["match_sets"],
            tpl["match_reps"],
            tpl["match_rest"],
            now,
            now,
        ),
    )
    new_id = cur.lastrowid
    tpl_days = gdb.execute(
        "SELECT * FROM plan_days WHERE plan_id=? ORDER BY sort_order ASC, id ASC", (tpl["id"],)
    ).fetchall()
    day_id_map = {}
    if tpl_days:
        for d in tpl_days:
            dc = gdb.execute(
                "INSERT INTO plan_days (plan_id, sort_order, name) VALUES (?, ?, ?)",
                (new_id, d["sort_order"], d["name"]),
            )
            day_id_map[d["id"]] = dc.lastrowid
        default_new_day = day_id_map[tpl_days[0]["id"]]
    else:
        dc = gdb.execute("INSERT INTO plan_days (plan_id, sort_order, name) VALUES (?, 0, 'Day 1')", (new_id,))
        default_new_day = dc.lastrowid

    rows = gdb.execute(
        "SELECT * FROM plan_exercises WHERE plan_id=? ORDER BY sort_order ASC, id ASC", (tpl["id"],)
    ).fetchall()
    for r in rows:
        new_day_id = day_id_map.get(r["day_id"], default_new_day)
        gdb.execute(
            "INSERT INTO plan_exercises "
            "(plan_id, day_id, exercise_id, sort_order, superset_group, sets, rep_min, rep_max, rest_sec, notes) "
            "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            (
                new_id,
                new_day_id,
                r["exercise_id"],
                r["sort_order"],
                r["superset_group"],
                r["sets"],
                r["rep_min"],
                r["rep_max"],
                r["rest_sec"],
                r["notes"],
            ),
        )
    gdb.commit()
    row = gdb.execute("SELECT * FROM workout_plans WHERE id=?", (new_id,)).fetchone()
    return hydrate_plan(gdb, row, user_id=target_user_id)


def update_plan_record(gdb, plan_id, body, *, actor_is_admin, target_user_id):
    existing = gdb.execute("SELECT * FROM workout_plans WHERE id=?", (plan_id,)).fetchone()
    if not existing:
        raise LookupError("Plan not found.")
    if existing["is_template"]:
        if not actor_is_admin:
            raise PermissionError("Only an admin can edit Gym Plans.")
    elif existing["owner_user_id"] != target_user_id:
        raise PermissionError("Not allowed to edit this plan.")

    name = _clean_text(body.get("name", existing["name"]), 100)
    if not name:
        raise ValueError("Plan name is required.")
    description = _clean_multiline(body.get("description", existing["description"]), 400)
    d_sets = _clamp_int(body.get("default_sets", existing["default_sets"]), existing["default_sets"], 1, 20)
    d_rmin = _clamp_int(body.get("default_rep_min", existing["default_rep_min"]), existing["default_rep_min"], 1, 300)
    d_rmax = _clamp_int(
        body.get("default_rep_max", existing["default_rep_max"]), max(d_rmin, existing["default_rep_max"]), d_rmin, 300
    )
    d_rest = _clamp_int(body.get("default_rest_sec", existing["default_rest_sec"]), existing["default_rest_sec"], 0, 600)
    m_sets = 1 if body.get("match_sets", bool(existing["match_sets"])) else 0
    m_reps = 1 if body.get("match_reps", bool(existing["match_reps"])) else 0
    m_rest = 1 if body.get("match_rest", bool(existing["match_rest"])) else 0

    has_new_days = ("days" in body and body["days"] is not None) or ("exercises" in body and body["exercises"] is not None)
    gdb.execute(
        "UPDATE workout_plans SET name=?, description=?, default_sets=?, default_rep_min=?, default_rep_max=?, "
        "default_rest_sec=?, match_sets=?, match_reps=?, match_rest=?, updated_at=? WHERE id=?",
        (name, description, d_sets, d_rmin, d_rmax, d_rest, m_sets, m_reps, m_rest, now_iso(), plan_id),
    )
    if has_new_days:
        days = _normalize_plan_days(gdb, body, d_sets, d_rmin, d_rmax, d_rest, m_sets, m_reps, m_rest)
        _write_plan_days(gdb, plan_id, days)
    else:
        # Apply match-all overrides to existing exercises if toggled
        cur_rows = gdb.execute(
            "SELECT * FROM plan_exercises WHERE plan_id=? ORDER BY sort_order ASC, id ASC", (plan_id,)
        ).fetchall()
        for r in cur_rows:
            gdb.execute(
                "UPDATE plan_exercises SET sets=?, rep_min=?, rep_max=?, rest_sec=? WHERE id=?",
                (
                    d_sets if m_sets else r["sets"],
                    d_rmin if m_reps else r["rep_min"],
                    d_rmax if m_reps else r["rep_max"],
                    d_rest if m_rest else r["rest_sec"],
                    r["id"],
                ),
            )
    gdb.commit()
    row = gdb.execute("SELECT * FROM workout_plans WHERE id=?", (plan_id,)).fetchone()
    return hydrate_plan(gdb, row, user_id=target_user_id)


def delete_plan_record(gdb, plan_id, *, actor_is_admin, target_user_id):
    existing = gdb.execute("SELECT * FROM workout_plans WHERE id=?", (plan_id,)).fetchone()
    if not existing:
        raise LookupError("Plan not found.")
    if existing["is_template"]:
        if not actor_is_admin:
            raise PermissionError("Only an admin can delete Gym Plans.")
    elif existing["owner_user_id"] != target_user_id:
        raise PermissionError("Not allowed to delete this plan.")
    gdb.execute("DELETE FROM workout_plans WHERE id=?", (plan_id,))
    gdb.commit()
    return {"deleted": True, "plan_id": plan_id}


def _get_active_plan_id(gdb, user_id):
    row = gdb.execute(
        "SELECT active_plan_id FROM user_preferences WHERE user_id=?", (user_id,)
    ).fetchone()
    return row["active_plan_id"] if (row and row["active_plan_id"] is not None) else None


def _set_active_plan_id(gdb, user_id, plan_id):
    if plan_id is None:
        gdb.execute(
            "INSERT INTO user_preferences (user_id, active_plan_id) VALUES (?, NULL) "
            "ON CONFLICT(user_id) DO UPDATE SET active_plan_id=NULL",
            (user_id,),
        )
        gdb.commit()
        return None
    try:
        pid = int(plan_id)
    except (TypeError, ValueError):
        raise ValueError("Invalid plan_id.") from None
    plan = gdb.execute("SELECT id, owner_user_id, is_template FROM workout_plans WHERE id=?", (pid,)).fetchone()
    if not plan:
        raise LookupError("Plan not found.")
    if not plan["is_template"] and plan["owner_user_id"] != user_id:
        raise PermissionError("Not allowed to activate this plan.")
    gdb.execute(
        "INSERT INTO user_preferences (user_id, active_plan_id) VALUES (?, ?) "
        "ON CONFLICT(user_id) DO UPDATE SET active_plan_id=excluded.active_plan_id",
        (user_id, pid),
    )
    gdb.commit()
    return pid


def _suggest_next_workout(gdb, user_id, my_plans, library, *, active_plan_id=None):
    """Pick the best next workout session for `user_id` based on their active plan or recent rotation."""
    all_plans = list(my_plans) + list(library)
    if not all_plans:
        return None
    by_id = {p["id"]: p for p in all_plans}

    chosen_plan = None
    reason = ""
    if active_plan_id is not None and active_plan_id in by_id:
        chosen_plan = by_id[active_plan_id]
        reason = "Active plan"
    else:
        last = gdb.execute(
            "SELECT plan_id, plan_day_id, title, started_at FROM workout_sessions "
            "WHERE user_id = ? AND ended_at IS NOT NULL AND plan_id IS NOT NULL "
            "ORDER BY started_at DESC, id DESC LIMIT 1",
            (user_id,),
        ).fetchone()

        if last and last["plan_id"] in by_id:
            p = by_id[last["plan_id"]]
            if len(p["days"]) > 1:
                chosen_plan = p
                last_day = next((d for d in p["days"] if d["id"] == last["plan_day_id"]), None)
                reason = f"Next after {last_day['name']}" if last_day else "Next in rotation"
            elif my_plans and p["id"] in [mp["id"] for mp in my_plans] and len(my_plans) > 1:
                ids = [mp["id"] for mp in my_plans]
                chosen_plan = my_plans[(ids.index(p["id"]) + 1) % len(my_plans)]
                reason = f"Next after {p['name']}"
            else:
                chosen_plan = p
                reason = "Ready to run again"

        if not chosen_plan:
            chosen_plan = my_plans[0] if my_plans else library[0]
            reason = "Start your plan"

    days = chosen_plan["days"] or []
    target_day = None
    if len(days) > 1:
        nid = chosen_plan.get("next_day_id")
        target_day = next((d for d in days if d["id"] == nid), days[0])
    elif days:
        target_day = days[0]

    return {
        "plan_id": chosen_plan["id"],
        "plan_name": chosen_plan["name"],
        "day_id": target_day["id"] if target_day else None,
        "day_name": target_day["name"] if (target_day and len(days) > 1) else None,
        "reason": reason,
        "total_sets": target_day["total_sets"] if target_day else chosen_plan["total_sets"],
        "est_minutes": target_day["est_minutes"] if target_day else chosen_plan["est_minutes"],
        "exercises": target_day["exercises"] if target_day else chosen_plan["exercises"],
    }


def register_plan_routes(app):
    @app.get("/api/plans")
    def list_plans():
        target_id, _actor_id, err = resolve_target_user(get_adb())
        if err:
            return err
        gdb = get_gdb()
        my_rows = gdb.execute(
            "SELECT * FROM workout_plans WHERE is_template=0 AND owner_user_id=? ORDER BY updated_at DESC, id DESC",
            (target_id,),
        ).fetchall()
        lib_rows = gdb.execute(
            "SELECT * FROM workout_plans WHERE is_template=1 ORDER BY name COLLATE NOCASE ASC"
        ).fetchall()
        my_plans = [hydrate_plan(gdb, r, user_id=target_id) for r in my_rows]
        library = [hydrate_plan(gdb, r, user_id=target_id) for r in lib_rows]
        raw_active_id = _get_active_plan_id(gdb, target_id)
        valid_ids = {p["id"] for p in my_plans} | {p["id"] for p in library}
        active_plan_id = raw_active_id if raw_active_id in valid_ids else None
        return jsonify(
            my_plans=my_plans,
            library=library,
            active_plan_id=active_plan_id,
            suggested=_suggest_next_workout(gdb, target_id, my_plans, library, active_plan_id=active_plan_id),
        )

    @app.put("/api/plans/active")
    def set_active_plan():
        target_id, _actor_id, err = resolve_target_user(get_adb())
        if err:
            return err
        body = request.get_json(silent=True) or {}
        try:
            pid = _set_active_plan_id(get_gdb(), target_id, body.get("plan_id"))
            return jsonify(active_plan_id=pid)
        except LookupError as e:
            return jsonify(error=str(e)), 404
        except PermissionError as e:
            return jsonify(error=str(e)), 403
        except ValueError as e:
            return jsonify(error=str(e)), 400

    @app.post("/api/plans")
    def create_plan():
        target_id, _actor_id, err = resolve_target_user(get_adb())
        if err:
            return err
        body = request.get_json(silent=True) or {}
        is_template = bool(body.get("is_template"))
        if is_template and not g.account["is_admin"]:
            return jsonify(error="Only an admin can publish plans to the Gym Library."), 403
        try:
            plan = create_plan_record(get_gdb(), body, owner_user_id=target_id, is_template=is_template)
            return jsonify(plan), 201
        except ValueError as e:
            return jsonify(error=str(e)), 400

    @app.put("/api/plans/<int:plan_id>")
    def update_plan(plan_id):
        target_id, _actor_id, err = resolve_target_user(get_adb())
        if err:
            return err
        body = request.get_json(silent=True) or {}
        try:
            return jsonify(
                update_plan_record(
                    get_gdb(), plan_id, body, actor_is_admin=bool(g.account["is_admin"]), target_user_id=target_id
                )
            )
        except LookupError as e:
            return jsonify(error=str(e)), 404
        except PermissionError as e:
            return jsonify(error=str(e)), 403
        except ValueError as e:
            return jsonify(error=str(e)), 400

    @app.delete("/api/plans/<int:plan_id>")
    def delete_plan(plan_id):
        target_id, _actor_id, err = resolve_target_user(get_adb())
        if err:
            return err
        try:
            delete_plan_record(
                get_gdb(), plan_id, actor_is_admin=bool(g.account["is_admin"]), target_user_id=target_id
            )
            return "", 204
        except LookupError as e:
            return jsonify(error=str(e)), 404
        except PermissionError as e:
            return jsonify(error=str(e)), 403

    @app.post("/api/plans/<int:plan_id>/download")
    def download_plan(plan_id):
        target_id, _actor_id, err = resolve_target_user(get_adb())
        if err:
            return err
        try:
            plan = download_plan_for_user(get_gdb(), plan_id, target_id)
            return jsonify(plan), 201
        except LookupError as e:
            return jsonify(error=str(e)), 404
