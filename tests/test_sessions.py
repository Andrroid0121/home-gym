from tests.conftest import setup_admin_and_member


def test_live_session_bilateral_unilateral_volume_extra_sets_and_prs(app_ctx):
    admin, _, _ = setup_admin_and_member(app_ctx)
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
    assert muscles["Obliques"] == 1.0     # 1 primary set (woodchop)
    assert muscles["Abs"] == 0.5          # 0.5 secondary set (woodchop)
    assert muscles["Triceps"] == 1.0      # 2 secondary sets * 0.5

    hist = admin.get(f"/api/stats/exercise/{db_bench_id}").get_json()
    assert len(hist["points"]) == 1
    assert hist["points"][0]["best_weight_lb"] == 45.0



def test_warmup_past_session_edit_save_plan_calendar_and_csv(app_ctx):
    admin, member, _ = setup_admin_and_member(app_ctx)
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



def test_session_pause_resume_and_extra_set_autopopulate(app_ctx):
    admin, member, _ = setup_admin_and_member(app_ctx)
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
    admin, member, _ = setup_admin_and_member(app_ctx)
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



def test_barbell_only_weight_and_past_session_swap(app_ctx):
    admin, member, _ = setup_admin_and_member(app_ctx)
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


def test_barbell_switch_persists_and_warmups_excluded_from_set_counts(app_ctx):
    admin, member, _ = setup_admin_and_member(app_ctx)
    admin.post("/api/admin/equipment", json={"name": "Olympic Bar", "category": "barbell", "config": {"bar_weight": 45}})
    admin.post("/api/admin/equipment", json={"name": "Light Bar", "category": "barbell", "config": {"bar_weight": 15}})
    exs = admin.get("/api/exercises?include_unavailable=1").get_json()["exercises"]
    bench_id = next(e for e in exs if e["name"] == "Barbell Bench Press")["id"]

    s = member.post("/api/sessions/start", json={"title": "Bar & Warmup Test"}).get_json()
    sid = s["id"]
    s = member.post(f"/api/sessions/{sid}/exercises", json={"exercise_id": bench_id, "sets": 2}).get_json()
    se_id = s["exercises"][0]["id"]
    assert s["exercises"][0]["bar_weight_lb"] == 45.0
    assert len(s["exercises"][0]["sets"]) == 2

    # Switch to 15 lb bar -> persists across reload
    upd = member.patch(f"/api/sessions/{sid}/exercises/{se_id}", json={"bar_weight_lb": 15})
    assert upd.status_code == 200
    assert upd.get_json()["bar_weight_lb"] == 15.0
    active = member.get("/api/sessions/active").get_json()["active"]
    assert active["exercises"][0]["bar_weight_lb"] == 15.0

    # Mark Set 1 as warm-up -> automatically appends a 3rd set so 2 working sets remain
    s1 = active["exercises"][0]["sets"][0]
    w_res = member.patch(f"/api/sessions/{sid}/sets/{s1['id']}", json={"weight_lb": 65, "reps": 10, "done": True, "is_warmup": True})
    assert w_res.status_code == 200
    assert w_res.get_json()["sets_changed"] is True

    active2 = member.get("/api/sessions/active").get_json()["active"]
    sets = active2["exercises"][0]["sets"]
    assert len(sets) == 3
    assert sum(1 for st in sets if not st["is_warmup"]) == 2

    # Complete the 2 working sets, end session -> history set_count excludes the warm-up (2, not 3)
    for st in sets[1:]:
        member.patch(f"/api/sessions/{sid}/sets/{st['id']}", json={"weight_lb": 65, "reps": 8, "done": True})
    member.post(f"/api/sessions/{sid}/end", json={})

    hist = member.get("/api/sessions/history").get_json()["sessions"]
    row = next(r for r in hist if r["id"] == sid)
    assert row["set_count"] == 2
    detail = member.get(f"/api/sessions/{sid}").get_json()
    assert detail["exercises"][0]["bar_weight_lb"] == 15.0


def test_next_session_remembers_bar_and_plates(app_ctx):
    admin, member, _ = setup_admin_and_member(app_ctx)
    admin.post("/api/admin/equipment", json={"name": "Olympic Bar", "category": "barbell", "config": {"bar_weight": 45}})
    admin.post("/api/admin/equipment", json={"name": "Light Bar", "category": "barbell", "config": {"bar_weight": 15}})
    exs = admin.get("/api/exercises?include_unavailable=1").get_json()["exercises"]
    bench_id = next(e for e in exs if e["name"] == "Barbell Bench Press")["id"]

    # Week 1: 15 lb bar + one 25 lb plate per side = 65 lb
    s = member.post("/api/sessions/start", json={"title": "Week 1"}).get_json()
    sid = s["id"]
    s = member.post(f"/api/sessions/{sid}/exercises", json={"exercise_id": bench_id, "sets": 2}).get_json()
    se = s["exercises"][0]
    member.patch(f"/api/sessions/{sid}/exercises/{se['id']}", json={"bar_weight_lb": 15})
    for st in se["sets"]:
        r = member.patch(
            f"/api/sessions/{sid}/sets/{st['id']}",
            json={"weight_lb": 65, "reps": 8, "done": True, "plate_counts": {"25": 2, "10": 0}},
        )
        assert r.status_code == 200
    member.post(f"/api/sessions/{sid}/end", json={})

    # Week 2: same exercise starts on the 15 lb bar with the same plates
    s2 = member.post("/api/sessions/start", json={"title": "Week 2"}).get_json()
    s2 = member.post(f"/api/sessions/{s2['id']}/exercises", json={"exercise_id": bench_id, "sets": 2}).get_json()
    ex2 = s2["exercises"][0]
    assert ex2["bar_weight_lb"] == 15.0
    for st in ex2["sets"]:
        assert st["weight_lb"] == 65.0
        assert st["plate_counts"] == {"25": 2}


def test_bodyweight_max_reps_pr(app_ctx):
    admin, member, _ = setup_admin_and_member(app_ctx)
    exs = admin.get("/api/exercises?include_unavailable=1").get_json()["exercises"]
    pushup = next(e for e in exs if e["name"] == "Push-Up")
    assert pushup["load_type"] == "bodyweight"

    # First unweighted Push-Up session: 12 reps -> triggers max_reps PR
    s1 = member.post("/api/sessions/start", json={"title": "BW 1"}).get_json()
    s1 = member.post(f"/api/sessions/{s1['id']}/exercises", json={"exercise_id": pushup["id"], "sets": 1}).get_json()
    st1 = s1["exercises"][0]["sets"][0]
    member.patch(f"/api/sessions/{s1['id']}/sets/{st1['id']}", json={"weight_lb": None, "reps": 12, "done": True})
    end1 = member.post(f"/api/sessions/{s1['id']}/end", json={}).get_json()
    assert end1["session"]["total_volume_lb"] == 0.0
    assert any(p["type"] == "max_reps" and p["value_reps"] == 12 and p["previous_reps"] == 0 for p in end1["new_prs"])

    # Second session: 10 reps (below 12) -> no PR
    s2 = member.post("/api/sessions/start", json={"title": "BW 2"}).get_json()
    s2 = member.post(f"/api/sessions/{s2['id']}/exercises", json={"exercise_id": pushup["id"], "sets": 1}).get_json()
    st2 = s2["exercises"][0]["sets"][0]
    member.patch(f"/api/sessions/{s2['id']}/sets/{st2['id']}", json={"weight_lb": 0, "reps": 10, "done": True})
    end2 = member.post(f"/api/sessions/{s2['id']}/end", json={}).get_json()
    assert end2["new_prs"] == []

    # Third session: 15 reps -> new max_reps PR with previous_reps=12
    s3 = member.post("/api/sessions/start", json={"title": "BW 3"}).get_json()
    s3 = member.post(f"/api/sessions/{s3['id']}/exercises", json={"exercise_id": pushup["id"], "sets": 1}).get_json()
    st3 = s3["exercises"][0]["sets"][0]
    member.patch(f"/api/sessions/{s3['id']}/sets/{st3['id']}", json={"weight_lb": None, "reps": 15, "done": True})
    end3 = member.post(f"/api/sessions/{s3['id']}/end", json={}).get_json()
    assert any(p["type"] == "max_reps" and p["value_reps"] == 15 and p["previous_reps"] == 12 for p in end3["new_prs"])


def test_uncompleted_sets_pruned_on_session_end(app_ctx):
    admin, member, _ = setup_admin_and_member(app_ctx)
    exs = admin.get("/api/exercises?include_unavailable=1").get_json()["exercises"]
    pushup = next(e for e in exs if e["name"] == "Push-Up")
    plank = next(e for e in exs if e["name"] == "Plank")

    s = member.post("/api/sessions/start", json={"title": "Early End"}).get_json()
    sid = s["id"]
    member.post(f"/api/sessions/{sid}/exercises", json={"exercise_id": pushup["id"], "sets": 3})
    s = member.post(f"/api/sessions/{sid}/exercises", json={"exercise_id": plank["id"], "sets": 2}).get_json()

    pu_sets = s["exercises"][0]["sets"]
    # Complete Set 1, pre-fill Set 2 (like autopopulateNextSet) WITHOUT marking done, leave Set 3 & all Plank sets unchecked
    member.patch(f"/api/sessions/{sid}/sets/{pu_sets[0]['id']}", json={"reps": 15, "done": True})
    member.patch(f"/api/sessions/{sid}/sets/{pu_sets[1]['id']}", json={"reps": 15, "done": False})

    ended = member.post(f"/api/sessions/{sid}/end", json={}).get_json()["session"]
    # Only Push-Up remains (Plank had 0 completed sets), and only Set 1 is recorded
    assert len(ended["exercises"]) == 1
    assert ended["exercises"][0]["exercise_name"] == "Push-Up"
    assert len(ended["exercises"][0]["sets"]) == 1
    assert ended["exercises"][0]["sets"][0]["reps"] == 15
    assert ended["exercises"][0]["sets"][0]["done"] is True


def test_warmup_toggle_preserves_added_sets(app_ctx):
    admin, member, _ = setup_admin_and_member(app_ctx)
    exs = admin.get("/api/exercises?include_unavailable=1").get_json()["exercises"]
    bench_id = next(e for e in exs if e["name"] == "Barbell Bench Press")["id"]

    s = member.post("/api/sessions/start", json={"title": "Add Set Warmup Test"}).get_json()
    sid = s["id"]
    s = member.post(f"/api/sessions/{sid}/exercises", json={"exercise_id": bench_id, "sets": 2}).get_json()
    se_id = s["exercises"][0]["id"]
    assert len(s["exercises"][0]["sets"]) == 2

    # Add an extra working set -> now 3 working sets
    s = member.post(f"/api/sessions/{sid}/exercises/{se_id}/sets").get_json()
    sets = s["exercises"][0]["sets"]
    assert len(sets) == 3
    assert sum(1 for st in sets if not st["is_warmup"]) == 3

    # Mark Set 1 as warm-up -> appends replacement working set so all 3 working sets remain (4 total)
    w_on = member.patch(f"/api/sessions/{sid}/sets/{sets[0]['id']}", json={"is_warmup": True})
    assert w_on.status_code == 200
    assert w_on.get_json()["sets_changed"] is True
    active = member.get("/api/sessions/active").get_json()["active"]
    sets = active["exercises"][0]["sets"]
    assert len(sets) == 4
    assert sum(1 for st in sets if not st["is_warmup"]) == 3

    # Un-mark Set 1 as warm-up -> removes trailing untouched working set, restoring 3 working sets
    w_off = member.patch(f"/api/sessions/{sid}/sets/{sets[0]['id']}", json={"is_warmup": False})
    assert w_off.status_code == 200
    assert w_off.get_json()["sets_changed"] is True
    active2 = member.get("/api/sessions/active").get_json()["active"]
    sets2 = active2["exercises"][0]["sets"]
    assert len(sets2) == 3
    assert sum(1 for st in sets2 if not st["is_warmup"]) == 3


def test_free_weights_supports_plates_scoping_and_default_bar(app_ctx):
    admin, member, _ = setup_admin_and_member(app_ctx)

    # Add two barbells: Olympic Bar (45 lb) and Loadable Dumbbell (10 lb)
    oly_bar = admin.post(
        "/api/admin/equipment",
        json={"name": "Olympic Barbell", "category": "barbell", "config": {"bar_weight": 45}},
    ).get_json()
    loadable_bar = admin.post(
        "/api/admin/equipment",
        json={"name": "Loadable Dumbbell", "category": "barbell", "config": {"bar_weight": 10}},
    ).get_json()

    # Hex Dumbbells opt into supports_plates with default_bar_id = Loadable Dumbbell (10 lb)
    hex_res = admin.post(
        "/api/admin/equipment",
        json={
            "name": "Hex Dumbbells",
            "category": "free_weights",
            "config": {
                "weights": [10, 20, 30],
                "pair": True,
                "supports_plates": True,
                "default_bar_id": loadable_bar["id"],
            },
        },
    )
    assert hex_res.status_code == 201
    hex_eq = hex_res.get_json()
    assert hex_eq["summary"] == "3 pairs: 10-30 lb · supports plates"

    # Kettlebells do NOT opt into supports_plates
    kb_eq = admin.post(
        "/api/admin/equipment",
        json={"name": "Kettlebells", "category": "free_weights", "config": {"weights": [15, 25], "pair": False}},
    ).get_json()
    assert "supports plates" not in kb_eq["summary"]

    # Create a Kettlebell exercise linked specifically to Kettlebells
    kb_ex = admin.post(
        "/api/admin/exercises",
        json={
            "name": "KB Goblet Press",
            "required_equipment_ids": [kb_eq["id"]],
            "laterality": "bilateral",
            "load_type": "total",
            "primary_muscles": ["Shoulders"],
        },
    ).get_json()

    # Link stock Dumbbell Bench Press & Single-Arm Dumbbell Row to Hex Dumbbells
    exs = admin.get("/api/exercises?include_unavailable=1").get_json()["exercises"]
    db_bench = next(e for e in exs if e["name"] == "Dumbbell Bench Press")
    db_row = next(e for e in exs if e["name"] == "Single-Arm Dumbbell Row")
    admin.put(f"/api/admin/exercises/{db_bench['id']}", json={"required_equipment_ids": [hex_eq["id"]]})
    admin.put(f"/api/admin/exercises/{db_row['id']}", json={"required_equipment_ids": [hex_eq["id"]]})

    s = member.post("/api/sessions/start", json={"title": "Scoped Plate Option"}).get_json()
    sid = s["id"]
    member.post(f"/api/sessions/{sid}/exercises", json={"exercise_id": db_bench["id"], "sets": 1})
    member.post(f"/api/sessions/{sid}/exercises", json={"exercise_id": db_row["id"], "sets": 1})
    s = member.post(f"/api/sessions/{sid}/exercises", json={"exercise_id": kb_ex["id"], "sets": 1}).get_json()

    ex_bi, ex_uni, ex_kb = s["exercises"][0], s["exercises"][1], s["exercises"][2]
    # Hex Dumbbells exercises get both fixed weights AND default 10 lb bar option
    assert ex_bi["bar_weight_lb"] is None
    assert ex_bi["available_weights"] == [10.0, 20.0, 30.0]
    assert ex_bi["plate_bar_weight_lb"] == 10.0
    assert ex_bi["default_plate_mode"] is False
    assert ex_uni["available_weights"] == [10.0, 20.0, 30.0]
    assert ex_uni["plate_bar_weight_lb"] == 10.0
    assert ex_uni["default_plate_mode"] is False
    # Kettlebells exercise does NOT get plate option (intentional scoping!)
    assert ex_kb["available_weights"] == [15.0, 25.0]
    assert ex_kb["plate_bar_weight_lb"] is None
    assert ex_kb["default_plate_mode"] is False
    assert oly_bar["id"] != loadable_bar["id"]

    # Logging total weight (handle + plates) computes volume accurately for both per_hand & unilateral
    r_bi = member.patch(
        f"/api/sessions/{sid}/sets/{ex_bi['sets'][0]['id']}",
        json={"weight_lb": 35, "reps": 10, "done": True},
    ).get_json()
    assert r_bi["volume_lb"] == 700.0  # 35 * 2 * 10

    r_uni = member.patch(
        f"/api/sessions/{sid}/sets/{ex_uni['sets'][0]['id']}",
        json={"left_weight_lb": 40, "left_reps": 10, "left_done": True, "right_weight_lb": 40, "right_reps": 10, "right_done": True},
    ).get_json()
    assert r_uni["volume_lb"] == 800.0  # 40*10 + 40*10



def test_set_cannot_be_completed_without_reps(app_ctx):
    admin, member, _ = setup_admin_and_member(app_ctx)
    exs = admin.get("/api/exercises?include_unavailable=1").get_json()["exercises"]
    bench = next(e for e in exs if e["name"] == "Dumbbell Bench Press")
    chop = next(e for e in exs if e["name"] == "Cable Woodchop")

    s = member.post("/api/sessions/start", json={"title": "Reps Required"}).get_json()
    sid = s["id"]
    member.post(f"/api/sessions/{sid}/exercises", json={"exercise_id": bench["id"], "sets": 1})
    s = member.post(f"/api/sessions/{sid}/exercises", json={"exercise_id": chop["id"], "sets": 1}).get_json()
    bi_set = s["exercises"][0]["sets"][0]
    uni_set = s["exercises"][1]["sets"][0]

    # Bilateral: blank or zero reps can't be marked done
    for reps in (None, 0):
        r = member.patch(f"/api/sessions/{sid}/sets/{bi_set['id']}", json={"weight_lb": 40, "reps": reps, "done": True})
        assert r.status_code == 400
    ok = member.patch(f"/api/sessions/{sid}/sets/{bi_set['id']}", json={"weight_lb": 40, "reps": 8, "done": True})
    assert ok.status_code == 200 and ok.get_json()["done"] is True

    # Unilateral: each side needs its own reps
    r = member.patch(
        f"/api/sessions/{sid}/sets/{uni_set['id']}",
        json={"left_weight_lb": 30, "left_reps": 10, "left_done": True, "right_weight_lb": 30, "right_reps": 0, "right_done": True},
    )
    assert r.status_code == 400
    ok = member.patch(
        f"/api/sessions/{sid}/sets/{uni_set['id']}",
        json={"left_weight_lb": 30, "left_reps": 10, "left_done": True},
    )
    assert ok.status_code == 200 and ok.get_json()["left_done"] is True


def test_next_session_remembers_dumbbell_handle_and_plate_mode(app_ctx):
    admin, member, _ = setup_admin_and_member(app_ctx)
    short_h = admin.post(
        "/api/admin/equipment", json={"name": "Short Handle", "category": "barbell", "config": {"bar_weight": 10}}
    ).get_json()
    admin.post("/api/admin/equipment", json={"name": "Long Handle", "category": "barbell", "config": {"bar_weight": 15}})
    hex_eq = admin.post(
        "/api/admin/equipment",
        json={
            "name": "Hex Dumbbells",
            "category": "free_weights",
            "config": {"weights": [10, 20, 30], "pair": True, "supports_plates": True, "default_bar_id": short_h["id"]},
        },
    ).get_json()
    exs = admin.get("/api/exercises?include_unavailable=1").get_json()["exercises"]
    db_bench = next(e for e in exs if e["name"] == "Dumbbell Bench Press")
    admin.put(f"/api/admin/exercises/{db_bench['id']}", json={"required_equipment_ids": [hex_eq["id"]]})

    s = member.post("/api/sessions/start", json={"title": "DB Week 1"}).get_json()
    sid = s["id"]
    s = member.post(f"/api/sessions/{sid}/exercises", json={"exercise_id": db_bench["id"], "sets": 1}).get_json()
    ex = s["exercises"][0]
    assert ex["plate_bar_weight_lb"] == 10.0
    assert ex["default_plate_mode"] is False
    r = member.patch(
        f"/api/sessions/{sid}/exercises/{ex['id']}", json={"plate_bar_weight_lb": 15, "plate_mode": True}
    )
    assert r.status_code == 200
    member.patch(
        f"/api/sessions/{sid}/sets/{ex['sets'][0]['id']}",
        json={"weight_lb": 35, "reps": 10, "done": True, "plate_counts": {"10": 2}},
    )
    member.post(f"/api/sessions/{sid}/end", json={})

    s2 = member.post("/api/sessions/start", json={"title": "DB Week 2"}).get_json()
    s2 = member.post(f"/api/sessions/{s2['id']}/exercises", json={"exercise_id": db_bench["id"], "sets": 1}).get_json()
    ex2 = s2["exercises"][0]
    assert ex2["plate_bar_weight_lb"] == 15.0
    assert ex2["default_plate_mode"] is True
    assert ex2["sets"][0]["weight_lb"] == 35.0
    assert ex2["sets"][0]["plate_counts"] == {"10": 2}
