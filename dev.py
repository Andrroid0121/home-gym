"""Local dev launcher: runs Home Gym against an isolated .dev-data/ folder.

Usage:
    python dev.py            start Home Gym (desktop + phone on Wi-Fi)
    python dev.py --reset    wipe .dev-data/ and re-seed default dev accounts
    python dev.py --local    bind 127.0.0.1 only (this PC only)
    python dev.py --port N   override home port (default from config.toml)

Default dev logins (when freshly seeded):
    Admin account:  Admin  / devpass123
    Member account: Member / devpass123
"""
import argparse
import os
import secrets
import shutil
import socket
import sys

from werkzeug.security import generate_password_hash

ROOT = os.path.dirname(os.path.abspath(__file__))
if ROOT not in sys.path:
    sys.path.insert(0, ROOT)

DEV_ROOT = os.path.join(ROOT, ".dev-data")
DEV_PW = "devpass123"


def lan_ip():
    """Best-effort LAN IPv4 address for testing from a phone on the same Wi-Fi."""
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        s.connect(("192.0.2.1", 80))
        return s.getsockname()[0]
    except OSError:
        return "127.0.0.1"
    finally:
        s.close()


def seed_dev_accounts():
    """Ensure default Admin (trainer) and Member dev accounts exist in .dev-data/data/accounts.db."""
    from core import config
    from core.accounts import init_accounts_db
    from core.db import connect, now_iso

    conn = connect(config.accounts_db())
    try:
        init_accounts_db(conn)
        existing = conn.execute("SELECT COUNT(*) FROM accounts").fetchone()[0]
        if existing == 0:
            now = now_iso()
            c1 = conn.execute(
                "INSERT INTO accounts (username, display_name, pw_hash, pw_version, is_admin, is_trainer, created_at) "
                "VALUES (?, ?, ?, ?, 1, 1, ?)",
                ("Admin", "Admin", generate_password_hash(DEV_PW), secrets.token_hex(8), now),
            )
            c2 = conn.execute(
                "INSERT INTO accounts (username, display_name, pw_hash, pw_version, is_admin, is_trainer, created_at) "
                "VALUES (?, ?, ?, ?, 0, 0, ?)",
                ("Member", "Member", generate_password_hash(DEV_PW), secrets.token_hex(8), now),
            )
            conn.execute(
                "INSERT INTO trainer_clients (trainer_id, client_id, created_at) VALUES (?, ?, ?)",
                (c1.lastrowid, c2.lastrowid, now),
            )
            conn.commit()
            print("Seeded dev accounts: Admin (trainer) / devpass123  and  Member / devpass123", flush=True)
    finally:
        conn.close()


def seed_dev_gym_data():
    """Populate realistic sample equipment, Gym Library plans, HR profiles, and past sessions in .dev-data/data/gym.db."""
    import json
    import math
    from datetime import datetime, timedelta

    from app.database import GYM_SCHEMA, GYM_STEPS, seed_stock_exercises
    from app.gym_equipment import create_equipment_record
    from app.hr import get_user_hr_profile, summarize_session_hr
    from app.plans import create_plan_record, download_plan_for_user
    from app.sessions import finalize_session
    from core import config
    from core.db import connect, upgrade

    adb = connect(config.accounts_db())
    gdb = connect(config.gym_db())
    try:
        upgrade(gdb, GYM_SCHEMA, GYM_STEPS)
        seed_stock_exercises(gdb)
        if gdb.execute("SELECT COUNT(*) FROM equipment").fetchone()[0] > 0:
            return

        admin_id = adb.execute("SELECT id FROM accounts WHERE username='Admin'").fetchone()["id"]
        member_id = adb.execute("SELECT id FROM accounts WHERE username='Member'").fetchone()["id"]

        # 1. Sample Home Gym Equipment
        loadable_db = create_equipment_record(gdb, {
            "name": "Loadable Dumbbell",
            "category": "barbell",
            "config": {"bar_weight": 10},
        })
        create_equipment_record(gdb, {
            "name": "Hex Dumbbells",
            "category": "free_weights",
            "config": {
                "weights": [5, 10, 15, 20, 25, 30, 35, 40, 45, 50],
                "pair": True,
                "supports_plates": True,
                "default_bar_id": loadable_db["id"],
            },
        })
        create_equipment_record(gdb, {
            "name": "Kettlebells",
            "category": "free_weights",
            "config": {"weights": [15, 25, 35, 45], "pair": False},
        })
        create_equipment_record(gdb, {
            "name": "Resistance Bands",
            "category": "free_weights",
            "config": {"weights": [10, 20, 30, 50], "pair": False},
        })
        create_equipment_record(gdb, {
            "name": "Olympic Barbell",
            "category": "barbell",
            "config": {"bar_weight": 45},
        })
        create_equipment_record(gdb, {
            "name": "Bumper Plates",
            "category": "plates",
            "config": {"pairs": {"45": 2, "35": 1, "25": 2, "10": 2, "5": 2, "2.5": 2}},
        })
        create_equipment_record(gdb, {
            "name": "Long Pulley",
            "category": "other",
            "config": {"plate_loaded": True, "ratio": "1:1"},
        })
        create_equipment_record(gdb, {
            "name": "Wrist Roller",
            "category": "other",
            "config": {"plate_loaded": True},
        })
        create_equipment_record(gdb, {
            "name": "High Pulley Anchor",
            "category": "stations",
            "config": {},
        })
        create_equipment_record(gdb, {
            "name": "Low Pulley Anchor",
            "category": "stations",
            "config": {},
        })
        create_equipment_record(gdb, {
            "name": "Tricep Rope",
            "category": "attachments",
            "config": {},
        })
        create_equipment_record(gdb, {
            "name": "Lat Pulldown Bar",
            "category": "attachments",
            "config": {},
        })
        create_equipment_record(gdb, {
            "name": "Power Rack",
            "category": "stations",
            "config": {},
        })
        create_equipment_record(gdb, {
            "name": "Adjustable Bench",
            "category": "bench",
            "config": {},
        })

        def ex_id(name):
            return gdb.execute("SELECT id FROM exercises WHERE name=?", (name,)).fetchone()["id"]

        # 2. Sample Admin Gym Plans (multi-day PPL + single-day Express + Circuit)
        ppl_plan = create_plan_record(gdb, {
            "name": "Push / Pull / Legs",
            "description": "3-day strength & hypertrophy split with supersets and unilateral work.",
            "default_sets": 3,
            "default_rep_min": 8,
            "default_rep_max": 12,
            "default_rest_sec": 90,
            "days": [
                {
                    "name": "Push",
                    "exercises": [
                        {"exercise_id": ex_id("Dumbbell Bench Press"), "sets": 4, "rep_min": 8, "rep_max": 10, "rest_sec": 90},
                        {"exercise_id": ex_id("Incline Dumbbell Press"), "sets": 3, "rep_min": 8, "rep_max": 12, "rest_sec": 90},
                        {"exercise_id": ex_id("Dumbbell Lateral Raise"), "superset_group": "A", "sets": 3, "rep_min": 12, "rep_max": 15, "rest_sec": 60},
                        {"exercise_id": ex_id("Cable Tricep Pushdown"), "superset_group": "A", "sets": 3, "rep_min": 10, "rep_max": 14, "rest_sec": 60},
                    ],
                },
                {
                    "name": "Pull",
                    "exercises": [
                        {"exercise_id": ex_id("Single-Arm Dumbbell Row"), "sets": 3, "rep_min": 8, "rep_max": 12, "rest_sec": 75},
                        {"exercise_id": ex_id("Lat Pulldown"), "sets": 3, "rep_min": 8, "rep_max": 12, "rest_sec": 90},
                        {"exercise_id": ex_id("Alternating Dumbbell Curl"), "superset_group": "A", "sets": 3, "rep_min": 10, "rep_max": 12, "rest_sec": 60},
                        {"exercise_id": ex_id("Cable Woodchop"), "superset_group": "A", "sets": 3, "rep_min": 12, "rep_max": 15, "rest_sec": 60},
                    ],
                },
                {
                    "name": "Legs",
                    "exercises": [
                        {"exercise_id": ex_id("Barbell Back Squat"), "sets": 4, "rep_min": 6, "rep_max": 8, "rest_sec": 120},
                        {"exercise_id": ex_id("Barbell Romanian Deadlift"), "sets": 3, "rep_min": 8, "rep_max": 10, "rest_sec": 90},
                        {"exercise_id": ex_id("Bulgarian Split Squat"), "sets": 3, "rep_min": 8, "rep_max": 10, "rest_sec": 75},
                        {"exercise_id": ex_id("Standing Calf Raise"), "sets": 3, "rep_min": 12, "rep_max": 15, "rest_sec": 60},
                    ],
                },
            ],
        }, owner_user_id=admin_id, is_template=True)

        express_plan = create_plan_record(gdb, {
            "name": "Full Body Express",
            "description": "Quick 30-minute full-body session.",
            "default_sets": 3,
            "default_rep_min": 8,
            "default_rep_max": 12,
            "default_rest_sec": 75,
            "exercises": [
                {"exercise_id": ex_id("Dumbbell Bench Press"), "sets": 3, "rep_min": 8, "rep_max": 12, "rest_sec": 75},
                {"exercise_id": ex_id("Single-Arm Dumbbell Row"), "sets": 3, "rep_min": 8, "rep_max": 12, "rest_sec": 75},
                {"exercise_id": ex_id("Barbell Back Squat"), "sets": 3, "rep_min": 8, "rep_max": 10, "rest_sec": 90},
            ],
        }, owner_user_id=admin_id, is_template=True)

        circuit_plan = create_plan_record(gdb, {
            "name": "Full-Body Circuit",
            "description": "4-station conditioning circuit performed in 3 rounds with rest at the end of each round.",
            "default_sets": 3,
            "default_rep_min": 10,
            "default_rep_max": 15,
            "default_rest_sec": 90,
            "exercises": [
                {"exercise_id": ex_id("Dumbbell Goblet Squat"), "superset_group": "A", "sets": 3, "rep_min": 10, "rep_max": 12, "rest_sec": 90},
                {"exercise_id": ex_id("Push-Up"), "superset_group": "A", "sets": 3, "rep_min": 12, "rep_max": 15, "rest_sec": 90},
                {"exercise_id": ex_id("Kettlebell Swing"), "superset_group": "A", "sets": 3, "rep_min": 12, "rep_max": 15, "rest_sec": 90},
                {"exercise_id": ex_id("Plank"), "superset_group": "A", "sets": 3, "rep_min": 45, "rep_max": 60, "rest_sec": 90},
            ],
        }, owner_user_id=admin_id, is_template=True)

        admin_ppl = download_plan_for_user(gdb, ppl_plan["id"], admin_id)
        download_plan_for_user(gdb, express_plan["id"], admin_id)
        download_plan_for_user(gdb, circuit_plan["id"], admin_id)
        member_ppl = download_plan_for_user(gdb, ppl_plan["id"], member_id)
        download_plan_for_user(gdb, circuit_plan["id"], member_id)

        admin_day_ids = {d["name"]: d["id"] for d in admin_ppl["days"]}
        member_day_ids = {d["name"]: d["id"] for d in member_ppl["days"]}

        # Configure Active Plan & HR Profile for Admin and Member
        gdb.execute(
            "INSERT OR REPLACE INTO user_preferences "
            "(user_id, active_plan_id, hr_enabled, hr_max, hr_resting, age, body_weight_lb, sex) "
            "VALUES (?, ?, 1, 188, 56, 32, 178, 'male')",
            (admin_id, admin_ppl["id"]),
        )
        gdb.execute(
            "INSERT OR REPLACE INTO user_preferences "
            "(user_id, active_plan_id, hr_enabled, hr_max, hr_resting, age, body_weight_lb, sex) "
            "VALUES (?, ?, 0, NULL, NULL, NULL, NULL, '')",
            (member_id, member_ppl["id"]),
        )
        gdb.commit()

        # 3. Sample Past Completed Sessions (~6 weeks of progressive overload for charts, PRs, HR & muscle usage)
        def seed_session(
            uid,
            actor_id,
            title,
            days_ago,
            dur_min,
            ex_sets,
            *,
            plan_id=None,
            plan_day_id=None,
            notes="",
            hr_base=None,
            hr_amp=18,
            is_lifting=True,
        ):
            started_dt = datetime.now() - timedelta(days=days_ago)
            started = started_dt.isoformat(timespec="seconds")
            ended = (started_dt + timedelta(minutes=dur_min)).isoformat(timespec="seconds")
            cur = gdb.execute(
                "INSERT INTO workout_sessions (user_id, logged_by_user_id, plan_id, plan_day_id, title, started_at, notes) "
                "VALUES (?, ?, ?, ?, ?, ?, ?)",
                (uid, actor_id, plan_id, plan_day_id, title, started, notes),
            )
            sid = cur.lastrowid
            for idx, (ename, sets) in enumerate(ex_sets):
                ex = gdb.execute("SELECT * FROM exercises WHERE name=?", (ename,)).fetchone()
                se_cur = gdb.execute(
                    "INSERT INTO session_exercises (session_id, exercise_id, sort_order, target_sets) VALUES (?, ?, ?, ?)",
                    (sid, ex["id"], idx, len(sets)),
                )
                se_id = se_cur.lastrowid
                for s_num, st in enumerate(sets, start=1):
                    w, r = st[0], st[1]
                    is_wu = 1 if (len(st) >= 3 and st[2]) else 0
                    snote = st[3] if len(st) >= 4 else ""
                    if ex["laterality"] == "unilateral":
                        gdb.execute(
                            "INSERT INTO session_sets (session_exercise_id, set_number, is_warmup, left_weight_lb, left_reps, left_done, right_weight_lb, right_reps, right_done, notes, completed_at) "
                            "VALUES (?, ?, ?, ?, ?, 1, ?, ?, 1, ?, ?)",
                            (se_id, s_num, is_wu, w, r, w, r, snote, started),
                        )
                    else:
                        gdb.execute(
                            "INSERT INTO session_sets (session_exercise_id, set_number, is_warmup, weight_lb, reps, done, notes, completed_at) "
                            "VALUES (?, ?, ?, ?, ?, 1, ?, ?)",
                            (se_id, s_num, is_wu, w, r, snote, started),
                        )

            dur_sec = dur_min * 60
            if hr_base is not None:
                step = 30
                samples = []
                for elapsed in range(0, dur_sec + 1, step):
                    frac = elapsed / max(1, dur_sec)
                    warmup = min(1.0, frac / 0.12)
                    cooldown = min(1.0, (1.0 - frac) / 0.08) if frac > 0.92 else 1.0
                    wave = math.sin(elapsed / 95.0) * hr_amp + math.sin(elapsed / 31.0) * 4.0
                    bpm = int(round(88 + (hr_base - 88) * warmup * cooldown + wave * warmup * cooldown))
                    bpm = max(72, min(184, bpm))
                    rec_at = (started_dt + timedelta(seconds=elapsed)).isoformat(timespec="seconds")
                    samples.append((sid, elapsed, bpm, rec_at))
                gdb.executemany(
                    "INSERT INTO session_hr_samples (session_id, elapsed_sec, bpm, recorded_at) VALUES (?, ?, ?, ?)",
                    samples,
                )

            gdb.commit()
            row = gdb.execute("SELECT * FROM workout_sessions WHERE id=?", (sid,)).fetchone()
            finalize_session(gdb, adb, row)

            # Re-apply exact duration, ended_at, and HR summary calculated with dur_sec
            if hr_base is not None:
                hr_rows = gdb.execute(
                    "SELECT elapsed_sec, bpm FROM session_hr_samples WHERE session_id=? ORDER BY elapsed_sec ASC",
                    (sid,),
                ).fetchall()
                hr_profile = get_user_hr_profile(gdb, uid)
                hr_summary = summarize_session_hr(hr_rows, dur_sec, hr_profile, is_lifting=is_lifting)
                gdb.execute(
                    "UPDATE workout_sessions SET ended_at=?, duration_sec=?, avg_hr=?, max_hr=?, "
                    "est_calories=?, gross_calories=?, hr_zones_json=? WHERE id=?",
                    (
                        ended,
                        dur_sec,
                        hr_summary["avg_hr"],
                        hr_summary["max_hr"],
                        hr_summary["est_calories"],
                        hr_summary["gross_calories"],
                        json.dumps(hr_summary["hr_zones"]),
                        sid,
                    ),
                )
            else:
                gdb.execute("UPDATE workout_sessions SET ended_at=?, duration_sec=? WHERE id=?", (ended, dur_sec, sid))
            gdb.commit()

        # Admin: 12 progressive PPL sessions + 1 bodyweight finisher across ~6 weeks
        seed_session(
            admin_id, admin_id, "Push / Pull / Legs — Push", 38, 42,
            [
                ("Dumbbell Bench Press", [(20, 10, True), (30, 10), (30, 10), (30, 9)]),
                ("Incline Dumbbell Press", [(25, 10), (25, 10), (25, 8)]),
                ("Dumbbell Lateral Raise", [(10, 14), (10, 14), (10, 12)]),
                ("Cable Tricep Pushdown", [(40, 12), (40, 12), (40, 10)]),
            ],
            plan_id=admin_ppl["id"], plan_day_id=admin_day_ids["Push"], hr_base=126,
        )
        seed_session(
            admin_id, admin_id, "Push / Pull / Legs — Pull", 35, 44,
            [
                ("Single-Arm Dumbbell Row", [(30, 10), (30, 10), (35, 8)]),
                ("Lat Pulldown", [(90, 10), (90, 10), (100, 8)]),
                ("Alternating Dumbbell Curl", [(20, 10), (20, 10), (20, 9)]),
                ("Cable Woodchop", [(20, 12), (20, 12), (20, 12)]),
            ],
            plan_id=admin_ppl["id"], plan_day_id=admin_day_ids["Pull"], hr_base=128,
        )
        seed_session(
            admin_id, admin_id, "Push / Pull / Legs — Legs", 32, 48,
            [
                ("Barbell Back Squat", [(95, 8, True), (135, 8), (135, 8), (145, 6)]),
                ("Barbell Romanian Deadlift", [(115, 10), (115, 10), (125, 8)]),
                ("Bulgarian Split Squat", [(20, 8), (20, 8), (20, 8)]),
                ("Standing Calf Raise", [(25, 15), (25, 15), (25, 14)]),
            ],
            plan_id=admin_ppl["id"], plan_day_id=admin_day_ids["Legs"], hr_base=138, hr_amp=22,
        )

        seed_session(
            admin_id, admin_id, "Push / Pull / Legs — Push", 28, 44,
            [
                ("Dumbbell Bench Press", [(20, 10, True), (35, 10), (35, 10), (35, 9)]),
                ("Incline Dumbbell Press", [(25, 12), (30, 10), (30, 9)]),
                ("Dumbbell Lateral Raise", [(12.5, 12), (12.5, 12), (12.5, 12)]),
                ("Cable Tricep Pushdown", [(50, 12), (50, 12), (50, 10)]),
            ],
            plan_id=admin_ppl["id"], plan_day_id=admin_day_ids["Push"], hr_base=129,
        )
        seed_session(
            admin_id, admin_id, "Push / Pull / Legs — Pull", 25, 45,
            [
                ("Single-Arm Dumbbell Row", [(35, 10), (35, 10), (40, 8)]),
                ("Lat Pulldown", [(100, 10), (100, 10), (110, 8)]),
                ("Alternating Dumbbell Curl", [(20, 12), (25, 10), (25, 8)]),
                ("Cable Woodchop", [(25, 12), (25, 12), (25, 12)]),
            ],
            plan_id=admin_ppl["id"], plan_day_id=admin_day_ids["Pull"], hr_base=131,
        )
        seed_session(
            admin_id, admin_id, "Push / Pull / Legs — Legs", 21, 50,
            [
                ("Barbell Back Squat", [(95, 8, True), (145, 8), (155, 8), (155, 7)]),
                ("Barbell Romanian Deadlift", [(125, 10), (135, 9), (135, 8)]),
                ("Bulgarian Split Squat", [(25, 8), (25, 8), (25, 8)]),
                ("Standing Calf Raise", [(30, 15), (30, 15), (30, 15)]),
            ],
            plan_id=admin_ppl["id"], plan_day_id=admin_day_ids["Legs"], hr_base=141, hr_amp=22,
        )

        seed_session(
            admin_id, admin_id, "Push / Pull / Legs — Push", 16, 45,
            [
                ("Dumbbell Bench Press", [(25, 10, True), (35, 10), (40, 10), (40, 9)]),
                ("Incline Dumbbell Press", [(30, 10), (30, 10), (35, 8)]),
                ("Dumbbell Lateral Raise", [(15, 12), (15, 12), (15, 10)]),
                ("Cable Tricep Pushdown", [(50, 14), (60, 12), (60, 10)]),
            ],
            plan_id=admin_ppl["id"], plan_day_id=admin_day_ids["Push"], hr_base=130,
        )
        seed_session(
            admin_id, admin_id, "Push / Pull / Legs — Pull", 12, 46,
            [
                ("Single-Arm Dumbbell Row", [(40, 10), (40, 10), (45, 8)]),
                ("Lat Pulldown", [(110, 10), (110, 10), (120, 8)]),
                ("Alternating Dumbbell Curl", [(25, 10), (25, 10), (25, 10)]),
                ("Cable Woodchop", [(30, 12), (30, 12), (30, 12)]),
            ],
            plan_id=admin_ppl["id"], plan_day_id=admin_day_ids["Pull"], hr_base=133,
        )
        seed_session(
            admin_id, admin_id, "Push / Pull / Legs — Legs", 9, 52,
            [
                ("Barbell Back Squat", [(115, 6, True), (155, 8), (165, 8), (175, 6)]),
                ("Barbell Romanian Deadlift", [(135, 10), (145, 10), (145, 8)]),
                ("Bulgarian Split Squat", [(25, 10), (30, 8), (30, 8)]),
                ("Standing Calf Raise", [(35, 15), (35, 15), (35, 14)]),
            ],
            plan_id=admin_ppl["id"], plan_day_id=admin_day_ids["Legs"], hr_base=143, hr_amp=23,
        )

        seed_session(
            admin_id, admin_id, "Push / Pull / Legs — Push", 5, 46,
            [
                ("Dumbbell Bench Press", [(25, 10, True), (40, 10), (45, 10), (45, 9), (50, 6, False, "New PR! Clean lockouts")]),
                ("Incline Dumbbell Press", [(35, 10), (35, 10), (40, 8)]),
                ("Dumbbell Lateral Raise", [(15, 15), (15, 14), (15, 14)]),
                ("Cable Tricep Pushdown", [(60, 12), (60, 12), (70, 10)]),
            ],
            plan_id=admin_ppl["id"], plan_day_id=admin_day_ids["Push"],
            notes="Great energy on press variations; ready for 50s on top set next week.",
            hr_base=134, hr_amp=19,
        )
        seed_session(
            admin_id, admin_id, "Push / Pull / Legs — Pull", 3, 47,
            [
                ("Single-Arm Dumbbell Row", [(45, 10), (45, 10), (50, 8, False, "Strict form, brief pause at top")]),
                ("Lat Pulldown", [(120, 10), (120, 10), (130, 8)]),
                ("Alternating Dumbbell Curl", [(25, 12), (30, 10), (30, 9)]),
                ("Cable Woodchop", [(30, 14), (35, 12), (35, 12)]),
            ],
            plan_id=admin_ppl["id"], plan_day_id=admin_day_ids["Pull"],
            notes="Back felt dialed in; curls + woodchops superset moved fast.",
            hr_base=135, hr_amp=20,
        )
        seed_session(
            admin_id, admin_id, "Push / Pull / Legs — Legs", 1, 51,
            [
                ("Barbell Back Squat", [(115, 6, True), (165, 8), (175, 8), (185, 6, False, "Solid depth on all 6 reps")]),
                ("Barbell Romanian Deadlift", [(145, 10), (155, 9), (155, 8)]),
                ("Bulgarian Split Squat", [(30, 10), (30, 10), (35, 8)]),
                ("Standing Calf Raise", [(40, 15), (40, 15), (40, 15)]),
            ],
            plan_id=admin_ppl["id"], plan_day_id=admin_day_ids["Legs"],
            notes="Hit 185x6 on squat—bump working sets by 5 lb next cycle.",
            hr_base=145, hr_amp=24,
        )
        seed_session(
            admin_id, admin_id, "Core & Bodyweight Finisher", 2, 16,
            [
                ("Push-Up", [(0, 18), (0, 15), (0, 12)]),
                ("Plank", [(0, 65), (0, 55), (0, 50)]),
                ("Hanging Leg Raise", [(0, 12), (0, 10), (0, 10)]),
            ],
            notes="Quick conditioning finisher between lifting days.",
            hr_base=132, hr_amp=15, is_lifting=False,
        )

        # Member: 8 progressive sessions across ~5 weeks (mix of self-logged and coached by Admin)
        seed_session(
            member_id, admin_id, "Push / Pull / Legs — Push", 32, 34,
            [
                ("Dumbbell Bench Press", [(15, 10), (15, 10), (15, 10)]),
                ("Cable Tricep Pushdown", [(25, 12), (25, 12), (25, 10)]),
            ],
            plan_id=member_ppl["id"], plan_day_id=member_day_ids["Push"],
        )
        seed_session(
            member_id, admin_id, "Push / Pull / Legs — Pull", 28, 36,
            [
                ("Single-Arm Dumbbell Row", [(15, 10), (15, 10), (20, 8)]),
                ("Cable Woodchop", [(10, 12), (10, 12), (10, 12)]),
            ],
            plan_id=member_ppl["id"], plan_day_id=member_day_ids["Pull"],
        )
        seed_session(
            member_id, member_id, "Push / Pull / Legs — Push", 23, 35,
            [
                ("Dumbbell Bench Press", [(20, 10), (20, 10), (20, 9)]),
                ("Cable Tricep Pushdown", [(30, 12), (30, 12), (30, 10)]),
            ],
            plan_id=member_ppl["id"], plan_day_id=member_day_ids["Push"],
        )
        seed_session(
            member_id, admin_id, "Push / Pull / Legs — Pull", 19, 38,
            [
                ("Single-Arm Dumbbell Row", [(20, 10), (20, 10), (25, 8)]),
                ("Cable Woodchop", [(15, 12), (15, 12), (15, 12)]),
            ],
            plan_id=member_ppl["id"], plan_day_id=member_day_ids["Pull"],
        )
        seed_session(
            member_id, admin_id, "Push / Pull / Legs — Push", 14, 38,
            [
                ("Dumbbell Bench Press", [(20, 12), (25, 10), (25, 8)]),
                ("Cable Tricep Pushdown", [(35, 12), (35, 12), (35, 10)]),
            ],
            plan_id=member_ppl["id"], plan_day_id=member_day_ids["Push"],
        )
        seed_session(
            member_id, member_id, "Push / Pull / Legs — Pull", 10, 39,
            [
                ("Single-Arm Dumbbell Row", [(25, 10), (25, 10), (25, 9)]),
                ("Cable Woodchop", [(15, 14), (20, 12), (20, 12)]),
            ],
            plan_id=member_ppl["id"], plan_day_id=member_day_ids["Pull"],
        )
        seed_session(
            member_id, admin_id, "Push / Pull / Legs — Push", 5, 40,
            [
                ("Dumbbell Bench Press", [(25, 10), (25, 10), (30, 8)]),
                ("Cable Tricep Pushdown", [(40, 12), (40, 12), (40, 12)]),
            ],
            plan_id=member_ppl["id"], plan_day_id=member_day_ids["Push"],
        )
        seed_session(
            member_id, admin_id, "Push / Pull / Legs — Pull", 2, 41,
            [
                ("Single-Arm Dumbbell Row", [(25, 12), (30, 10), (30, 9)]),
                ("Cable Woodchop", [(20, 12), (25, 12), (25, 10)]),
            ],
            plan_id=member_ppl["id"], plan_day_id=member_day_ids["Pull"],
        )

        # Pin core lifts & active plan days for Admin so Stats Trends are populated out of the box
        now_str = datetime.now().isoformat(timespec="seconds")
        for order_idx, ex_name in enumerate(("Barbell Back Squat", "Dumbbell Bench Press", "Single-Arm Dumbbell Row", "Lat Pulldown")):
            ex_row = gdb.execute("SELECT id FROM exercises WHERE name=? COLLATE NOCASE", (ex_name,)).fetchone()
            if ex_row:
                gdb.execute(
                    "INSERT OR IGNORE INTO user_tracked_exercises (user_id, exercise_id, metric, sort_order, created_at) "
                    "VALUES (?, ?, NULL, ?, ?)",
                    (admin_id, ex_row["id"], order_idx, now_str),
                )
        for order_idx, day_name in enumerate(("Push", "Pull", "Legs")):
            gdb.execute(
                "INSERT OR IGNORE INTO user_tracked_workouts (user_id, workout_key, metric, sort_order, created_at) "
                "VALUES (?, ?, 'volume_lb', ?, ?)",
                (admin_id, f"day:{admin_day_ids[day_name]}", order_idx, now_str),
            )
        gdb.commit()
        print("Seeded sample gym equipment, 3 library plans, HR profile, and 21 progressive sessions.", flush=True)
    finally:
        gdb.close()
        adb.close()


def main():
    parser = argparse.ArgumentParser(description="Run Home Gym locally against .dev-data/")
    parser.add_argument("--reset", action="store_true", help="Wipe .dev-data/ and re-seed accounts")
    parser.add_argument("--local", action="store_true", help="Bind 127.0.0.1 only")
    parser.add_argument("--port", type=int, default=0, help="Override home port")
    args = parser.parse_args()

    if args.reset and os.path.exists(DEV_ROOT):
        shutil.rmtree(DEV_ROOT, ignore_errors=True)
        print("Cleared .dev-data/", flush=True)

    data_dir = os.path.join(DEV_ROOT, "data")
    backup_dir = os.path.join(DEV_ROOT, "backups")
    logs_dir = os.path.join(DEV_ROOT, "logs")
    os.makedirs(data_dir, exist_ok=True)
    os.makedirs(backup_dir, exist_ok=True)
    os.makedirs(logs_dir, exist_ok=True)

    os.environ["GYM_DATA_DIR"] = data_dir
    os.environ["BACKUP_DIR"] = backup_dir
    os.environ["LOGS_DIR"] = logs_dir
    if args.local:
        os.environ["HOME_HOST"] = "127.0.0.1"
    if args.port:
        os.environ["GYM_HOME_PORT"] = str(args.port)

    from waitress.server import create_server

    from app.app import create_app
    from core import config

    seed_dev_accounts()
    seed_dev_gym_data()
    flask_app = create_app()
    host = config.home_host()
    port = config.home_port()
    server = create_server(flask_app, listen=f"{host}:{port}")

    print("", flush=True)
    print(f"Home Gym (DEV) running against {DEV_ROOT}", flush=True)
    print(f"  This PC:  http://127.0.0.1:{port}/", flush=True)
    if host == "0.0.0.0":
        print(f"  Wi-Fi:    http://{lan_ip()}:{port}/", flush=True)
    print(f"  Logins:   Admin / {DEV_PW}   |   Member / {DEV_PW}", flush=True)
    print("  Ctrl+C to stop.", flush=True)
    print("", flush=True)
    try:
        server.run()
    except KeyboardInterrupt:
        print("\nStopped.", flush=True)


if __name__ == "__main__":
    main()
