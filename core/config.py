"""Settings from config.toml with environment variable overrides (used by dev.py and tests)."""
import os
import tomllib

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CONFIG_PATH = os.path.join(ROOT, "config.toml")


def _load_cfg():
    if not os.path.isfile(CONFIG_PATH):
        return {}
    with open(CONFIG_PATH, "r", encoding="utf-8-sig") as f:
        return tomllib.loads(f.read())


_CFG = _load_cfg()


def reload_config():
    global _CFG
    _CFG = _load_cfg()
    return _CFG


def value(env, section, key, default=""):
    """Read config.toml [section] key as string, overridden by environment variable `env`."""
    if os.environ.get(env):
        return os.environ[env]
    return str(_CFG.get(section, {}).get(key, default))


def folder(name, *parts):
    """A folder from [folders] (data, backups, logs), relative to ROOT, plus `parts`."""
    rel = _CFG.get("folders", {}).get(name, name)
    return os.path.normpath(os.path.join(ROOT, rel, *parts))


def path(env, name, *parts):
    """folder(name, *parts) unless environment variable `env` is set."""
    base = os.environ.get(env) or folder(name)
    return os.path.normpath(os.path.join(base, *parts)) if parts else os.path.normpath(base)


def app_name():
    return value("GYM_APP_NAME", "gym", "app_name", "Home Gym").strip() or "Home Gym"


def home_host():
    return value("HOME_HOST", "server", "home_host", "0.0.0.0")


def home_port():
    return value("GYM_HOME_PORT", "gym", "home_port", "8100")


def outside_port():
    return value("GYM_OUTSIDE_PORT", "gym", "outside_port", "8101")


def public_url():
    raw = value("PUBLIC_URL", "server", "public_url", "").strip()
    if not raw:
        return None
    return raw.rstrip("/") + "/"


def data_dir(*parts):
    return path("GYM_DATA_DIR", "data", *parts)


def accounts_db():
    return os.environ.get("ACCOUNTS_DB_PATH") or data_dir("accounts.db")


def gym_db():
    return os.environ.get("GYM_DB_PATH") or data_dir("gym.db")


def backup_dir(*parts):
    return path("BACKUP_DIR", "backups", *parts)


def logs_dir(*parts):
    return path("LOGS_DIR", "logs", *parts)
