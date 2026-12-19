"""Foundation tests for Home Gym: setup, auth, admin/user roles, invites, lockout, outside port, and backups."""
import os
import sqlite3
import subprocess
import sys

import pytest

from app.app import create_app
from core import backups, config


@pytest.fixture()
def app_ctx(tmp_path, monkeypatch):
    data_dir = tmp_path / "data"
    backup_dir = tmp_path / "backups"
    logs_dir = tmp_path / "logs"
    monkeypatch.setenv("GYM_DATA_DIR", str(data_dir))
    monkeypatch.setenv("BACKUP_DIR", str(backup_dir))
    monkeypatch.setenv("LOGS_DIR", str(logs_dir))
    monkeypatch.setenv("GYM_HOME_PORT", "8100")
    monkeypatch.setenv("GYM_OUTSIDE_PORT", "8101")
    monkeypatch.delenv("PUBLIC_URL", raising=False)

    flask_app = create_app(failure_delay=0.0)
    flask_app.config["TESTING"] = True
    return flask_app


def _setup_admin(client, username="Admin", password="password123"):
    res = client.post("/api/setup", json={"username": username, "password": password})
    assert res.status_code == 201
    return res


def test_health_and_check_ports(app_ctx):
    client = app_ctx.test_client()
    r = client.get("/api/health")
    assert r.status_code == 200
    assert r.get_json()["ok"] is True

    out = subprocess.check_output(
        [sys.executable, os.path.join(config.ROOT, "ops", "check.py"), "--ports"],
        text=True,
    ).strip()
    assert out == "8100 8101"


def test_first_run_setup_blocked_outside_and_succeeds_home(app_ctx):
    client = app_ctx.test_client()

    # Needs setup initially
    r = client.get("/api/session")
    assert r.status_code == 200
    assert r.get_json()["needs_setup"] is True

    # Blocked when arriving on outside port (reverse proxy)
    r_out = client.post(
        "/api/setup",
        json={"username": "Admin", "password": "password123"},
        base_url="http://127.0.0.1:8101",
    )
    assert r_out.status_code == 403

    # Succeeds on home port
    _setup_admin(client)
    sess = client.get("/api/session").get_json()
    assert sess["needs_setup"] is False
    assert sess["signed_in"] is True
    assert sess["user"]["username"] == "Admin"
    assert sess["user"]["admin"] is True

    # Cannot run setup a second time
    r2 = client.post("/api/setup", json={"username": "Other", "password": "password123"})
    assert r2.status_code == 409


def test_admin_direct_user_creation_reset_and_delete(app_ctx):
    admin = app_ctx.test_client()
    _setup_admin(admin)

    # Create user with auto-generated temp password
    r = admin.post("/api/admin/users", json={"username": "Alex"})
    assert r.status_code == 201
    body = r.get_json()
    temp_pw = body["password"]
    alex_id = body["user"]["id"]
    assert temp_pw and len(temp_pw) >= 8
    assert body["user"]["admin"] is False

    # Alex can sign in with temp password
    member = app_ctx.test_client()
    assert member.post("/api/login", json={"username": "Alex", "password": temp_pw}).status_code == 200
    assert member.get("/api/session").get_json()["user"]["username"] == "Alex"

    # Standard user is blocked from admin endpoints
    assert member.get("/api/admin/users").status_code == 403
    assert member.post("/api/admin/invites").status_code == 403
    assert member.get("/api/admin/backups").status_code == 403

    # Admin resets Alex's password -> invalidates Alex's existing session
    r_reset = admin.post(f"/api/admin/users/{alex_id}/reset-password")
    assert r_reset.status_code == 200
    new_pw = r_reset.get_json()["password"]
    assert new_pw != temp_pw
    assert member.get("/api/session").get_json()["signed_in"] is False

    # Alex signs in with new password and changes own password
    assert member.post("/api/login", json={"username": "Alex", "password": new_pw}).status_code == 200
    assert member.post(
        "/api/account/password",
        json={"current": new_pw, "password": "brandnewpassword"},
    ).status_code == 200
    assert member.get("/api/session").get_json()["signed_in"] is True

    # Admin cannot delete themselves, but can delete Alex
    users = admin.get("/api/admin/users").get_json()
    admin_id = next(u["id"] for u in users if u["admin"])
    assert admin.delete(f"/api/admin/users/{admin_id}").status_code == 400
    assert admin.delete(f"/api/admin/users/{alex_id}").status_code == 204


def test_invite_flow_and_reuse_rejection(app_ctx):
    admin = app_ctx.test_client()
    _setup_admin(admin)

    # Create invite
    inv = admin.post("/api/admin/invites").get_json()
    code = inv["code"]
    assert len(admin.get("/api/admin/invites").get_json()["invites"]) == 1

    # Redeem invite as new user
    guest = app_ctx.test_client()
    r = guest.post("/api/signup", json={"code": code, "username": "Jordan", "password": "password123"})
    assert r.status_code == 201
    assert guest.get("/api/session").get_json()["user"]["username"] == "Jordan"
    assert guest.get("/api/session").get_json()["user"]["admin"] is False

    # Cannot reuse the same invite
    guest2 = app_ctx.test_client()
    r2 = guest2.post("/api/signup", json={"code": code, "username": "Taylor", "password": "password123"})
    assert r2.status_code == 400

    # Cancel an unused invite
    inv2 = admin.post("/api/admin/invites").get_json()["code"]
    assert admin.delete(f"/api/admin/invites/{inv2}").status_code == 204
    assert guest2.post("/api/signup", json={"code": inv2, "username": "Taylor", "password": "password123"}).status_code == 400


def test_lockout_and_outside_cookie_security(app_ctx):
    admin = app_ctx.test_client()
    _setup_admin(admin)

    # Outside port sets Secure cookie; home port does not
    out_client = app_ctx.test_client()
    r_out = out_client.post(
        "/api/login",
        json={"username": "Admin", "password": "password123"},
        base_url="http://127.0.0.1:8101",
        headers={"X-Client-IP": "203.0.113.10"},
    )
    assert r_out.status_code == 200
    set_cookie_out = r_out.headers.get("Set-Cookie", "")
    assert "Secure" in set_cookie_out

    home_client = app_ctx.test_client()
    r_home = home_client.post(
        "/api/login",
        json={"username": "Admin", "password": "password123"},
        base_url="http://127.0.0.1:8100",
    )
    assert r_home.status_code == 200
    assert "Secure" not in r_home.headers.get("Set-Cookie", "")

    # 5 failed attempts from same X-Client-IP trigger 429 lockout
    attacker = app_ctx.test_client()
    for _ in range(5):
        r = attacker.post(
            "/api/login",
            json={"username": "Admin", "password": "wrongpassword"},
            base_url="http://127.0.0.1:8101",
            headers={"X-Client-IP": "198.51.100.42"},
        )
        assert r.status_code == 401
    r_locked = attacker.post(
        "/api/login",
        json={"username": "Admin", "password": "password123"},
        base_url="http://127.0.0.1:8101",
        headers={"X-Client-IP": "198.51.100.42"},
    )
    assert r_locked.status_code == 429


def test_backups_create_list_restore_and_outside_guard(app_ctx):
    admin = app_ctx.test_client()
    _setup_admin(admin)

    # Write a marker into gym.db
    conn = sqlite3.connect(config.gym_db())
    conn.execute("INSERT INTO settings (key, value) VALUES ('marker', 'v1')")
    conn.commit()
    conn.close()

    # Create backup via API
    r_create = admin.post("/api/admin/backups")
    assert r_create.status_code == 201
    bname = r_create.get_json()["name"]

    # Listed in backups
    blist = admin.get("/api/admin/backups").get_json()["backups"]
    assert any(b["name"] == bname for b in blist)

    # Blocked from outside port for download & restore (using an HTTPS outside-port admin session)
    out_admin = app_ctx.test_client()
    assert out_admin.post(
        "/api/login",
        json={"username": "Admin", "password": "password123"},
        base_url="https://127.0.0.1:8101",
    ).status_code == 200
    assert out_admin.get(
        f"/api/admin/backups/{bname}",
        base_url="https://127.0.0.1:8101",
    ).status_code == 403
    assert out_admin.post(
        f"/api/admin/backups/{bname}/restore",
        base_url="https://127.0.0.1:8101",
    ).status_code == 403

    # Mutate gym.db and add a second user after backup
    conn = sqlite3.connect(config.gym_db())
    conn.execute("UPDATE settings SET value='v2' WHERE key='marker'")
    conn.commit()
    conn.close()
    assert admin.post("/api/admin/users", json={"username": "AfterBackup"}).status_code == 201

    # Restore from home port -> gym.db reverts to v1, accounts.db keeps AfterBackup
    r_restore = admin.post(f"/api/admin/backups/{bname}/restore")
    assert r_restore.status_code == 200
    assert r_restore.get_json()["ok"] is True

    conn = sqlite3.connect(config.gym_db())
    val = conn.execute("SELECT value FROM settings WHERE key='marker'").fetchone()[0]
    conn.close()
    assert val == "v1"

    users = [u["username"] for u in admin.get("/api/admin/users").get_json()]
    assert "AfterBackup" in users

    # Daily backup helper works
    backups.daily()
    assert any(b["name"].startswith("daily-") for b in backups.list_backups())


def test_service_worker_served_from_root_without_login(app_ctx):
    r = app_ctx.test_client().get("/sw.js")
    assert r.status_code == 200
    assert r.mimetype == "application/javascript"
    assert b"notificationclick" in r.data
