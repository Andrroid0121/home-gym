"""Database initialization and per-request connection helpers for Home Gym."""
from flask import g

from core import config
from core.accounts import init_accounts_db
from core.db import connect, load_secret_key, upgrade

GYM_SCHEMA = """
CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
);
"""


def setup_databases():
    """Ensure secret.key, accounts.db, and gym.db exist and are migrated."""
    secret = load_secret_key(config.data_dir())
    aconn = connect(config.accounts_db())
    try:
        init_accounts_db(aconn)
    finally:
        aconn.close()

    gconn = connect(config.gym_db())
    try:
        upgrade(gconn, GYM_SCHEMA, ())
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
