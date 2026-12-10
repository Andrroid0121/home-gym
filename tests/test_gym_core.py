import re
from tests.conftest import setup_admin_and_member


def test_equipment_and_exercise_library_filtering(app_ctx):
    admin, member, _ = setup_admin_and_member(app_ctx)

    # Stock exercises are seeded automatically (include_unavailable=1 shows all)
    all_ex = member.get("/api/exercises?include_unavailable=1").get_json()["exercises"]
    assert len(all_ex) >= 40
    db_bench = next(e for e in all_ex if e["name"] == "Dumbbell Bench Press")
    assert db_bench["laterality"] == "bilateral"
    assert db_bench["load_type"] == "per_hand"

    chop = next(e for e in all_ex if e["name"] == "Cable Woodchop")
    assert chop["laterality"] == "unilateral"
    assert chop["load_type"] == "per_side"

    # Member can read equipment and exercises, but cannot mutate either
    assert member.get("/api/equipment").status_code == 200
    assert member.post("/api/admin/equipment", json={"name": "DBs", "category": "free_weights"}).status_code == 403
    assert member.post(
        "/api/exercises",
        json={
            "name": "Member Pushup",
            "equipment_category": "bodyweight",
            "laterality": "bilateral",
            "load_type": "bodyweight",
            "primary_muscles": ["Chest"],
        },
    ).status_code == 405
    assert member.post(
        "/api/admin/exercises",
        json={
            "name": "Member Pushup",
            "equipment_category": "bodyweight",
            "laterality": "bilateral",
            "load_type": "bodyweight",
            "primary_muscles": ["Chest"],
        },
    ).status_code == 403

    # By default, /api/exercises only shows exercises matching available gym equipment (bodyweight initially)
    avail_before = member.get("/api/exercises").get_json()["exercises"]
    assert all(e["equipment_category"] == "bodyweight" for e in avail_before)

    # Admin cannot create an exercise for equipment not in the gym
    r_bad_ex = admin.post(
        "/api/admin/exercises",
        json={
            "name": "Kettlebell Snatch",
            "equipment_category": "free_weights",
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
            "category": "free_weights",
            "config": {"weights": [5, 10, 15, 20, 25, 30, 40, 50], "pair": True},
        },
    )
    assert r1.status_code == 201
    assert "5-50 lb" in r1.get_json()["summary"]

    r2 = admin.post(
        "/api/admin/equipment",
        json={
            "name": "Cable Pulley",
            "category": "other",
            "config": {"plate_loaded": True, "ratio": "1:1"},
        },
    )
    assert r2.status_code == 201

    avail_after = member.get("/api/exercises").get_json()["exercises"]
    cats = {e["equipment_category"] for e in avail_after}
    assert {"bodyweight", "free_weights", "other"}.issubset(cats)
    assert "barbell" not in cats

    # Multi-equipment check: adding barbell + plates unlocks Barbell Deadlift, but NOT Barbell Bench Press (needs bench + rack)
    admin.post("/api/admin/equipment", json={"name": "Olympic Bar", "category": "barbell", "config": {"bar_weight": 45}})
    admin.post("/api/admin/equipment", json={"name": "Bumper Plates", "category": "plates", "config": {"pairs": {"45": 2}}})
    names_bp = {e["name"] for e in member.get("/api/exercises").get_json()["exercises"]}
    assert "Barbell Deadlift" in names_bp
    assert "Barbell Bench Press" not in names_bp
    assert "Barbell Back Squat" not in names_bp

    admin.post("/api/admin/equipment", json={"name": "Power Rack", "category": "stations"})
    names_bpr = {e["name"] for e in member.get("/api/exercises").get_json()["exercises"]}
    assert "Barbell Back Squat" in names_bpr
    assert "Barbell Bench Press" not in names_bpr

    admin.post("/api/admin/equipment", json={"name": "Adjustable Bench", "category": "bench"})
    avail_with_all = member.get("/api/exercises").get_json()["exercises"]
    names_all = {e["name"] for e in avail_with_all}
    assert "Barbell Bench Press" in names_all
    # Plates are implied and hidden from display names; equipment displays by type
    bb_bench = next(e for e in avail_with_all if e["name"] == "Barbell Bench Press")
    assert bb_bench["equipment_names"] == ["Barbells", "Stations", "Benches"]

    # Member can see added equipment, but cannot edit or delete it
    member_eq = member.get("/api/equipment").get_json()["equipment"]
    assert any(e["name"] == "Cable Pulley" for e in member_eq)
    cable_id = r2.get_json()["id"]
    assert member.put(f"/api/admin/equipment/{cable_id}", json={"name": "Hacked"}).status_code == 403
    assert member.delete(f"/api/admin/equipment/{cable_id}").status_code == 403

    # Admin adds an accessory and creates an exercise with category + specific accessory
    rope_id = admin.post("/api/admin/equipment", json={"name": "Tricep Rope", "category": "accessory"}).get_json()["id"]
    r_ok_ex = admin.post(
        "/api/admin/exercises",
        json={
            "name": "High-to-Low Cable Chop",
            "required_equipment": ["other"],
            "required_equipment_ids": [rope_id],
            "laterality": "unilateral",
            "load_type": "per_side",
            "primary_muscles": ["Abs"],
            "url": "https://example.com/cable-chop",
            "notes": "Keep arms straight",
        },
    )
    assert r_ok_ex.status_code == 201
    ex_id = r_ok_ex.get_json()["id"]
    assert r_ok_ex.get_json()["url"] == "https://example.com/cable-chop"
    assert r_ok_ex.get_json()["required_equipment"] == ["other", "accessory"]
    assert r_ok_ex.get_json()["required_equipment_ids"] == [rope_id]
    assert r_ok_ex.get_json()["equipment_names"] == ["Other", "Tricep Rope"]

    # Member can see the exercise, but cannot edit or delete it
    assert member.put(f"/api/admin/exercises/{ex_id}", json={"name": "Hacked"}).status_code == 403
    assert member.delete(f"/api/admin/exercises/{ex_id}").status_code == 403

    # Invalid URL scheme rejected
    assert admin.post(
        "/api/admin/exercises",
        json={
            "name": "Bad URL Exercise",
            "equipment_category": "other",
            "laterality": "bilateral",
            "load_type": "total",
            "primary_muscles": ["Abs"],
            "url": "javascript:alert(1)",
        },
    ).status_code == 400



def test_trainer_assignment_and_coaching_mode(app_ctx):
    admin, member, alex_id = setup_admin_and_member(app_ctx)

    # Create a second user who is NOT assigned to Alex
    admin.post("/api/admin/users", json={"username": "Sam", "password": "password123"})
    sam = app_ctx.test_client()
    sam.post("/api/login", json={"username": "Sam", "password": "password123"})

    # Sam cannot act as Alex
    assert sam.get("/api/sessions/history", headers={"X-Act-As-User": str(alex_id)}).status_code == 403

    # Admin assigns themselves (id=1) as trainer for Alex
    users = admin.get("/api/admin/users").get_json()
    admin_id = next(u["id"] for u in users if u["username"] == "Admin")
    assert admin.put(f"/api/admin/trainers/{admin_id}/clients", json={"client_ids": [alex_id]}).status_code == 200

    # Session info for Admin now lists Alex as a client
    sess_info = admin.get("/api/session").get_json()
    assert any(c["id"] == alex_id for c in sess_info["clients"])

    # Admin starts and ends a custom workout FOR Alex using X-Act-As-User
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
    assert end["session"]["logged_by_user_id"] == admin_id

    # Alex sees the coached session in their own history!
    alex_hist = member.get("/api/sessions/history").get_json()["sessions"]
    assert len(alex_hist) == 1
    assert alex_hist[0]["title"] == "Coached Leg Day"
    assert alex_hist[0]["logged_by_name"] == "Admin"




def test_index_cache_busting_static_assets(app_ctx):
    client = app_ctx.test_client()
    res = client.get("/")
    assert res.status_code == 200
    assert res.headers.get("Cache-Control") == "no-cache"
    html = res.data.decode("utf-8")
    assert "<title>Home Gym</title>" in html
    assert "{{APP_NAME}}" not in html
    assert re.search(r'href="static/app\.css\?v=\d+"', html)
    assert re.search(r'src="static/js/plates\.js\?v=\d+"', html)
    assert re.search(r'src="static/js/share\.js\?v=\d+"', html)
    assert re.search(r'src="static/js/workout_start\.js\?v=\d+"', html)


def test_custom_app_name_from_config(app_ctx, monkeypatch):
    monkeypatch.setenv("GYM_APP_NAME", "Garage Iron")
    client = app_ctx.test_client()
    html = client.get("/").data.decode("utf-8")
    assert "<title>Garage Iron</title>" in html
    assert "<span>Garage Iron</span>" in html
    manifest = client.get("/manifest.webmanifest").get_json()
    assert manifest["name"] == "Garage Iron"
    assert manifest["short_name"] == "Garage Iron"
    assert client.get("/api/health").get_json()["app"] == "Garage Iron"
