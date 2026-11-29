"""Online-safe backups of data/ to backups/all/<kind>-<timestamp>.zip.

Made daily by serve.py (daily-YYYY-MM-DD.zip, last 30 kept), before each update (update.bat),
manually via backup.bat, or from the Admin Backups panel.

CLI: .venv\\Scripts\\python.exe -m core.backups [kind]
"""
import os
import re
import shutil
import sqlite3
import sys
import tempfile
import threading
import time
import zipfile
from datetime import date, datetime

from flask import jsonify, send_from_directory

from core import config
from core.db import copy_db
from core.web import is_outside

DAILY_KEPT = 30
SKIP_SUFFIXES = ("-wal", "-shm", "-journal", ".part")
BACKUP_ZIP = re.compile(r"^[A-Za-z0-9._-]+\.zip$")


def folder():
    return config.backup_dir("all")


def _unique(name):
    base, ext = os.path.splitext(name)
    n = 2
    while os.path.exists(os.path.join(folder(), name)):
        name, n = f"{base}-{n}{ext}", n + 1
    return name


def _backup_kind(name):
    for prefix, label in (
        ("daily-", "Daily"),
        ("manual-", "Manual"),
        ("before-update-", "Before update"),
        ("before-restore-", "Before restore"),
    ):
        if name.startswith(prefix):
            return label
    return "Backup"


def _is_valid_sqlite(path):
    try:
        conn = sqlite3.connect(path)
        try:
            conn.execute("SELECT name FROM sqlite_master LIMIT 1").fetchall()
            return True
        finally:
            conn.close()
    except sqlite3.Error:
        return False


def back_up_all(kind="manual", name=None):
    """Zip every file in data/ using SQLite's online backup API for .db files."""
    os.makedirs(folder(), exist_ok=True)
    data = config.data_dir()
    os.makedirs(data, exist_ok=True)
    dest = os.path.join(folder(), _unique(name or f"{kind}-{datetime.now():%Y-%m-%d-%H%M%S}.zip"))
    with tempfile.TemporaryDirectory() as tmp, zipfile.ZipFile(dest + ".part", "w", zipfile.ZIP_DEFLATED) as z:
        for here, _dirs, files in os.walk(data):
            for fname in sorted(files):
                if fname.endswith(SKIP_SUFFIXES):
                    continue
                src = os.path.join(here, fname)
                arc = os.path.relpath(src, data).replace(os.sep, "/")
                if fname.endswith(".db"):
                    copy = os.path.join(tmp, "copy.db")
                    copy_db(src, copy, read_only=True)
                    z.write(copy, arc)
                    os.remove(copy)
                else:
                    z.write(src, arc)
    os.replace(dest + ".part", dest)
    return dest


def daily():
    """Create today's daily backup if missing; keep newest DAILY_KEPT."""
    name = f"daily-{date.today().isoformat()}.zip"
    if not os.path.exists(os.path.join(folder(), name)):
        back_up_all(name=name)
    dailies = sorted(n for n in os.listdir(folder()) if n.startswith("daily-") and n.endswith(".zip"))
    for old in dailies[:-DAILY_KEPT]:
        os.remove(os.path.join(folder(), old))


def start_daily():
    """Background thread started by serve.py: checks hourly and ensures today's backup exists."""
    def loop():
        while True:
            try:
                daily()
            except Exception as e:
                print("Daily backup failed:", e, flush=True)
            time.sleep(3600)

    threading.Thread(target=loop, daemon=True, name="backup-all").start()


def list_backups():
    """List all backup zips in backups/all/ (newest first)."""
    out = []
    d = folder()
    if not os.path.isdir(d):
        return out
    for name in os.listdir(d):
        if not BACKUP_ZIP.match(name):
            continue
        p = os.path.join(d, name)
        if not os.path.isfile(p):
            continue
        st = os.stat(p)
        out.append({
            "name": name,
            "kind": _backup_kind(name),
            "size": st.st_size,
            "modified": datetime.fromtimestamp(st.st_mtime).isoformat(timespec="seconds"),
        })
    return sorted(out, key=lambda b: b["modified"], reverse=True)


def restore_backup(name, *, include_accounts=False):
    """Restore data files from backups/all/<name>, taking a before-restore safety backup first."""
    if not BACKUP_ZIP.match(str(name or "")):
        raise ValueError("Invalid backup name.")
    zip_path = os.path.join(folder(), name)
    if not os.path.isfile(zip_path):
        raise FileNotFoundError("Backup file not found.")

    data = config.data_dir()
    with tempfile.TemporaryDirectory() as tmp:
        to_copy = []
        try:
            with zipfile.ZipFile(zip_path) as z:
                for member in z.namelist():
                    if not member or member.endswith("/") or member.startswith("/") or ".." in member.split("/"):
                        continue
                    if not include_accounts and member in ("accounts.db", "secret.key"):
                        continue
                    extracted = os.path.join(tmp, member.replace("/", os.sep))
                    os.makedirs(os.path.dirname(extracted), exist_ok=True)
                    with z.open(member) as src, open(extracted, "wb") as dst:
                        shutil.copyfileobj(src, dst)
                    if member.endswith(".db") and not _is_valid_sqlite(extracted):
                        raise ValueError(f"Backup contains an unreadable database ({member}).")
                    dest = os.path.join(data, member.replace("/", os.sep))
                    to_copy.append((extracted, dest, member.endswith(".db")))
        except (zipfile.BadZipFile, OSError) as e:
            raise ValueError("That backup file is unreadable.") from e

        if not to_copy:
            raise ValueError("That backup does not contain any restorable gym data.")

        safety = back_up_all("before-restore")
        for src, dest, is_db in to_copy:
            os.makedirs(os.path.dirname(dest), exist_ok=True)
            if is_db:
                copy_db(src, dest)
            else:
                shutil.copy2(src, dest)

    return {
        "ok": True,
        "restored_files": len(to_copy),
        "safety_backup": os.path.basename(safety),
    }


def register_backup_routes(app):
    """Mount admin backup routes under /api/admin/backups."""

    @app.get("/api/admin/backups")
    def api_list_backups():
        return jsonify(backups=list_backups(), outside=is_outside())

    @app.post("/api/admin/backups")
    def api_create_backup():
        p = back_up_all("manual")
        return jsonify(name=os.path.basename(p)), 201

    @app.get("/api/admin/backups/<name>")
    def api_download_backup(name):
        if is_outside():
            return jsonify(error="Downloading backups only works on your home Wi-Fi."), 403
        if not BACKUP_ZIP.match(name):
            return jsonify(error="Not found"), 404
        p = os.path.join(folder(), name)
        if not os.path.isfile(p):
            return jsonify(error="Not found"), 404
        return send_from_directory(folder(), name, as_attachment=True)

    @app.delete("/api/admin/backups/<name>")
    def api_delete_backup(name):
        if not BACKUP_ZIP.match(name):
            return jsonify(error="Not found"), 404
        p = os.path.join(folder(), name)
        if not os.path.isfile(p):
            return jsonify(error="Not found"), 404
        os.remove(p)
        return "", 204

    @app.post("/api/admin/backups/<name>/restore")
    def api_restore_backup(name):
        if is_outside():
            return jsonify(error="Restoring backups only works on your home Wi-Fi."), 403
        try:
            return jsonify(restore_backup(name))
        except FileNotFoundError as e:
            return jsonify(error=str(e)), 404
        except ValueError as e:
            return jsonify(error=str(e)), 400


if __name__ == "__main__":
    try:
        print(back_up_all(sys.argv[1] if len(sys.argv) > 1 else "manual"))
    except Exception as e:
        print("Backup failed:", e)
        sys.exit(1)
