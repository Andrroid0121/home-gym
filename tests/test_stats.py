from tests.conftest import setup_admin_and_member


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
    assert by_id[bench_id]["metric"] == "best_weight_lb"
    assert by_id[pullup_id]["metric"] == "max_reps"
    assert by_id[plank_id]["metric"] == "best_duration_sec"

    # Verify enriched per-session metrics & all-time PR summaries
    assert by_id[bench_id]["pr"]["max_weight_lb"] == 155.0
    assert by_id[bench_id]["pr"]["best_session_volume_lb"] == 2700.0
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


def test_tracked_workouts_crud_metrics_and_order(app_ctx):
    admin, member, _ = setup_admin_and_member(app_ctx)
    exs = admin.get("/api/exercises?include_unavailable=1").get_json()["exercises"]
    bench_id = next(e for e in exs if e["name"] == "Barbell Bench Press")["id"]

    # Log 2 Push sessions and 1 Pull session
    for title, w in [("Push Day", 135), ("Push Day", 145), ("Pull Day", 115)]:
        s = member.post("/api/sessions/start", json={"title": title}).get_json()
        sid = s["id"]
        sess = member.post(f"/api/sessions/{sid}/exercises", json={"exercise_id": bench_id, "sets": 2}).get_json()
        for st in sess["exercises"][0]["sets"]:
            member.patch(f"/api/sessions/{sid}/sets/{st['id']}", json={"weight_lb": w, "reps": 10, "done": True})
        member.post(f"/api/sessions/{sid}/end", json={})

    init = member.get("/api/stats/tracked-workouts?days=30").get_json()
    assert init["workouts"] == []
    avail_by_label = {w["label"]: w for w in init["available"]}
    assert avail_by_label["Push Day"]["session_count"] == 2
    assert avail_by_label["Pull Day"]["session_count"] == 1

    push_key = avail_by_label["Push Day"]["key"]
    pull_key = avail_by_label["Pull Day"]["key"]

    # Pin both workouts
    assert member.post("/api/stats/tracked-workouts", json={"workout_key": push_key}).status_code == 201
    assert member.post("/api/stats/tracked-workouts", json={"workout_key": pull_key}).status_code == 201

    data = member.get("/api/stats/tracked-workouts?days=30").get_json()
    assert [w["key"] for w in data["workouts"]] == [push_key, pull_key]
    assert data["workouts"][0]["metric"] == "volume_lb"
    assert data["workouts"][0]["best_volume_lb"] == 2900.0
    assert len(data["workouts"][0]["points"]) == 2

    # Update metric via PATCH
    assert member.patch("/api/stats/tracked-workouts", json={"workout_key": push_key, "metric": "avg_hr"}).status_code == 200
    assert member.patch("/api/stats/tracked-workouts", json={"workout_key": push_key, "metric": "bad"}).status_code == 400
    data2 = member.get("/api/stats/tracked-workouts?days=30").get_json()
    assert next(w for w in data2["workouts"] if w["key"] == push_key)["metric"] == "avg_hr"

    # Reorder via PUT
    assert member.put("/api/stats/tracked-workouts/order", json={"workout_keys": [pull_key, push_key]}).status_code == 200
    reordered = member.get("/api/stats/tracked-workouts?days=30").get_json()
    assert [w["key"] for w in reordered["workouts"]] == [pull_key, push_key]

    # Remove via DELETE
    assert member.delete("/api/stats/tracked-workouts", json={"workout_key": pull_key}).status_code == 200
    data3 = member.get("/api/stats/tracked-workouts?days=30").get_json()
    assert [w["key"] for w in data3["workouts"]] == [push_key]
