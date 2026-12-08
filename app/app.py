"""Home Gym Flask application factory."""
import os
import re

from flask import Flask, Response, jsonify, send_from_directory

from app.database import close_dbs, get_adb, setup_databases
from app.gym_equipment import register_equipment_routes
from app.hr import register_hr_routes
from app.mcp import register_mcp_routes
from app.oauth import register_oauth_routes
from app.plans import register_plan_routes
from app.sessions import register_session_routes
from app.stats import register_stats_routes
from core import config
from core.accounts import register_account_routes
from core.backups import register_backup_routes
from core.web import set_up_sessions

STATIC_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "static")

OPEN_PATHS = {
    "/",
    "/manifest.webmanifest",
    "/api/health",
    "/api/session",
    "/api/setup",
    "/api/login",
    "/api/logout",
    "/api/signup",
    "/mcp",
}


def create_app(*, failure_delay=1.0):
    """Build and configure the Home Gym Flask app."""
    flask_app = Flask(__name__, static_folder=STATIC_DIR, static_url_path="/static")
    flask_app.config["SEND_FILE_MAX_AGE_DEFAULT"] = 0

    secret = setup_databases()
    set_up_sessions(
        flask_app,
        cookie_name="home_gym_session",
        outside_port=config.outside_port(),
        secret=secret,
    )

    flask_app.teardown_appcontext(close_dbs)
    acct_ctx = register_account_routes(
        flask_app,
        get_adb,
        open_paths=OPEN_PATHS,
        failure_delay=failure_delay,
    )
    flask_app.extensions["accounts"] = acct_ctx
    register_backup_routes(flask_app)
    register_equipment_routes(flask_app)
    register_hr_routes(flask_app)
    register_plan_routes(flask_app)
    register_session_routes(flask_app)
    register_stats_routes(flask_app)
    register_mcp_routes(flask_app)
    register_oauth_routes(flask_app)

    _ASSET_RE = re.compile(r'((?:href|src)=")(static/[^"?]+)(")')

    def _bust_asset(m):
        rel = m.group(2)[len("static/"):]
        full = os.path.join(STATIC_DIR, *rel.split("/"))
        try:
            ver = int(os.path.getmtime(full))
        except OSError:
            ver = 0
        return f"{m.group(1)}{m.group(2)}?v={ver}{m.group(3)}"

    @flask_app.get("/")
    def index():
        with open(os.path.join(STATIC_DIR, "index.html"), encoding="utf-8") as f:
            html = _ASSET_RE.sub(_bust_asset, f.read())
        return Response(
            html,
            mimetype="text/html; charset=utf-8",
            headers={"Cache-Control": "no-cache"},
        )

    @flask_app.get("/manifest.webmanifest")
    def manifest():
        return send_from_directory(
            STATIC_DIR,
            "manifest.webmanifest",
            mimetype="application/manifest+json",
        )

    @flask_app.get("/api/health")
    def health():
        return jsonify(ok=True, app="Home Gym")

    return flask_app
