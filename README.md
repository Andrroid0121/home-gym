# Home Gym

Self-hosted Home Gym web application for Windows, modeled after `home-apps`.

## Folders & Files

| Path | Purpose |
|---|---|
| `serve.py` | Starts the app on home and outside ports and runs daily backups (launched by the `"Home Gym"` startup task) |
| `config.toml` | Ports, folders, `public_url`, and GitHub update settings (kept untouched by `update.bat`) |
| `core/` | Config, SQLite helpers, session/lockout security, Admin + User accounts/invites, and backups |
| `app/` | Flask web app, database schema, and mobile-first frontend (`app/static/`) |
| `ops/` | Windows install (`install.ps1`), GitHub zipball updater (`update.ps1`), and health check (`check.py`) |
| `*.bat` | `install.bat`, `update.bat`, `restart.bat`, `start.bat`, `backup.bat`, `dev.bat` |
| `data/` | `accounts.db`, `gym.db`, and `secret.key` (never touched by updates) |
| `backups/` | Automatic daily backups (`backups/all/daily-*.zip`, last 30 kept) and pre-update backups |
| `logs/` | `serve.log` and `serve.old.log` |
| `tests/` | Automated pytest suite |

## Quick Start (Dev)
```powershell
dev.bat --reset
```
Default dev accounts: `Admin` / `devpass123` and `Member` / `devpass123`.

## External HTTPS Routing
External HTTPS (`/gym/*` and OAuth well-known endpoints) is managed separately by [`home-proxy`](https://github.com/Andrroid0121/home-proxy) (`C:\home-proxy\routes\10-home-gym.caddy`, Scheduled Task `"Home Proxy"`). Home Gym only listens locally on `home_port` (`8100`) and `outside_port` (`127.0.0.1:8101`).
