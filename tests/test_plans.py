import json
from tests.conftest import setup_admin_and_member


def test_plans_match_all_supersets_and_download(app_ctx):
    admin, member, _ = setup_admin_and_member(app_ctx)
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



def test_multi_day_plans_rotation_copy_and_mcp(app_ctx):
    admin, member, _ = setup_admin_and_member(app_ctx)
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



def test_active_plan_selection_override_and_clear(app_ctx):
    admin, member, _ = setup_admin_and_member(app_ctx)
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


