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
            days.append({
                "id": d["id"],
                "name": d["name"],
                "sort_order": d["sort_order"],
                "exercises": d_exs,
            })
    else:
        days.append({
            "id": None,
            "name": "Day 1",
            "sort_order": 0,
            "exercises": exercises,
        })

    # Compute next_day_id for multi-day rotation if user_id is known
    next_day_id = None
    if user_id is not None and len(days) > 1 and days[0]["id"] is not None:
        last_sess = gdb.execute(
            "SELECT plan_day_id FROM workout_sessions "
            "WHERE user_id = ? AND plan_id = ? AND ended_at IS NOT NULL AND plan_day_id IS NOT NULL "
            "ORDER BY started_at DESC, id DESC LIMIT 1",
            (user_id, plan_row["id"]),
        ).fetchone()
        day_ids = [d["id"] for d in days]
        if last_sess and last_sess["plan_day_id"] in day_ids:
            idx = day_ids.index(last_sess["plan_day_id"])
            next_day_id = day_ids[(idx + 1) % len(day_ids)]
        else:
            next_day_id = day_ids[0]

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


def _suggest_next_workout(gdb, user_id, my_plans, library):
    """Pick the best next workout session for `user_id` based on their recent plan rotation."""
    all_plans = list(my_plans) + list(library)
    if not all_plans:
        return None
    by_id = {p["id"]: p for p in all_plans}

    last = gdb.execute(
        "SELECT plan_id, plan_day_id, title, started_at FROM workout_sessions "
        "WHERE user_id = ? AND ended_at IS NOT NULL AND plan_id IS NOT NULL "
        "ORDER BY started_at DESC, id DESC LIMIT 1",
        (user_id,),
    ).fetchone()

    chosen_plan = None
    reason = ""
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
        return jsonify(
            my_plans=my_plans,
            library=library,
            suggested=_suggest_next_workout(gdb, target_id, my_plans, library),
        )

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
