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
    """Ensure default Admin and Member dev accounts exist in .dev-data/data/accounts.db."""
    from core import config
    from core.accounts import init_accounts_db
    from core.db import connect, now_iso

    conn = connect(config.accounts_db())
    try:
        init_accounts_db(conn)
        existing = conn.execute("SELECT COUNT(*) FROM accounts").fetchone()[0]
        if existing == 0:
            now = now_iso()
            conn.execute(
                "INSERT INTO accounts (username, display_name, pw_hash, pw_version, is_admin, created_at) "
                "VALUES (?, ?, ?, ?, 1, ?)",
                ("Admin", "Admin", generate_password_hash(DEV_PW), secrets.token_hex(8), now),
            )
            conn.execute(
                "INSERT INTO accounts (username, display_name, pw_hash, pw_version, is_admin, created_at) "
                "VALUES (?, ?, ?, ?, 0, ?)",
                ("Member", "Member", generate_password_hash(DEV_PW), secrets.token_hex(8), now),
            )
            conn.commit()
            print("Seeded dev accounts: Admin / devpass123  and  Member / devpass123", flush=True)
    finally:
        conn.close()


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
