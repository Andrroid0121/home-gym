# Home Gym

Self-hosted, mobile-first workout tracking web application for Windows built with Python, Flask, Waitress, SQLite, and vanilla JavaScript.

## Features

- **Live Workout Tracking:** Log sets, reps, weights, and timed holds with warm-up toggles, supersets, bilateral/unilateral support, pause/resume, a floating rest timer, and an automatic barbell plate calculator.
- **Workout Plans:** Create single-day or multi-day workout splits with automatic next-day rotation, personal plans, and shared Gym Plan templates.
- **Equipment & Exercise Library:** Configure your gym's barbells, plates, dumbbells, and machines; browse a stock exercise library filtered to your available equipment or add custom exercises.
- **History & Sharing:** Calendar and session history, retroactive workout editing, shareable PNG workout summary cards, and CSV export.
- **Stats & Progress:** Personal records, workout day trends, weekly muscle-group set volume, and customizable tracked exercises and workouts.
- **Heart Rate Monitor (Web Bluetooth):** Connect a BLE heart rate strap (over HTTPS in Chrome/Edge) for live BPM, HR zone breakdowns, and calorie estimation.
- **Multi-User & Coaching Mode:** Admin and member accounts, single-use invite links, and trainer/client assignments so trainers can log workouts on behalf of clients.
- **AI / MCP Integration:** Built-in Streamable HTTP MCP server (`/mcp`) with Bearer tokens and OAuth 2.1 + PKCE so MCP-compatible AI assistants can read history/stats and build workout plans.
- **Automatic Backups:** Online-safe daily SQLite backups (last 30 kept), pre-update backups, and one-click manual backup/restore from the Admin panel.

## Requirements

- Windows 10/11
- Python 3.11+

## Quick Start (Development)

Run the local development server against an isolated `.dev-data/` directory with pre-seeded sample equipment, plans, and workout history:

```powershell
dev.bat --reset
```

You can also use `dev-reset.bat` (shortcut for `dev.bat --reset`) or `dev.bat` (keeps existing `.dev-data/`).

Default dev accounts:
- **Admin (Trainer):** `Admin` / `devpass123`
- **Member:** `Member` / `devpass123`

## Production Install (Windows)

1. Right-click `install.bat` and choose **Run as administrator**.
   - Creates `.venv` and installs dependencies from `requirements.txt`.
   - Registers the `"Home Gym"` Windows Scheduled Task to start automatically at boot.
   - Opens `home_port` (default `8100`) on Windows Firewall for private networks only.
2. Open `http://<THIS-PC-IP>:8100` from your PC or phone on the same Wi-Fi to create the initial Admin account.

### Helper Scripts

| Script | Purpose |
|---|---|
| `install.bat` | Fresh Windows install (creates `.venv`, firewall rule, and `"Home Gym"` startup task) |
| `start.bat` | Run Home Gym in a console window (when the startup task is not running) |
| `restart.bat` | Restart the `"Home Gym"` startup task |
| `backup.bat` | Create a manual backup in `backups/all/` |
| `update.bat` | Back up data and pull the latest code from the configured GitHub repo (rolls back automatically if startup fails) |
| `dev.bat` / `dev-reset.bat` | Run locally against `.dev-data/` for development and testing |

## Configuration (`config.toml`)

`config.toml` controls ports, folders, `public_url`, and optional GitHub update settings. `update.bat` always preserves `config.toml`, `data/`, `backups/`, and `logs/`.

```toml
[server]
home_host = "0.0.0.0" # LAN access ("127.0.0.1" for this PC only)
public_url = ""       # External HTTPS URL (e.g. "https://example.com/gym/") for invite links & OAuth

[update]
github_repo = ""      # Optional "owner/repo" for update.bat
github_branch = "main"
github_token = ""     # Fine-grained PAT (Contents: Read-only) if the repo is private

[folders]
data = "data"
backups = "backups"
logs = "logs"

[gym]
app_name = "Home Gym" # Display name shown in the UI, PWA manifest, OAuth page, and share cards
home_port = 8100      # Local PC / home Wi-Fi port
outside_port = 8101   # 127.0.0.1 only, for a reverse proxy
```

## External HTTPS (Optional Reverse Proxy)

Home Gym listens locally on `home_port` (`8100`) for home Wi-Fi access and on `127.0.0.1:outside_port` (`8101`) for external traffic behind a reverse proxy (such as Caddy, Nginx, or Cloudflare Tunnel).

To expose the app externally over HTTPS:
1. Point your reverse proxy (e.g. `/gym/*` and `/.well-known/oauth-*` if using OAuth MCP clients) to `http://127.0.0.1:8101`, stripping any subpath prefix and passing the visitor IP in the `X-Client-IP` header.
2. Set `public_url` in `config.toml` (for example `"https://example.com/gym/"`) so invite links and OAuth metadata advertise the external URL.

Requests arriving on `outside_port` automatically receive `Secure` session cookies, per-IP brute-force lockout, and restrictions that keep initial admin setup and backup download/restore limited to the local network (`home_port`).

## Project Layout

| Path | Purpose |
|---|---|
| `serve.py` | Production Waitress server entrypoint (home port, outside port, daily backups) |
| `dev.py` | Local development launcher with isolated `.dev-data/` and sample data |
| `config.toml` | Ports, folders, `public_url`, and GitHub update settings |
| `core/` | Config, SQLite helpers, session/lockout security, accounts/invites/trainers, and backups |
| `app/` | Flask web app, schema/migrations, equipment, plans, sessions, stats, HR, MCP/OAuth, and frontend (`app/static/`) |
| `ops/` | Windows install (`install.ps1`), GitHub zipball updater (`update.ps1`), and health check (`check.py`) |
| `data/` | `accounts.db`, `gym.db`, and `secret.key` (gitignored, never touched by updates) |
| `backups/` | Automatic daily backups (`backups/all/daily-*.zip`) and pre-update backups (gitignored) |
| `logs/` | `serve.log` and `serve.old.log` (gitignored) |
| `tests/` | Automated pytest suite |

## Running Tests

```powershell
.venv\Scripts\python.exe -m pytest -q --tb=short tests/
```
