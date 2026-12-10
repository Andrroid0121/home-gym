# Home Gym

Self-hosted, mobile-first workout tracking web application for Windows built with Python, Flask, Waitress, SQLite, and vanilla JavaScript.

## Screenshots

| Workout Home | Live Session & Plates | Session Heart Rate | Stats & Muscle Balance |
| :---: | :---: | :---: | :---: |
| <img src="docs/screenshots/01-workout-home.png" alt="Workout Home" width="200"> | <img src="docs/screenshots/03-live-workout.png" alt="Live Workout and Plate Calculator" width="200"> | <img src="docs/screenshots/07-session-heart-rate.png" alt="Session Recap Heart Rate and Zones" width="200"> | <img src="docs/screenshots/08-stats-overview.png" alt="Stats Overview and Muscle Balance" width="200"> |

<details>
<summary><strong>View all 16 screenshots</strong> (Live Workouts, History &amp; Recaps, Muscle Balance, Trends, Plans, Equipment &amp; Exercises)</summary>

### Live Workouts
| Workout Home | Active Workout Overview | Live Session & Plates | Circuits & Timed Holds |
| :---: | :---: | :---: | :---: |
| <img src="docs/screenshots/01-workout-home.png" alt="Workout Home" width="200"> | <img src="docs/screenshots/02-workout-overview.png" alt="Active Workout Overview" width="200"> | <img src="docs/screenshots/03-live-workout.png" alt="Live Workout and Plate Calculator" width="200"> | <img src="docs/screenshots/04-live-timed-circuit.png" alt="Circuits and Timed Hold Timer" width="200"> |

### History & Session Recaps
| Calendar & Recent Sessions | Session Recap — Exercises | Session Recap — Heart Rate |
| :---: | :---: | :---: |
| <img src="docs/screenshots/05-history.png" alt="Workout History Calendar" width="200"> | <img src="docs/screenshots/06-session-exercises.png" alt="Session Recap Exercises" width="200"> | <img src="docs/screenshots/07-session-heart-rate.png" alt="Session Recap Heart Rate and Zones" width="200"> |

### Stats & Muscle Balance
| Overview & All | Upper Body | Lower Body | Core |
| :---: | :---: | :---: | :---: |
| <img src="docs/screenshots/08-stats-overview.png" alt="Stats Overview and Muscle Balance" width="200"> | <img src="docs/screenshots/09-stats-muscle-upper.png" alt="Muscle Balance Upper" width="200"> | <img src="docs/screenshots/10-stats-muscle-lower.png" alt="Muscle Balance Lower" width="200"> | <img src="docs/screenshots/11-stats-muscle-core.png" alt="Muscle Balance Core" width="200"> |

### Progress Trends
| Workout Trends | Exercise Trends |
| :---: | :---: |
| <img src="docs/screenshots/12-stats-workout-trends.png" alt="Workout Trends" width="200"> | <img src="docs/screenshots/13-stats-exercise-trends.png" alt="Exercise Trends" width="200"> |

### Plans, Equipment & Exercises
| Multi-Day Workout Plans | Gym Equipment Inventory | Exercise Library |
| :---: | :---: | :---: |
| <img src="docs/screenshots/14-plans.png" alt="Workout Plans" width="200"> | <img src="docs/screenshots/15-equipment.png" alt="Gym Equipment" width="200"> | <img src="docs/screenshots/16-exercises.png" alt="Exercise Library" width="200"> |

</details>

## Features

### Live Workout Tracking
- **Flexible Set Logging:** Supports bilateral lifts, unilateral exercises (separate Left/Right weight & reps), bodyweight movements, and timed/isometric holds (in seconds).
- **Warm-ups, Supersets & Circuits:** Toggle warm-up sets (excluded from working set counts and volume), group 2+ exercises into supersets or circuits with automatic round progression, and add/remove/swap exercises mid-workout.
- **Built-in Training Aids:** Floating rest timer with `+15s`/skip controls, session pause/resume, automatic next-set pre-filling from previous performance, and a **Barbell Plate Calculator** based on your actual bar weights and plate inventory.

### Workout Plans & Equipment Library
- **Single-Day & Multi-Day Splits:** Build custom programs (e.g. Push / Pull / Legs) with per-exercise sets, rep ranges, rest timers, supersets, and automatic next-day rotation when starting a workout.
- **Personal & Shared Gym Plans:** Admins can publish shared Gym Plan templates that any member can copy and customize; completed workouts can also be saved directly as reusable plans.
- **Equipment-Aware Exercise Library:** Configure your exact barbells, bumper/iron plates, dumbbells, bands, pulleys, racks, benches, and attachments. The stock exercise library automatically filters to exercises you can perform with your gear, and admins can add custom exercises with muscle mappings, notes, and form-video URLs.

### History, Stats & Sharing
- **Workout History & Editing:** Browse past sessions by list or calendar, inspect full set-by-set details, retroactively edit past workouts, export all workout data as **CSV**, or generate **shareable PNG summary cards**.
- **Progress Analytics:** Track Personal Records (max weight, estimated 1RM, best set volume, max reps, longest hold), workout-day trends, muscle-group set volume (primary = 1.0x, secondary = 0.5x), and customizable pinned/tracked exercises and workouts.

### Heart Rate Monitor (Web Bluetooth)
- Connect a BLE heart rate chest strap or armband directly in Chrome or Edge (requires HTTPS).
- View live BPM and HR zones during workouts, configure a personal HR profile (age, resting HR, max HR / Tanaka auto-estimate, weight, sex), and record average/max HR, time-in-zone breakdowns, and estimated calories per session.

### Multi-User Accounts, Coaching Mode & Backups
- **Accounts & Invites:** Admin and member roles, direct user creation with one-time temporary passwords, and single-use 7-day invite links.
- **Trainer / Coaching Mode:** Admins can assign trainers to clients; trainers can switch into Coaching Mode (`X-Act-As-User`) to manage plans, view stats, and log live workouts on a client's behalf.
- **Automatic & Manual Backups:** Online-safe daily SQLite backups (last 30 kept), pre-update snapshots, and one-click backup/restore from the Admin panel.

### Built-in AI / MCP Server (`/mcp`)
Home Gym includes a built-in **Streamable HTTP MCP server** so MCP-compatible AI assistants (such as Claude Desktop, Claude Mobile/Web, Cursor, or custom agents) can act as an AI strength coach grounded in your real gym equipment and training log.

- **Two Ways to Connect:**
  - **OAuth 2.1 + PKCE:** Built-in discovery (`/.well-known/oauth-*`) and dynamic client registration for web/mobile MCP clients—sign in with your Home Gym account directly in the browser.
  - **Private Bearer Tokens:** Generate and revoke per-account Connector URLs from **Settings → AI / MCP** (tokens are stored hashed in `accounts.db`).
- **Role-Based Permissions:** Every tool call is scoped to the authenticated user. Admin-only tools are only exposed and callable when connected with an Admin account; trainers can pass `client_username` to read or plan for assigned clients.
- **What an AI Assistant Can Do:**
  - **Know Your Exact Gym:** Inspect your equipment inventory, available dumbbell/plate weights, and filterable exercise library (`list_equipment`, `list_exercises`).
  - **Build & Maintain Workout Plans:** Create, update, copy, or delete single-day and multi-day programs complete with supersets, circuits, rep ranges, and rest periods (`list_plans`, `create_workout_plan`, `update_workout_plan`, `delete_workout_plan`, `download_plan`).
  - **Analyze Training & Recovery:** Review overall stats, personal records, session-by-session exercise progression, and muscle-group set volume (`get_stats_overview`, `get_personal_records`, `get_exercise_progress`, `get_muscle_usage`).
  - **Inspect & Log Workouts:** Read recent workout history, drill into full set-by-set details and notes, check an in-progress live session, or log a completed workout directly (`get_recent_sessions`, `get_session_detail`, `get_active_session`, `log_workout_session`).
  - **Coach Clients (Trainers):** List assigned clients (`list_clients`) and view stats, build plans, or log sessions for them.
  - **Manage the Gym (Admins Only):** Add, update, or remove gym equipment and exercises, publish shared Gym Plans, and assign trainer-client relationships (`add_equipment`, `update_equipment`, `delete_equipment`, `add_exercise`, `update_exercise`, `delete_exercise`, `assign_trainer_client`).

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
