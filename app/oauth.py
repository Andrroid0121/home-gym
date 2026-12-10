"""Self-contained OAuth 2.1 + PKCE server for Home Gym MCP (scoped under /gym/).

Lets Claude Mobile / Claude.ai connect to Home Gym using a user's own Home Gym
account without colliding with any other app on the same domain.
"""
import base64
import hashlib
import html
import json
import secrets
from datetime import datetime, timedelta, timezone
from urllib.parse import urlencode

from flask import jsonify, redirect, request, session
from werkzeug.security import check_password_hash

from app.database import get_adb
from core import config
from core.accounts import (
    generate_mcp_token,
    hash_mcp_token,
    mcp_token_prefix,
)
from core.db import now_iso


def external_base_url():
    """Return external base URL without trailing slash (e.g. https://example.com/gym)."""
    pub = config.public_url()
    if pub:
        return pub.rstrip("/")
    return request.url_root.rstrip("/")


def _cors(resp):
    resp.headers["Access-Control-Allow-Origin"] = "*"
    resp.headers["Access-Control-Allow-Headers"] = "Authorization, Content-Type, MCP-Protocol-Version"
    resp.headers["Access-Control-Allow-Methods"] = "GET, POST, OPTIONS"
    return resp


def _pkce_verify(code_verifier, code_challenge, method):
    if not code_verifier or not code_challenge:
        return False
    if (method or "S256").upper() != "S256":
        return False
    digest = hashlib.sha256(code_verifier.encode("ascii")).digest()
    calc = base64.urlsafe_b64encode(digest).rstrip(b"=").decode("ascii")
    return secrets.compare_digest(calc, code_challenge)


def _render_authorize_page(*, client_name, params, signed_in_user=None, error=""):
    app_name = html.escape(config.app_name())
    hidden_inputs = "\n".join(
        f'<input type="hidden" name="{html.escape(k)}" value="{html.escape(str(v))}">'
        for k, v in params.items()
        if v is not None
    )
    err_html = f'<div class="err">{html.escape(error)}</div>' if error else ""
    if signed_in_user:
        form_html = f"""
        <p class="sub">Signed in as <strong>{html.escape(signed_in_user)}</strong>.</p>
        <p class="sub">Allow <strong>{html.escape(client_name)}</strong> to access your {app_name} workouts, plans, and gym data?</p>
        {err_html}
        <form method="POST">
          {hidden_inputs}
          <input type="hidden" name="action" value="allow_session">
          <button class="btn primary" type="submit">Continue as {html.escape(signed_in_user)}</button>
        </form>
        <details class="switch-box">
          <summary>Sign in with a different {app_name} account</summary>
          <form method="POST" style="margin-top:12px">
            {hidden_inputs}
            <input type="hidden" name="action" value="login">
            <label class="field"><span>Username</span><input name="username" required autocomplete="username" autocapitalize="off"></label>
            <label class="field"><span>Password</span><input name="password" type="password" required autocomplete="current-password"></label>
            <button class="btn primary" type="submit">Sign In &amp; Connect</button>
          </form>
        </details>
        """
    else:
        form_html = f"""
        <p class="sub">Sign in with your {app_name} account to connect <strong>{html.escape(client_name)}</strong>.</p>
        {err_html}
        <form method="POST">
          {hidden_inputs}
          <input type="hidden" name="action" value="login">
          <label class="field"><span>Username</span><input name="username" required autocomplete="username" autocapitalize="off" autofocus></label>
          <label class="field"><span>Password</span><input name="password" type="password" required autocomplete="current-password"></label>
          <button class="btn primary" type="submit">Sign In &amp; Connect</button>
        </form>
        """
    return f"""<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Connect to {app_name}</title>
  <style>
    * {{ box-sizing: border-box; }}
    body {{
      margin: 0; min-height: 100svh; display: flex; align-items: center; justify-content: center;
      padding: 20px; background: #0d1117; color: #e6edf3;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    }}
    .card {{
      width: 100%; max-width: 400px; background: #161b22; border: 1px solid #30363d;
      border-radius: 14px; padding: 24px;
    }}
    h1 {{ margin: 0 0 8px; font-size: 1.35rem; }}
    .sub {{ color: #8b949e; font-size: 0.92rem; margin: 0 0 16px; line-height: 1.45; }}
    .sub strong {{ color: #e6edf3; }}
    .field {{ display: flex; flex-direction: column; gap: 6px; margin-bottom: 12px; }}
    .field span {{ font-size: 0.82rem; color: #8b949e; }}
    input {{
      width: 100%; height: 42px; padding: 0 12px; border-radius: 8px;
      border: 1px solid #30363d; background: #0d1117; color: #e6edf3; font-size: 1rem;
    }}
    .btn {{
      width: 100%; height: 42px; border-radius: 8px; border: none; font-size: 0.95rem;
      font-weight: 600; cursor: pointer;
    }}
    .btn.primary {{ background: #22c55e; color: #052e16; }}
    .err {{ color: #fca5a5; font-size: 0.86rem; margin-bottom: 12px; }}
    .switch-box {{ margin-top: 16px; color: #8b949e; font-size: 0.86rem; }}
    .switch-box summary {{ cursor: pointer; }}
  </style>
</head>
<body>
  <div class="card">
    <h1>Connect to {app_name}</h1>
    {form_html}
  </div>
</body>
</html>"""


def register_oauth_routes(app):
    @app.route("/.well-known/oauth-protected-resource", methods=["GET", "OPTIONS"])
    @app.route("/.well-known/oauth-protected-resource/<path:subpath>", methods=["GET", "OPTIONS"])
    def oauth_protected_resource(subpath=None):
        if request.method == "OPTIONS":
            return _cors(app.make_response(("", 204)))
        base = external_base_url()
        return _cors(
            app.make_response(
                jsonify(
                    resource=f"{base}/mcp",
                    authorization_servers=[base],
                    bearer_methods_supported=["header"],
                )
            )
        )

    @app.route("/.well-known/oauth-authorization-server", methods=["GET", "OPTIONS"])
    @app.route("/.well-known/oauth-authorization-server/<path:subpath>", methods=["GET", "OPTIONS"])
    def oauth_authorization_server(subpath=None):
        if request.method == "OPTIONS":
            return _cors(app.make_response(("", 204)))
        base = external_base_url()
        return _cors(
            app.make_response(
                jsonify(
                    issuer=base,
                    authorization_endpoint=f"{base}/oauth/authorize",
                    token_endpoint=f"{base}/oauth/token",
                    registration_endpoint=f"{base}/oauth/register",
                    response_types_supported=["code"],
                    grant_types_supported=["authorization_code", "refresh_token"],
                    code_challenge_methods_supported=["S256"],
                    token_endpoint_auth_methods_supported=["none", "client_secret_post"],
                )
            )
        )

    @app.route("/oauth/register", methods=["POST", "OPTIONS"])
    def oauth_register():
        if request.method == "OPTIONS":
            return _cors(app.make_response(("", 204)))
        body = request.get_json(silent=True) or {}
        redirect_uris = body.get("redirect_uris") or []
        if not isinstance(redirect_uris, list) or not redirect_uris:
            return _cors(app.make_response((jsonify(error="invalid_client_metadata", error_description="redirect_uris required"), 400)))
        client_name = str(body.get("client_name") or "MCP Client").strip()[:80] or "MCP Client"
        client_id = "hg_cli_" + secrets.token_urlsafe(18)
        adb = get_adb()
        adb.execute(
            "INSERT INTO oauth_clients (client_id, client_name, redirect_uris_json, created_at) VALUES (?, ?, ?, ?)",
            (client_id, client_name, json.dumps([str(u) for u in redirect_uris]), now_iso()),
        )
        adb.commit()
        return _cors(
            app.make_response(
                (
                    jsonify(
                        client_id=client_id,
                        client_name=client_name,
                        redirect_uris=redirect_uris,
                        grant_types=["authorization_code", "refresh_token"],
                        response_types=["code"],
                        token_endpoint_auth_method="none",
                    ),
                    201,
                )
            )
        )

    @app.route("/oauth/authorize", methods=["GET", "POST"])
    def oauth_authorize():
        src = request.form if request.method == "POST" else request.args
        client_id = (src.get("client_id") or "").strip()
        redirect_uri = (src.get("redirect_uri") or "").strip()
        response_type = (src.get("response_type") or "code").strip()
        state = src.get("state") or ""
        code_challenge = (src.get("code_challenge") or "").strip()
        code_challenge_method = (src.get("code_challenge_method") or "S256").strip()

        if response_type != "code" or not client_id or not redirect_uri or not code_challenge:
            return "Invalid OAuth authorization request.", 400

        adb = get_adb()
        client = adb.execute("SELECT * FROM oauth_clients WHERE client_id=?", (client_id,)).fetchone()
        if not client:
            return "Unknown OAuth client.", 400
        allowed_uris = json.loads(client["redirect_uris_json"] or "[]")
        if redirect_uri not in allowed_uris:
            return "Invalid redirect_uri.", 400

        params = {
            "client_id": client_id,
            "redirect_uri": redirect_uri,
            "response_type": response_type,
            "state": state,
            "code_challenge": code_challenge,
            "code_challenge_method": code_challenge_method,
        }
        aid = session.get("aid")
        sess_acct = adb.execute("SELECT * FROM accounts WHERE id=?", (aid,)).fetchone() if aid else None

        if request.method == "GET":
            return _render_authorize_page(
                client_name=client["client_name"],
                params=params,
                signed_in_user=sess_acct["display_name"] if sess_acct else None,
            )

        action = request.form.get("action") or "login"
        acct = None
        if action == "allow_session" and sess_acct:
            acct = sess_acct
        else:
            username = (request.form.get("username") or "").strip()
            password = request.form.get("password") or ""
            row = adb.execute("SELECT * FROM accounts WHERE username=? COLLATE NOCASE", (username,)).fetchone()
            if not row or not check_password_hash(row["pw_hash"], password):
                return _render_authorize_page(
                    client_name=client["client_name"],
                    params=params,
                    signed_in_user=sess_acct["display_name"] if sess_acct else None,
                    error=f"Invalid {config.app_name()} username or password.",
                ), 401
            acct = row

        raw_code = "hg_code_" + secrets.token_urlsafe(32)
        expires_at = (datetime.now(timezone.utc) + timedelta(minutes=5)).strftime("%Y-%m-%dT%H:%M:%SZ")
        adb.execute(
            "INSERT INTO oauth_codes (code_hash, client_id, account_id, redirect_uri, code_challenge, code_challenge_method, expires_at, used) "
            "VALUES (?, ?, ?, ?, ?, ?, ?, 0)",
            (
                hash_mcp_token(raw_code),
                client_id,
                acct["id"],
                redirect_uri,
                code_challenge,
                code_challenge_method,
                expires_at,
            ),
        )
        adb.commit()
        q = {"code": raw_code}
        if state:
            q["state"] = state
        sep = "&" if "?" in redirect_uri else "?"
        return redirect(f"{redirect_uri}{sep}{urlencode(q)}")

    @app.route("/oauth/token", methods=["POST", "OPTIONS"])
    def oauth_token():
        if request.method == "OPTIONS":
            return _cors(app.make_response(("", 204)))
        data = request.get_json(silent=True) if request.is_json else request.form
        data = data or {}
        grant_type = (data.get("grant_type") or "").strip()
        adb = get_adb()

        if grant_type == "authorization_code":
            code = (data.get("code") or "").strip()
            client_id = (data.get("client_id") or "").strip()
            redirect_uri = (data.get("redirect_uri") or "").strip()
            code_verifier = (data.get("code_verifier") or "").strip()
            row = adb.execute("SELECT * FROM oauth_codes WHERE code_hash=?", (hash_mcp_token(code),)).fetchone()
            if (
                not row
                or row["used"]
                or row["client_id"] != client_id
                or row["redirect_uri"] != redirect_uri
                or row["expires_at"] < now_iso()
                or not _pkce_verify(code_verifier, row["code_challenge"], row["code_challenge_method"])
            ):
                return _cors(app.make_response((jsonify(error="invalid_grant"), 400)))

            adb.execute("UPDATE oauth_codes SET used=1 WHERE code_hash=?", (row["code_hash"],))
            client = adb.execute("SELECT client_name FROM oauth_clients WHERE client_id=?", (client_id,)).fetchone()
            label = f"{(client['client_name'] if client else 'MCP')} (OAuth)"[:40]
            raw_token = generate_mcp_token()
            adb.execute(
                "INSERT INTO mcp_tokens (account_id, label, token_hash, token_prefix, created_at) VALUES (?, ?, ?, ?, ?)",
                (row["account_id"], label, hash_mcp_token(raw_token), mcp_token_prefix(raw_token), now_iso()),
            )
            adb.commit()
            return _cors(
                app.make_response(
                    jsonify(
                        access_token=raw_token,
                        token_type="Bearer",
                        expires_in=31536000,
                        refresh_token=raw_token,
                    )
                )
            )

        if grant_type == "refresh_token":
            ref = (data.get("refresh_token") or "").strip()
            tok = adb.execute("SELECT * FROM mcp_tokens WHERE token_hash=?", (hash_mcp_token(ref),)).fetchone()
            if not tok:
                return _cors(app.make_response((jsonify(error="invalid_grant"), 400)))
            return _cors(
                app.make_response(
                    jsonify(
                        access_token=ref,
                        token_type="Bearer",
                        expires_in=31536000,
                        refresh_token=ref,
                    )
                )
            )

        return _cors(app.make_response((jsonify(error="unsupported_grant_type"), 400)))
