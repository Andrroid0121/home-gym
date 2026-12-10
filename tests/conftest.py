"""Shared pytest fixtures and test helpers for Home Gym."""
import pytest

from app.app import create_app


@pytest.fixture()
def app_ctx(tmp_path, monkeypatch):
    monkeypatch.setenv("GYM_DATA_DIR", str(tmp_path / "data"))
    monkeypatch.setenv("BACKUP_DIR", str(tmp_path / "backups"))
    monkeypatch.setenv("LOGS_DIR", str(tmp_path / "logs"))
    monkeypatch.setenv("GYM_HOME_PORT", "8100")
    monkeypatch.setenv("GYM_OUTSIDE_PORT", "8101")
    flask_app = create_app(failure_delay=0.0)
    flask_app.config["TESTING"] = True
    return flask_app


def setup_admin_and_member(app_ctx):
    admin = app_ctx.test_client()
    assert admin.post("/api/setup", json={"username": "Admin", "password": "password123"}).status_code == 201

    r = admin.post("/api/admin/users", json={"username": "Alex", "password": "password123"})
    assert r.status_code == 201
    alex_id = r.get_json()["user"]["id"]

    member = app_ctx.test_client()
    assert member.post("/api/login", json={"username": "Alex", "password": "password123"}).status_code == 200
    return admin, member, alex_id
