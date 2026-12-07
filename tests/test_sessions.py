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
    assert muscles["Core"] == 1.0         # 1 primary set (woodchop)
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


def test_workout_day_trends_groups_active_plan_days_and_other_workouts(app_ctx):
    admin, member, _ = setup_admin_and_member(app_ctx)
    exs = admin.get("/api/exercises?include_unavailable=1").get_json()["exercises"]
    bench_id = next(e for e in exs if e["name"] == "Barbell Bench Press")["id"]
    squat_id = next(e for e in exs if e["name"] == "Barbell Back Squat")["id"]

    plan = member.post(
        "/api/plans",
        json={
            "name": "Upper Lower",
            "days": [
                {"name": "Upper", "exercises": [{"exercise_id": bench_id, "sets": 2}]},
                {"name": "Lower", "exercises": [{"exercise_id": squat_id, "sets": 2}]},
            ],
        },
    ).get_json()
    member.put("/api/plans/active", json={"plan_id": plan["id"]})
    upper_day, lower_day = plan["days"]

    # Log 2 Upper sessions (increasing volume) and 1 custom session
    for w in (135, 145):
        s = member.post("/api/sessions/start", json={"plan_id": plan["id"], "day_id": upper_day["id"]}).get_json()
        for st in s["exercises"][0]["sets"]:
            member.patch(f"/api/sessions/{s['id']}/sets/{st['id']}", json={"weight_lb": w, "reps": 10, "done": True})
        member.post(f"/api/sessions/{s['id']}/end", json={})

    cust = member.post("/api/sessions/start", json={"title": "Bonus Cardio"}).get_json()
    member.post(f"/api/sessions/{cust['id']}/end", json={})

    res = member.get("/api/stats/workout-days?days=30")
    assert res.status_code == 200
    data = res.get_json()
    assert data["active_plan_name"] == "Upper Lower"
    upper_bucket = next(w for w in data["workouts"] if w["label"] == "Upper" and w["group"] == "active")
    lower_bucket = next(w for w in data["workouts"] if w["label"] == "Lower" and w["group"] == "active")
    other_bucket = next(w for w in data["workouts"] if w["label"] == "Bonus Cardio" and w["group"] == "other")

    assert len(upper_bucket["points"]) == 2
    assert [p["volume_lb"] for p in upper_bucket["points"]] == [2700.0, 2900.0]
    assert [p["working_sets"] for p in upper_bucket["points"]] == [2, 2]
    assert len(lower_bucket["points"]) == 0
    assert len(other_bucket["points"]) == 1


def test_tracked_exercises_crud_metrics_and_pr_summaries(app_ctx):
    admin, member, _ = setup_admin_and_member(app_ctx)
    exs = admin.get("/api/exercises?include_unavailable=1").get_json()["exercises"]
    bench_id = next(e for e in exs if e["name"] == "Barbell Bench Press")["id"]
    pullup_id = next(e for e in exs if e["name"] == "Pull-Up")["id"]
    plank_id = next(e for e in exs if e["name"] == "Plank")["id"]

    # Log 2 sessions with bench (weighted), pull-up (bodyweight), and plank (timed)
    for bench_w, bench_r, pu_r, plank_s in [(135, 10, 8, 60), (155, 8, 12, 90)]:
        s = member.post("/api/sessions/start", json={"title": "Mix"}).get_json()
        sid = s["id"]
        for eid, w, r in [(bench_id, bench_w, bench_r), (pullup_id, 0, pu_r), (plank_id, 0, plank_s)]:
            sess = member.post(f"/api/sessions/{sid}/exercises", json={"exercise_id": eid, "sets": 2}).get_json()
            ex = next(e for e in sess["exercises"] if e["exercise_id"] == eid)
            for st in ex["sets"]:
                member.patch(f"/api/sessions/{sid}/sets/{st['id']}", json={"weight_lb": w, "reps": r, "done": True})
        member.post(f"/api/sessions/{sid}/end", json={})

    # Initially empty
    init = member.get("/api/stats/tracked-exercises?days=30").get_json()
    assert init["exercises"] == []
    assert init["logged_counts"][str(bench_id)] == 2

    # Pin all 3 exercises -> defaults tailored to load_type
    assert member.post("/api/stats/tracked-exercises", json={"exercise_id": bench_id}).status_code == 201
    assert member.post("/api/stats/tracked-exercises", json={"exercise_id": pullup_id}).status_code == 201
    assert member.post("/api/stats/tracked-exercises", json={"exercise_id": plank_id}).status_code == 201

    data = member.get("/api/stats/tracked-exercises?days=30").get_json()
    by_id = {e["exercise_id"]: e for e in data["exercises"]}
    assert by_id[bench_id]["metric"] == "best_est_1rm_lb"
    assert by_id[pullup_id]["metric"] == "max_reps"
    assert by_id[plank_id]["metric"] == "best_duration_sec"

    # Verify enriched per-session metrics & all-time PR summaries
    assert by_id[bench_id]["pr"]["max_weight_lb"] == 155.0
    assert by_id[bench_id]["pr"]["max_reps"] == 10
    assert [p["max_reps"] for p in by_id[bench_id]["points"]] == [10, 8]
    assert [p["total_reps"] for p in by_id[bench_id]["points"]] == [20, 16]
    assert [p["best_set_volume_lb"] for p in by_id[bench_id]["points"]] == [1350.0, 1240.0]
    assert [p["total_duration_sec"] for p in by_id[plank_id]["points"]] == [120, 180]
    assert by_id[plank_id]["pr"]["best_duration_sec"] == 90

    # Persist metric selection via PATCH
    assert member.patch(f"/api/stats/tracked-exercises/{bench_id}", json={"metric": "total_volume_lb"}).status_code == 200
    assert member.patch(f"/api/stats/tracked-exercises/{bench_id}", json={"metric": "not_a_metric"}).status_code == 400
    data2 = member.get("/api/stats/tracked-exercises?days=30").get_json()
    assert next(e for e in data2["exercises"] if e["exercise_id"] == bench_id)["metric"] == "total_volume_lb"

    # Reorder tracked exercises via PUT
    assert member.put("/api/stats/tracked-exercises/order", json={"exercise_ids": [plank_id, pullup_id, bench_id]}).status_code == 200
    reordered = member.get("/api/stats/tracked-exercises?days=30").get_json()
    assert [e["exercise_id"] for e in reordered["exercises"]] == [plank_id, pullup_id, bench_id]

    # Remove tracked exercise via DELETE
    assert member.delete(f"/api/stats/tracked-exercises/{pullup_id}").status_code == 200
    data3 = member.get("/api/stats/tracked-exercises?days=30").get_json()
    assert [e["exercise_id"] for e in data3["exercises"]] == [plank_id, bench_id]
