"""Comprehensive tests for Home Gym v1: equipment, exercises, plans, live sessions, volume math, trainer mode, stats, MCP, and migrations."""
import base64
import hashlib
import json
import sqlite3
from urllib.parse import parse_qs, urlparse

import pytest

from app.app import create_app
from core import config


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


def _setup_admin_and_member(app_ctx):
    admin = app_ctx.test_client()
    assert admin.post("/api/setup", json={"username": "Lucas", "password": "password123"}).status_code == 201

    r = admin.post("/api/admin/users", json={"username": "Alex", "password": "password123"})
    assert r.status_code == 201
    alex_id = r.get_json()["user"]["id"]

    member = app_ctx.test_client()
    assert member.post("/api/login", json={"username": "Alex", "password": "password123"}).status_code == 200
    return admin, member, alex_id


def test_equipment_and_exercise_library_filtering(app_ctx):
    admin, member, _ = _setup_admin_and_member(app_ctx)

    # Stock exercises are seeded automatically (include_unavailable=1 shows all)
    all_ex = member.get("/api/exercises?include_unavailable=1").get_json()["exercises"]
    assert len(all_ex) >= 40
    db_bench = next(e for e in all_ex if e["name"] == "Dumbbell Bench Press")
    assert db_bench["laterality"] == "bilateral"
    assert db_bench["load_type"] == "per_hand"

    chop = next(e for e in all_ex if e["name"] == "Cable Woodchop")
    assert chop["laterality"] == "unilateral"
    assert chop["load_type"] == "per_side"

    # Member cannot add equipment
    assert member.post("/api/admin/equipment", json={"name": "DBs", "category": "dumbbells"}).status_code == 403

    # By default, /api/exercises only shows exercises matching available gym equipment (bodyweight initially)
    avail_before = member.get("/api/exercises").get_json()["exercises"]
    assert all(e["equipment_category"] == "bodyweight" for e in avail_before)

    # Member cannot create an exercise for equipment not in the gym
    r_bad_ex = member.post(
        "/api/exercises",
        json={
            "name": "Kettlebell Snatch",
            "equipment_category": "kettlebells",
            "laterality": "unilateral",
            "load_type": "per_side",
            "primary_muscles": ["Shoulders"],
        },
    )
    assert r_bad_ex.status_code == 400

    # Admin adds dumbbells & cable machine
    r1 = admin.post(
        "/api/admin/equipment",
        json={
            "name": "Hex Dumbbells",
            "category": "dumbbells",
            "config": {"weights": [5, 10, 15, 20, 25, 30, 40, 50], "pair": True},
        },
    )
    assert r1.status_code == 201
    assert "5-50 lb" in r1.get_json()["summary"]

    r2 = admin.post(
        "/api/admin/equipment",
        json={
            "name": "Cable Pulley",
            "category": "pulley",
            "config": {"plate_loaded": True, "ratio": "1:1"},
        },
    )
    assert r2.status_code == 201

    avail_after = member.get("/api/exercises").get_json()["exercises"]
    cats = {e["equipment_category"] for e in avail_after}
    assert {"bodyweight", "dumbbells", "pulley"}.issubset(cats)
    assert "barbell" not in cats

    # Multi-equipment check: adding barbell + plates unlocks Barbell Deadlift, but NOT Barbell Bench Press (needs bench + rack)
    admin.post("/api/admin/equipment", json={"name": "Olympic Bar", "category": "barbell", "config": {"bar_weight": 45}})
    admin.post("/api/admin/equipment", json={"name": "Bumper Plates", "category": "plates", "config": {"pairs": {"45": 2}}})
    names_bp = {e["name"] for e in member.get("/api/exercises").get_json()["exercises"]}
    assert "Barbell Deadlift" in names_bp
    assert "Barbell Bench Press" not in names_bp
    assert "Barbell Back Squat" not in names_bp

    admin.post("/api/admin/equipment", json={"name": "Power Rack", "category": "rack"})
    names_bpr = {e["name"] for e in member.get("/api/exercises").get_json()["exercises"]}
    assert "Barbell Back Squat" in names_bpr
    assert "Barbell Bench Press" not in names_bpr

    admin.post("/api/admin/equipment", json={"name": "Adjustable Bench", "category": "bench"})
    names_all = {e["name"] for e in member.get("/api/exercises").get_json()["exercises"]}
    assert "Barbell Bench Press" in names_all

    # Member CAN create an exercise using specific named equipment IDs
    cable_id = r2.get_json()["id"]
    r_ok_ex = member.post(
        "/api/exercises",
        json={
            "name": "High-to-Low Cable Chop",
            "required_equipment_ids": [cable_id],
            "laterality": "unilateral",
            "load_type": "per_side",
            "primary_muscles": ["Core"],
            "url": "https://example.com/cable-chop",
            "notes": "Keep arms straight",
        },
    )
    assert r_ok_ex.status_code == 201
    assert r_ok_ex.get_json()["url"] == "https://example.com/cable-chop"
    assert r_ok_ex.get_json()["required_equipment_ids"] == [cable_id]
    assert r_ok_ex.get_json()["equipment_names"] == ["Cable Pulley"]

    # Invalid URL scheme rejected
    assert member.post(
        "/api/exercises",
        json={
            "name": "Bad URL Exercise",
            "equipment_category": "pulley",
            "laterality": "bilateral",
            "load_type": "total",
            "primary_muscles": ["Core"],
            "url": "javascript:alert(1)",
        },
    ).status_code == 400


def test_plans_match_all_supersets_and_download(app_ctx):
    admin, member, _ = _setup_admin_and_member(app_ctx)
    exs = admin.get("/api/exercises?include_unavailable=1").get_json()["exercises"]
    ex1 = next(e for e in exs if e["name"] == "Dumbbell Bench Press")["id"]
    ex2 = next(e for e in exs if e["name"] == "Cable Woodchop")["id"]

    # Admin publishes a library template with match_sets, match_reps, match_rest enabled
    r = admin.post(
        "/api/plans",
        json={
            "name": "Upper Power",
            "description": "Admin template",
            "is_template": True,
            "default_sets": 4,
            "default_rep_min": 6,
            "default_rep_max": 10,
            "default_rest_sec": 75,
            "match_sets": True,
            "match_reps": True,
            "match_rest": True,
            "exercises": [
                {"exercise_id": ex1, "superset_group": "A", "sets": 1, "rep_min": 1, "rep_max": 2, "rest_sec": 10},
                {"exercise_id": ex2, "superset_group": "A", "sets": 2, "rep_min": 5, "rep_max": 6, "rest_sec": 20},
            ],
        },
    )
    assert r.status_code == 201
    tpl = r.get_json()
    assert tpl["is_template"] is True
    # Match-all forced all exercises to 4 sets, 6-10 reps, 75s rest
    for item in tpl["exercises"]:
        assert item["sets"] == 4
        assert item["rep_min"] == 6
        assert item["rep_max"] == 10
        assert item["rest_sec"] == 75
        assert item["superset_group"] == "A"

    # Member cannot publish a template
    assert member.post(
        "/api/plans",
        json={"name": "Sneaky", "is_template": True, "exercises": [{"exercise_id": ex1}]},
    ).status_code == 403

    # Member downloads template into My Plans
    dl = member.post(f"/api/plans/{tpl['id']}/download")
    assert dl.status_code == 201
    my_plan = dl.get_json()
    assert my_plan["is_template"] is False
    assert my_plan["source_plan_id"] == tpl["id"]
    assert len(my_plan["exercises"]) == 2


def test_live_session_bilateral_unilateral_volume_extra_sets_and_prs(app_ctx):
    admin, _, _ = _setup_admin_and_member(app_ctx)
    exs = admin.get("/api/exercises?include_unavailable=1").get_json()["exercises"]
    db_bench_id = next(e for e in exs if e["name"] == "Dumbbell Bench Press")["id"]
    chop_id = next(e for e in exs if e["name"] == "Cable Woodchop")["id"]

    # Create a 1-set plan for quick testing
    plan = admin.post(
        "/api/plans",
        json={
            "name": "Quick Test",
            "exercises": [
                {"exercise_id": db_bench_id, "sets": 1, "rep_min": 8, "rep_max": 12, "rest_sec": 60},
                {"exercise_id": chop_id, "sets": 1, "rep_min": 10, "rep_max": 15, "rest_sec": 45},
            ],
        },
    ).get_json()

    # Start session from plan
    sess = admin.post("/api/sessions/start", json={"plan_id": plan["id"]}).get_json()
    sid = sess["id"]
    se_bench = sess["exercises"][0]
    se_chop = sess["exercises"][1]

    # Log simultaneous dumbbell set with optional set note + exercise session note
    assert admin.patch(
        f"/api/sessions/{sid}/exercises/{se_bench['id']}",
        json={"notes": "Bench notch 2"},
    ).status_code == 200
    r_b = admin.patch(
        f"/api/sessions/{sid}/sets/{se_bench['sets'][0]['id']}",
        json={"weight_lb": 40, "reps": 10, "done": True, "notes": "Paused reps"},
    ).get_json()
    assert r_b["volume_lb"] == 800.0
    assert r_b["notes"] == "Paused reps"

    # Add an extra set to Dumbbell Bench Press (+ Add Set)
    sess = admin.post(f"/api/sessions/{sid}/exercises/{se_bench['id']}/sets").get_json()
    extra_set = sess["exercises"][0]["sets"][1]
    assert extra_set["is_extra"] is True
    r_b2 = admin.patch(
        f"/api/sessions/{sid}/sets/{extra_set['id']}",
        json={"weight_lb": 45, "reps": 8, "done": True},
    ).get_json()
    assert r_b2["volume_lb"] == 720.0  # 45 * 2 * 8

    # Log unilateral Cable Woodchop: Left 30x12 (360) + Right 30x10 (300) = 660 lb
    r_c = admin.patch(
        f"/api/sessions/{sid}/sets/{se_chop['sets'][0]['id']}",
        json={
            "left_weight_lb": 30,
            "left_reps": 12,
            "left_done": True,
            "right_weight_lb": 30,
            "right_reps": 10,
            "right_done": True,
        },
    ).get_json()
    assert r_c["volume_lb"] == 660.0

    # End session -> total volume = 800 + 720 + 660 = 2180 lb, and 2 new PRs!
    end = admin.post(f"/api/sessions/{sid}/end", json={"notes": "Felt strong"}).get_json()
    assert end["session"]["total_volume_lb"] == 2180.0
    assert len(end["new_prs"]) == 2

    # Stats overview, PRs, muscle usage, and exercise progress
    ov = admin.get("/api/stats/overview?days=30").get_json()
    assert ov["total_sessions"] == 1
    assert ov["total_volume_lb"] == 2180.0

    prs = admin.get("/api/stats/prs").get_json()["prs"]
    bench_pr = next(p for p in prs if p["exercise_id"] == db_bench_id)
    assert bench_pr["max_weight_lb"] == 45.0

    muscles = {m["muscle"]: m["sets"] for m in admin.get("/api/stats/muscles?days=30").get_json()["muscles"]}
    assert muscles["Chest"] == 2.0        # 2 primary sets
    assert muscles["Core"] == 1.0         # 1 primary set (woodchop)
    assert muscles["Triceps"] == 1.0      # 2 secondary sets * 0.5

    hist = admin.get(f"/api/stats/exercise/{db_bench_id}").get_json()
    assert len(hist["points"]) == 1
    assert hist["points"][0]["best_weight_lb"] == 45.0


def test_trainer_assignment_and_coaching_mode(app_ctx):
    admin, member, alex_id = _setup_admin_and_member(app_ctx)

    # Create a second user who is NOT assigned to Alex
    admin.post("/api/admin/users", json={"username": "Sam", "password": "password123"})
    sam = app_ctx.test_client()
    sam.post("/api/login", json={"username": "Sam", "password": "password123"})

    # Sam cannot act as Alex
    assert sam.get("/api/sessions/history", headers={"X-Act-As-User": str(alex_id)}).status_code == 403

    # Admin assigns themselves (id=1) as trainer for Alex
    users = admin.get("/api/admin/users").get_json()
    lucas_id = next(u["id"] for u in users if u["username"] == "Lucas")
    assert admin.put(f"/api/admin/trainers/{lucas_id}/clients", json={"client_ids": [alex_id]}).status_code == 200

    # Session info for Lucas now lists Alex as a client
    sess_info = admin.get("/api/session").get_json()
    assert any(c["id"] == alex_id for c in sess_info["clients"])

    # Lucas starts and ends a custom workout FOR Alex using X-Act-As-User
    ex_id = admin.get("/api/exercises").get_json()["exercises"][0]["id"]
    started = admin.post(
        "/api/sessions/start",
        json={"title": "Coached Leg Day"},
        headers={"X-Act-As-User": str(alex_id)},
    ).get_json()
    sid = started["id"]
    admin.post(
        f"/api/sessions/{sid}/exercises",
        json={"exercise_id": ex_id, "sets": 1},
        headers={"X-Act-As-User": str(alex_id)},
    )
    end = admin.post(f"/api/sessions/{sid}/end", headers={"X-Act-As-User": str(alex_id)}).get_json()
    assert end["session"]["user_id"] == alex_id
    assert end["session"]["logged_by_user_id"] == lucas_id

    # Alex sees the coached session in their own history!
    alex_hist = member.get("/api/sessions/history").get_json()["sessions"]
    assert len(alex_hist) == 1
    assert alex_hist[0]["title"] == "Coached Leg Day"
    assert alex_hist[0]["logged_by_name"] == "Lucas"


def test_mcp_endpoint_role_permissions_and_tools(app_ctx):
    admin, member, _ = _setup_admin_and_member(app_ctx)

    # Unauthenticated /mcp rejected
    anon = app_ctx.test_client()
    assert anon.post("/mcp", json={"jsonrpc": "2.0", "id": 1, "method": "tools/list"}).status_code == 401

    # Create tokens for admin and member
    admin_tok = admin.post("/api/account/mcp/tokens", json={"label": "Claude Admin"}).get_json()["secret"]
    member_tok = member.post("/api/account/mcp/tokens", json={"label": "Claude Member"}).get_json()["secret"]

    def rpc(token, method, params=None):
        return anon.post(
            "/mcp",
            headers={"Authorization": f"Bearer {token}"},
            json={"jsonrpc": "2.0", "id": 1, "method": method, "params": params or {}},
        )

    # Initialize
    assert rpc(admin_tok, "initialize").get_json()["result"]["serverInfo"]["name"] == "Home Gym"

    # Member tools/list hides admin-only tools
    m_tools = [t["name"] for t in rpc(member_tok, "tools/list").get_json()["result"]["tools"]]
    assert "list_equipment" in m_tools
    assert "add_equipment" not in m_tools

    # Member calling add_equipment gets isError=True
    m_call = rpc(member_tok, "tools/call", {"name": "add_equipment", "arguments": {"name": "Bar", "category": "barbell"}})
    assert m_call.get_json()["result"]["isError"] is True

    # Admin tools/list includes add_equipment and calling it succeeds
    a_tools = [t["name"] for t in rpc(admin_tok, "tools/list").get_json()["result"]["tools"]]
    assert "add_equipment" in a_tools
    a_call = rpc(
        admin_tok,
        "tools/call",
        {
            "name": "add_equipment",
            "arguments": {"name": "Olympic Bar", "category": "barbell", "config": {"bar_weight": 45}},
        },
    ).get_json()["result"]
    assert a_call["isError"] is False
    assert json.loads(a_call["content"][0]["text"])["name"] == "Olympic Bar"

    # Member logs a workout via MCP with exercise & set notes
    log_res = rpc(
        member_tok,
        "tools/call",
        {
            "name": "log_workout_session",
            "arguments": {
                "title": "MCP Push Day",
                "duration_min": 35,
                "exercises": [
                    {
                        "exercise_name": "Dumbbell Bench Press",
                        "notes": "Flat bench",
                        "sets": [{"weight_lb": 35, "reps": 10, "notes": "Smooth reps"}],
                    }
                ],
            },
        },
    ).get_json()["result"]
    assert log_res["isError"] is False
    parsed = json.loads(log_res["content"][0]["text"])
    assert parsed["session"]["total_volume_lb"] == 700.0  # 35 * 2 * 10
    sid = parsed["session"]["id"]

    # Member inspects session detail & exercise progress via MCP
    det = json.loads(
        rpc(member_tok, "tools/call", {"name": "get_session_detail", "arguments": {"session_id": sid}})
        .get_json()["result"]["content"][0]["text"]
    )
    assert det["exercises"][0]["notes"] == "Flat bench"
    assert det["exercises"][0]["sets"][0]["notes"] == "Smooth reps"

    prog = json.loads(
        rpc(member_tok, "tools/call", {"name": "get_exercise_progress", "arguments": {"exercise_name": "Dumbbell Bench Press"}})
        .get_json()["result"]["content"][0]["text"]
    )
    assert len(prog["points"]) == 1 and prog["points"][0]["best_weight_lb"] == 35.0

    # Admin updates an exercise URL via MCP
    upd = rpc(
        admin_tok,
        "tools/call",
        {"name": "update_exercise", "arguments": {"exercise_name": "Cable Woodchop", "url": "https://example.com/chop"}},
    ).get_json()["result"]
    assert upd["isError"] is False
    assert json.loads(upd["content"][0]["text"])["url"] == "https://example.com/chop"

    # Member can add an exercise for available equipment (barbell was added above), rejected for unavailable (kettlebells)
    assert rpc(
        member_tok,
        "tools/call",
        {
            "name": "add_exercise",
            "arguments": {
                "name": "Landmine Press",
                "equipment_category": "barbell",
                "laterality": "unilateral",
                "load_type": "per_side",
                "primary_muscles": ["Shoulders"],
                "url": "https://example.com/landmine",
            },
        },
    ).get_json()["result"]["isError"] is False
    assert rpc(
        member_tok,
        "tools/call",
        {
            "name": "add_exercise",
            "arguments": {
                "name": "KB Clean",
                "equipment_category": "kettlebells",
                "laterality": "unilateral",
                "load_type": "per_side",
                "primary_muscles": ["Shoulders"],
            },
        },
    ).get_json()["result"]["isError"] is True


    # Admin adds pulley + rope accessory, links exercise by required_equipment_ids, updates, and deletes it
    pulley_eq = json.loads(
        rpc(
            admin_tok,
            "tools/call",
            {
                "name": "add_equipment",
                "arguments": {"name": "Home Pulley", "category": "pulley", "config": {"plate_loaded": True, "ratio": "1:1"}},
            },
        ).get_json()["result"]["content"][0]["text"]
    )
    rope_eq = json.loads(
        rpc(
            admin_tok,
            "tools/call",
            {"name": "add_equipment", "arguments": {"name": "Tricep Rope", "category": "accessory"}},
        ).get_json()["result"]["content"][0]["text"]
    )
    added_ex = json.loads(
        rpc(
            admin_tok,
            "tools/call",
            {
                "name": "add_exercise",
                "arguments": {
                    "name": "Rope Face Pull",
                    "required_equipment_ids": [pulley_eq["id"], rope_eq["id"]],
                    "laterality": "bilateral",
                    "load_type": "total",
                    "primary_muscles": ["Shoulders", "Back"],
                },
            },
        ).get_json()["result"]["content"][0]["text"]
    )
    assert added_ex["required_equipment_ids"] == [pulley_eq["id"], rope_eq["id"]]
    assert added_ex["equipment_names"] == ["Home Pulley", "Tricep Rope"]

    # Update exercise equipment_ids via MCP
    upd_ex = json.loads(
        rpc(
            admin_tok,
            "tools/call",
            {
                "name": "update_exercise",
                "arguments": {"exercise_id": added_ex["id"], "required_equipment_ids": [pulley_eq["id"]]},
            },
        ).get_json()["result"]["content"][0]["text"]
    )
    assert upd_ex["required_equipment_ids"] == [pulley_eq["id"]]
    assert upd_ex["equipment_names"] == ["Home Pulley"]

    # Delete exercise via MCP (blocked for non-admin, allowed for admin)
    assert rpc(
        member_tok, "tools/call", {"name": "delete_exercise", "arguments": {"exercise_id": added_ex["id"]}}
    ).get_json()["result"]["isError"] is True
    del_ex = json.loads(
        rpc(
            admin_tok, "tools/call", {"name": "delete_exercise", "arguments": {"exercise_id": added_ex["id"]}}
        ).get_json()["result"]["content"][0]["text"]
    )
    assert del_ex["deleted"] is True

    # Create, update (without re-sending exercises), and delete a workout plan via MCP
    plan = json.loads(
        rpc(
            admin_tok,
            "tools/call",
            {
                "name": "create_workout_plan",
                "arguments": {
                    "name": "MCP Test Plan",
                    "is_template": True,
                    "exercises": [{"exercise_name": "Dumbbell Bench Press", "sets": 3, "rep_min": 8, "rep_max": 12}],
                },
            },
        ).get_json()["result"]["content"][0]["text"]
    )
    upd_plan = json.loads(
        rpc(
            admin_tok,
            "tools/call",
            {"name": "update_workout_plan", "arguments": {"plan_id": plan["id"], "name": "MCP Test Plan v2"}},
        ).get_json()["result"]["content"][0]["text"]
    )
    assert upd_plan["name"] == "MCP Test Plan v2"
    assert len(upd_plan["exercises"]) == 1
    del_plan = json.loads(
        rpc(
            admin_tok, "tools/call", {"name": "delete_workout_plan", "arguments": {"plan_id": plan["id"]}}
        ).get_json()["result"]["content"][0]["text"]
    )
    assert del_plan["deleted"] is True

    # Token-in-URL (/mcp/<token>) works without Authorization header
    path_init = anon.post(
        f"/mcp/{admin_tok}",
        json={"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {"protocolVersion": "2025-06-18"}},
    )
    assert path_init.status_code == 200
    assert path_init.get_json()["result"]["protocolVersion"] == "2025-06-18"

    # GET /mcp with Accept: text/event-stream returns 405 per Streamable HTTP spec
    assert anon.get(f"/mcp/{admin_tok}", headers={"Accept": "text/event-stream"}).status_code == 405

    # Full Home Gym OAuth 2.1 + PKCE flow
    unauth = anon.post("/mcp", json={"jsonrpc": "2.0", "id": 1, "method": "ping"})
    assert unauth.status_code == 401
    assert "/.well-known/oauth-protected-resource" in unauth.headers.get("WWW-Authenticate", "")

    pr = anon.get("/.well-known/oauth-protected-resource").get_json()
    assert pr["resource"].endswith("/mcp")
    as_meta = anon.get("/.well-known/oauth-authorization-server").get_json()
    assert as_meta["authorization_endpoint"].endswith("/oauth/authorize")

    reg = anon.post(
        "/oauth/register",
        json={"client_name": "Claude Mobile", "redirect_uris": ["https://claude.ai/api/mcp/auth_callback"]},
    )
    assert reg.status_code == 201
    cid = reg.get_json()["client_id"]

    verifier = "test-pkce-verifier-string-1234567890abcdef"
    challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode("ascii")).digest()).rstrip(b"=").decode("ascii")

    auth_page = anon.get(
        "/oauth/authorize",
        query_string={
            "client_id": cid,
            "redirect_uri": "https://claude.ai/api/mcp/auth_callback",
            "response_type": "code",
            "state": "xyz",
            "code_challenge": challenge,
            "code_challenge_method": "S256",
        },
    )
    assert auth_page.status_code == 200
    assert b"Connect to Home Gym" in auth_page.data

    auth_post = anon.post(
        "/oauth/authorize",
        data={
            "action": "login",
            "username": "Lucas",
            "password": "password123",
            "client_id": cid,
            "redirect_uri": "https://claude.ai/api/mcp/auth_callback",
            "response_type": "code",
            "state": "xyz",
            "code_challenge": challenge,
            "code_challenge_method": "S256",
        },
    )
    assert auth_post.status_code == 302
    loc = urlparse(auth_post.headers["Location"])
    qs = parse_qs(loc.query)
    assert qs["state"] == ["xyz"]
    code = qs["code"][0]

    tok_res = anon.post(
        "/oauth/token",
        data={
            "grant_type": "authorization_code",
            "code": code,
            "client_id": cid,
            "redirect_uri": "https://claude.ai/api/mcp/auth_callback",
            "code_verifier": verifier,
        },
    )
    assert tok_res.status_code == 200
    oauth_token = tok_res.get_json()["access_token"]
    assert oauth_token.startswith("hg_mcp_")

    # Verify the OAuth-issued token works on /mcp with admin privileges
    oauth_tools = rpc(oauth_token, "tools/list").get_json()["result"]["tools"]
    assert any(t["name"] == "add_equipment" for t in oauth_tools)


def test_v0_to_v1_database_migration_preserves_existing_admin(tmp_path, monkeypatch):
    """Simulate an existing server running the v0 foundation DB upgrading to v1."""
    data_dir = tmp_path / "data"
    data_dir.mkdir()
    monkeypatch.setenv("GYM_DATA_DIR", str(data_dir))
    monkeypatch.setenv("BACKUP_DIR", str(tmp_path / "backups"))
    monkeypatch.setenv("LOGS_DIR", str(tmp_path / "logs"))

    # Create v0 accounts.db (without is_trainer, trainer_clients, mcp_tokens)
    ac = sqlite3.connect(data_dir / "accounts.db")
    ac.executescript(
        """
        CREATE TABLE accounts (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            username TEXT NOT NULL UNIQUE COLLATE NOCASE,
            display_name TEXT NOT NULL,
            pw_hash TEXT NOT NULL,
            pw_version TEXT NOT NULL,
            is_admin INTEGER NOT NULL DEFAULT 0,
            created_at TEXT NOT NULL
        );
        CREATE TABLE invites (
            code TEXT PRIMARY KEY,
            created_at TEXT NOT NULL,
            expires_at TEXT NOT NULL,
            used_at TEXT,
            used_by TEXT
        );
        INSERT INTO accounts (username, display_name, pw_hash, pw_version, is_admin, created_at)
        VALUES ('ExistingAdmin', 'ExistingAdmin', 'dummy', 'v1', 1, '2026-11-28T00:00:00');
        PRAGMA user_version = 0;
        """
    )
    ac.close()

    # Create v0 gym.db (only settings table)
    gc = sqlite3.connect(data_dir / "gym.db")
    gc.executescript(
        """
        CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
        INSERT INTO settings (key, value) VALUES ('keep_me', 'yes');
        PRAGMA user_version = 0;
        """
    )
    gc.close()

    # Boot v1 app -> migrates both DBs cleanly without losing ExistingAdmin or settings!
    flask_app = create_app(failure_delay=0.0)
    assert flask_app is not None

    ac2 = sqlite3.connect(data_dir / "accounts.db")
    row = ac2.execute("SELECT username, is_admin, is_trainer FROM accounts").fetchone()
    assert row == ("ExistingAdmin", 1, 0)
    assert ac2.execute("PRAGMA user_version").fetchone()[0] == 2
    ac2.close()

    gc2 = sqlite3.connect(data_dir / "gym.db")
    assert gc2.execute("SELECT value FROM settings WHERE key='keep_me'").fetchone()[0] == "yes"
    assert gc2.execute("SELECT COUNT(*) FROM exercises").fetchone()[0] >= 40
    assert gc2.execute("PRAGMA user_version").fetchone()[0] == 11
    gc2.close()


def test_warmup_past_session_edit_save_plan_calendar_and_csv(app_ctx):
    admin, member, _ = _setup_admin_and_member(app_ctx)
    exs = admin.get("/api/exercises?include_unavailable=1").get_json()["exercises"]
    bench_id = next(e for e in exs if e["name"] == "Barbell Bench Press")["id"]

    # Start custom session and add Bench Press with 2 sets
    s = member.post("/api/sessions/start", json={"title": "Bench Day"}).get_json()
    sid = s["id"]
    s = member.post(f"/api/sessions/{sid}/exercises", json={"exercise_id": bench_id, "sets": 2}).get_json()
    se_id = s["exercises"][0]["id"]
    s1, s2 = s["exercises"][0]["sets"]

    # Set 1 is a warm-up (135x10), Set 2 is a working set (225x5 -> 1125 lb)
    r1 = member.patch(
        f"/api/sessions/{sid}/sets/{s1['id']}",
        json={"weight_lb": 135, "reps": 10, "done": True, "is_warmup": True},
    )
    assert r1.status_code == 200
    assert r1.get_json()["volume_lb"] == 0.0
    assert r1.get_json()["is_warmup"] is True

    r2 = member.patch(
        f"/api/sessions/{sid}/sets/{s2['id']}",
        json={"weight_lb": 225, "reps": 5, "done": True, "is_warmup": False},
    )
    assert r2.status_code == 200
    assert r2.get_json()["volume_lb"] == 1125.0

    # End session -> total volume excludes warm-up (1125 lb), PR reflects working set only
    ended = member.post(f"/api/sessions/{sid}/end", json={"notes": "Felt strong"}).get_json()
    assert ended["session"]["total_volume_lb"] == 1125.0

    prs = member.get("/api/stats/prs").get_json()["prs"]
    assert len(prs) == 1
    assert prs[0]["max_weight_lb"] == 225.0
    assert prs[0]["total_sets"] == 1

    # Edit completed session: change working set to 235x5 (1175 lb) and rename title
    upd = member.patch(
        f"/api/sessions/{sid}/sets/{s2['id']}",
        json={"weight_lb": 235, "reps": 5, "done": True},
    )
    assert upd.status_code == 200
    assert upd.get_json()["session_total_volume_lb"] == 1175.0

    meta = member.patch(f"/api/sessions/{sid}", json={"title": "Heavy Bench Day", "notes": "Edited"}).get_json()
    assert meta["title"] == "Heavy Bench Day"
    assert meta["total_volume_lb"] == 1175.0

    # Save session as a reusable personal plan
    saved_plan = member.post(f"/api/sessions/{sid}/save-as-plan", json={"name": "Bench Template"})
    assert saved_plan.status_code == 201
    sp = saved_plan.get_json()
    assert sp["name"] == "Bench Template"
    assert len(sp["exercises"]) == 1
    assert sp["exercises"][0]["sets"] == 1  # 1 working set (excluding warm-up)

    # Calendar shows today's session and >= 1 week streak
    cal = member.get("/api/stats/calendar").get_json()
    assert cal["sessions_in_month"] >= 1
    assert cal["weekly_streak"] >= 1

    # CSV export includes header, warm-up row, and edited working set
    csv_res = member.get("/api/export/workouts.csv")
    assert csv_res.status_code == 200
    assert "text/csv" in csv_res.content_type
    text = csv_res.data.decode("utf-8")
    assert "session_title" in text
    assert "Heavy Bench Day" in text
    assert "235.0" in text
    assert ",yes," in text and ",no," in text


def test_multi_day_plans_rotation_copy_and_mcp(app_ctx):
    admin, member, _ = _setup_admin_and_member(app_ctx)
    exs = admin.get("/api/exercises?include_unavailable=1").get_json()["exercises"]
    bench_id = next(e for e in exs if e["name"] == "Barbell Bench Press")["id"]
    row_id = next(e for e in exs if e["name"] == "Single-Arm Dumbbell Row")["id"]
    squat_id = next(e for e in exs if e["name"] == "Barbell Back Squat")["id"]

    # Admin creates a 3-day Gym Plan
    res = admin.post(
        "/api/plans",
        json={
            "name": "PPL Split",
            "description": "Line 1\nLine 2",
            "is_template": True,
            "days": [
                {"name": "Push", "exercises": [{"exercise_id": bench_id, "sets": 3, "rep_min": 8, "rep_max": 10}]},
                {"name": "Pull", "exercises": [{"exercise_id": row_id, "sets": 3, "rep_min": 8, "rep_max": 12}]},
                {"name": "Legs", "exercises": [{"exercise_id": squat_id, "sets": 4, "rep_min": 6, "rep_max": 8}]},
            ],
        },
    )
    assert res.status_code == 201
    tpl = res.get_json()
    assert len(tpl["days"]) == 3
    assert [d["name"] for d in tpl["days"]] == ["Push", "Pull", "Legs"]
    assert tpl["description"] == "Line 1\nLine 2"

    # Member copies the 3-day plan -> all 3 days are copied
    copied = member.post(f"/api/plans/{tpl['id']}/download").get_json()
    assert len(copied["days"]) == 3
    assert copied["next_day_id"] == copied["days"][0]["id"]

    # Member starts Day 1 (Push) -> only Push exercise is loaded, title is "PPL Split — Push"
    d1, d2, d3 = copied["days"]
    sess = member.post("/api/sessions/start", json={"plan_id": copied["id"], "day_id": d1["id"]}).get_json()
    assert sess["title"] == "PPL Split — Push"
    assert len(sess["exercises"]) == 1
    assert sess["exercises"][0]["exercise_id"] == bench_id

    # End Day 1 -> next_day_id advances to Day 2 (Pull)
    # Also verify mid-workout exercise swap keeps slot & resets sets for new exercise
    swapped = member.post(
        f"/api/sessions/{sess['id']}/exercises/{sess['exercises'][0]['id']}/swap",
        json={"exercise_id": row_id},
    )
    assert swapped.status_code == 200
    sw_sess = swapped.get_json()
    assert len(sw_sess["exercises"]) == 1
    assert sw_sess["exercises"][0]["exercise_id"] == row_id
    assert sw_sess["exercises"][0]["laterality"] == "unilateral"
    assert len(sw_sess["exercises"][0]["sets"]) == 3

    member.post(f"/api/sessions/{sess['id']}/end", json={})
    plans_resp = member.get("/api/plans").get_json()
    plans = plans_resp["my_plans"]
    my_ppl = next(p for p in plans if p["id"] == copied["id"])
    assert my_ppl["next_day_id"] == d2["id"]
    assert plans_resp["suggested"]["plan_id"] == copied["id"]
    assert plans_resp["suggested"]["day_id"] == d2["id"]
    assert plans_resp["suggested"]["day_name"] == "Pull"
    assert plans_resp["suggested"]["total_sets"] == 3
    assert plans_resp["suggested"]["est_minutes"] >= 1
    assert my_ppl["total_sets"] == 10
    assert all(d["est_minutes"] >= 1 and d["total_sets"] >= 3 for d in my_ppl["days"])

    # Create a multi-day plan via MCP using exercise_name
    admin_tok = admin.post("/api/account/mcp/tokens", json={"label": "Claude"}).get_json()["secret"]
    anon = app_ctx.test_client()
    mcp_res = anon.post(
        f"/mcp/{admin_tok}",
        json={
            "jsonrpc": "2.0",
            "id": 1,
            "method": "tools/call",
            "params": {
                "name": "create_workout_plan",
                "arguments": {
                    "name": "Upper / Lower",
                    "is_template": True,
                    "days": [
                        {"name": "Upper", "exercises": [{"exercise_name": "Barbell Bench Press", "sets": 3}]},
                        {"name": "Lower", "exercises": [{"exercise_name": "Barbell Back Squat", "sets": 3}]},
                    ],
                },
            },
        },
    ).get_json()["result"]
    assert mcp_res["isError"] is False
    mcp_plan = json.loads(mcp_res["content"][0]["text"])
    assert len(mcp_plan["days"]) == 2
    assert [d["name"] for d in mcp_plan["days"]] == ["Upper", "Lower"]


def test_session_pause_resume_and_extra_set_autopopulate(app_ctx):
    admin, member, _ = _setup_admin_and_member(app_ctx)
    exs = admin.get("/api/exercises?include_unavailable=1").get_json()["exercises"]
    bench_id = next(e for e in exs if e["name"] == "Barbell Bench Press")["id"]

    # Start session and add an exercise with 1 set
    s = member.post("/api/sessions/start", json={"title": "Pause Test"}).get_json()
    sid = s["id"]
    assert s["is_paused"] is False
    assert s["paused_sec"] == 0

    s = member.post(f"/api/sessions/{sid}/exercises", json={"exercise_id": bench_id, "sets": 1}).get_json()
    se_id = s["exercises"][0]["id"]
    s1 = s["exercises"][0]["sets"][0]

    # Log weight and reps on Set 1, then add an extra set -> weight & reps should autopopulate
    member.patch(f"/api/sessions/{sid}/sets/{s1['id']}", json={"weight_lb": 185, "reps": 8, "done": True})
    s_extra = member.post(f"/api/sessions/{sid}/exercises/{se_id}/sets").get_json()
    sets = s_extra["exercises"][0]["sets"]
    assert len(sets) == 2
    assert sets[1]["weight_lb"] == 185.0
    assert sets[1]["reps"] == 8
    assert sets[1]["done"] is False

    # Pause session
    paused = member.post(f"/api/sessions/{sid}/pause")
    assert paused.status_code == 200
    p_data = paused.get_json()
    assert p_data["is_paused"] is True
    assert p_data["paused_at"] is not None

    # Resume session
    resumed = member.post(f"/api/sessions/{sid}/resume")
    assert resumed.status_code == 200
    r_data = resumed.get_json()
    assert r_data["is_paused"] is False
    assert r_data["paused_at"] is None
    assert r_data["paused_sec"] >= 0

    # End session while paused clears paused_at and still finalizes cleanly
    member.post(f"/api/sessions/{sid}/pause")
    ended = member.post(f"/api/sessions/{sid}/end", json={"notes": "Done"}).get_json()
    assert ended["session"]["ended_at"] is not None
    assert ended["session"]["is_paused"] is False
    assert ended["session"]["duration_sec"] >= 1
    assert member.post(f"/api/sessions/{sid}/pause").status_code == 400
    assert member.post(f"/api/sessions/{sid}/resume").status_code == 400


def test_timed_exercises_hold_prs_and_retroactive_edit(app_ctx):
    admin, member, _ = _setup_admin_and_member(app_ctx)
    exs = admin.get("/api/exercises?include_unavailable=1").get_json()["exercises"]
    wall_sit = next(e for e in exs if e["name"] == "Wall Sit")
    plank = next(e for e in exs if e["name"] == "Plank")
    assert wall_sit["load_type"] == "timed"
    assert plank["load_type"] == "timed"

    # Log a Wall Sit session with 2 timed sets (45s and 60s)
    s = member.post("/api/sessions/start", json={"title": "Isometrics"}).get_json()
    sid = s["id"]
    s = member.post(f"/api/sessions/{sid}/exercises", json={"exercise_id": wall_sit["id"], "sets": 2}).get_json()
    s1, s2 = s["exercises"][0]["sets"]

    r1 = member.patch(f"/api/sessions/{sid}/sets/{s1['id']}", json={"weight_lb": 25, "reps": 45, "done": True})
    assert r1.status_code == 200
    assert r1.get_json()["volume_lb"] == 0.0  # timed holds don't inflate weight volume

    r2 = member.patch(f"/api/sessions/{sid}/sets/{s2['id']}", json={"weight_lb": 25, "reps": 60, "done": True})
    assert r2.status_code == 200
    assert r2.get_json()["volume_lb"] == 0.0

    ended = member.post(f"/api/sessions/{sid}/end", json={}).get_json()
    assert ended["session"]["total_volume_lb"] == 0.0
    assert any(p["type"] == "longest_hold" and p["value_sec"] == 60 for p in ended["new_prs"])

    # Retroactively edit Set 2 to 75s -> PRs and exercise history reflect 75s
    member.patch(f"/api/sessions/{sid}/sets/{s2['id']}", json={"weight_lb": 25, "reps": 75, "done": True})
    prs = member.get("/api/stats/prs").get_json()["prs"]
    ws_pr = next(p for p in prs if p["exercise_id"] == wall_sit["id"])
    assert ws_pr["load_type"] == "timed"
    assert ws_pr["best_duration_sec"] == 75

    hist = member.get(f"/api/stats/exercise/{wall_sit['id']}").get_json()
    assert hist["load_type"] == "timed"
    assert hist["points"][0]["best_duration_sec"] == 75


def test_active_plan_selection_override_and_clear(app_ctx):
    admin, member, _ = _setup_admin_and_member(app_ctx)
    exs = admin.get("/api/exercises?include_unavailable=1").get_json()["exercises"]
    bench_id = next(e for e in exs if e["name"] == "Barbell Bench Press")["id"]
    squat_id = next(e for e in exs if e["name"] == "Barbell Back Squat")["id"]

    p1 = member.post(
        "/api/plans",
        json={"name": "Bench Plan", "exercises": [{"exercise_id": bench_id, "sets": 3}]},
    ).get_json()
    p2 = member.post(
        "/api/plans",
        json={"name": "Squat Plan", "exercises": [{"exercise_id": squat_id, "sets": 3}]},
    ).get_json()

    # Initially no active plan
    resp0 = member.get("/api/plans").get_json()
    assert resp0["active_plan_id"] is None

    # Set p1 as active -> suggested locks to p1 even after completing a session of p2
    set_res = member.put("/api/plans/active", json={"plan_id": p1["id"]})
    assert set_res.status_code == 200
    assert set_res.get_json()["active_plan_id"] == p1["id"]

    sess = member.post("/api/sessions/start", json={"plan_id": p2["id"]}).get_json()
    member.post(f"/api/sessions/{sess['id']}/end", json={})

    resp1 = member.get("/api/plans").get_json()
    assert resp1["active_plan_id"] == p1["id"]
    assert resp1["suggested"]["plan_id"] == p1["id"]

    # Clearing active plan falls back to existing rotation logic
    clr_res = member.put("/api/plans/active", json={"plan_id": None})
    assert clr_res.status_code == 200
    assert clr_res.get_json()["active_plan_id"] is None
    resp2 = member.get("/api/plans").get_json()
    assert resp2["active_plan_id"] is None
    assert resp2["suggested"] is not None

    # Copying a multi-day Gym Plan, completing Day 1, deleting the copy, and reactivating
    # the Gym Plan preserves rotation and suggests Day 2 instead of resetting to Day 1.
    gym_ppl = admin.post(
        "/api/plans",
        json={
            "name": "Gym Split",
            "is_template": True,
            "days": [
                {"name": "Push", "exercises": [{"exercise_id": bench_id, "sets": 3}]},
                {"name": "Legs", "exercises": [{"exercise_id": squat_id, "sets": 3}]},
            ],
        },
    ).get_json()
    my_copy = member.post(f"/api/plans/{gym_ppl['id']}/download").get_json()
    member.put("/api/plans/active", json={"plan_id": my_copy["id"]})
    s_d1 = member.post(
        "/api/sessions/start", json={"plan_id": my_copy["id"], "day_id": my_copy["days"][0]["id"]}
    ).get_json()
    member.post(f"/api/sessions/{s_d1['id']}/end", json={})

    # Delete personal copy and set original Gym Plan as active
    assert member.delete(f"/api/plans/{my_copy['id']}").status_code == 204
    member.put("/api/plans/active", json={"plan_id": gym_ppl["id"]})
    after = member.get("/api/plans").get_json()
    assert after["active_plan_id"] == gym_ppl["id"]
    assert after["suggested"]["plan_id"] == gym_ppl["id"]
    assert after["suggested"]["day_name"] == "Legs"


def test_barbell_only_weight_and_past_session_swap(app_ctx):
    admin, member, _ = _setup_admin_and_member(app_ctx)
    # Add a 35 lb barbell to the gym
    assert admin.post(
        "/api/admin/equipment",
        json={"name": "Training Barbell", "category": "barbell", "config": {"bar_weight": 35}},
    ).status_code == 201
    exs = admin.get("/api/exercises?include_unavailable=1").get_json()["exercises"]
    bench_id = next(e for e in exs if e["name"] == "Barbell Bench Press")["id"]
    incline_id = next(e for e in exs if e["name"] == "Incline Barbell Bench Press")["id"]
    row_id = next(e for e in exs if e["name"] == "Single-Arm Dumbbell Row")["id"]

    # Start session and add Barbell Bench Press -> initial sets seed with 35 lb bar weight
    s = member.post("/api/sessions/start", json={"title": "Bar Only"}).get_json()
    sid = s["id"]
    s = member.post(f"/api/sessions/{sid}/exercises", json={"exercise_id": bench_id, "sets": 2}).get_json()
    se_id = s["exercises"][0]["id"]
    assert s["exercises"][0]["bar_weight_lb"] == 35.0
    s1, s2 = s["exercises"][0]["sets"]
    assert s1["weight_lb"] == 35.0

    # Completing with 0 or None weight on a barbell exercise defaults to bar weight (35 lb)
    r1 = member.patch(f"/api/sessions/{sid}/sets/{s1['id']}", json={"weight_lb": 0, "reps": 10, "done": True})
    assert r1.status_code == 200
    assert r1.get_json()["weight_lb"] == 35.0
    assert r1.get_json()["volume_lb"] == 350.0

    r2 = member.patch(f"/api/sessions/{sid}/sets/{s2['id']}", json={"weight_lb": None, "reps": 10, "done": True})
    assert r2.status_code == 200
    assert r2.get_json()["weight_lb"] == 35.0
    assert r2.get_json()["volume_lb"] == 350.0

    ended = member.post(f"/api/sessions/{sid}/end", json={}).get_json()["session"]
    assert ended["total_volume_lb"] == 700.0

    # Swap exercise in the completed (past) session -> preserves logged sets & volume
    sw1 = member.post(f"/api/sessions/{sid}/exercises/{se_id}/swap", json={"exercise_id": incline_id})
    assert sw1.status_code == 200
    sw1_data = sw1.get_json()
    assert sw1_data["exercises"][0]["exercise_id"] == incline_id
    assert len(sw1_data["exercises"][0]["sets"]) == 2
    assert sw1_data["exercises"][0]["sets"][0]["weight_lb"] == 35.0
    assert sw1_data["exercises"][0]["sets"][0]["reps"] == 10
    assert sw1_data["total_volume_lb"] == 700.0

    # Swapping bilateral -> unilateral in a past session preserves sets across L/R and recalculates volume
    sw2 = member.post(f"/api/sessions/{sid}/exercises/{se_id}/swap", json={"exercise_id": row_id})
    assert sw2.status_code == 200
    sw2_data = sw2.get_json()
    assert sw2_data["exercises"][0]["exercise_id"] == row_id
    assert sw2_data["exercises"][0]["laterality"] == "unilateral"
    assert sw2_data["exercises"][0]["sets"][0]["left_weight_lb"] == 35.0
    assert sw2_data["exercises"][0]["sets"][0]["right_reps"] == 10
    assert sw2_data["total_volume_lb"] == 1400.0
