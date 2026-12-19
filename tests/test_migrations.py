import sqlite3
from app.app import create_app


def test_v0_to_v1_database_migration_preserves_existing_admin(tmp_path, monkeypatch):
    """Simulate an existing server running the v0 foundation DB upgrading to v1."""
    data_dir = tmp_path / "data"
    data_dir.mkdir()
    monkeypatch.setenv("GYM_DATA_DIR", str(data_dir))
    monkeypatch.setenv("BACKUP_DIR", str(tmp_path / "backups"))
    monkeypatch.setenv("LOGS_DIR", str(tmp_path / "logs"))

    # Create v0 accounts.db (without is_trainer, trainer_clients, mcp_tokens)
    ac = sqlite3.connect(data_dir / "accounts.db")
    ac.executescript(
        """
        CREATE TABLE accounts (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            username TEXT NOT NULL UNIQUE COLLATE NOCASE,
            display_name TEXT NOT NULL,
            pw_hash TEXT NOT NULL,
            pw_version TEXT NOT NULL,
            is_admin INTEGER NOT NULL DEFAULT 0,
            created_at TEXT NOT NULL
        );
        CREATE TABLE invites (
            code TEXT PRIMARY KEY,
            created_at TEXT NOT NULL,
            expires_at TEXT NOT NULL,
            used_at TEXT,
            used_by TEXT
        );
        INSERT INTO accounts (username, display_name, pw_hash, pw_version, is_admin, created_at)
        VALUES ('ExistingAdmin', 'ExistingAdmin', 'dummy', 'v1', 1, '2026-11-28T00:00:00');
        PRAGMA user_version = 0;
        """
    )
    ac.close()

    # Create v0 gym.db (only settings table)
    gc = sqlite3.connect(data_dir / "gym.db")
    gc.executescript(
        """
        CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
        INSERT INTO settings (key, value) VALUES ('keep_me', 'yes');
        PRAGMA user_version = 0;
        """
    )
    gc.close()

    # Boot v1 app -> migrates both DBs cleanly without losing ExistingAdmin or settings!
    flask_app = create_app(failure_delay=0.0)
    assert flask_app is not None

    ac2 = sqlite3.connect(data_dir / "accounts.db")
    row = ac2.execute("SELECT username, is_admin, is_trainer FROM accounts").fetchone()
    assert row == ("ExistingAdmin", 1, 0)
    assert ac2.execute("PRAGMA user_version").fetchone()[0] == 2
    ac2.close()

    gc2 = sqlite3.connect(data_dir / "gym.db")
    assert gc2.execute("SELECT value FROM settings WHERE key='keep_me'").fetchone()[0] == "yes"
    assert gc2.execute("SELECT COUNT(*) FROM exercises").fetchone()[0] >= 40
    assert gc2.execute("PRAGMA user_version").fetchone()[0] == 23
    assert gc2.execute("SELECT name FROM sqlite_master WHERE type='table' AND name='session_hr_samples'").fetchone() is not None
    sess_cols = {r[1] for r in gc2.execute("PRAGMA table_info(workout_sessions)").fetchall()}
    assert {"gross_calories", "hr_resting"}.issubset(sess_cols)
    set_cols = {r[1] for r in gc2.execute("PRAGMA table_info(session_sets)").fetchall()}
    assert {"completed_elapsed_sec", "plate_counts_json"}.issubset(set_cols)
    gc2.close()


