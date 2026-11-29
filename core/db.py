"""SQLite and data-file helpers."""
import os
import secrets
import sqlite3
from datetime import datetime
from pathlib import Path


def now_iso():
    return datetime.now().isoformat(timespec="seconds")


def load_secret_key(data_dir, filename="secret.key"):
    """Read or create a persistent 32-byte hex secret file inside `data_dir`."""
    path = os.path.join(data_dir, filename)
    os.makedirs(data_dir, exist_ok=True)
    if not os.path.exists(path):
        with open(path, "w", encoding="utf-8") as f:
            f.write(secrets.token_hex(32))
    with open(path, encoding="utf-8") as f:
        return f.read().strip()


def connect(path):
    """Open a SQLite database (creating parent folders if needed) with WAL mode and Row factory."""
    os.makedirs(os.path.dirname(os.path.abspath(path)), exist_ok=True)
    conn = sqlite3.connect(path)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    conn.execute("PRAGMA journal_mode = WAL")
    return conn


def connect_read_only(path):
    """Open an existing SQLite database in read-only mode."""
    if not os.path.exists(path):
        raise FileNotFoundError(path)
    conn = sqlite3.connect(Path(path).resolve().as_uri() + "?mode=ro", uri=True)
    conn.row_factory = sqlite3.Row
    return conn


def copy_db(src_path, dest_path, read_only=False):
    """Online-safe SQLite copy using SQLite's backup API."""
    os.makedirs(os.path.dirname(os.path.abspath(dest_path)), exist_ok=True)
    src = connect_read_only(src_path) if read_only else sqlite3.connect(src_path)
    dst = sqlite3.connect(dest_path)
    try:
        src.backup(dst)
    finally:
        src.close()
        dst.close()


def run_script(conn, sql):
    """Run multiple DDL statements inside the current transaction."""
    for stmt in sql.split(";"):
        if stmt.strip():
            conn.execute(stmt)


def version(conn):
    return conn.execute("PRAGMA user_version").fetchone()[0]


def upgrade(conn, schema, steps=()):
    """Bring a database up to the newest layout using PRAGMA user_version."""
    conn.commit()
    have_tables = conn.execute(
        "SELECT 1 FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'"
    ).fetchone()
    at = version(conn)
    if at > len(steps):
        raise RuntimeError(f"This database is version {at}, newer than this app knows ({len(steps)}).")
    if not have_tables and at == 0:
        conn.execute("BEGIN")
        run_script(conn, schema)
        conn.execute(f"PRAGMA user_version = {len(steps)}")
        conn.commit()
        return []
    done = []
    for n in range(at, len(steps)):
        conn.execute("BEGIN")
        try:
            steps[n](conn)
            conn.execute(f"PRAGMA user_version = {n + 1}")
            conn.commit()
        except BaseException:
            conn.rollback()
            raise
        done.append(n + 1)
    return done
