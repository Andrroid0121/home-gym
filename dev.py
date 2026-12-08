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
    """Populate realistic sample equipment, Gym Library plans, and past sessions in .dev-data/data/gym.db."""
    from datetime import datetime, timedelta

    from app.database import GYM_SCHEMA, GYM_STEPS, seed_stock_exercises
    from app.gym_equipment import create_equipment_record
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
        create_equipment_record(gdb, {
            "name": "Hex Dumbbells",
            "category": "free_weights",
            "config": {"weights": [5, 10, 15, 20, 25, 30, 35, 40, 45, 50], "pair": True},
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
            "name": "Tricep Rope",
            "category": "accessory",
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

        # 2. Sample Admin Gym Plans (multi-day PPL + single-day Express)
        ppl_plan = create_plan_record(gdb, {
            "name": "Push / Pull / Legs",
            "description": "3-day split with supersets and unilateral core work.",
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

        download_plan_for_user(gdb, ppl_plan["id"], admin_id)
        download_plan_for_user(gdb, express_plan["id"], admin_id)
        download_plan_for_user(gdb, circuit_plan["id"], admin_id)
        download_plan_for_user(gdb, ppl_plan["id"], member_id)
        download_plan_for_user(gdb, circuit_plan["id"], member_id)

        # 3. Sample Past Completed Sessions (~6 weeks of progressive overload for charts, PRs & muscle usage)
        def seed_session(uid, actor_id, title, days_ago, dur_min, ex_sets):
            started = (datetime.now() - timedelta(days=days_ago)).isoformat(timespec="seconds")
            cur = gdb.execute(
                "INSERT INTO workout_sessions (user_id, logged_by_user_id, title, started_at) VALUES (?, ?, ?, ?)",
                (uid, actor_id, title, started),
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
                    if ex["laterality"] == "unilateral":
                        w, r = st
                        gdb.execute(
                            "INSERT INTO session_sets (session_exercise_id, set_number, left_weight_lb, left_reps, left_done, right_weight_lb, right_reps, right_done, completed_at) "
                            "VALUES (?, ?, ?, ?, 1, ?, ?, 1, ?)",
                            (se_id, s_num, w, r, w, r, started),
                        )
                    else:
                        w, r = st
                        gdb.execute(
                            "INSERT INTO session_sets (session_exercise_id, set_number, weight_lb, reps, done, completed_at) "
                            "VALUES (?, ?, ?, ?, 1, ?)",
                            (se_id, s_num, w, r, started),
                        )
            gdb.commit()
            row = gdb.execute("SELECT * FROM workout_sessions WHERE id=?", (sid,)).fetchone()
            finalize_session(gdb, adb, row)
            gdb.execute("UPDATE workout_sessions SET duration_sec=? WHERE id=?", (dur_min * 60, sid))
            gdb.commit()

        # Admin: 12 progressive sessions across ~6 weeks (Push, Pull & Core, Legs)
        seed_session(admin_id, admin_id, "Push Day A", 38, 40, [
            ("Dumbbell Bench Press", [(30, 10), (30, 10), (30, 9)]),
            ("Incline Dumbbell Press", [(25, 10), (25, 10), (25, 8)]),
            ("Dumbbell Lateral Raise", [(10, 14), (10, 14), (10, 12)]),
            ("Cable Tricep Pushdown", [(40, 12), (40, 12), (40, 10)]),
        ])
        seed_session(admin_id, admin_id, "Pull & Core", 35, 42, [
            ("Single-Arm Dumbbell Row", [(30, 10), (30, 10), (35, 8)]),
            ("Lat Pulldown", [(90, 10), (90, 10), (100, 8)]),
            ("Alternating Dumbbell Curl", [(20, 10), (20, 10), (20, 9)]),
            ("Cable Woodchop", [(20, 12), (20, 12), (20, 12)]),
        ])
        seed_session(admin_id, admin_id, "Leg Day", 32, 48, [
            ("Barbell Back Squat", [(135, 8), (135, 8), (145, 6)]),
            ("Barbell Romanian Deadlift", [(115, 10), (115, 10), (125, 8)]),
            ("Bulgarian Split Squat", [(20, 8), (20, 8), (20, 8)]),
            ("Standing Calf Raise", [(25, 15), (25, 15), (25, 14)]),
        ])

        seed_session(admin_id, admin_id, "Push Day A", 28, 43, [
            ("Dumbbell Bench Press", [(35, 10), (35, 10), (35, 9)]),
            ("Incline Dumbbell Press", [(25, 12), (30, 10), (30, 9)]),
            ("Dumbbell Lateral Raise", [(12.5, 12), (12.5, 12), (12.5, 12)]),
            ("Cable Tricep Pushdown", [(50, 12), (50, 12), (50, 10)]),
        ])
        seed_session(admin_id, admin_id, "Pull & Core", 25, 44, [
            ("Single-Arm Dumbbell Row", [(35, 10), (35, 10), (40, 8)]),
            ("Lat Pulldown", [(100, 10), (100, 10), (110, 8)]),
            ("Alternating Dumbbell Curl", [(20, 12), (25, 10), (25, 8)]),
            ("Cable Woodchop", [(25, 12), (25, 12), (25, 12)]),
        ])
        seed_session(admin_id, admin_id, "Leg Day", 21, 50, [
            ("Barbell Back Squat", [(145, 8), (155, 8), (155, 7)]),
            ("Barbell Romanian Deadlift", [(125, 10), (135, 9), (135, 8)]),
            ("Bulgarian Split Squat", [(25, 8), (25, 8), (25, 8)]),
            ("Standing Calf Raise", [(30, 15), (30, 15), (30, 15)]),
        ])

        seed_session(admin_id, admin_id, "Push Day A", 16, 44, [
            ("Dumbbell Bench Press", [(35, 10), (40, 10), (40, 9)]),
            ("Incline Dumbbell Press", [(30, 10), (30, 10), (35, 8)]),
            ("Dumbbell Lateral Raise", [(15, 12), (15, 12), (15, 10)]),
            ("Cable Tricep Pushdown", [(50, 14), (60, 12), (60, 10)]),
        ])
        seed_session(admin_id, admin_id, "Pull & Core", 12, 46, [
            ("Single-Arm Dumbbell Row", [(40, 10), (40, 10), (45, 8)]),
            ("Lat Pulldown", [(110, 10), (110, 10), (120, 8)]),
            ("Alternating Dumbbell Curl", [(25, 10), (25, 10), (25, 10)]),
            ("Cable Woodchop", [(30, 12), (30, 12), (30, 12)]),
        ])
        seed_session(admin_id, admin_id, "Leg Day", 9, 52, [
            ("Barbell Back Squat", [(155, 8), (165, 8), (175, 6)]),
            ("Barbell Romanian Deadlift", [(135, 10), (145, 10), (145, 8)]),
            ("Bulgarian Split Squat", [(25, 10), (30, 8), (30, 8)]),
            ("Standing Calf Raise", [(35, 15), (35, 15), (35, 14)]),
        ])

        seed_session(admin_id, admin_id, "Push Day A", 5, 45, [
            ("Dumbbell Bench Press", [(40, 10), (45, 10), (45, 9), (50, 6)]),
            ("Incline Dumbbell Press", [(35, 10), (35, 10), (40, 8)]),
            ("Dumbbell Lateral Raise", [(15, 15), (15, 14), (15, 14)]),
            ("Cable Tricep Pushdown", [(60, 12), (60, 12), (70, 10)]),
        ])
        seed_session(admin_id, admin_id, "Pull & Core", 3, 47, [
            ("Single-Arm Dumbbell Row", [(45, 10), (45, 10), (50, 8)]),
            ("Lat Pulldown", [(120, 10), (120, 10), (130, 8)]),
            ("Alternating Dumbbell Curl", [(25, 12), (30, 10), (30, 9)]),
            ("Cable Woodchop", [(30, 14), (35, 12), (35, 12)]),
        ])
        seed_session(admin_id, admin_id, "Leg Day", 1, 51, [
            ("Barbell Back Squat", [(165, 8), (175, 8), (185, 6)]),
            ("Barbell Romanian Deadlift", [(145, 10), (155, 9), (155, 8)]),
            ("Bulgarian Split Squat", [(30, 10), (30, 10), (35, 8)]),
            ("Standing Calf Raise", [(40, 15), (40, 15), (40, 15)]),
        ])
        seed_session(admin_id, admin_id, "Core & Bodyweight Finisher", 1, 14, [
            ("Push-Up", [(0, 15), (0, 12), (0, 10)]),
            ("Plank", [(0, 60), (0, 50), (0, 45)]),
            ("Hanging Leg Raise", [(0, 12), (0, 10), (0, 10)]),
        ])

        # Member: 8 progressive sessions across ~5 weeks (mix of self-logged and coached by Admin)
        seed_session(member_id, admin_id, "Coached Push Day", 32, 34, [
            ("Dumbbell Bench Press", [(15, 10), (15, 10), (15, 10)]),
            ("Cable Tricep Pushdown", [(25, 12), (25, 12), (25, 10)]),
        ])
        seed_session(member_id, admin_id, "Coached Pull & Core", 28, 36, [
            ("Single-Arm Dumbbell Row", [(15, 10), (15, 10), (20, 8)]),
            ("Cable Woodchop", [(10, 12), (10, 12), (10, 12)]),
        ])
        seed_session(member_id, member_id, "Push Day A", 23, 35, [
            ("Dumbbell Bench Press", [(20, 10), (20, 10), (20, 9)]),
            ("Cable Tricep Pushdown", [(30, 12), (30, 12), (30, 10)]),
        ])
        seed_session(member_id, admin_id, "Coached Pull & Core", 19, 38, [
            ("Single-Arm Dumbbell Row", [(20, 10), (20, 10), (25, 8)]),
            ("Cable Woodchop", [(15, 12), (15, 12), (15, 12)]),
        ])
        seed_session(member_id, admin_id, "Coached Push Day", 14, 38, [
            ("Dumbbell Bench Press", [(20, 12), (25, 10), (25, 8)]),
            ("Cable Tricep Pushdown", [(35, 12), (35, 12), (35, 10)]),
        ])
        seed_session(member_id, member_id, "Pull & Core", 10, 39, [
            ("Single-Arm Dumbbell Row", [(25, 10), (25, 10), (25, 9)]),
            ("Cable Woodchop", [(15, 14), (20, 12), (20, 12)]),
        ])
        seed_session(member_id, admin_id, "Coached Push Day", 5, 40, [
            ("Dumbbell Bench Press", [(25, 10), (25, 10), (30, 8)]),
            ("Cable Tricep Pushdown", [(40, 12), (40, 12), (40, 12)]),
        ])
        seed_session(member_id, admin_id, "Coached Pull & Core", 2, 41, [
            ("Single-Arm Dumbbell Row", [(25, 12), (30, 10), (30, 9)]),
            ("Cable Woodchop", [(20, 12), (25, 12), (25, 10)]),
        ])

        # Pin a few core lifts for Admin so Exercise Trends is populated out of the box
        now_str = datetime.now().isoformat(timespec="seconds")
        for order_idx, ex_name in enumerate(("Barbell Back Squat", "Dumbbell Bench Press", "Single-Arm Dumbbell Row")):
            ex_row = gdb.execute("SELECT id FROM exercises WHERE name=? COLLATE NOCASE", (ex_name,)).fetchone()
            if ex_row:
                gdb.execute(
                    "INSERT OR IGNORE INTO user_tracked_exercises (user_id, exercise_id, metric, sort_order, created_at) "
                    "VALUES (?, ?, NULL, ?, ?)",
                    (admin_id, ex_row["id"], order_idx, now_str),
                )
        gdb.commit()
        print("Seeded sample gym equipment, 3 library plans, and 21 progressive sessions.", flush=True)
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
