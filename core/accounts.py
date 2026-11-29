"""Accounts, first-run admin setup, login/logout, invites, trainer-client coaching, and MCP tokens."""
import hashlib
import re
import secrets
from datetime import datetime, timedelta

from flask import g, jsonify, request, session
from werkzeug.security import check_password_hash, generate_password_hash

from core import config
from core.db import now_iso, run_script, upgrade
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
    is_trainer INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS invites (
    code TEXT PRIMARY KEY,
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    used_at TEXT,
    used_by TEXT
);
CREATE TABLE IF NOT EXISTS trainer_clients (
    trainer_id INTEGER NOT NULL,
    client_id INTEGER NOT NULL,
    created_at TEXT NOT NULL,
    PRIMARY KEY (trainer_id, client_id)
);
CREATE TABLE IF NOT EXISTS mcp_tokens (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    account_id INTEGER NOT NULL,
    label TEXT NOT NULL,
    token_hash TEXT NOT NULL UNIQUE,
    token_prefix TEXT NOT NULL,
    created_at TEXT NOT NULL,
    last_used_at TEXT
);
CREATE TABLE IF NOT EXISTS oauth_clients (
    client_id TEXT PRIMARY KEY,
    client_name TEXT NOT NULL DEFAULT 'MCP Client',
    redirect_uris_json TEXT NOT NULL DEFAULT '[]',
    created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS oauth_codes (
    code_hash TEXT PRIMARY KEY,
    client_id TEXT NOT NULL,
    account_id INTEGER NOT NULL,
    redirect_uri TEXT NOT NULL,
    code_challenge TEXT NOT NULL,
    code_challenge_method TEXT NOT NULL DEFAULT 'S256',
    expires_at TEXT NOT NULL,
    used INTEGER NOT NULL DEFAULT 0
);
"""


def _step_1_trainers_and_mcp(conn):
    cols = {r[1] for r in conn.execute("PRAGMA table_info(accounts)").fetchall()}
    if "is_trainer" not in cols:
        conn.execute("ALTER TABLE accounts ADD COLUMN is_trainer INTEGER NOT NULL DEFAULT 0")
    run_script(
        conn,
        """
        CREATE TABLE IF NOT EXISTS trainer_clients (
            trainer_id INTEGER NOT NULL,
            client_id INTEGER NOT NULL,
            created_at TEXT NOT NULL,
            PRIMARY KEY (trainer_id, client_id)
        );
        CREATE TABLE IF NOT EXISTS mcp_tokens (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            account_id INTEGER NOT NULL,
            label TEXT NOT NULL,
            token_hash TEXT NOT NULL UNIQUE,
            token_prefix TEXT NOT NULL,
            created_at TEXT NOT NULL,
            last_used_at TEXT
        );
        """,
    )


def _step_2_oauth(conn):
    run_script(
        conn,
        """
        CREATE TABLE IF NOT EXISTS oauth_clients (
            client_id TEXT PRIMARY KEY,
            client_name TEXT NOT NULL DEFAULT 'MCP Client',
            redirect_uris_json TEXT NOT NULL DEFAULT '[]',
            created_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS oauth_codes (
            code_hash TEXT PRIMARY KEY,
            client_id TEXT NOT NULL,
            account_id INTEGER NOT NULL,
            redirect_uri TEXT NOT NULL,
            code_challenge TEXT NOT NULL,
            code_challenge_method TEXT NOT NULL DEFAULT 'S256',
            expires_at TEXT NOT NULL,
            used INTEGER NOT NULL DEFAULT 0
        );
        """,
    )


ACCOUNTS_STEPS = (_step_1_trainers_and_mcp, _step_2_oauth)


def init_accounts_db(conn):
    upgrade(conn, ACCOUNTS_SCHEMA, ACCOUNTS_STEPS)


def check_new_password(password):
    if len(password or "") < 8:
        return "Use at least 8 characters."
    return None


def generate_temp_password():
    return "-".join("".join(secrets.choice(CODE_CHARS.lower()) for _ in range(4)) for _ in range(3))


def generate_mcp_token():
    return "hg_mcp_" + secrets.token_urlsafe(32)


def hash_mcp_token(token):
    return hashlib.sha256(str(token or "").encode("utf-8")).hexdigest()


def mcp_token_prefix(token):
    t = str(token or "")
    return (t[:13] + "...") if len(t) > 13 else t


def lookup_mcp_account(adb, raw_token):
    """Validate a Bearer MCP token and return the associated account row, updating last_used_at."""
    if not raw_token:
        return None
    h = hash_mcp_token(raw_token)
    row = adb.execute(
        "SELECT t.id AS token_id, a.* FROM mcp_tokens t "
        "JOIN accounts a ON a.id = t.account_id WHERE t.token_hash = ?",
        (h,),
    ).fetchone()
    if row is None:
        return None
    adb.execute("UPDATE mcp_tokens SET last_used_at=? WHERE id=?", (now_iso(), row["token_id"]))
    adb.commit()
    return row


def _clean_username(raw):
    return " ".join(str(raw or "").split())


def _user_dict(row, client_ids=None):
    d = {
        "id": row["id"],
        "username": row["username"],
        "display_name": row["display_name"],
        "admin": bool(row["is_admin"]),
        "is_trainer": bool(row["is_trainer"]),
        "created_at": row["created_at"],
    }
    if client_ids is not None:
        d["client_ids"] = list(client_ids)
    return d


def _mcp_token_row(r):
    return {
        "id": r["id"],
        "label": r["label"],
        "prefix": r["token_prefix"],
        "created_at": r["created_at"],
        "last_used_at": r["last_used_at"],
    }


def _mcp_endpoint_url():
    pub = config.public_url()
    if pub:
        return pub.rstrip("/") + "/mcp"
    return request.url_root.rstrip("/") + "/mcp"


def get_trainer_clients(adb, trainer_id):
    rows = adb.execute(
        "SELECT a.id, a.username, a.display_name FROM trainer_clients tc "
        "JOIN accounts a ON a.id = tc.client_id "
        "WHERE tc.trainer_id = ? ORDER BY a.username COLLATE NOCASE ASC",
        (trainer_id,),
    ).fetchall()
    return [{"id": r["id"], "username": r["username"], "display_name": r["display_name"]} for r in rows]


def can_act_for_user(adb, actor_row, target_user_id):
    if int(target_user_id) == int(actor_row["id"]):
        return True
    if not (actor_row["is_trainer"] or actor_row["is_admin"]):
        return False
    hit = adb.execute(
        "SELECT 1 FROM trainer_clients WHERE trainer_id=? AND client_id=?",
        (actor_row["id"], int(target_user_id)),
    ).fetchone()
    return hit is not None


def resolve_target_user(adb):
    """Resolve target user ID from X-Act-As-User header (or user_id query param) for Trainer Coaching Mode.

    Returns (target_user_id, actor_user_id, error_response_or_None).
    """
    actor = g.account
    raw = request.headers.get("X-Act-As-User") or request.args.get("user_id")
    if not raw:
        return int(actor["id"]), int(actor["id"]), None
    try:
        target_id = int(raw)
    except (TypeError, ValueError):
        return None, None, (jsonify(error="Invalid user id."), 400)
    if target_id == int(actor["id"]):
        return target_id, int(actor["id"]), None
    if not can_act_for_user(adb, actor, target_id):
        return None, None, (jsonify(error="You are not assigned as a trainer for that user."), 403)
    return target_id, int(actor["id"]), None


def register_account_routes(app, get_adb, *, open_paths, failure_delay=1.0):
    """Mount first-run setup, auth, account password, trainer, MCP tokens, and admin routes onto `app`."""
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
        if (
            request.path in open_paths
            or request.path.startswith("/static/")
            or request.path.startswith("/mcp/")
            or request.path.startswith("/.well-known/")
            or request.path.startswith("/oauth/")
        ):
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
        clients = get_trainer_clients(get_adb(), acct["id"]) if (acct["is_trainer"] or acct["is_admin"]) else []
        return jsonify(
            needs_setup=False,
            signed_in=True,
            outside=is_outside(),
            user=_user_dict(acct),
            clients=clients,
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
            "INSERT INTO accounts (username, display_name, pw_hash, pw_version, is_admin, is_trainer, created_at) "
            "VALUES (?, ?, ?, ?, 1, 1, ?)",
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
            "INSERT INTO accounts (username, display_name, pw_hash, pw_version, is_admin, is_trainer, created_at) "
            "VALUES (?, ?, ?, ?, 0, 0, ?)",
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

    # --- Account MCP tokens ---

    @app.get("/api/account/mcp")
    def account_mcp_info():
        rows = get_adb().execute(
            "SELECT id, label, token_prefix, created_at, last_used_at FROM mcp_tokens "
            "WHERE account_id=? ORDER BY id DESC",
            (g.account["id"],),
        ).fetchall()
        return jsonify(
            mcp_url=_mcp_endpoint_url(),
            outside_configured=bool(config.public_url()),
            tokens=[_mcp_token_row(r) for r in rows],
        )

    @app.post("/api/account/mcp/tokens")
    def create_mcp_token():
        body = request.get_json(silent=True) or {}
        label = " ".join(str(body.get("label") or "").split())[:40]
        if not label:
            return jsonify(error="Enter a name for this assistant (for example Claude or Gemini)."), 400
        secret = generate_mcp_token()
        adb = get_adb()
        cur = adb.execute(
            "INSERT INTO mcp_tokens (account_id, label, token_hash, token_prefix, created_at) "
            "VALUES (?, ?, ?, ?, ?)",
            (g.account["id"], label, hash_mcp_token(secret), mcp_token_prefix(secret), now_iso()),
        )
        adb.commit()
        row = adb.execute(
            "SELECT id, label, token_prefix, created_at, last_used_at FROM mcp_tokens WHERE id=?",
            (cur.lastrowid,),
        ).fetchone()
        return jsonify(token=_mcp_token_row(row), secret=secret), 201

    @app.delete("/api/account/mcp/tokens/<int:token_id>")
    def revoke_mcp_token(token_id):
        adb = get_adb()
        adb.execute("DELETE FROM mcp_tokens WHERE id=? AND account_id=?", (token_id, g.account["id"]))
        adb.commit()
        return "", 204

    # --- Admin user & trainer management ---

    @app.get("/api/admin/users")
    def list_users():
        adb = get_adb()
        rows = adb.execute(
            "SELECT id, username, display_name, is_admin, is_trainer, created_at FROM accounts "
            "ORDER BY is_admin DESC, username COLLATE NOCASE ASC"
        ).fetchall()
        tc_rows = adb.execute("SELECT trainer_id, client_id FROM trainer_clients").fetchall()
        by_trainer = {}
        for r in tc_rows:
            by_trainer.setdefault(r["trainer_id"], []).append(r["client_id"])
        return jsonify([_user_dict(r, client_ids=by_trainer.get(r["id"], [])) for r in rows])

    @app.post("/api/admin/users")
    def create_user():
        body = request.get_json(silent=True) or {}
        username = _clean_username(body.get("username"))
        display_name = _clean_username(body.get("display_name")) or username
        is_trainer = 1 if body.get("is_trainer") else 0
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
            "INSERT INTO accounts (username, display_name, pw_hash, pw_version, is_admin, is_trainer, created_at) "
            "VALUES (?, ?, ?, ?, 0, ?, ?)",
            (username, display_name, generate_password_hash(password), version, is_trainer, now_iso()),
        )
        adb.commit()
        row = adb.execute("SELECT * FROM accounts WHERE id=?", (cur.lastrowid,)).fetchone()
        return jsonify(user=_user_dict(row, client_ids=[]), password=password if generated else None), 201

    @app.post("/api/admin/users/<int:uid>/trainer")
    def set_user_trainer(uid):
        adb = get_adb()
        acct = adb.execute("SELECT * FROM accounts WHERE id=?", (uid,)).fetchone()
        if acct is None:
            return jsonify(error="User not found."), 404
        body = request.get_json(silent=True) or {}
        flag = 1 if body.get("is_trainer") else 0
        adb.execute("UPDATE accounts SET is_trainer=? WHERE id=?", (flag, uid))
        if not flag:
            adb.execute("DELETE FROM trainer_clients WHERE trainer_id=?", (uid,))
        adb.commit()
        row = adb.execute("SELECT * FROM accounts WHERE id=?", (uid,)).fetchone()
        cids = [r["client_id"] for r in adb.execute("SELECT client_id FROM trainer_clients WHERE trainer_id=?", (uid,))]
        return jsonify(user=_user_dict(row, client_ids=cids))

    @app.put("/api/admin/trainers/<int:tid>/clients")
    def set_trainer_clients(tid):
        adb = get_adb()
        trainer = adb.execute("SELECT * FROM accounts WHERE id=?", (tid,)).fetchone()
        if trainer is None:
            return jsonify(error="Trainer not found."), 404
        body = request.get_json(silent=True) or {}
        raw_ids = body.get("client_ids") or []
        if not isinstance(raw_ids, list):
            return jsonify(error="client_ids must be a list."), 400
        clean_ids = []
        for cid in raw_ids:
            try:
                val = int(cid)
            except (TypeError, ValueError):
                continue
            if val == tid:
                continue
            if adb.execute("SELECT 1 FROM accounts WHERE id=?", (val,)).fetchone():
                if val not in clean_ids:
                    clean_ids.append(val)
        # Ensure trainer flag is enabled if assigning clients
        if clean_ids and not trainer["is_trainer"]:
            adb.execute("UPDATE accounts SET is_trainer=1 WHERE id=?", (tid,))
        adb.execute("DELETE FROM trainer_clients WHERE trainer_id=?", (tid,))
        now = now_iso()
        for cid in clean_ids:
            adb.execute(
                "INSERT INTO trainer_clients (trainer_id, client_id, created_at) VALUES (?, ?, ?)",
                (tid, cid, now),
            )
        adb.commit()
        return jsonify(ok=True, trainer_id=tid, client_ids=clean_ids)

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
        adb.execute("DELETE FROM trainer_clients WHERE trainer_id=? OR client_id=?", (uid, uid))
        adb.execute("DELETE FROM mcp_tokens WHERE account_id=?", (uid,))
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
