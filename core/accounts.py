"""Accounts, first-run admin setup, login/logout, invite links, and admin user management."""
import re
import secrets
from datetime import datetime, timedelta

from flask import g, jsonify, request, session
from werkzeug.security import check_password_hash, generate_password_hash

from core import config
from core.db import now_iso, upgrade
from core.web import Lockout, is_outside

USERNAME_OK = re.compile(r"^[A-Za-z0-9][A-Za-z0-9 _.'-]{1,38}[A-Za-z0-9.]$")
CODE_CHARS = "23456789ABCDEFGHJKMNPQRSTUVWXYZ"  # no 0/O, 1/I/L mix-ups
INVITE_DAYS = 7
_DUMMY_HASH = generate_password_hash("not-a-real-password")

ACCOUNTS_SCHEMA = """
CREATE TABLE IF NOT EXISTS accounts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT NOT NULL UNIQUE COLLATE NOCASE,
    display_name TEXT NOT NULL,
    pw_hash TEXT NOT NULL,
    pw_version TEXT NOT NULL,
    is_admin INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS invites (
    code TEXT PRIMARY KEY,
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    used_at TEXT,
    used_by TEXT
);
"""


def init_accounts_db(conn):
    upgrade(conn, ACCOUNTS_SCHEMA, ())


def check_new_password(password):
    if len(password or "") < 8:
        return "Use at least 8 characters."
    return None


def generate_temp_password():
    return "-".join("".join(secrets.choice(CODE_CHARS.lower()) for _ in range(4)) for _ in range(3))


def _clean_username(raw):
    return " ".join(str(raw or "").split())


def _user_dict(row):
    return {
        "id": row["id"],
        "username": row["username"],
        "display_name": row["display_name"],
        "admin": bool(row["is_admin"]),
        "created_at": row["created_at"],
    }


def register_account_routes(app, get_adb, *, open_paths, failure_delay=1.0):
    """Mount first-run setup, auth, account password, invite, and admin user routes onto `app`."""
    lockout = Lockout(failure_delay=failure_delay)

    def has_any_account():
        return get_adb().execute("SELECT 1 FROM accounts LIMIT 1").fetchone() is not None

    def current_account():
        aid = session.get("aid")
        if not aid:
            return None
        row = get_adb().execute("SELECT * FROM accounts WHERE id=?", (aid,)).fetchone()
        if row is None or session.get("pwv") != row["pw_version"]:
            return None
        return row

    def sign_in(account_id, pw_version):
        session.clear()
        session.permanent = True
        session["aid"] = account_id
        session["pwv"] = pw_version

    @app.before_request
    def require_sign_in():
        if request.path in open_paths or request.path.startswith("/static/"):
            return None
        g.account = current_account()
        if not g.account:
            return jsonify(error="Please sign in.", login=True), 401
        if request.path.startswith("/api/admin/") and not g.account["is_admin"]:
            return jsonify(error="Only an admin account can do that."), 403
        return None

    @app.get("/api/session")
    def session_info():
        needs_setup = not has_any_account()
        if needs_setup:
            return jsonify(needs_setup=True, signed_in=False, outside=is_outside())
        acct = current_account()
        if not acct:
            return jsonify(needs_setup=False, signed_in=False, outside=is_outside())
        return jsonify(
            needs_setup=False,
            signed_in=True,
            outside=is_outside(),
            user=_user_dict(acct),
        )

    @app.post("/api/setup")
    def initial_setup():
        if is_outside():
            return jsonify(error="Initial admin setup is only allowed on your home network."), 403
        if has_any_account():
            return jsonify(error="Admin account is already set up."), 409
        body = request.get_json(silent=True) or {}
        username = _clean_username(body.get("username"))
        display_name = _clean_username(body.get("display_name")) or username
        password = str(body.get("password") or "")
        if not USERNAME_OK.match(username):
            return jsonify(error="Usernames must be 3-40 letters or numbers (spaces, - _ . ' are OK too)."), 400
        err = check_new_password(password)
        if err:
            return jsonify(error=err), 400
        version = secrets.token_hex(8)
        adb = get_adb()
        cur = adb.execute(
            "INSERT INTO accounts (username, display_name, pw_hash, pw_version, is_admin, created_at) "
            "VALUES (?, ?, ?, ?, 1, ?)",
            (username, display_name, generate_password_hash(password), version, now_iso()),
        )
        adb.commit()
        sign_in(cur.lastrowid, version)
        return jsonify(ok=True), 201

    @app.post("/api/login")
    def login():
        if lockout.locked_out():
            return jsonify(error="Too many wrong tries. Wait 15 minutes and try again."), 429
        body = request.get_json(silent=True) or {}
        username = _clean_username(body.get("username"))
        password = str(body.get("password") or "")
        acct = get_adb().execute(
            "SELECT * FROM accounts WHERE username=? COLLATE NOCASE", (username,)
        ).fetchone()
        if acct is None:
            check_password_hash(_DUMMY_HASH, password)
        elif check_password_hash(acct["pw_hash"], password):
            sign_in(acct["id"], acct["pw_version"])
            return jsonify(ok=True, user=_user_dict(acct))
        lockout.count_failure()
        return jsonify(error="Wrong username or password."), 401

    @app.post("/api/logout")
    def logout():
        session.clear()
        return jsonify(ok=True)

    @app.post("/api/signup")
    def signup():
        if lockout.locked_out():
            return jsonify(error="Too many wrong tries. Wait 15 minutes and try again."), 429
        body = request.get_json(silent=True) or {}
        code = str(body.get("code") or "").strip()
        adb = get_adb()
        inv = adb.execute("SELECT * FROM invites WHERE code=?", (code,)).fetchone() if code else None
        if inv is None or inv["used_at"] or inv["expires_at"] < now_iso():
            lockout.count_failure()
            return jsonify(
                error="This invite link isn't valid. It may have been used already, cancelled, or expired."
            ), 400
        username = _clean_username(body.get("username"))
        display_name = _clean_username(body.get("display_name")) or username
        password = str(body.get("password") or "")
        if not USERNAME_OK.match(username):
            return jsonify(error="Usernames must be 3-40 letters or numbers (spaces, - _ . ' are OK too)."), 400
        if adb.execute("SELECT 1 FROM accounts WHERE username=? COLLATE NOCASE", (username,)).fetchone():
            return jsonify(error="That username is already taken. Try another."), 400
        err = check_new_password(password)
        if err:
            return jsonify(error=err), 400
        version = secrets.token_hex(8)
        now = now_iso()
        cur = adb.execute(
            "INSERT INTO accounts (username, display_name, pw_hash, pw_version, is_admin, created_at) "
            "VALUES (?, ?, ?, ?, 0, ?)",
            (username, display_name, generate_password_hash(password), version, now),
        )
        adb.execute("UPDATE invites SET used_at=?, used_by=? WHERE code=?", (now, username, code))
        adb.commit()
        sign_in(cur.lastrowid, version)
        return jsonify(ok=True), 201

    @app.post("/api/account/password")
    def change_password():
        body = request.get_json(silent=True) or {}
        acct = g.account
        if not check_password_hash(acct["pw_hash"], str(body.get("current") or "")):
            return jsonify(error="Your current password isn't right."), 400
        password = str(body.get("password") or "")
        err = check_new_password(password)
        if err:
            return jsonify(error=err), 400
        version = secrets.token_hex(8)
        adb = get_adb()
        adb.execute(
            "UPDATE accounts SET pw_hash=?, pw_version=? WHERE id=?",
            (generate_password_hash(password), version, acct["id"]),
        )
        adb.commit()
        sign_in(acct["id"], version)
        return jsonify(ok=True)

    # --- Admin user management ---

    @app.get("/api/admin/users")
    def list_users():
        rows = get_adb().execute(
            "SELECT id, username, display_name, is_admin, created_at FROM accounts "
            "ORDER BY is_admin DESC, username COLLATE NOCASE ASC"
        ).fetchall()
        return jsonify([_user_dict(r) for r in rows])

    @app.post("/api/admin/users")
    def create_user():
        body = request.get_json(silent=True) or {}
        username = _clean_username(body.get("username"))
        display_name = _clean_username(body.get("display_name")) or username
        raw_pw = str(body.get("password") or "")
        generated = False
        if not USERNAME_OK.match(username):
            return jsonify(error="Usernames must be 3-40 letters or numbers (spaces, - _ . ' are OK too)."), 400
        adb = get_adb()
        if adb.execute("SELECT 1 FROM accounts WHERE username=? COLLATE NOCASE", (username,)).fetchone():
            return jsonify(error="That username is already taken."), 400
        if raw_pw:
            err = check_new_password(raw_pw)
            if err:
                return jsonify(error=err), 400
            password = raw_pw
        else:
            password = generate_temp_password()
            generated = True
        version = secrets.token_hex(8)
        cur = adb.execute(
            "INSERT INTO accounts (username, display_name, pw_hash, pw_version, is_admin, created_at) "
            "VALUES (?, ?, ?, ?, 0, ?)",
            (username, display_name, generate_password_hash(password), version, now_iso()),
        )
        adb.commit()
        row = adb.execute("SELECT * FROM accounts WHERE id=?", (cur.lastrowid,)).fetchone()
        return jsonify(user=_user_dict(row), password=password if generated else None), 201

    @app.post("/api/admin/users/<int:uid>/reset-password")
    def reset_user_password(uid):
        adb = get_adb()
        acct = adb.execute("SELECT * FROM accounts WHERE id=?", (uid,)).fetchone()
        if acct is None:
            return jsonify(error="User not found."), 404
        if acct["is_admin"]:
            return jsonify(error="Change your own password under Settings -> Account instead."), 400
        temp = generate_temp_password()
        adb.execute(
            "UPDATE accounts SET pw_hash=?, pw_version=? WHERE id=?",
            (generate_password_hash(temp), secrets.token_hex(8), uid),
        )
        adb.commit()
        return jsonify(password=temp)

    @app.delete("/api/admin/users/<int:uid>")
    def delete_user(uid):
        adb = get_adb()
        acct = adb.execute("SELECT * FROM accounts WHERE id=?", (uid,)).fetchone()
        if acct is None:
            return jsonify(error="User not found."), 404
        if acct["is_admin"]:
            return jsonify(error="The admin account can't be removed."), 400
        adb.execute("DELETE FROM accounts WHERE id=?", (uid,))
        adb.commit()
        return "", 204

    # --- Admin invite links ---

    @app.get("/api/admin/invites")
    def list_invites():
        rows = get_adb().execute(
            "SELECT code, created_at, expires_at FROM invites "
            "WHERE used_at IS NULL AND expires_at > ? ORDER BY created_at DESC",
            (now_iso(),),
        ).fetchall()
        return jsonify(invites=[dict(r) for r in rows], public_url=config.public_url())

    @app.post("/api/admin/invites")
    def create_invite():
        code = secrets.token_urlsafe(18)
        now = now_iso()
        expires = (datetime.now() + timedelta(days=INVITE_DAYS)).isoformat(timespec="seconds")
        adb = get_adb()
        adb.execute(
            "INSERT INTO invites (code, created_at, expires_at) VALUES (?, ?, ?)",
            (code, now, expires),
        )
        adb.commit()
        return jsonify(code=code, expires_at=expires, public_url=config.public_url()), 201

    @app.delete("/api/admin/invites/<code>")
    def cancel_invite(code):
        adb = get_adb()
        adb.execute("DELETE FROM invites WHERE code=? AND used_at IS NULL", (code,))
        adb.commit()
        return "", 204

    return {
        "current_account": current_account,
        "lockout": lockout,
    }
