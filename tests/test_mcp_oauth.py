import base64
import hashlib
import json
from urllib.parse import parse_qs, urlparse
from tests.conftest import setup_admin_and_member


def test_mcp_endpoint_role_permissions_and_tools(app_ctx):
    admin, member, _ = setup_admin_and_member(app_ctx)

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

    # Member tools/list shows read-only gym tools and hides admin-only tools
    m_tools = [t["name"] for t in rpc(member_tok, "tools/list").get_json()["result"]["tools"]]
    assert "list_equipment" in m_tools
    assert "list_exercises" in m_tools
    assert "add_equipment" not in m_tools
    assert "add_exercise" not in m_tools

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

    # Member cannot add exercises via MCP; admin can add for available equipment (barbell) and is rejected for unavailable (kettlebells)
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
    ).get_json()["result"]["isError"] is True
    assert rpc(
        admin_tok,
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
        admin_tok,
        "tools/call",
        {
            "name": "add_exercise",
            "arguments": {
                "name": "KB Clean",
                "equipment_category": "free_weights",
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
                "arguments": {"name": "Home Pulley", "category": "other", "config": {"plate_loaded": True, "ratio": "1:1"}},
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
                    "primary_muscles": ["Shoulders", "Upper Back"],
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
    assert b"Connect to the WCC North Gym" in auth_page.data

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


