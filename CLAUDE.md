# Home Gym Architecture & Rules

## Repo Map
- `config.toml` — Ports, folders, public URL, and GitHub update settings (preserved across updates).
- `serve.py` — Production Waitress server entrypoint (home port + outside 127.0.0.1 port + daily backups).
- `dev.py` — Local development launcher using isolated `.dev-data/`.
- `core/` — Shared infrastructure: `config.py`, `db.py`, `web.py`, `accounts.py` (auth, trainers, MCP tokens), `backups.py`.
- `app/` — Flask web app (`app.py`, `database.py`, `gym_equipment.py`, `plans.py`, `sessions.py`, `stats.py`, `mcp.py`, `oauth.py`, `static/js/`).
- `ops/` — Windows installation, GitHub updater, and health checks (`common.ps1`, `install.ps1`, `update.ps1`, `check.py`). External HTTPS routing is handled separately by `home-proxy` (`C:\home-proxy\routes\10-home-gym.caddy`, Scheduled Task `"Home Proxy"`).
- `tests/` — Automated pytest suite (`test_foundation.py`, `test_gym_features.py`).

## Conventions
1. **Relative URLs in frontend:** Always use relative URLs (`static/...`, `api/...`) so the app works both at `http://<LAN-IP>:8100/` and behind `home-proxy` at `https://<domain>/gym/`.
2. **Database separation:** Keep auth/accounts in `data/accounts.db` and gym features in `data/gym.db`.
3. **Attachments on disk:** Never store binary files in SQLite; store under `data/attachments/` and save relative paths.
4. **PowerShell 5.1 compatibility:** Keep `ops/*.ps1` ASCII-only (no UTF-8 smart quotes or emojis).
5. **Scoped tests:** Run `pytest -q --tb=short tests/` after changes.
