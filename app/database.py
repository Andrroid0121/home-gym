"""Database initialization, migrations, stock exercise seeding, and per-request connections."""
from datetime import datetime
import json

from flask import g

from core import config
from core.accounts import init_accounts_db
from core.db import connect, load_secret_key, now_iso, run_script, upgrade

GYM_SCHEMA = """
CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS equipment (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL UNIQUE COLLATE NOCASE,
    category TEXT NOT NULL,
    config_json TEXT NOT NULL DEFAULT '{}',
    available INTEGER NOT NULL DEFAULT 1,
    notes TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS exercises (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL UNIQUE COLLATE NOCASE,
    equipment_category TEXT NOT NULL,
    required_equipment_json TEXT NOT NULL DEFAULT '[]',
    required_equipment_ids_json TEXT NOT NULL DEFAULT '[]',
    equipment_id INTEGER,
    laterality TEXT NOT NULL DEFAULT 'bilateral',
    load_type TEXT NOT NULL DEFAULT 'total',
    primary_muscles_json TEXT NOT NULL DEFAULT '[]',
    secondary_muscles_json TEXT NOT NULL DEFAULT '[]',
    is_stock INTEGER NOT NULL DEFAULT 1,
    notes TEXT NOT NULL DEFAULT '',
    url TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    FOREIGN KEY (equipment_id) REFERENCES equipment(id) ON DELETE SET NULL
);

CREATE TABLE IF NOT EXISTS workout_plans (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    owner_user_id INTEGER,
    is_template INTEGER NOT NULL DEFAULT 0,
    source_plan_id INTEGER,
    default_sets INTEGER NOT NULL DEFAULT 3,
    default_rep_min INTEGER NOT NULL DEFAULT 8,
    default_rep_max INTEGER NOT NULL DEFAULT 12,
    default_rest_sec INTEGER NOT NULL DEFAULT 90,
    match_sets INTEGER NOT NULL DEFAULT 0,
    match_reps INTEGER NOT NULL DEFAULT 0,
    match_rest INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS plan_days (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    plan_id INTEGER NOT NULL,
    sort_order INTEGER NOT NULL DEFAULT 0,
    name TEXT NOT NULL DEFAULT 'Day 1',
    FOREIGN KEY (plan_id) REFERENCES workout_plans(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS plan_exercises (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    plan_id INTEGER NOT NULL,
    day_id INTEGER,
    exercise_id INTEGER NOT NULL,
    sort_order INTEGER NOT NULL DEFAULT 0,
    superset_group TEXT,
    sets INTEGER NOT NULL DEFAULT 3,
    rep_min INTEGER NOT NULL DEFAULT 8,
    rep_max INTEGER NOT NULL DEFAULT 12,
    rest_sec INTEGER NOT NULL DEFAULT 90,
    notes TEXT NOT NULL DEFAULT '',
    FOREIGN KEY (plan_id) REFERENCES workout_plans(id) ON DELETE CASCADE,
    FOREIGN KEY (day_id) REFERENCES plan_days(id) ON DELETE CASCADE,
    FOREIGN KEY (exercise_id) REFERENCES exercises(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS workout_sessions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    logged_by_user_id INTEGER NOT NULL,
    plan_id INTEGER,
    plan_day_id INTEGER,
    title TEXT NOT NULL,
    started_at TEXT NOT NULL,
    ended_at TEXT,
    paused_at TEXT,
    paused_sec INTEGER NOT NULL DEFAULT 0,
    duration_sec INTEGER NOT NULL DEFAULT 0,
    total_volume_lb REAL NOT NULL DEFAULT 0,
    avg_hr INTEGER,
    max_hr INTEGER,
    est_calories INTEGER,
    gross_calories INTEGER,
    hr_resting INTEGER,
    hr_zones_json TEXT NOT NULL DEFAULT '{}',
    notes TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS session_exercises (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    session_id INTEGER NOT NULL,
    exercise_id INTEGER NOT NULL,
    sort_order INTEGER NOT NULL DEFAULT 0,
    superset_group TEXT,
    target_sets INTEGER NOT NULL DEFAULT 3,
    target_rep_min INTEGER NOT NULL DEFAULT 8,
    target_rep_max INTEGER NOT NULL DEFAULT 12,
    target_rest_sec INTEGER NOT NULL DEFAULT 90,
    bar_weight_lb REAL,
    plate_bar_weight_lb REAL,
    plate_mode INTEGER,
    notes TEXT NOT NULL DEFAULT '',
    FOREIGN KEY (session_id) REFERENCES workout_sessions(id) ON DELETE CASCADE,
    FOREIGN KEY (exercise_id) REFERENCES exercises(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS session_sets (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    session_exercise_id INTEGER NOT NULL,
    set_number INTEGER NOT NULL,
    is_extra INTEGER NOT NULL DEFAULT 0,
    is_warmup INTEGER NOT NULL DEFAULT 0,
    weight_lb REAL,
    reps INTEGER,
    done INTEGER NOT NULL DEFAULT 0,
    left_weight_lb REAL,
    left_reps INTEGER,
    left_done INTEGER NOT NULL DEFAULT 0,
    right_weight_lb REAL,
    right_reps INTEGER,
    right_done INTEGER NOT NULL DEFAULT 0,
    notes TEXT NOT NULL DEFAULT '',
    completed_at TEXT,
    completed_elapsed_sec INTEGER,
    plate_counts_json TEXT,
    FOREIGN KEY (session_exercise_id) REFERENCES session_exercises(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS user_preferences (
    user_id INTEGER PRIMARY KEY,
    active_plan_id INTEGER,
    hr_enabled INTEGER NOT NULL DEFAULT 0,
    hr_max INTEGER,
    hr_resting INTEGER,
    age INTEGER,
    body_weight_lb REAL,
    sex TEXT NOT NULL DEFAULT '',
    FOREIGN KEY (active_plan_id) REFERENCES workout_plans(id) ON DELETE SET NULL
);

CREATE TABLE IF NOT EXISTS session_hr_samples (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    session_id INTEGER NOT NULL,
    elapsed_sec INTEGER NOT NULL,
    bpm INTEGER NOT NULL,
    recorded_at TEXT NOT NULL,
    FOREIGN KEY (session_id) REFERENCES workout_sessions(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS user_tracked_exercises (
    user_id INTEGER NOT NULL,
    exercise_id INTEGER NOT NULL,
    metric TEXT,
    sort_order INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    PRIMARY KEY (user_id, exercise_id),
    FOREIGN KEY (exercise_id) REFERENCES exercises(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS user_tracked_workouts (
    user_id INTEGER NOT NULL,
    workout_key TEXT NOT NULL,
    metric TEXT NOT NULL DEFAULT 'volume_lb',
    sort_order INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    PRIMARY KEY (user_id, workout_key)
);

CREATE INDEX IF NOT EXISTS idx_sessions_user ON workout_sessions(user_id, started_at DESC);
CREATE INDEX IF NOT EXISTS idx_session_ex_session ON session_exercises(session_id, sort_order);
CREATE INDEX IF NOT EXISTS idx_session_sets_ex ON session_sets(session_exercise_id, set_number);
CREATE INDEX IF NOT EXISTS idx_hr_samples_session ON session_hr_samples(session_id, elapsed_sec);
"""


def _step_1_gym_v1(conn):
    run_script(conn, GYM_SCHEMA)


def _step_2_notes_and_urls(conn):
    ex_cols = {r[1] for r in conn.execute("PRAGMA table_info(exercises)").fetchall()}
    if "url" not in ex_cols:
        conn.execute("ALTER TABLE exercises ADD COLUMN url TEXT NOT NULL DEFAULT ''")
    set_cols = {r[1] for r in conn.execute("PRAGMA table_info(session_sets)").fetchall()}
    if "notes" not in set_cols:
        conn.execute("ALTER TABLE session_sets ADD COLUMN notes TEXT NOT NULL DEFAULT ''")


def _step_3_multi_equipment(conn):
    ex_cols = {r[1] for r in conn.execute("PRAGMA table_info(exercises)").fetchall()}
    if "required_equipment_json" not in ex_cols:
        conn.execute("ALTER TABLE exercises ADD COLUMN required_equipment_json TEXT NOT NULL DEFAULT '[]'")
    # Split legacy bench_rack into rack (if present)
    conn.execute("UPDATE equipment SET category='rack' WHERE category='bench_rack'")
    # Backfill stock exercises with accurate multi-equipment lists
    stock_map = {name: req_eq for name, req_eq, *_ in STOCK_EXERCISES}
    rows = conn.execute("SELECT id, name, equipment_category, required_equipment_json FROM exercises").fetchall()
    for r in rows:
        if r["name"] in stock_map:
            req = stock_map[r["name"]]
            conn.execute(
                "UPDATE exercises SET equipment_category=?, required_equipment_json=? WHERE id=?",
                (req[0], json.dumps(req), r["id"]),
            )
        else:
            cur_req = json.loads(r["required_equipment_json"] or "[]")
            if not cur_req:
                cat = "stations" if r["equipment_category"] == "bench_rack" else r["equipment_category"]
                conn.execute(
                    "UPDATE exercises SET equipment_category=?, required_equipment_json=? WHERE id=?",
                    (cat, json.dumps([cat]), r["id"]),
                )


def _step_4_equipment_ids(conn):
    ex_cols = {r[1] for r in conn.execute("PRAGMA table_info(exercises)").fetchall()}
    if "required_equipment_ids_json" not in ex_cols:
        conn.execute("ALTER TABLE exercises ADD COLUMN required_equipment_ids_json TEXT NOT NULL DEFAULT '[]'")


def _step_5_pulley_category(conn):
    conn.execute("UPDATE equipment SET category='pulley' WHERE category IN ('cable', 'machine')")
    rows = conn.execute("SELECT id, equipment_category, required_equipment_json FROM exercises").fetchall()
    for r in rows:
        req = json.loads(r["required_equipment_json"] or "[]") or [r["equipment_category"]]
        new_req = []
        for c in req:
            mapped = "pulley" if c in ("cable", "machine") else c
            if mapped not in new_req:
                new_req.append(mapped)
        conn.execute(
            "UPDATE exercises SET equipment_category=?, required_equipment_json=? WHERE id=?",
            (new_req[0], json.dumps(new_req), r["id"]),
        )


def _step_6_warmup_sets(conn):
    ss_cols = {r[1] for r in conn.execute("PRAGMA table_info(session_sets)").fetchall()}
    if "is_warmup" not in ss_cols:
        conn.execute("ALTER TABLE session_sets ADD COLUMN is_warmup INTEGER NOT NULL DEFAULT 0")


def _step_7_plan_days(conn):
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS plan_days (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            plan_id INTEGER NOT NULL,
            sort_order INTEGER NOT NULL DEFAULT 0,
            name TEXT NOT NULL DEFAULT 'Day 1',
            FOREIGN KEY (plan_id) REFERENCES workout_plans(id) ON DELETE CASCADE
        )
        """
    )
    pe_cols = {r[1] for r in conn.execute("PRAGMA table_info(plan_exercises)").fetchall()}
    if "day_id" not in pe_cols:
        conn.execute("ALTER TABLE plan_exercises ADD COLUMN day_id INTEGER")
    ws_cols = {r[1] for r in conn.execute("PRAGMA table_info(workout_sessions)").fetchall()}
    if "plan_day_id" not in ws_cols:
        conn.execute("ALTER TABLE workout_sessions ADD COLUMN plan_day_id INTEGER")

    # Backfill existing plans with a default "Day 1" and link orphan plan_exercises
    plans = conn.execute("SELECT id FROM workout_plans").fetchall()
    for p in plans:
        existing_day = conn.execute(
            "SELECT id FROM plan_days WHERE plan_id=? ORDER BY sort_order ASC, id ASC LIMIT 1", (p["id"],)
        ).fetchone()
        if existing_day:
            day_id = existing_day["id"]
        else:
            cur = conn.execute(
                "INSERT INTO plan_days (plan_id, sort_order, name) VALUES (?, 0, 'Day 1')", (p["id"],)
            )
            day_id = cur.lastrowid
        conn.execute("UPDATE plan_exercises SET day_id=? WHERE plan_id=? AND day_id IS NULL", (day_id, p["id"]))


def _step_8_session_pause(conn):
    ws_cols = {r[1] for r in conn.execute("PRAGMA table_info(workout_sessions)").fetchall()}
    if "paused_at" not in ws_cols:
        conn.execute("ALTER TABLE workout_sessions ADD COLUMN paused_at TEXT")
    if "paused_sec" not in ws_cols:
        conn.execute("ALTER TABLE workout_sessions ADD COLUMN paused_sec INTEGER NOT NULL DEFAULT 0")


def _step_9_timed_exercises(conn):
    # Mark stock Plank as timed and add Wall Sit + Dead Hang on already-seeded DBs
    # (fresh/v0 DBs get all stock exercises from seed_stock_exercises right after upgrade)
    existing = conn.execute("SELECT COUNT(*) FROM exercises").fetchone()[0]
    if existing == 0:
        return
    conn.execute("UPDATE exercises SET load_type='timed' WHERE name='Plank' COLLATE NOCASE AND is_stock=1")
    now = now_iso()
    new_timed = [
        ("Wall Sit", ["bodyweight"], "bilateral", "timed", ["Quads", "Glutes"], ["Abs"], ""),
        ("Dead Hang", ["bodyweight"], "bilateral", "timed", ["Upper Back"], ["Shoulders", "Abs"], ""),
    ]
    for name, req_eq, lat, load_type, prim, sec, notes in new_timed:
        conn.execute(
            "INSERT OR IGNORE INTO exercises "
            "(name, equipment_category, required_equipment_json, laterality, load_type, primary_muscles_json, secondary_muscles_json, is_stock, notes, created_at) "
            "VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?)",
            (name, req_eq[0], json.dumps(req_eq), lat, load_type, json.dumps(prim), json.dumps(sec), notes, now),
        )


def _step_10_user_preferences(conn):
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS user_preferences (
            user_id INTEGER PRIMARY KEY,
            active_plan_id INTEGER,
            FOREIGN KEY (active_plan_id) REFERENCES workout_plans(id) ON DELETE SET NULL
        )
        """
    )


def _step_11_backfill_barbell_only_sets(conn):
    """Backfill completed barbell sets saved with NULL/0 weight to the barbell's weight and recalculate totals."""
    # Determine default barbell weight from gym equipment (fallback 45 lb)
    def_bar = conn.execute(
        "SELECT config_json FROM equipment WHERE category='barbell' ORDER BY available DESC, id ASC LIMIT 1"
    ).fetchone()
    default_bar_w = 45.0
    if def_bar:
        try:
            default_bar_w = max(0.0, float(json.loads(def_bar["config_json"] or "{}").get("bar_weight") or 45.0))
        except (TypeError, ValueError):
            default_bar_w = 45.0

    # Map equipment_id -> bar_weight for all barbells
    bar_by_id = {}
    for b in conn.execute("SELECT id, config_json FROM equipment WHERE category='barbell'").fetchall():
        try:
            bar_by_id[b["id"]] = max(0.0, float(json.loads(b["config_json"] or "{}").get("bar_weight") or 45.0))
        except (TypeError, ValueError):
            bar_by_id[b["id"]] = 45.0

    rows = conn.execute(
        "SELECT ss.id, ss.done, ss.weight_lb, ss.left_done, ss.left_weight_lb, ss.right_done, ss.right_weight_lb, "
        "se.session_id, e.laterality, e.equipment_category, e.required_equipment_json, e.required_equipment_ids_json "
        "FROM session_sets ss "
        "JOIN session_exercises se ON se.id = ss.session_exercise_id "
        "JOIN exercises e ON e.id = se.exercise_id"
    ).fetchall()

    affected_sessions = set()
    for r in rows:
        req_ids = json.loads(r["required_equipment_ids_json"] or "[]")
        bar_w = None
        for eid in req_ids:
            if eid in bar_by_id:
                bar_w = bar_by_id[eid]
                break
        if bar_w is None:
            req_cats = json.loads(r["required_equipment_json"] or "[]")
            if r["equipment_category"] == "barbell" or "barbell" in req_cats:
                bar_w = default_bar_w
        if not bar_w:
            continue

        if r["laterality"] == "unilateral":
            new_lw = bar_w if (r["left_done"] and (r["left_weight_lb"] is None or r["left_weight_lb"] == 0)) else r["left_weight_lb"]
            new_rw = bar_w if (r["right_done"] and (r["right_weight_lb"] is None or r["right_weight_lb"] == 0)) else r["right_weight_lb"]
            if new_lw != r["left_weight_lb"] or new_rw != r["right_weight_lb"]:
                conn.execute(
                    "UPDATE session_sets SET left_weight_lb=?, right_weight_lb=? WHERE id=?",
                    (new_lw, new_rw, r["id"]),
                )
                affected_sessions.add(r["session_id"])
        else:
            if r["done"] and (r["weight_lb"] is None or r["weight_lb"] == 0):
                conn.execute("UPDATE session_sets SET weight_lb=? WHERE id=?", (bar_w, r["id"]))
                affected_sessions.add(r["session_id"])

    # Recalculate total_volume_lb for any affected ended sessions
    for sid in affected_sessions:
        sess = conn.execute("SELECT ended_at FROM workout_sessions WHERE id=?", (sid,)).fetchone()
        if not sess or sess["ended_at"] is None:
            continue
        s_rows = conn.execute(
            "SELECT ss.*, e.laterality, e.load_type FROM session_sets ss "
            "JOIN session_exercises se ON se.id = ss.session_exercise_id "
            "JOIN exercises e ON e.id = se.exercise_id "
            "WHERE se.session_id=?",
            (sid,),
        ).fetchall()
        total = 0.0
        for s in s_rows:
            if s["is_warmup"] or s["load_type"] == "timed":
                continue
            if s["laterality"] == "unilateral":
                if s["left_done"]:
                    total += float(s["left_weight_lb"] or 0) * int(s["left_reps"] or 0)
                if s["right_done"]:
                    total += float(s["right_weight_lb"] or 0) * int(s["right_reps"] or 0)
            elif s["done"]:
                mult = 2.0 if s["load_type"] == "per_hand" else 1.0
                total += float(s["weight_lb"] or 0) * mult * int(s["reps"] or 0)
        conn.execute("UPDATE workout_sessions SET total_volume_lb=? WHERE id=?", (round(total, 1), sid))


def _step_12_session_exercise_bar_weight(conn):
    se_cols = {r[1] for r in conn.execute("PRAGMA table_info(session_exercises)").fetchall()}
    if "bar_weight_lb" not in se_cols:
        conn.execute("ALTER TABLE session_exercises ADD COLUMN bar_weight_lb REAL")


def _step_13_tracked_exercises(conn):
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS user_tracked_exercises (
            user_id INTEGER NOT NULL,
            exercise_id INTEGER NOT NULL,
            metric TEXT,
            sort_order INTEGER NOT NULL DEFAULT 0,
            created_at TEXT NOT NULL,
            PRIMARY KEY (user_id, exercise_id),
            FOREIGN KEY (exercise_id) REFERENCES exercises(id) ON DELETE CASCADE
        )
        """
    )


def _step_14_split_core_muscles(conn):
    """Replace catch-all 'Core' muscle group with 'Abs', 'Obliques', and 'Lower Back'."""
    stock_overrides = {
        "cable woodchop": (["Obliques"], ["Abs", "Shoulders"]),
        "cable crunch": (["Abs"], []),
        "hanging leg raise": (["Abs"], []),
        "plank": (["Abs"], ["Obliques", "Shoulders"]),
        "single-arm cable chest press": (["Chest"], ["Triceps", "Obliques"]),
        "push-up": (["Chest"], ["Triceps", "Shoulders", "Abs"]),
        "barbell deadlift": (["Back", "Hamstrings"], ["Glutes", "Lower Back"]),
        "barbell bent-over row": (["Back"], ["Biceps", "Lower Back"]),
        "single-arm cable row": (["Back"], ["Biceps", "Obliques"]),
        "straight-arm cable pulldown": (["Back"], ["Abs"]),
        "pull-up": (["Back"], ["Biceps", "Abs"]),
        "barbell overhead press": (["Shoulders"], ["Triceps", "Abs"]),
        "barbell back squat": (["Quads", "Glutes"], ["Hamstrings", "Lower Back", "Abs"]),
        "barbell romanian deadlift": (["Hamstrings", "Glutes"], ["Back", "Lower Back"]),
        "dumbbell goblet squat": (["Quads", "Glutes"], ["Abs"]),
        "dumbbell romanian deadlift": (["Hamstrings", "Glutes"], ["Back", "Lower Back"]),
        "kettlebell swing": (["Glutes", "Hamstrings"], ["Back", "Lower Back"]),
        "wall sit": (["Quads", "Glutes"], ["Abs"]),
        "dead hang": (["Back"], ["Shoulders", "Abs"]),
    }

    rows = conn.execute(
        "SELECT id, name, is_stock, primary_muscles_json, secondary_muscles_json FROM exercises"
    ).fetchall()

    for r in rows:
        name_low = (r["name"] or "").strip().lower()
        prim = json.loads(r["primary_muscles_json"] or "[]")
        sec = json.loads(r["secondary_muscles_json"] or "[]")

        if r["is_stock"] and name_low in stock_overrides:
            new_prim, new_sec = stock_overrides[name_low]
            if new_prim != prim or new_sec != sec:
                conn.execute(
                    "UPDATE exercises SET primary_muscles_json=?, secondary_muscles_json=? WHERE id=?",
                    (json.dumps(new_prim), json.dumps(new_sec), r["id"]),
                )
            continue

        if "Core" in prim or "Core" in sec:
            new_prim = []
            for m in prim:
                nm = "Abs" if m == "Core" else m
                if nm not in new_prim:
                    new_prim.append(nm)
            new_sec = []
            for m in sec:
                nm = "Abs" if m == "Core" else m
                if nm not in new_prim and nm not in new_sec:
                    new_sec.append(nm)
            conn.execute(
                "UPDATE exercises SET primary_muscles_json=?, secondary_muscles_json=? WHERE id=?",
                (json.dumps(new_prim), json.dumps(new_sec), r["id"]),
            )


def _step_15_rename_back_to_upper_back(conn):
    """Rename 'Back' muscle group to 'Upper Back' and remove redundant Back tagging on hinge lifts."""
    hinge_overrides = {
        "barbell romanian deadlift": (["Hamstrings", "Glutes"], ["Lower Back"]),
        "dumbbell romanian deadlift": (["Hamstrings", "Glutes"], ["Lower Back"]),
        "kettlebell swing": (["Glutes", "Hamstrings"], ["Lower Back"]),
    }
    rows = conn.execute(
        "SELECT id, name, is_stock, primary_muscles_json, secondary_muscles_json FROM exercises"
    ).fetchall()
    for r in rows:
        name_low = (r["name"] or "").strip().lower()
        prim = json.loads(r["primary_muscles_json"] or "[]")
        sec = json.loads(r["secondary_muscles_json"] or "[]")

        if r["is_stock"] and name_low in hinge_overrides:
            new_prim, new_sec = hinge_overrides[name_low]
            if new_prim != prim or new_sec != sec:
                conn.execute(
                    "UPDATE exercises SET primary_muscles_json=?, secondary_muscles_json=? WHERE id=?",
                    (json.dumps(new_prim), json.dumps(new_sec), r["id"]),
                )
            continue

        if "Back" in prim or "Back" in sec:
            new_prim = []
            for m in prim:
                nm = "Upper Back" if m == "Back" else m
                if nm not in new_prim:
                    new_prim.append(nm)
            new_sec = []
            for m in sec:
                nm = "Upper Back" if m == "Back" else m
                if nm not in new_prim and nm not in new_sec:
                    new_sec.append(nm)
            conn.execute(
                "UPDATE exercises SET primary_muscles_json=?, secondary_muscles_json=? WHERE id=?",
                (json.dumps(new_prim), json.dumps(new_sec), r["id"]),
            )


def _step_16_pulley_to_attachments(conn):
    """Rename 'pulley' equipment category to 'attachments' on equipment and exercises."""
    conn.execute("UPDATE equipment SET category='attachments' WHERE category='pulley'")
    rows = conn.execute("SELECT id, equipment_category, required_equipment_json FROM exercises").fetchall()
    for r in rows:
        req = json.loads(r["required_equipment_json"] or "[]") or [r["equipment_category"]]
        new_req = []
        for c in req:
            mapped = "attachments" if c == "pulley" else c
            if mapped not in new_req:
                new_req.append(mapped)
        new_cat = "attachments" if r["equipment_category"] == "pulley" else new_req[0]
        if new_cat != r["equipment_category"] or new_req != req:
            conn.execute(
                "UPDATE exercises SET equipment_category=?, required_equipment_json=? WHERE id=?",
                (new_cat, json.dumps(new_req), r["id"]),
            )


def _step_17_equipment_overhaul(conn):
    """Consolidate equipment categories: dumbbells/kettlebells->free_weights, rack/anchors->stations, plate-loaded pulley/attachments->loading_pin."""
    eq_rows = conn.execute("SELECT id, category, config_json FROM equipment").fetchall()
    for r in eq_rows:
        cat = r["category"]
        cfg = json.loads(r["config_json"] or "{}")
        new_cat = cat
        if cat == "dumbbells":
            new_cat = "free_weights"
            cfg.setdefault("pair", True)
        elif cat == "kettlebells":
            new_cat = "free_weights"
            cfg.setdefault("pair", False)
        elif cat in ("rack", "anchors"):
            new_cat = "stations"
        elif cat == "attachments" and ("plate_loaded" in cfg or ("min" in cfg and "max" in cfg)):
            new_cat = "loading_pin"
        if new_cat != cat or json.dumps(cfg) != (r["config_json"] or "{}"):
            conn.execute(
                "UPDATE equipment SET category=?, config_json=? WHERE id=?",
                (new_cat, json.dumps(cfg), r["id"]),
            )

    cat_map = {
        "dumbbells": "free_weights",
        "kettlebells": "free_weights",
        "rack": "stations",
        "anchors": "stations",
        "attachments": "loading_pin",
    }
    ex_rows = conn.execute("SELECT id, equipment_category, required_equipment_json, required_equipment_ids_json FROM exercises").fetchall()
    for r in ex_rows:
        req = json.loads(r["required_equipment_json"] or "[]") or [r["equipment_category"]]
        new_req = []
        for c in req:
            mapped = cat_map.get(c, c)
            if mapped not in new_req:
                new_req.append(mapped)
        new_cat = cat_map.get(r["equipment_category"], new_req[0])
        if new_cat != r["equipment_category"] or new_req != req:
            conn.execute(
                "UPDATE exercises SET equipment_category=?, required_equipment_json=? WHERE id=?",
                (new_cat, json.dumps(new_req), r["id"]),
            )


def _step_18_loading_pin_to_other(conn):
    """Rename 'loading_pin' equipment category to 'other' on equipment and exercises."""
    conn.execute("UPDATE equipment SET category='other' WHERE category='loading_pin'")
    rows = conn.execute("SELECT id, equipment_category, required_equipment_json FROM exercises").fetchall()
    for r in rows:
        req = json.loads(r["required_equipment_json"] or "[]") or [r["equipment_category"]]
        new_req = []
        for c in req:
            mapped = "other" if c == "loading_pin" else c
            if mapped not in new_req:
                new_req.append(mapped)
        new_cat = "other" if r["equipment_category"] == "loading_pin" else new_req[0]
        if new_cat != r["equipment_category"] or new_req != req:
            conn.execute(
                "UPDATE exercises SET equipment_category=?, required_equipment_json=? WHERE id=?",
                (new_cat, json.dumps(new_req), r["id"]),
            )


def _step_19_heart_rate(conn):
    """Add heart rate monitoring samples table, session HR summary columns, and user HR profile preferences."""
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS session_hr_samples (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            session_id INTEGER NOT NULL,
            elapsed_sec INTEGER NOT NULL,
            bpm INTEGER NOT NULL,
            recorded_at TEXT NOT NULL,
            FOREIGN KEY (session_id) REFERENCES workout_sessions(id) ON DELETE CASCADE
        )
        """
    )
    conn.execute(
        "CREATE INDEX IF NOT EXISTS idx_hr_samples_session ON session_hr_samples(session_id, elapsed_sec)"
    )

    sess_cols = {r[1] for r in conn.execute("PRAGMA table_info(workout_sessions)").fetchall()}
    if "avg_hr" not in sess_cols:
        conn.execute("ALTER TABLE workout_sessions ADD COLUMN avg_hr INTEGER")
    if "max_hr" not in sess_cols:
        conn.execute("ALTER TABLE workout_sessions ADD COLUMN max_hr INTEGER")
    if "est_calories" not in sess_cols:
        conn.execute("ALTER TABLE workout_sessions ADD COLUMN est_calories INTEGER")
    if "hr_zones_json" not in sess_cols:
        conn.execute("ALTER TABLE workout_sessions ADD COLUMN hr_zones_json TEXT NOT NULL DEFAULT '{}'")

    pref_cols = {r[1] for r in conn.execute("PRAGMA table_info(user_preferences)").fetchall()}
    if "hr_enabled" not in pref_cols:
        conn.execute("ALTER TABLE user_preferences ADD COLUMN hr_enabled INTEGER NOT NULL DEFAULT 0")
    if "hr_max" not in pref_cols:
        conn.execute("ALTER TABLE user_preferences ADD COLUMN hr_max INTEGER")
    if "hr_resting" not in pref_cols:
        conn.execute("ALTER TABLE user_preferences ADD COLUMN hr_resting INTEGER")
    if "age" not in pref_cols:
        conn.execute("ALTER TABLE user_preferences ADD COLUMN age INTEGER")
    if "body_weight_lb" not in pref_cols:
        conn.execute("ALTER TABLE user_preferences ADD COLUMN body_weight_lb REAL")
    if "sex" not in pref_cols:
        conn.execute("ALTER TABLE user_preferences ADD COLUMN sex TEXT NOT NULL DEFAULT ''")


def _step_20_hr_calories_and_resting(conn):
    """Add gross_calories and per-session hr_resting columns to workout_sessions."""
    sess_cols = {r[1] for r in conn.execute("PRAGMA table_info(workout_sessions)").fetchall()}
    if "gross_calories" not in sess_cols:
        conn.execute("ALTER TABLE workout_sessions ADD COLUMN gross_calories INTEGER")
    if "hr_resting" not in sess_cols:
        conn.execute("ALTER TABLE workout_sessions ADD COLUMN hr_resting INTEGER")


def _step_21_tracked_workouts(conn):
    """Add user_tracked_workouts table for pinning workouts on the Stats page."""
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS user_tracked_workouts (
            user_id INTEGER NOT NULL,
            workout_key TEXT NOT NULL,
            metric TEXT NOT NULL DEFAULT 'volume_lb',
            sort_order INTEGER NOT NULL DEFAULT 0,
            created_at TEXT NOT NULL,
            PRIMARY KEY (user_id, workout_key)
        )
        """
    )


def _step_23_set_plate_counts(conn):
    """Remember the exact plates per set, and the dumbbell handle + Fixed/Plates mode per exercise."""
    ss_cols = {r[1] for r in conn.execute("PRAGMA table_info(session_sets)").fetchall()}
    if "plate_counts_json" not in ss_cols:
        conn.execute("ALTER TABLE session_sets ADD COLUMN plate_counts_json TEXT")
    se_cols = {r[1] for r in conn.execute("PRAGMA table_info(session_exercises)").fetchall()}
    if "plate_bar_weight_lb" not in se_cols:
        conn.execute("ALTER TABLE session_exercises ADD COLUMN plate_bar_weight_lb REAL")
    if "plate_mode" not in se_cols:
        conn.execute("ALTER TABLE session_exercises ADD COLUMN plate_mode INTEGER")


def _step_22_set_completed_elapsed_sec(conn):
    """Add pause-adjusted completed_elapsed_sec to session_sets and backfill unpaused historical sets."""
    ss_cols = {r[1] for r in conn.execute("PRAGMA table_info(session_sets)").fetchall()}
    if "completed_elapsed_sec" not in ss_cols:
        conn.execute("ALTER TABLE session_sets ADD COLUMN completed_elapsed_sec INTEGER")
    rows = conn.execute(
        "SELECT ss.id, ss.completed_at, ws.started_at, ws.ended_at, ws.duration_sec, COALESCE(ws.paused_sec, 0) AS paused_sec "
        "FROM session_sets ss "
        "JOIN session_exercises se ON se.id = ss.session_exercise_id "
        "JOIN workout_sessions ws ON ws.id = se.session_id "
        "WHERE ss.completed_at IS NOT NULL AND ss.completed_elapsed_sec IS NULL"
    ).fetchall()
    for r in rows:
        if int(r["paused_sec"] or 0) != 0:
            continue
        try:
            started_dt = datetime.fromisoformat(r["started_at"])
            comp_dt = datetime.fromisoformat(r["completed_at"])
        except (TypeError, ValueError):
            continue
        delta = int((comp_dt - started_dt).total_seconds())
        if delta < 0:
            continue
        dur = int(r["duration_sec"] or 0)
        if r["ended_at"] and dur > 0 and delta > dur:
            delta = dur
        conn.execute("UPDATE session_sets SET completed_elapsed_sec=? WHERE id=?", (delta, r["id"]))


GYM_STEPS = (
    _step_1_gym_v1,
    _step_2_notes_and_urls,
    _step_3_multi_equipment,
    _step_4_equipment_ids,
    _step_5_pulley_category,
    _step_6_warmup_sets,
    _step_7_plan_days,
    _step_8_session_pause,
    _step_9_timed_exercises,
    _step_10_user_preferences,
    _step_11_backfill_barbell_only_sets,
    _step_12_session_exercise_bar_weight,
    _step_13_tracked_exercises,
    _step_14_split_core_muscles,
    _step_15_rename_back_to_upper_back,
    _step_16_pulley_to_attachments,
    _step_17_equipment_overhaul,
    _step_18_loading_pin_to_other,
    _step_19_heart_rate,
    _step_20_hr_calories_and_resting,
    _step_21_tracked_workouts,
    _step_22_set_completed_elapsed_sec,
    _step_23_set_plate_counts,
)

# Curated stock exercise library:
# (name, required_equipment_list, laterality, load_type, primary_muscles, secondary_muscles, notes)
STOCK_EXERCISES = [
    # Chest
    ("Barbell Bench Press", ["barbell", "plates", "bench", "stations"], "bilateral", "total", ["Chest"], ["Triceps", "Shoulders"], ""),
    ("Incline Barbell Bench Press", ["barbell", "plates", "bench", "stations"], "bilateral", "total", ["Chest"], ["Shoulders", "Triceps"], ""),
    ("Dumbbell Bench Press", ["free_weights", "bench"], "bilateral", "per_hand", ["Chest"], ["Triceps", "Shoulders"], ""),
    ("Incline Dumbbell Press", ["free_weights", "bench"], "bilateral", "per_hand", ["Chest"], ["Shoulders", "Triceps"], ""),
    ("Dumbbell Chest Fly", ["free_weights", "bench"], "bilateral", "per_hand", ["Chest"], ["Shoulders"], ""),
    ("Cable Chest Fly", ["other"], "bilateral", "total", ["Chest"], ["Shoulders"], ""),
    ("Single-Arm Cable Chest Press", ["other"], "unilateral", "per_side", ["Chest"], ["Triceps", "Obliques"], ""),
    ("Push-Up", ["bodyweight"], "bilateral", "bodyweight", ["Chest"], ["Triceps", "Shoulders", "Abs"], ""),
    ("Chest Dip", ["bodyweight"], "bilateral", "bodyweight", ["Chest"], ["Triceps", "Shoulders"], ""),
    # Upper Back
    ("Barbell Deadlift", ["barbell", "plates"], "bilateral", "total", ["Upper Back", "Hamstrings"], ["Glutes", "Lower Back"], ""),
    ("Barbell Bent-Over Row", ["barbell", "plates"], "bilateral", "total", ["Upper Back"], ["Biceps", "Lower Back"], ""),
    ("Single-Arm Dumbbell Row", ["free_weights", "bench"], "unilateral", "per_side", ["Upper Back"], ["Biceps"], ""),
    ("Chest-Supported Dumbbell Row", ["free_weights", "bench"], "bilateral", "per_hand", ["Upper Back"], ["Biceps"], ""),
    ("Lat Pulldown", ["other"], "bilateral", "total", ["Upper Back"], ["Biceps"], ""),
    ("Seated Cable Row", ["other"], "bilateral", "total", ["Upper Back"], ["Biceps"], ""),
    ("Single-Arm Cable Row", ["other"], "unilateral", "per_side", ["Upper Back"], ["Biceps", "Obliques"], ""),
    ("Straight-Arm Cable Pulldown", ["other"], "bilateral", "total", ["Upper Back"], ["Abs"], ""),
    ("Pull-Up", ["bodyweight"], "bilateral", "bodyweight", ["Upper Back"], ["Biceps", "Abs"], ""),
    # Shoulders
    ("Barbell Overhead Press", ["barbell", "plates", "stations"], "bilateral", "total", ["Shoulders"], ["Triceps", "Abs"], ""),
    ("Seated Dumbbell Shoulder Press", ["free_weights", "bench"], "bilateral", "per_hand", ["Shoulders"], ["Triceps"], ""),
    ("Dumbbell Lateral Raise", ["free_weights"], "bilateral", "per_hand", ["Shoulders"], [], ""),
    ("Single-Arm Cable Lateral Raise", ["other"], "unilateral", "per_side", ["Shoulders"], [], ""),
    ("Cable Face Pull", ["other"], "bilateral", "total", ["Shoulders", "Upper Back"], [], ""),
    ("Dumbbell Rear Delt Fly", ["free_weights"], "bilateral", "per_hand", ["Shoulders"], ["Upper Back"], ""),
    # Biceps
    ("Barbell Bicep Curl", ["barbell", "plates"], "bilateral", "total", ["Biceps"], [], ""),
    ("Dumbbell Bicep Curl (Simultaneous)", ["free_weights"], "bilateral", "per_hand", ["Biceps"], [], ""),
    ("Alternating Dumbbell Curl", ["free_weights"], "unilateral", "per_side", ["Biceps"], [], ""),
    ("Dumbbell Hammer Curl", ["free_weights"], "bilateral", "per_hand", ["Biceps"], [], ""),
    ("Cable Bicep Curl", ["other"], "bilateral", "total", ["Biceps"], [], ""),
    ("Single-Arm Cable Curl", ["other"], "unilateral", "per_side", ["Biceps"], [], ""),
    # Triceps
    ("Cable Tricep Pushdown", ["other"], "bilateral", "total", ["Triceps"], [], ""),
    ("Overhead Cable Tricep Extension", ["other"], "bilateral", "total", ["Triceps"], [], ""),
    ("Single-Arm Cable Tricep Pushdown", ["other"], "unilateral", "per_side", ["Triceps"], [], ""),
    ("Dumbbell Skull Crusher", ["free_weights", "bench"], "bilateral", "per_hand", ["Triceps"], [], ""),
    ("Single-Arm Dumbbell Overhead Extension", ["free_weights"], "unilateral", "per_side", ["Triceps"], [], ""),
    # Legs (Quads, Hamstrings, Glutes, Calves)
    ("Barbell Back Squat", ["barbell", "plates", "stations"], "bilateral", "total", ["Quads", "Glutes"], ["Hamstrings", "Lower Back", "Abs"], ""),
    ("Barbell Romanian Deadlift", ["barbell", "plates"], "bilateral", "total", ["Hamstrings", "Glutes"], ["Lower Back"], ""),
    ("Dumbbell Goblet Squat", ["free_weights"], "bilateral", "total", ["Quads", "Glutes"], ["Abs"], ""),
    ("Dumbbell Romanian Deadlift", ["free_weights"], "bilateral", "per_hand", ["Hamstrings", "Glutes"], ["Lower Back"], ""),
    ("Bulgarian Split Squat", ["free_weights", "bench"], "unilateral", "per_side", ["Quads", "Glutes"], ["Hamstrings"], ""),
    ("Dumbbell Walking Lunge", ["free_weights"], "unilateral", "per_side", ["Quads", "Glutes"], ["Hamstrings"], ""),
    ("Kettlebell Swing", ["free_weights"], "bilateral", "total", ["Glutes", "Hamstrings"], ["Lower Back"], ""),
    ("Standing Calf Raise", ["free_weights"], "bilateral", "per_hand", ["Calves"], [], ""),
    # Core (Abs, Obliques, Lower Back)
    ("Cable Woodchop", ["other"], "unilateral", "per_side", ["Obliques"], ["Abs", "Shoulders"], ""),
    ("Cable Crunch", ["other"], "bilateral", "total", ["Abs"], [], ""),
    ("Hanging Leg Raise", ["bodyweight"], "bilateral", "bodyweight", ["Abs"], [], ""),
    ("Plank", ["bodyweight"], "bilateral", "timed", ["Abs"], ["Obliques", "Shoulders"], ""),
    ("Wall Sit", ["bodyweight"], "bilateral", "timed", ["Quads", "Glutes"], ["Abs"], ""),
    ("Dead Hang", ["bodyweight"], "bilateral", "timed", ["Upper Back"], ["Shoulders", "Abs"], ""),
]


def seed_stock_exercises(conn):
    existing = conn.execute("SELECT COUNT(*) FROM exercises").fetchone()[0]
    if existing > 0:
        return
    now = now_iso()
    for name, req_eq, lat, load_type, prim, sec, notes in STOCK_EXERCISES:
        conn.execute(
            "INSERT OR IGNORE INTO exercises "
            "(name, equipment_category, required_equipment_json, laterality, load_type, primary_muscles_json, secondary_muscles_json, is_stock, notes, created_at) "
            "VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?)",
            (name, req_eq[0], json.dumps(req_eq), lat, load_type, json.dumps(prim), json.dumps(sec), notes, now),
        )
    conn.commit()


def setup_databases():
    """Ensure secret.key, accounts.db, and gym.db exist, are migrated, and have stock exercises."""
    secret = load_secret_key(config.data_dir())
    aconn = connect(config.accounts_db())
    try:
        init_accounts_db(aconn)
    finally:
        aconn.close()

    gconn = connect(config.gym_db())
    try:
        upgrade(gconn, GYM_SCHEMA, GYM_STEPS)
        _step_12_session_exercise_bar_weight(gconn)
        gconn.commit()
        seed_stock_exercises(gconn)
    finally:
        gconn.close()

    return secret


def get_adb():
    """Per-request connection to data/accounts.db."""
    if "adb" not in g:
        g.adb = connect(config.accounts_db())
    return g.adb


def get_gdb():
    """Per-request connection to data/gym.db."""
    if "gdb" not in g:
        g.gdb = connect(config.gym_db())
    return g.gdb


def close_dbs(_exc=None):
    for key in ("adb", "gdb"):
        conn = g.pop(key, None)
        if conn is not None:
            conn.close()
