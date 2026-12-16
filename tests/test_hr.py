"""Tests for Garmin HRM-Pro Plus heart rate profile, sample ingestion, zones, and calories."""
from app.hr import (
    classify_zone,
    compute_zones,
    downsample_hr_samples,
    effective_hr_max,
    estimate_calories,
    summarize_session_hr,
)
from tests.conftest import setup_admin_and_member


def test_hr_zones_and_calories_math():
    # % of Max HR (no resting HR)
    z_pct = compute_zones(hr_max=200)
    assert len(z_pct) == 5
    assert z_pct[0]["min_bpm"] == 100 and z_pct[0]["max_bpm"] == 120
    assert z_pct[4]["min_bpm"] == 180 and z_pct[4]["max_bpm"] == 200
    assert classify_zone(95, z_pct) == 0
    assert classify_zone(110, z_pct) == 1
    assert classify_zone(145, z_pct) == 3
    assert classify_zone(190, z_pct) == 5

    # Karvonen HRR (with resting HR)
    z_hrr = compute_zones(hr_max=200, hr_resting=60)
    assert z_hrr[0]["min_bpm"] == 130  # 60 + 0.50 * 140
    assert z_hrr[2]["min_bpm"] == 158  # 60 + 0.70 * 140

    # Tanaka Max HR default (208 - 0.7 * age) and explicit override
    assert effective_hr_max(age=40) == 180  # round(208 - 28)
    assert effective_hr_max(hr_max=195, age=40) == 195
    assert effective_hr_max() == 190

    # Keytel calorie estimation (active vs gross, lifting adjustment, low-HR floor)
    cal_m = estimate_calories(140, 1800, age=35, weight_lb=180, sex="male")
    cal_f = estimate_calories(140, 1800, age=35, weight_lb=180, sex="female")
    cal_u = estimate_calories(140, 1800, age=35, weight_lb=180, sex="")
    cal_gross = estimate_calories(140, 1800, age=35, weight_lb=180, sex="male", active_only=False)
    cal_cardio = estimate_calories(140, 1800, age=35, weight_lb=180, sex="male", is_lifting=False)
    assert 200 <= cal_m <= 450
    assert 120 <= cal_f <= 350
    assert cal_f < cal_u < cal_m
    assert cal_m < cal_gross
    assert cal_m < cal_cardio
    assert estimate_calories(0, 1800) == 0

    # Low-HR rest floor prevents zero/negative drift during long rests
    low_hr_cal = estimate_calories(72, 1800, age=35, weight_lb=180, sex="female", active_only=False)
    assert low_hr_cal > 30

    # Per-bucket summary computes both active (est_calories) and gross_calories
    summ = summarize_session_hr(
        [{"elapsed_sec": i * 5, "bpm": 80 if i % 2 == 0 else 145} for i in range(60)],
        300,
        {"hr_max": 190, "hr_resting": 58, "age": 35, "body_weight_lb": 180, "sex": "male"},
    )
    assert summ["est_calories"] > 0
    assert summ["gross_calories"] > summ["est_calories"]

    # Downsampling caps length cleanly
    raw = [{"elapsed_sec": i * 5, "bpm": 120 + (i % 20)} for i in range(400)]
    ds = downsample_hr_samples(raw, max_points=100)
    assert len(ds) == 100


def test_hr_profile_opt_in_and_validation(app_ctx):
    _admin, member, _ = setup_admin_and_member(app_ctx)

    # Default is opted out (hr_enabled = False)
    r0 = member.get("/api/hr/profile")
    assert r0.status_code == 200
    p0 = r0.get_json()
    assert p0["hr_enabled"] is False
    assert p0["effective_hr_max"] == 190
    assert len(p0["zones"]) == 5

    # Opt in and set HR profile
    r1 = member.put(
        "/api/hr/profile",
        json={
            "hr_enabled": True,
            "hr_max": 192,
            "hr_resting": 56,
            "age": 34,
            "body_weight_lb": 182.5,
            "sex": "male",
        },
    )
    assert r1.status_code == 200
    p1 = r1.get_json()
    assert p1["hr_enabled"] is True
    assert p1["hr_max"] == 192
    assert p1["hr_resting"] == 56
    assert p1["zone_method"] == "hrr"
    assert p1["body_weight_lb"] == 182.5

    # Validation rejects resting HR too close to max HR
    bad = member.put("/api/hr/profile", json={"hr_max": 150, "hr_resting": 140})
    assert bad.status_code == 400


def test_session_hr_samples_summary_and_history(app_ctx):
    admin, member, _ = setup_admin_and_member(app_ctx)
    exs = admin.get("/api/exercises?include_unavailable=1").get_json()["exercises"]
    bench_id = next(e for e in exs if e["name"] == "Barbell Bench Press")["id"]

    member.put(
        "/api/hr/profile",
        json={"hr_enabled": True, "hr_max": 200, "age": 30, "body_weight_lb": 180, "sex": "male"},
    )

    s = member.post("/api/sessions/start", json={"title": "HR Session"}).get_json()
    sid = s["id"]
    s = member.post(f"/api/sessions/{sid}/exercises", json={"exercise_id": bench_id, "sets": 1}).get_json()
    st = s["exercises"][0]["sets"][0]
    member.patch(f"/api/sessions/{sid}/sets/{st['id']}", json={"weight_lb": 185, "reps": 8, "done": True})

    # Ingest valid + out-of-range HR samples
    ing = member.post(
        f"/api/sessions/{sid}/hr-samples",
        json={
            "samples": [
                {"elapsed_sec": 0, "bpm": 110},   # Z1
                {"elapsed_sec": 10, "bpm": 130},  # Z2
                {"elapsed_sec": 20, "bpm": 150},  # Z3
                {"elapsed_sec": 30, "bpm": 170},  # Z4
                {"elapsed_sec": 40, "bpm": 0},    # ignored (<30)
                {"elapsed_sec": 45, "bpm": 300},  # ignored (>240)
            ]
        },
    )
    assert ing.status_code == 200
    assert ing.get_json()["inserted"] == 4

    # Other user cannot post samples to member's session
    forbid = admin.post(f"/api/sessions/{sid}/hr-samples", json={"samples": [{"elapsed_sec": 50, "bpm": 140}]})
    assert forbid.status_code == 403

    # End session -> computes avg_hr, max_hr, est_calories (active), gross_calories, hr_zones, and returns hr_samples
    ended = member.post(f"/api/sessions/{sid}/end", json={}).get_json()["session"]
    assert ended["avg_hr"] == 140
    assert ended["max_hr"] == 170
    assert ended["est_calories"] is not None and ended["est_calories"] >= 0
    assert ended["gross_calories"] is not None and ended["gross_calories"] >= ended["est_calories"]
    assert ended["hr_zones"]["z1"] == 10
    assert ended["hr_zones"]["z2"] == 10
    assert ended["hr_zones"]["z3"] == 10
    assert ended["hr_zones"]["z4"] == 5
    assert len(ended["hr_samples"]) == 4

    # HR profile now reports recorded_peak_hr from completed sessions
    prof_after = member.get("/api/hr/profile").get_json()
    assert prof_after["recorded_peak_hr"] == 170

    # Recalculate past session with a per-session resting HR override (switches zones to Karvonen HRR)
    recalc = member.post(f"/api/sessions/{sid}/recalculate-hr", json={"hr_resting": 60})
    assert recalc.status_code == 200
    rs = recalc.get_json()["session"]
    assert rs["hr_resting"] == 60
    assert rs["hr_zones_def"][0]["min_bpm"] == 130  # 60 + 0.50 * (200 - 60)
    assert rs["hr_zones"]["z1"] == 10  # 130 bpm -> Z1 under Karvonen (110 bpm drops below Z1)
    assert rs["hr_zones"]["z2"] == 10  # 150 bpm -> Z2
    assert rs["hr_zones"]["z3"] == 5   # 170 bpm -> Z3

    # Invalid resting HR is rejected
    bad_recalc = member.post(f"/api/sessions/{sid}/recalculate-hr", json={"hr_resting": 195})
    assert bad_recalc.status_code == 400

    # Clearing per-session resting HR reverts to profile zones
    clear_recalc = member.post(f"/api/sessions/{sid}/recalculate-hr", json={"hr_resting": None})
    assert clear_recalc.status_code == 200
    cs = clear_recalc.get_json()["session"]
    assert cs["hr_resting"] is None
    assert cs["hr_zones"]["z1"] == 10
    assert cs["hr_zones"]["z4"] == 5

    # Cannot ingest samples after session has ended
    after = member.post(f"/api/sessions/{sid}/hr-samples", json={"samples": [{"elapsed_sec": 60, "bpm": 130}]})
    assert after.status_code == 400

    # History list includes avg_hr / max_hr / est_calories
    hist = member.get("/api/sessions/history").get_json()["sessions"]
    assert hist[0]["avg_hr"] == 140
    assert hist[0]["max_hr"] == 170

    # Single-session detail includes hr_samples and hr_zones_def
    detail = member.get(f"/api/sessions/{sid}").get_json()
    assert len(detail["hr_samples"]) == 4
    assert len(detail["hr_zones_def"]) == 5

    # Heart Rate stats endpoint returns aggregated metrics & zones when enabled
    hr_st = member.get("/api/stats/heart-rate?days=30").get_json()
    assert hr_st["hr_enabled"] is True
    assert hr_st["session_count"] == 1
    assert hr_st["avg_hr"] == 140
    assert hr_st["peak_hr"] == 170
    assert hr_st["hr_zones"]["z3"] == 10
    assert len(hr_st["points"]) == 1

    # Workout-days trend points include avg_hr & est_calories
    wd = member.get("/api/stats/workout-days?days=30").get_json()["workouts"]
    hr_pts = [p for w in wd for p in w["points"] if p["id"] == sid]
    assert len(hr_pts) == 1
    assert hr_pts[0]["avg_hr"] == 140

    # Disabling HR hides stats data (returns hr_enabled=False)
    member.put("/api/hr/profile", json={"hr_enabled": False})
    hr_off = member.get("/api/stats/heart-rate?days=30").get_json()
    assert hr_off["hr_enabled"] is False
    assert hr_off["session_count"] == 0


def test_set_completed_elapsed_sec_and_mcp_hr_correlation(app_ctx):
    """Completing a set records pause-adjusted completed_elapsed_sec and MCP exposes it with per-set HR."""
    from datetime import datetime, timedelta
    import json
    from app.database import get_gdb
    from tests.conftest import setup_admin_and_member

    _admin, member, _alex_id = setup_admin_and_member(app_ctx)
    member.put("/api/hr/profile", json={"hr_enabled": True, "hr_max": 200, "age": 30, "body_weight_lb": 180})

    # Find a bilateral exercise
    exs = member.get("/api/exercises").get_json()["exercises"]
    bi_ex = next(e for e in exs if e["laterality"] == "bilateral")

    # Start a live session and add the exercise
    sess = member.post("/api/sessions/start", json={"title": "HR Effort Test"}).get_json()
    sid = sess["id"]
    sess = member.post(f"/api/sessions/{sid}/exercises", json={"exercise_id": bi_ex["id"], "sets": 2}).get_json()
    set1_id = sess["exercises"][0]["sets"][0]["id"]

    # Backdate started_at by 180s and set paused_sec=60s -> effective elapsed_sec should be ~120s
    with app_ctx.app_context():
        gdb = get_gdb()
        backdated = (datetime.now() - timedelta(seconds=180)).isoformat(timespec="seconds")
        gdb.execute("UPDATE workout_sessions SET started_at=?, paused_sec=60 WHERE id=?", (backdated, sid))
        gdb.commit()

    # Mark set 1 done -> completed_elapsed_sec should be ~120s (within a few seconds)
    patch_res = member.patch(
        f"/api/sessions/{sid}/sets/{set1_id}",
        json={"weight_lb": 135, "reps": 8, "done": True},
    )
    assert patch_res.status_code == 200
    pdata = patch_res.get_json()
    t_comp = pdata["completed_elapsed_sec"]
    assert t_comp is not None and 115 <= t_comp <= 125

    # Editing weight/reps while already done preserves completed_elapsed_sec
    edit_res = member.patch(
        f"/api/sessions/{sid}/sets/{set1_id}",
        json={"weight_lb": 140, "reps": 8, "done": True},
    )
    assert edit_res.get_json()["completed_elapsed_sec"] == t_comp

    # Post HR samples around t_comp
    hr_res = member.post(
        f"/api/sessions/{sid}/hr-samples",
        json={
            "samples": [
                {"elapsed_sec": t_comp - 30, "bpm": 120},
                {"elapsed_sec": t_comp - 10, "bpm": 145},
                {"elapsed_sec": t_comp, "bpm": 162},
                {"elapsed_sec": t_comp + 10, "bpm": 168},
                {"elapsed_sec": t_comp + 60, "bpm": 110},
            ]
        },
    )
    assert hr_res.status_code == 200

    # Create MCP token for member and verify get_active_session includes live HR & set timing
    tok = member.post("/api/account/mcp/tokens", json={"label": "ai-coach"}).get_json()["secret"]
    active_mcp = member.post(
        "/mcp",
        headers={"Authorization": f"Bearer {tok}"},
        json={
            "jsonrpc": "2.0",
            "id": 1,
            "method": "tools/call",
            "params": {"name": "get_active_session", "arguments": {}},
        },
    )
    assert active_mcp.status_code == 200
    active_payload = json.loads(active_mcp.get_json()["result"]["content"][0]["text"])["active"]
    assert active_payload["exercises"][0]["sets"][0]["completed_elapsed_sec"] == t_comp
    assert active_payload["exercises"][0]["sets"][1]["completed_elapsed_sec"] is None
    assert "hr" not in active_payload["exercises"][0]["sets"][1]

    # End session and verify get_session_detail via /mcp
    end_res = member.post(f"/api/sessions/{sid}/end", json={"notes": ""})
    assert end_res.status_code == 200

    mcp_res = member.post(
        "/mcp",
        headers={"Authorization": f"Bearer {tok}"},
        json={
            "jsonrpc": "2.0",
            "id": 2,
            "method": "tools/call",
            "params": {"name": "get_session_detail", "arguments": {"session_id": sid}},
        },
    )
    assert mcp_res.status_code == 200
    payload = json.loads(mcp_res.get_json()["result"]["content"][0]["text"])
    assert len(payload["hr_samples"]) == 5
    assert len(payload["hr_zones_def"]) == 5

    st1 = payload["exercises"][0]["sets"][0]
    assert st1["completed_elapsed_sec"] == t_comp
    assert st1["hr"]["at_completion_bpm"] == 162
    assert st1["hr"]["peak_bpm"] == 168
    assert st1["hr"]["avg_bpm"] == 149  # round((120+145+162+168)/4)
    assert st1["hr"]["peak_zone"] == 4  # 168 bpm in 200 max -> 84% -> Zone 4

