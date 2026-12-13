"""Gym equipment & weight inventory and Stock/Custom Exercise Library APIs."""
import json
import sqlite3

from flask import jsonify, request

from app.database import get_gdb
from core.db import now_iso

EQUIPMENT_CATEGORIES = (
    "free_weights",
    "barbell",
    "plates",
    "other",
    "stations",
    "bench",
    "attachments",
    "accessory",
    "bodyweight",
)

MUSCLE_GROUPS = (
    "Chest",
    "Upper Back",
    "Shoulders",
    "Biceps",
    "Triceps",
    "Forearms",
    "Quads",
    "Hamstrings",
    "Glutes",
    "Hip Flexors",
    "Calves",
    "Abs",
    "Obliques",
    "Lower Back",
)

EQUIPMENT_DISPLAY_ORDER = (
    "free_weights",
    "barbell",
    "other",
    "bodyweight",
    "stations",
    "bench",
    "attachments",
    "accessory",
    "plates",
)
_DISPLAY_RANK = {c: i for i, c in enumerate(EQUIPMENT_DISPLAY_ORDER)}
_CATEGORY_LABELS = {
    "free_weights": "Free Weights",
    "barbell": "Barbells",
    "plates": "Plates",
    "other": "Other",
    "stations": "Stations",
    "bench": "Benches",
    "attachments": "Attachments",
    "accessory": "Accessories",
    "bodyweight": "Bodyweight",
}

LATERALITIES = ("bilateral", "unilateral")
LOAD_TYPES = ("total", "per_hand", "per_side", "bodyweight", "timed")


def _clean_text(v, limit=200):
    return " ".join(str(v or "").split())[:limit]


def _clean_url(v):
    s = str(v or "").strip()[:500]
    if not s:
        return ""
    if not (s.startswith("http://") or s.startswith("https://")):
        raise ValueError("URL must start with http:// or https://.")
    return s


def _parse_json_safe(raw, fallback):
    try:
        return json.loads(raw) if raw else fallback
    except (ValueError, TypeError):
        return fallback


def summarize_equipment_config(category, cfg):
    """Human-readable summary of available weights/settings for an equipment entry."""
    if not isinstance(cfg, dict):
        return ""
    if category in ("free_weights", "accessory"):
        weights = sorted({float(w) for w in (cfg.get("weights") or []) if _is_num(w) and float(w) > 0})
        plate_suffix = " · supports plates" if (category == "free_weights" and cfg.get("supports_plates") is True) else ""
        if weights:
            lo = _fmt_w(weights[0])
            hi = _fmt_w(weights[-1])
            is_pair = bool(cfg.get("pair", False))
            if len(weights) == 1:
                base = f"{lo} lb pair" if is_pair else f"{lo} lb"
            else:
                kind = "pairs" if is_pair else "weights"
                base = f"{len(weights)} {kind}: {lo}-{hi} lb"
            return base + plate_suffix
        if category == "free_weights" and cfg.get("supports_plates") is True:
            return "Supports plates"
        if category != "accessory" and _is_num(cfg.get("min")) and _is_num(cfg.get("max")):
            inc = cfg.get("increment", 5)
            return f"Adjustable {_fmt_w(cfg['min'])}-{_fmt_w(cfg['max'])} lb (by {_fmt_w(inc)} lb)"
    elif category == "barbell":
        bw = cfg.get("bar_weight", 45)
        return f"{_fmt_w(bw)} lb bar"
    elif category == "plates":
        pairs = cfg.get("pairs") or {}
        parts = []
        total = 0.0
        for w_str, count in sorted(pairs.items(), key=lambda kv: -float(kv[0]) if _is_num(kv[0]) else 0):
            if _is_num(w_str) and _is_num(count) and int(count) > 0:
                w = float(w_str)
                c = int(count)
                parts.append(f"{c}x{_fmt_w(w)}")
                total += w * 2 * c
        if parts:
            return f"Pairs: {', '.join(parts)} ({_fmt_w(total)} lb total plates)"
    elif category == "other":
        bits = []
        if cfg.get("plate_loaded") is True:
            bits.append("Plate-loaded")
        elif _is_num(cfg.get("min")) and _is_num(cfg.get("max")):
            inc = cfg.get("increment", 10)
            bits.append(f"{_fmt_w(cfg['min'])}-{_fmt_w(cfg['max'])} lb (by {_fmt_w(inc)} lb)")
        if cfg.get("ratio"):
            bits.append(f"ratio {cfg['ratio']}")
        return " · ".join(bits)
    return ""


def _is_num(v):
    try:
        float(v)
        return True
    except (TypeError, ValueError):
        return False


def _fmt_w(v):
    f = float(v)
    return str(int(f)) if f.is_integer() else f"{f:g}"


def equipment_dict(row):
    cfg = _parse_json_safe(row["config_json"], {})
    return {
        "id": row["id"],
        "name": row["name"],
        "category": row["category"],
        "config": cfg,
        "summary": summarize_equipment_config(row["category"], cfg),
        "available": bool(row["available"]),
        "notes": row["notes"],
        "created_at": row["created_at"],
    }


def available_equipment_categories(gdb):
    """Set of equipment categories currently marked available in the gym (bodyweight is always available)."""
    rows = gdb.execute("SELECT DISTINCT category FROM equipment WHERE available = 1").fetchall()
    cats = {r["category"] for r in rows}
    cats.add("bodyweight")
    return cats


def equipment_lookup(gdb):
    """Return (eq_by_id, avail_by_cat, avail_cats) for resolving named equipment items on exercises."""
    rows = gdb.execute("SELECT id, name, category, available FROM equipment ORDER BY name COLLATE NOCASE ASC").fetchall()
    eq_by_id = {}
    avail_by_cat = {}
    avail_cats = {"bodyweight"}
    for r in rows:
        item = {"id": r["id"], "name": r["name"], "category": r["category"], "available": bool(r["available"])}
        eq_by_id[r["id"]] = item
        if item["available"]:
            avail_cats.add(item["category"])
            avail_by_cat.setdefault(item["category"], []).append(item)
    return eq_by_id, avail_by_cat, avail_cats


def exercise_dict(row, avail_cats=None, eq_by_id=None, avail_by_cat=None):
    prim = _parse_json_safe(row["primary_muscles_json"], [])
    sec = _parse_json_safe(row["secondary_muscles_json"], [])
    req_raw = row["required_equipment_json"] if "required_equipment_json" in row.keys() else "[]"
    req_eq = _parse_json_safe(req_raw, []) or [row["equipment_category"]]
    ids_raw = row["required_equipment_ids_json"] if "required_equipment_ids_json" in row.keys() else "[]"
    req_ids = [int(x) for x in _parse_json_safe(ids_raw, []) if _is_num(x)]

    matched_items = []
    if req_ids and eq_by_id is not None:
        for eid in req_ids:
            if eid in eq_by_id:
                matched_items.append(eq_by_id[eid])

    cats_with_ids = {it["category"] for it in matched_items}
    name_entries = [(it["category"], it["name"]) for it in matched_items]
    has_other = any(c != "plates" for c in req_eq) or bool(matched_items)
    for cat in req_eq:
        if cat == "plates" and has_other:
            continue
        if cat in cats_with_ids:
            continue
        name_entries.append((cat, _CATEGORY_LABELS.get(cat, cat.replace("_", " ").title())))
    name_entries.sort(key=lambda pair: (_DISPLAY_RANK.get(pair[0], 99), pair[1].lower()))
    eq_names = [name for _cat, name in name_entries]

    d = {
        "id": row["id"],
        "name": row["name"],
        "equipment_category": row["equipment_category"],
        "required_equipment": req_eq,
        "required_equipment_ids": req_ids,
        "equipment_names": eq_names,
        "equipment_id": row["equipment_id"],
        "laterality": row["laterality"],
        "load_type": row["load_type"],
        "primary_muscles": prim,
        "secondary_muscles": sec,
        "is_stock": bool(row["is_stock"]),
        "notes": row["notes"],
        "url": row["url"] if "url" in row.keys() else "",
        "created_at": row["created_at"],
    }
    if avail_cats is not None:
        cats_ok = all(c in avail_cats for c in req_eq if c not in cats_with_ids)
        ids_ok = all(it["available"] for it in matched_items)
        d["available_in_gym"] = cats_ok and ids_ok
    return d


def create_equipment_record(gdb, body):
    name = _clean_text(body.get("name"), 80)
    category = str(body.get("category") or "").strip().lower()
    if not name:
        raise ValueError("Equipment name is required.")
    if category not in EQUIPMENT_CATEGORIES:
        raise ValueError(f"Category must be one of: {', '.join(EQUIPMENT_CATEGORIES)}.")
    cfg = body.get("config") if isinstance(body.get("config"), dict) else {}
    available = 1 if body.get("available", True) else 0
    notes = _clean_text(body.get("notes"), 300)
    try:
        cur = gdb.execute(
            "INSERT INTO equipment (name, category, config_json, available, notes, created_at) "
            "VALUES (?, ?, ?, ?, ?, ?)",
            (name, category, json.dumps(cfg), available, notes, now_iso()),
        )
        gdb.commit()
    except sqlite3.IntegrityError:
        raise ValueError("Equipment with that name already exists.") from None
    row = gdb.execute("SELECT * FROM equipment WHERE id=?", (cur.lastrowid,)).fetchone()
    return equipment_dict(row)


def update_equipment_record(gdb, eq_id, body):
    existing = gdb.execute("SELECT * FROM equipment WHERE id=?", (eq_id,)).fetchone()
    if not existing:
        raise LookupError("Equipment not found.")
    name = _clean_text(body.get("name", existing["name"]), 80)
    category = str(body.get("category", existing["category"]) or "").strip().lower()
    if not name:
        raise ValueError("Equipment name is required.")
    if category not in EQUIPMENT_CATEGORIES:
        raise ValueError(f"Category must be one of: {', '.join(EQUIPMENT_CATEGORIES)}.")
    cfg = body["config"] if isinstance(body.get("config"), dict) else _parse_json_safe(existing["config_json"], {})
    available = 1 if body.get("available", bool(existing["available"])) else 0
    notes = _clean_text(body.get("notes", existing["notes"]), 300)
    try:
        gdb.execute(
            "UPDATE equipment SET name=?, category=?, config_json=?, available=?, notes=? WHERE id=?",
            (name, category, json.dumps(cfg), available, notes, eq_id),
        )
        gdb.commit()
    except sqlite3.IntegrityError:
        raise ValueError("Equipment with that name already exists.") from None
    row = gdb.execute("SELECT * FROM equipment WHERE id=?", (eq_id,)).fetchone()
    return equipment_dict(row)


def _parse_required_equipment(body, fallback_list=None):
    raw = body.get("required_equipment")
    if raw is None:
        single = body.get("equipment_category")
        if single is not None:
            raw = [single]
        elif fallback_list:
            raw = fallback_list
        else:
            raw = ["bodyweight"]
    if isinstance(raw, str):
        raw = [raw]
    out = []
    for item in raw:
        c = str(item or "").strip().lower()
        if not c:
            continue
        if c not in EQUIPMENT_CATEGORIES:
            raise ValueError(f"Equipment category '{c}' must be one of: {', '.join(EQUIPMENT_CATEGORIES)}.")
        if c not in out:
            out.append(c)
    if not out:
        raise ValueError("Select at least one required equipment category.")
    return out


def _resolve_equipment_selection(gdb, body, *, restrict_to_available=False, fallback_cats=None, fallback_ids=None):
    """Resolve category-based `required_equipment` and/or specific `required_equipment_ids` (e.g. accessories)."""
    eq_by_id, avail_by_cat, avail_cats = equipment_lookup(gdb)
    has_cats = body.get("required_equipment") is not None or body.get("equipment_category") is not None
    raw_ids = body.get("required_equipment_ids")

    clean_ids = []
    id_cats = []
    include_bw = False
    if raw_ids is not None:
        if not isinstance(raw_ids, list):
            raise ValueError("required_equipment_ids must be a list.")
        for item in raw_ids:
            if str(item).strip().lower() == "bodyweight":
                include_bw = True
                continue
            try:
                eid = int(item)
            except (TypeError, ValueError):
                continue
            if eid not in eq_by_id:
                raise ValueError(f"Equipment #{eid} not found.")
            if restrict_to_available and not eq_by_id[eid]["available"]:
                raise ValueError(f"Equipment '{eq_by_id[eid]['name']}' is not currently available in this gym.")
            if eid not in clean_ids:
                clean_ids.append(eid)
            cat = eq_by_id[eid]["category"]
            if cat not in id_cats:
                id_cats.append(cat)

    if has_cats:
        raw_cat_list = body.get("required_equipment")
        if raw_cat_list is None:
            raw_cat_list = [body.get("equipment_category")]
        if isinstance(raw_cat_list, str):
            raw_cat_list = [raw_cat_list]
        cats = []
        for item in raw_cat_list:
            c = str(item or "").strip().lower()
            if not c:
                continue
            if c not in EQUIPMENT_CATEGORIES:
                raise ValueError(f"Equipment category '{c}' must be one of: {', '.join(EQUIPMENT_CATEGORIES)}.")
            if c not in cats:
                cats.append(c)
        for c in id_cats:
            if c not in cats:
                cats.append(c)
        if include_bw and "bodyweight" not in cats:
            cats.append("bodyweight")
        if not cats:
            raise ValueError("Select at least one required equipment type or accessory.")
        if restrict_to_available:
            missing = [c for c in cats if c not in avail_cats]
            if missing:
                raise ValueError(f"Equipment not currently available in this gym: {', '.join(missing)}.")
        final_ids = clean_ids if raw_ids is not None else list(fallback_ids or [])
        return cats, final_ids, eq_by_id, avail_by_cat, avail_cats

    if raw_ids is not None:
        cats = list(id_cats)
        if include_bw or not clean_ids:
            if "bodyweight" not in cats:
                cats.append("bodyweight")
        return cats, clean_ids, eq_by_id, avail_by_cat, avail_cats

    req_eq = _parse_required_equipment(body, fallback_list=fallback_cats)
    if restrict_to_available:
        missing = [c for c in req_eq if c not in avail_cats]
        if missing:
            raise ValueError(f"Equipment not currently available in this gym: {', '.join(missing)}.")
    return req_eq, list(fallback_ids or []), eq_by_id, avail_by_cat, avail_cats


def create_exercise_record(gdb, body, *, restrict_to_available=False):
    name = _clean_text(body.get("name"), 100)
    if not name:
        raise ValueError("Exercise name is required.")
    req_eq, req_ids, eq_by_id, avail_by_cat, avail_cats = _resolve_equipment_selection(
        gdb, body, restrict_to_available=restrict_to_available
    )
    eq_cat = req_eq[0]
    lat = str(body.get("laterality") or "bilateral").strip().lower()
    load_type = str(body.get("load_type") or "total").strip().lower()
    if lat not in LATERALITIES:
        raise ValueError("laterality must be 'bilateral' or 'unilateral'.")
    if load_type not in LOAD_TYPES:
        raise ValueError(f"load_type must be one of: {', '.join(LOAD_TYPES)}.")
    prim = [m for m in (body.get("primary_muscles") or []) if m in MUSCLE_GROUPS]
    sec = [m for m in (body.get("secondary_muscles") or []) if m in MUSCLE_GROUPS and m not in prim]
    if not prim:
        raise ValueError("Select at least one primary muscle group.")
    eq_id = req_ids[0] if req_ids else (body.get("equipment_id") or None)
    notes = _clean_text(body.get("notes"), 300)
    url = _clean_url(body.get("url"))
    try:
        cur = gdb.execute(
            "INSERT INTO exercises "
            "(name, equipment_category, required_equipment_json, required_equipment_ids_json, equipment_id, "
            "laterality, load_type, primary_muscles_json, secondary_muscles_json, is_stock, notes, url, created_at) "
            "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?)",
            (
                name,
                eq_cat,
                json.dumps(req_eq),
                json.dumps(req_ids),
                eq_id,
                lat,
                load_type,
                json.dumps(prim),
                json.dumps(sec),
                notes,
                url,
                now_iso(),
            ),
        )
        gdb.commit()
    except sqlite3.IntegrityError:
        raise ValueError("An exercise with that name already exists.") from None
    row = gdb.execute("SELECT * FROM exercises WHERE id=?", (cur.lastrowid,)).fetchone()
    return exercise_dict(row, avail_cats, eq_by_id, avail_by_cat)


def update_exercise_record(gdb, ex_id, body):
    existing = gdb.execute("SELECT * FROM exercises WHERE id=?", (ex_id,)).fetchone()
    if not existing:
        raise LookupError("Exercise not found.")
    name = _clean_text(body.get("name", existing["name"]), 100)
    cur_req = _parse_json_safe(
        existing["required_equipment_json"] if "required_equipment_json" in existing.keys() else "[]", []
    ) or [existing["equipment_category"]]
    cur_ids = _parse_json_safe(
        existing["required_equipment_ids_json"] if "required_equipment_ids_json" in existing.keys() else "[]", []
    )
    req_eq, req_ids, eq_by_id, avail_by_cat, avail_cats = _resolve_equipment_selection(
        gdb, body, restrict_to_available=False, fallback_cats=cur_req, fallback_ids=cur_ids
    )
    eq_cat = req_eq[0]
    lat = str(body.get("laterality", existing["laterality"]) or "").strip().lower()
    load_type = str(body.get("load_type", existing["load_type"]) or "").strip().lower()
    if not name or lat not in LATERALITIES or load_type not in LOAD_TYPES:
        raise ValueError("Invalid exercise fields.")
    prim = body.get("primary_muscles")
    if prim is None:
        prim = _parse_json_safe(existing["primary_muscles_json"], [])
    else:
        prim = [m for m in prim if m in MUSCLE_GROUPS]
    sec = body.get("secondary_muscles")
    if sec is None:
        sec = _parse_json_safe(existing["secondary_muscles_json"], [])
    else:
        sec = [m for m in sec if m in MUSCLE_GROUPS and m not in prim]
    if not prim:
        raise ValueError("Select at least one primary muscle group.")
    notes = _clean_text(body.get("notes", existing["notes"]), 300)
    url = _clean_url(body.get("url", existing["url"] if "url" in existing.keys() else ""))
    eq_id = req_ids[0] if req_ids else existing["equipment_id"]
    try:
        gdb.execute(
            "UPDATE exercises SET name=?, equipment_category=?, required_equipment_json=?, "
            "required_equipment_ids_json=?, equipment_id=?, laterality=?, load_type=?, "
            "primary_muscles_json=?, secondary_muscles_json=?, notes=?, url=? WHERE id=?",
            (
                name,
                eq_cat,
                json.dumps(req_eq),
                json.dumps(req_ids),
                eq_id,
                lat,
                load_type,
                json.dumps(prim),
                json.dumps(sec),
                notes,
                url,
                ex_id,
            ),
        )
        gdb.commit()
    except sqlite3.IntegrityError:
        raise ValueError("An exercise with that name already exists.") from None
    row = gdb.execute("SELECT * FROM exercises WHERE id=?", (ex_id,)).fetchone()
    return exercise_dict(row, avail_cats, eq_by_id, avail_by_cat)


def register_equipment_routes(app):
    @app.get("/api/equipment")
    def list_equipment():
        gdb = get_gdb()
        rows = gdb.execute("SELECT * FROM equipment ORDER BY category ASC, name COLLATE NOCASE ASC").fetchall()
        return jsonify(
            equipment=[equipment_dict(r) for r in rows],
            categories=list(EQUIPMENT_CATEGORIES),
            muscle_groups=list(MUSCLE_GROUPS),
        )

    @app.post("/api/admin/equipment")
    def add_equipment():
        body = request.get_json(silent=True) or {}
        try:
            return jsonify(create_equipment_record(get_gdb(), body)), 201
        except ValueError as e:
            return jsonify(error=str(e)), 400

    @app.put("/api/admin/equipment/<int:eq_id>")
    def edit_equipment(eq_id):
        body = request.get_json(silent=True) or {}
        try:
            return jsonify(update_equipment_record(get_gdb(), eq_id, body))
        except LookupError as e:
            return jsonify(error=str(e)), 404
        except ValueError as e:
            return jsonify(error=str(e)), 400

    @app.delete("/api/admin/equipment/<int:eq_id>")
    def delete_equipment(eq_id):
        gdb = get_gdb()
        gdb.execute("DELETE FROM equipment WHERE id=?", (eq_id,))
        gdb.commit()
        return "", 204

    @app.get("/api/exercises")
    def list_exercises():
        gdb = get_gdb()
        eq_by_id, avail_by_cat, avail = equipment_lookup(gdb)
        include_unavail = request.args.get("include_unavailable") in ("1", "true", "yes")
        muscle = (request.args.get("muscle") or "").strip()
        eq_filter = (request.args.get("equipment") or "").strip()
        q = (request.args.get("q") or "").strip().lower()

        rows = gdb.execute("SELECT * FROM exercises ORDER BY name COLLATE NOCASE ASC").fetchall()
        out = []
        for r in rows:
            ex = exercise_dict(r, avail, eq_by_id, avail_by_cat)
            if not include_unavail and not ex["available_in_gym"]:
                continue
            if eq_filter:
                ef_low = eq_filter.lower()
                if ef_low not in ex["required_equipment"] and not any(
                    ef_low == n.lower() for n in ex["equipment_names"]
                ):
                    continue
            if muscle and muscle not in ex["primary_muscles"] and muscle not in ex["secondary_muscles"]:
                continue
            if q and q not in ex["name"].lower() and not any(q in n.lower() for n in ex["equipment_names"]):
                continue
            out.append(ex)
        avail_items = [item for item in eq_by_id.values() if item["available"]]
        return jsonify(
            exercises=out,
            available_categories=sorted(avail),
            available_equipment=avail_items,
        )

    @app.post("/api/admin/exercises")
    def add_exercise():
        body = request.get_json(silent=True) or {}
        try:
            return jsonify(create_exercise_record(get_gdb(), body, restrict_to_available=True)), 201
        except ValueError as e:
            return jsonify(error=str(e)), 400

    @app.put("/api/admin/exercises/<int:ex_id>")
    def edit_exercise(ex_id):
        body = request.get_json(silent=True) or {}
        try:
            return jsonify(update_exercise_record(get_gdb(), ex_id, body))
        except LookupError as e:
            return jsonify(error=str(e)), 404
        except ValueError as e:
            return jsonify(error=str(e)), 400

    @app.delete("/api/admin/exercises/<int:ex_id>")
    def delete_exercise(ex_id):
        gdb = get_gdb()
        gdb.execute("DELETE FROM exercises WHERE id=?", (ex_id,))
        gdb.commit()
        return "", 204
