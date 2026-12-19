"""Built-in Streamable HTTP MCP server mounted at /mcp (externally /gym/mcp).

Authenticates via per-account Bearer tokens (hg_mcp_...) stored hashed in accounts.db.
Admin-only tools are only exposed and callable when the token belongs to an admin account.
"""
import json

from flask import jsonify, request

from app.database import get_adb, get_gdb
from app.oauth import external_base_url
from app.gym_equipment import (
    EQUIPMENT_CATEGORIES,
    LATERALITIES,
    LOAD_TYPES,
    MUSCLE_GROUPS,
    create_equipment_record,
    create_exercise_record,
    equipment_dict,
    equipment_lookup,
    exercise_dict,
    update_equipment_record,
    update_exercise_record,
)
from app.musclewiki import apply_links, auto_link, search_catalog
from app.musclewiki import status as musclewiki_status
from app.plans import (
    create_plan_record,
    delete_plan_record,
    download_plan_for_user,
    hydrate_plan,
    update_plan_record,
)
from app.sessions import hydrate_session, log_completed_session
from app.stats import (
    compute_exercise_history,
    compute_muscle_usage,
    compute_personal_records,
    compute_stats_overview,
)
from core.accounts import can_act_for_user, get_trainer_clients, lookup_mcp_account
from core.db import now_iso

PROTOCOL_VERSION = "2025-03-26"

TOOLS = [
    # --- Read & User/Trainer tools ---
    {
        "name": "list_equipment",
        "admin_only": False,
        "description": "List all equipment and available weights in the home gym.",
        "inputSchema": {"type": "object", "properties": {}},
    },
    {
        "name": "list_exercises",
        "admin_only": False,
        "description": "Browse or filter exercises in the Home Gym library (defaults to exercises matching available gym equipment). Returns each exercise's required_equipment_ids and resolved equipment_names.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "include_unavailable": {"type": "boolean", "description": "Include stock exercises for equipment not in this gym (default false)."},
                "muscle": {"type": "string", "description": f"Filter by muscle group ({', '.join(MUSCLE_GROUPS)})."},
                "equipment": {"type": "string", "description": f"Filter by equipment name (e.g. 'Cable Pulley') or category ({', '.join(EQUIPMENT_CATEGORIES)})."},
                "equipment_id": {"type": "integer", "description": "Filter to exercises explicitly linked to a specific equipment ID from list_equipment."},
                "query": {"type": "string", "description": "Search by exercise name or equipment name."},
            },
        },
    },
    {
        "name": "list_plans",
        "admin_only": False,
        "description": "List the user's personal workout plans and the Gym Workout Plans library.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "client_username": {"type": "string", "description": "Optional assigned client username (for trainers)."},
            },
        },
    },
    {
        "name": "create_workout_plan",
        "admin_only": False,
        "description": "Create a single-day or multi-day workout plan (personal plan by default; set is_template=true to publish to Gym Plans [Admin only]). Pass `days: [{name, exercises}]` for multi-day programs (e.g. Push/Pull/Legs) or flat `exercises` for a single-day plan.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "name": {"type": "string"},
                "description": {"type": "string"},
                "is_template": {"type": "boolean", "description": "Admin only: publish to shared Gym Plans."},
                "client_username": {"type": "string", "description": "Optional assigned client username (for trainers creating a personal plan for a client)."},
                "default_sets": {"type": "integer"},
                "default_rep_min": {"type": "integer"},
                "default_rep_max": {"type": "integer"},
                "default_rest_sec": {"type": "integer"},
                "match_sets": {"type": "boolean"},
                "match_reps": {"type": "boolean"},
                "match_rest": {"type": "boolean"},
                "days": {
                    "type": "array",
                    "description": "Multi-day workout split: each day has a name (e.g. 'Push', 'Pull', 'Legs') and its exercises list.",
                    "items": {
                        "type": "object",
                        "properties": {
                            "name": {"type": "string"},
                            "exercises": {
                                "type": "array",
                                "items": {
                                    "type": "object",
                                    "properties": {
                                        "exercise_id": {"type": "integer"},
                                        "exercise_name": {"type": "string"},
                                        "superset_group": {"type": "string", "description": "Optional group label (e.g. 'A', 'B'). Sharing a label groups 2 exercises into a Superset or 3+ into a Circuit (auto-advancing per round, resting at end of round)."},
                                        "sets": {"type": "integer"},
                                        "rep_min": {"type": "integer"},
                                        "rep_max": {"type": "integer"},
                                        "rest_sec": {"type": "integer"},
                                        "notes": {"type": "string"},
                                    },
                                },
                            },
                        },
                        "required": ["name", "exercises"],
                    },
                },
                "exercises": {
                    "type": "array",
                    "description": "Single-day shorthand (omit if using `days`).",
                    "items": {
                        "type": "object",
                        "properties": {
                            "exercise_id": {"type": "integer"},
                            "exercise_name": {"type": "string"},
                            "superset_group": {"type": "string", "description": "Optional group label (e.g. 'A', 'B'). Sharing a label groups 2 exercises into a Superset or 3+ into a Circuit (auto-advancing per round, resting at end of round)."},
                            "sets": {"type": "integer"},
                            "rep_min": {"type": "integer"},
                            "rep_max": {"type": "integer"},
                            "rest_sec": {"type": "integer"},
                            "notes": {"type": "string"},
                        },
                    },
                },
            },
            "required": ["name"],
        },
    },
    {
        "name": "update_workout_plan",
        "admin_only": False,
        "description": "Update an existing workout plan (personal plan, or a Gym Plan if Admin). Supports updating `days` or flat `exercises`; omit both to keep existing days/exercises while updating name/description/defaults.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "plan_id": {"type": "integer"},
                "name": {"type": "string"},
                "description": {"type": "string"},
                "client_username": {"type": "string", "description": "Optional assigned client username (for trainers)."},
                "default_sets": {"type": "integer"},
                "default_rep_min": {"type": "integer"},
                "default_rep_max": {"type": "integer"},
                "default_rest_sec": {"type": "integer"},
                "match_sets": {"type": "boolean"},
                "match_reps": {"type": "boolean"},
                "match_rest": {"type": "boolean"},
                "days": {
                    "type": "array",
                    "items": {
                        "type": "object",
                        "properties": {
                            "name": {"type": "string"},
                            "exercises": {"type": "array", "items": {"type": "object"}},
                        },
                    },
                },
                "exercises": {
                    "type": "array",
                    "items": {
                        "type": "object",
                        "properties": {
                            "exercise_id": {"type": "integer"},
                            "exercise_name": {"type": "string"},
                            "superset_group": {"type": "string", "description": "Optional group label (e.g. 'A', 'B'). Sharing a label groups 2 exercises into a Superset or 3+ into a Circuit (auto-advancing per round, resting at end of round)."},
                            "sets": {"type": "integer"},
                            "rep_min": {"type": "integer"},
                            "rep_max": {"type": "integer"},
                            "rest_sec": {"type": "integer"},
                            "notes": {"type": "string"},
                        },
                    },
                },
            },
            "required": ["plan_id"],
        },
    },
    {
        "name": "delete_workout_plan",
        "admin_only": False,
        "description": "Delete a workout plan (personal plan, or a Gym Plan if Admin).",
        "inputSchema": {
            "type": "object",
            "properties": {
                "plan_id": {"type": "integer"},
                "client_username": {"type": "string", "description": "Optional assigned client username (for trainers)."},
            },
            "required": ["plan_id"],
        },
    },
    {
        "name": "download_plan",
        "admin_only": False,
        "description": "Copy a shared Gym Workout Plan into a user's personal plans.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "plan_id": {"type": "integer", "description": "ID of the Gym Workout Plan."},
                "client_username": {"type": "string", "description": "Optional assigned client username (for trainers)."},
            },
            "required": ["plan_id"],
        },
    },
    {
        "name": "get_stats_overview",
        "admin_only": False,
        "description": "Get workout statistics summary (sessions, total time, total volume lifted in lbs, average hours per week).",
        "inputSchema": {
            "type": "object",
            "properties": {
                "days": {"type": "integer", "description": "Lookback window in days (0 = all time, default 30)."},
                "client_username": {"type": "string", "description": "Optional assigned client username (for trainers)."},
            },
        },
    },
    {
        "name": "get_personal_records",
        "admin_only": False,
        "description": "Get Personal Records (max weight, estimated 1RM, best set volume) per exercise.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "client_username": {"type": "string", "description": "Optional assigned client username (for trainers)."},
            },
        },
    },
    {
        "name": "get_exercise_progress",
        "admin_only": False,
        "description": "Get session-by-session progression (best weight, est. 1RM, volume) for a specific exercise.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "exercise_id": {"type": "integer"},
                "exercise_name": {"type": "string"},
                "client_username": {"type": "string", "description": "Optional assigned client username (for trainers)."},
            },
        },
    },
    {
        "name": "get_muscle_usage",
        "admin_only": False,
        "description": "Get muscle group training volume and set counts over a lookback period.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "days": {"type": "integer", "description": "Lookback window in days (0 = all time, default 30)."},
                "client_username": {"type": "string", "description": "Optional assigned client username (for trainers)."},
            },
        },
    },
    {
        "name": "get_recent_sessions",
        "admin_only": False,
        "description": "List recent completed workout sessions (including duration, volume, and heart rate summary when recorded).",
        "inputSchema": {
            "type": "object",
            "properties": {
                "limit": {"type": "integer", "description": "Max number of sessions (default 10)."},
                "client_username": {"type": "string", "description": "Optional assigned client username (for trainers)."},
            },
        },
    },
    {
        "name": "get_session_detail",
        "admin_only": False,
        "description": "Get full exercise-by-exercise and set-by-set details (including weights, reps, L/R sides, notes, set completion timing completed_elapsed_sec/completed_at, per-set HR context, and session hr_samples/hr_zones_def when HR was recorded) for a specific session.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "session_id": {"type": "integer"},
                "include_hr_samples": {"type": "boolean", "description": "Include heart rate timeline (hr_samples), zone definitions (hr_zones_def), and per-set HR summaries (default true)."},
                "client_username": {"type": "string", "description": "Optional assigned client username (for trainers)."},
            },
            "required": ["session_id"],
        },
    },
    {
        "name": "get_active_session",
        "admin_only": False,
        "description": "Check if a live workout session is currently in progress and return its exercises, sets (with completed_elapsed_sec and per-set HR context), and live hr_samples when HR is recorded.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "client_username": {"type": "string", "description": "Optional assigned client username (for trainers)."},
            },
        },
    },
    {
        "name": "list_clients",
        "admin_only": False,
        "description": "List clients assigned to the signed-in trainer account.",
        "inputSchema": {"type": "object", "properties": {}},
    },
    {
        "name": "log_workout_session",
        "admin_only": False,
        "description": "Log a completed workout session with exercises, sets, and optional exercise/set notes (supports bilateral weight_lb/reps, unilateral left/right fields, and trainer client_username).",
        "inputSchema": {
            "type": "object",
            "properties": {
                "title": {"type": "string", "description": "Workout title (e.g. 'Push Day A')."},
                "duration_min": {"type": "number", "description": "Workout duration in minutes (default 45)."},
                "notes": {"type": "string"},
                "client_username": {"type": "string", "description": "Optional assigned client username (for trainers)."},
                "exercises": {
                    "type": "array",
                    "items": {
                        "type": "object",
                        "properties": {
                            "exercise_name": {"type": "string"},
                            "exercise_id": {"type": "integer"},
                            "notes": {"type": "string", "description": "Optional session note for this exercise."},
                            "sets": {
                                "type": "array",
                                "items": {
                                    "type": "object",
                                    "properties": {
                                        "weight_lb": {"type": "number"},
                                        "reps": {"type": "integer"},
                                        "left_weight_lb": {"type": "number"},
                                        "left_reps": {"type": "integer"},
                                        "right_weight_lb": {"type": "number"},
                                        "right_reps": {"type": "integer"},
                                        "notes": {"type": "string", "description": "Optional note for this set."},
                                    },
                                },
                            },
                        },
                        "required": ["sets"],
                    },
                },
            },
            "required": ["title", "exercises"],
        },
    },
    # --- Admin-only tools ---
    {
        "name": "add_equipment",
        "admin_only": True,
        "description": (
            "[Admin] Add a piece of equipment and its weights/settings to the home gym. "
            "Config shapes by category: "
            "free_weights (Dumbbells, Kettlebells, Resistance Bands, Medicine Balls): {weights:[5,10,15,...], pair:true/false, supports_plates:true/false, default_bar_id:<barbell equipment_id>} (optional supports_plates enables a Fixed|Plates toggle during workouts using barbells/loadable handles; default_bar_id sets the default barbell/handle); "
            "barbell (Olympic Bar, EZ Bar, Loadable Dumbbell Handle): {bar_weight:45}; "
            "plates: {pairs:{'45':2,'25':2,'10':2,'5':2,'2.5':2}}; "
            "other (Long Pulley, Wrist Roller, Cable Machine, Sled): {plate_loaded:true, ratio:'1:1'} or {plate_loaded:false, min:10, max:200, increment:10} or {plate_loaded:false}; "
            "stations (Power Rack, High Pulley, Low Pulley, Pull-Up Bar): {}; "
            "bench: {adjustable:true}; "
            "attachments (Tricep Rope, Lat Bar, V-Bar, Wrist Roller): {}; "
            "accessory (Dip Belt, Ab Wheel, Straps): {} or {weights:[10,15,20]}."
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "name": {"type": "string", "description": "Display name (e.g. 'Hex Dumbbells', 'Olympic Barbell', 'Long Pulley', 'High Pulley', 'Tricep Rope', 'Wrist Roller')."},
                "category": {"type": "string", "enum": list(EQUIPMENT_CATEGORIES)},
                "config": {"type": "object", "description": "Category-specific config object (see tool description)."},
            },
            "required": ["name", "category"],
        },
    },
    {
        "name": "update_equipment",
        "admin_only": True,
        "description": "[Admin] Update an existing gym equipment item's name, category, or weights/config.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "equipment_id": {"type": "integer"},
                "name": {"type": "string"},
                "category": {"type": "string", "enum": list(EQUIPMENT_CATEGORIES)},
                "config": {"type": "object", "description": "Category-specific config object (replaces existing config if provided; see add_equipment for shapes and preserve existing fields like weights/pair when adding supports_plates or default_bar_id)."},
            },
            "required": ["equipment_id"],
        },
    },
    {
        "name": "delete_equipment",
        "admin_only": True,
        "description": "[Admin] Remove an equipment item from the home gym.",
        "inputSchema": {
            "type": "object",
            "properties": {"equipment_id": {"type": "integer"}},
            "required": ["equipment_id"],
        },
    },
    {
        "name": "add_exercise",
        "admin_only": True,
        "description": (
            "[Admin] Add a custom exercise to the Home Gym library (restricted to equipment in the gym). "
            "Prefer passing required_equipment_ids with exact equipment IDs from list_equipment "
            "(e.g. [barbell_id, station_id, bench_id] or [pulley_id, high_pulley_id, tricep_rope_id], or ['bodyweight']). "
            "Categories are automatically derived from required_equipment_ids; you can also pass required_equipment categories directly."
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "name": {"type": "string"},
                "required_equipment": {
                    "type": "array",
                    "items": {"type": "string", "enum": list(EQUIPMENT_CATEGORIES)},
                    "description": "Optional fallback list of required equipment categories (e.g. ['barbell', 'stations', 'bench'], ['other', 'stations', 'attachments'], ['bodyweight']). Automatically derived when required_equipment_ids is provided.",
                },
                "required_equipment_ids": {
                    "type": "array",
                    "items": {"oneOf": [{"type": "integer"}, {"type": "string"}]},
                    "description": "Preferred: exact equipment IDs from list_equipment for Load Source (barbell, free_weights item, or other item like Long Pulley / Wrist Roller), Station, Bench, Attachment, and Accessories. Include 'bodyweight' for bodyweight exercises.",
                },
                "equipment_category": {"type": "string", "enum": list(EQUIPMENT_CATEGORIES), "description": "Single category fallback if required_equipment and required_equipment_ids are omitted."},
                "laterality": {"type": "string", "enum": list(LATERALITIES), "description": "'bilateral' or 'unilateral' (logs Left & Right separately)."},
                "load_type": {"type": "string", "enum": list(LOAD_TYPES), "description": "'total' (barbell/other/kettlebells/bands), 'per_hand' (pair of dumbbells, x2 vol), 'per_side' (unilateral L+R), 'bodyweight', or 'timed' (isometric/duration hold in seconds)."},
                "primary_muscles": {"type": "array", "items": {"type": "string", "enum": list(MUSCLE_GROUPS)}, "description": "Primary muscle groups worked (core muscles are tracked individually as Abs, Obliques, Lower Back)."},
                "secondary_muscles": {"type": "array", "items": {"type": "string", "enum": list(MUSCLE_GROUPS)}, "description": "Secondary muscle groups worked (0.5x set credit)."},
                "url": {"type": "string", "description": "Optional http(s) reference/form video URL."},
                "notes": {"type": "string", "description": "Optional form cues or setup notes."},
            },
            "required": ["name", "laterality", "load_type", "primary_muscles"],
        },
    },
    {
        "name": "update_exercise",
        "admin_only": True,
        "description": (
            "[Admin] Update an existing exercise's name, equipment associations (required_equipment_ids / required_equipment), "
            "URL, notes, laterality, load_type, or muscle groups. Pass required_equipment_ids with exact equipment IDs from list_equipment "
            "(and/or 'bodyweight') to link specific barbells, free weights, other load sources (pulleys, wrist roller), stations, benches, attachments, and accessories."
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "exercise_id": {"type": "integer"},
                "exercise_name": {"type": "string", "description": "Lookup by current name if exercise_id is omitted."},
                "name": {"type": "string", "description": "New name (optional)."},
                "required_equipment": {
                    "type": "array",
                    "items": {"type": "string", "enum": list(EQUIPMENT_CATEGORIES)},
                    "description": "Optional equipment categories (e.g. ['barbell', 'stations', 'bench'], ['other']). Automatically derived from required_equipment_ids if omitted.",
                },
                "required_equipment_ids": {
                    "type": "array",
                    "items": {"oneOf": [{"type": "integer"}, {"type": "string"}]},
                    "description": "Exact equipment IDs from list_equipment (e.g. [barbell_id, rack_id, bench_id] or [pulley_id, high_pulley_id, rope_id] or ['bodyweight']). Pass [] to clear.",
                },
                "url": {"type": "string"},
                "notes": {"type": "string"},
                "laterality": {"type": "string", "enum": list(LATERALITIES)},
                "load_type": {"type": "string", "enum": list(LOAD_TYPES)},
                "primary_muscles": {"type": "array", "items": {"type": "string", "enum": list(MUSCLE_GROUPS)}, "description": "Primary muscle groups worked (core muscles are tracked individually as Abs, Obliques, Lower Back)."},
                "secondary_muscles": {"type": "array", "items": {"type": "string", "enum": list(MUSCLE_GROUPS)}, "description": "Secondary muscle groups worked (0.5x set credit)."},
            },
        },
    },
    {
        "name": "musclewiki_status",
        "admin_only": True,
        "description": (
            "[Admin] MuscleWiki link status: whether an API key is set, how many exercises are linked/unlinked, "
            "whether the cached MuscleWiki exercise list is loaded, and API calls used this month."
        ),
        "inputSchema": {"type": "object", "properties": {}},
    },
    {
        "name": "musclewiki_auto_link",
        "admin_only": True,
        "description": (
            "[Admin] Link exercises to their musclewiki.com pages. The server matches names itself, checks each page loads, "
            "and saves confident matches to the exercise URL automatically. Returns only a short summary of what was linked "
            "plus the 'unsure' exercises with their top MuscleWiki candidates; pick for those with musclewiki_apply_links "
            "(use musclewiki_search if no candidate fits). Exercises with non-MuscleWiki URLs are never changed."
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "include_linked": {"type": "boolean", "description": "Also re-match exercises that already have a MuscleWiki link (default false)."},
                "exercise_ids": {"type": "array", "items": {"type": "integer"}, "description": "Only these exercises (optional)."},
            },
        },
    },
    {
        "name": "musclewiki_search",
        "admin_only": True,
        "description": "[Admin] Search the cached MuscleWiki exercise list by name (no API calls). Returns musclewiki_id + name.",
        "inputSchema": {
            "type": "object",
            "properties": {"query": {"type": "string"}, "limit": {"type": "integer", "description": "Max results (default 10, max 25)."}},
            "required": ["query"],
        },
    },
    {
        "name": "musclewiki_apply_links",
        "admin_only": True,
        "description": (
            "[Admin] Save chosen MuscleWiki links. Each item needs exercise_id (or exercise_name) and either musclewiki_id "
            "(from musclewiki_auto_link/musclewiki_search) or a full https://musclewiki.com/exercise/... url. "
            "The page is checked before saving."
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "links": {
                    "type": "array",
                    "items": {
                        "type": "object",
                        "properties": {
                            "exercise_id": {"type": "integer"},
                            "exercise_name": {"type": "string"},
                            "musclewiki_id": {"type": "integer"},
                            "url": {"type": "string"},
                        },
                    },
                },
            },
            "required": ["links"],
        },
    },
    {
        "name": "delete_exercise",
        "admin_only": True,
        "description": "[Admin] Delete an exercise from the library by exercise_id or exercise_name.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "exercise_id": {"type": "integer"},
                "exercise_name": {"type": "string", "description": "Lookup by name if exercise_id is omitted."},
            },
        },
    },
    {
        "name": "assign_trainer_client",
        "admin_only": True,
        "description": "[Admin] Assign a trainer to a client user so the trainer can log workouts for them.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "trainer_username": {"type": "string"},
                "client_username": {"type": "string"},
            },
            "required": ["trainer_username", "client_username"],
        },
    },
]


def _resolve_mcp_target(adb, actor, args):
    cname = (args.get("client_username") or "").strip()
    if not cname:
        return int(actor["id"])
    row = adb.execute("SELECT id FROM accounts WHERE username=? COLLATE NOCASE", (cname,)).fetchone()
    if not row:
        raise ValueError(f"Client user '{cname}' not found.")
    if not can_act_for_user(adb, actor, row["id"]):
        raise PermissionError(f"You are not assigned as a trainer for '{cname}'.")
    return int(row["id"])


def _find_exercise(gdb, args):
    if args.get("exercise_id"):
        row = gdb.execute("SELECT * FROM exercises WHERE id=?", (int(args["exercise_id"]),)).fetchone()
    elif args.get("exercise_name"):
        row = gdb.execute(
            "SELECT * FROM exercises WHERE name=? COLLATE NOCASE", (str(args["exercise_name"]).strip(),)
        ).fetchone()
    else:
        raise ValueError("Provide exercise_id or exercise_name.")
    if not row:
        raise LookupError("Exercise not found.")
    return row


def _call_tool(adb, gdb, actor, name, args):
    tool_meta = next((t for t in TOOLS if t["name"] == name), None)
    if not tool_meta:
        raise KeyError(f"Unknown tool: {name}")
    if tool_meta["admin_only"] and not actor["is_admin"]:
        raise PermissionError("This tool is restricted to admin accounts.")

    args = args or {}

    if name == "list_equipment":
        rows = gdb.execute("SELECT * FROM equipment ORDER BY category ASC, name COLLATE NOCASE ASC").fetchall()
        return {"equipment": [equipment_dict(r) for r in rows]}

    if name == "list_exercises":
        eq_by_id, avail_by_cat, avail = equipment_lookup(gdb)
        include_unavail = bool(args.get("include_unavailable"))
        muscle = (args.get("muscle") or "").strip()
        eq_filter = (args.get("equipment") or "").strip()
        eq_id_filter = args.get("equipment_id")
        eq_id_int = int(eq_id_filter) if eq_id_filter is not None else None
        q = (args.get("query") or "").strip().lower()
        rows = gdb.execute("SELECT * FROM exercises ORDER BY name COLLATE NOCASE ASC").fetchall()
        out = []
        for r in rows:
            ex = exercise_dict(r, avail, eq_by_id, avail_by_cat)
            if not include_unavail and not ex["available_in_gym"]:
                continue
            if eq_id_int is not None and eq_id_int not in ex["required_equipment_ids"]:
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
        return {
            "exercises": out,
            "available_categories": sorted(avail),
            "available_equipment": [item for item in eq_by_id.values() if item["available"]],
        }

    if name == "add_exercise":
        return create_exercise_record(gdb, args, restrict_to_available=True)

    if name == "list_plans":
        tid = _resolve_mcp_target(adb, actor, args)
        my_rows = gdb.execute(
            "SELECT * FROM workout_plans WHERE is_template=0 AND owner_user_id=? ORDER BY updated_at DESC",
            (tid,),
        ).fetchall()
        lib_rows = gdb.execute(
            "SELECT * FROM workout_plans WHERE is_template=1 ORDER BY name COLLATE NOCASE ASC"
        ).fetchall()
        return {
            "my_plans": [hydrate_plan(gdb, r) for r in my_rows],
            "library": [hydrate_plan(gdb, r) for r in lib_rows],
        }

    def _resolve_ex_list(raw_list):
        resolved = []
        for item in raw_list or []:
            it = dict(item)
            if not it.get("exercise_id") and it.get("exercise_name"):
                ex = gdb.execute(
                    "SELECT id FROM exercises WHERE name=? COLLATE NOCASE", (it["exercise_name"],)
                ).fetchone()
                if not ex:
                    raise ValueError(f"Exercise not found: {it['exercise_name']}")
                it["exercise_id"] = ex["id"]
            resolved.append(it)
        return resolved

    if name == "create_workout_plan":
        is_template = bool(args.get("is_template"))
        if is_template and not actor["is_admin"]:
            raise PermissionError("Only an admin can publish plans to Gym Plans.")
        tid = int(actor["id"]) if is_template else _resolve_mcp_target(adb, actor, args)
        payload = dict(args)
        if args.get("days") is not None:
            payload["days"] = [
                {"name": d.get("name"), "exercises": _resolve_ex_list(d.get("exercises"))}
                for d in (args.get("days") or [])
            ]
        else:
            payload["exercises"] = _resolve_ex_list(args.get("exercises"))
        return create_plan_record(gdb, payload, owner_user_id=tid, is_template=is_template)

    if name == "update_workout_plan":
        tid = _resolve_mcp_target(adb, actor, args)
        payload = dict(args)
        if "days" in args and args["days"] is not None:
            payload["days"] = [
                {"name": d.get("name"), "exercises": _resolve_ex_list(d.get("exercises"))}
                for d in args["days"]
            ]
        elif "exercises" in args and args["exercises"] is not None:
            payload["exercises"] = _resolve_ex_list(args["exercises"])
        return update_plan_record(
            gdb,
            int(args["plan_id"]),
            payload,
            actor_is_admin=bool(actor["is_admin"]),
            target_user_id=tid,
        )

    if name == "delete_workout_plan":
        tid = _resolve_mcp_target(adb, actor, args)
        return delete_plan_record(
            gdb,
            int(args["plan_id"]),
            actor_is_admin=bool(actor["is_admin"]),
            target_user_id=tid,
        )

    if name == "download_plan":
        tid = _resolve_mcp_target(adb, actor, args)
        return download_plan_for_user(gdb, int(args["plan_id"]), tid)

    if name == "get_stats_overview":
        tid = _resolve_mcp_target(adb, actor, args)
        return compute_stats_overview(gdb, tid, days=int(args.get("days", 30)))

    if name == "get_personal_records":
        tid = _resolve_mcp_target(adb, actor, args)
        prs = compute_personal_records(gdb, tid)
        return {"prs": sorted(prs.values(), key=lambda r: (-r["max_weight_lb"], r["exercise_name"].lower()))}

    if name == "get_exercise_progress":
        tid = _resolve_mcp_target(adb, actor, args)
        ex = _find_exercise(gdb, args)
        return compute_exercise_history(gdb, tid, ex["id"])

    if name == "get_muscle_usage":
        tid = _resolve_mcp_target(adb, actor, args)
        days = int(args.get("days", 30))
        return {"days": days, "muscles": compute_muscle_usage(gdb, tid, days=days)}

    if name == "get_recent_sessions":
        tid = _resolve_mcp_target(adb, actor, args)
        limit = max(1, min(50, int(args.get("limit", 10))))
        rows = gdb.execute(
            "SELECT id, title, started_at, ended_at, duration_sec, total_volume_lb, avg_hr, max_hr, est_calories, notes "
            "FROM workout_sessions WHERE user_id=? AND ended_at IS NOT NULL ORDER BY started_at DESC LIMIT ?",
            (tid, limit),
        ).fetchall()
        return {"sessions": [dict(r) for r in rows]}

    if name == "get_session_detail":
        tid = _resolve_mcp_target(adb, actor, args)
        sess = gdb.execute("SELECT * FROM workout_sessions WHERE id=?", (int(args["session_id"]),)).fetchone()
        if not sess:
            raise LookupError("Session not found.")
        if sess["user_id"] != tid:
            raise PermissionError("Not allowed to view that session.")
        include_hr = bool(args.get("include_hr_samples", True))
        return hydrate_session(gdb, adb, sess, include_hr_samples=include_hr)

    if name == "get_active_session":
        tid = _resolve_mcp_target(adb, actor, args)
        sess = gdb.execute(
            "SELECT * FROM workout_sessions WHERE user_id=? AND ended_at IS NULL ORDER BY id DESC LIMIT 1",
            (tid,),
        ).fetchone()
        return {"active": hydrate_session(gdb, adb, sess, include_hr_samples=True) if sess else None}

    if name == "list_clients":
        clients = get_trainer_clients(adb, actor["id"]) if (actor["is_trainer"] or actor["is_admin"]) else []
        return {"is_trainer": bool(actor["is_trainer"]), "clients": clients}

    if name == "log_workout_session":
        tid = _resolve_mcp_target(adb, actor, args)
        sess, prs = log_completed_session(
            gdb,
            adb,
            user_id=tid,
            logged_by_user_id=int(actor["id"]),
            title=args.get("title") or "Workout",
            duration_min=args.get("duration_min", 45),
            exercises=args.get("exercises") or [],
            notes=args.get("notes") or "",
        )
        return {"session": sess, "new_prs": prs}

    if name == "add_equipment":
        return create_equipment_record(gdb, args)

    if name == "update_equipment":
        return update_equipment_record(gdb, int(args["equipment_id"]), args)

    if name == "delete_equipment":
        gdb.execute("DELETE FROM equipment WHERE id=?", (int(args["equipment_id"]),))
        gdb.commit()
        return {"deleted": True}

    if name == "update_exercise":
        existing = _find_exercise(gdb, args)
        return update_exercise_record(gdb, existing["id"], args)

    if name == "musclewiki_status":
        return musclewiki_status(gdb)

    if name == "musclewiki_auto_link":
        res = auto_link(gdb, include_linked=bool(args.get("include_linked")), exercise_ids=args.get("exercise_ids") or None)
        res["linked"] = [{"exercise_id": x["exercise_id"], "name": x["name"], "url": x["url"]} for x in res["linked"]]
        res["unsure"] = [
            {
                "exercise_id": x["exercise_id"],
                "name": x["name"],
                "candidates": [{"musclewiki_id": c["musclewiki_id"], "name": c["name"], "score": c["score"]} for c in x["candidates"]],
            }
            for x in res["unsure"]
        ]
        return res

    if name == "musclewiki_search":
        return search_catalog(gdb, args.get("query"), args.get("limit") or 10)

    if name == "musclewiki_apply_links":
        links = []
        for item in args.get("links") or []:
            item = dict(item or {})
            if not item.get("exercise_id"):
                item["exercise_id"] = _find_exercise(gdb, item)["id"]
            links.append(item)
        return apply_links(gdb, links)

    if name == "delete_exercise":
        existing = _find_exercise(gdb, args)
        gdb.execute("DELETE FROM exercises WHERE id=?", (existing["id"],))
        gdb.commit()
        return {"deleted": True, "exercise_id": existing["id"], "name": existing["name"]}

    if name == "assign_trainer_client":
        t_row = adb.execute(
            "SELECT * FROM accounts WHERE username=? COLLATE NOCASE", (args.get("trainer_username") or "",)
        ).fetchone()
        c_row = adb.execute(
            "SELECT * FROM accounts WHERE username=? COLLATE NOCASE", (args.get("client_username") or "",)
        ).fetchone()
        if not t_row or not c_row:
            raise ValueError("Trainer or client username not found.")
        if t_row["id"] == c_row["id"]:
            raise ValueError("A user cannot be assigned as their own client.")
        adb.execute("UPDATE accounts SET is_trainer=1 WHERE id=?", (t_row["id"],))
        adb.execute(
            "INSERT OR IGNORE INTO trainer_clients (trainer_id, client_id, created_at) VALUES (?, ?, ?)",
            (t_row["id"], c_row["id"], now_iso()),
        )
        adb.commit()
        return {"ok": True, "trainer": t_row["username"], "client": c_row["username"]}

    raise KeyError(f"Unknown tool: {name}")


SUPPORTED_PROTOCOL_VERSIONS = ("2025-06-18", "2025-03-26", "2024-11-05")


def _authenticate_request(adb, path_token=None):
    token = ""
    auth = request.headers.get("Authorization") or ""
    if auth.lower().startswith("bearer "):
        token = auth[7:].strip()
    elif path_token:
        token = str(path_token).strip()
    elif request.args.get("token"):
        token = str(request.args.get("token")).strip()
    if not token:
        return None
    return lookup_mcp_account(adb, token)


def _with_cors(resp):
    resp.headers["Access-Control-Allow-Origin"] = "*"
    resp.headers["Access-Control-Allow-Headers"] = "Authorization, Content-Type, Mcp-Session-Id, MCP-Protocol-Version"
    resp.headers["Access-Control-Allow-Methods"] = "GET, POST, DELETE, OPTIONS"
    return resp


def _handle_rpc_message(adb, acct, payload):
    if not isinstance(payload, dict):
        return {"jsonrpc": "2.0", "id": None, "error": {"code": -32700, "message": "Invalid JSON"}}, 400

    req_id = payload.get("id")
    method = payload.get("method") or ""
    params = payload.get("params") or {}

    if method == "notifications/initialized" or (method.startswith("notifications/") and req_id is None):
        return None, 202

    if method == "ping":
        return {"jsonrpc": "2.0", "id": req_id, "result": {}}, 200

    if method == "initialize":
        req_ver = str(params.get("protocolVersion") or "")
        ver = req_ver if req_ver in SUPPORTED_PROTOCOL_VERSIONS else PROTOCOL_VERSION
        return {
            "jsonrpc": "2.0",
            "id": req_id,
            "result": {
                "protocolVersion": ver,
                "capabilities": {"tools": {}},
                "serverInfo": {"name": "Home Gym", "version": "1.0.0"},
            },
        }, 200

    if method == "tools/list":
        visible = [
            {"name": t["name"], "description": t["description"], "inputSchema": t["inputSchema"]}
            for t in TOOLS
            if not t["admin_only"] or acct["is_admin"]
        ]
        return {"jsonrpc": "2.0", "id": req_id, "result": {"tools": visible}}, 200

    if method == "tools/call":
        tname = params.get("name") or ""
        targs = params.get("arguments") or {}
        try:
            res = _call_tool(adb, get_gdb(), acct, tname, targs)
            return {
                "jsonrpc": "2.0",
                "id": req_id,
                "result": {
                    "content": [{"type": "text", "text": json.dumps(res, indent=2)}],
                    "isError": False,
                },
            }, 200
        except (ValueError, LookupError, KeyError, PermissionError) as e:
            return {
                "jsonrpc": "2.0",
                "id": req_id,
                "result": {
                    "content": [{"type": "text", "text": f"Error: {e}"}],
                    "isError": True,
                },
            }, 200

    return {
        "jsonrpc": "2.0",
        "id": req_id,
        "error": {"code": -32601, "message": f"Method not found: {method}"},
    }, 200


def register_mcp_routes(app):
    @app.route("/mcp", methods=["GET", "POST", "DELETE", "OPTIONS"])
    @app.route("/mcp/<path_token>", methods=["GET", "POST", "DELETE", "OPTIONS"])
    def mcp_endpoint(path_token=None):
        if request.method == "OPTIONS":
            return _with_cors(app.make_response(("", 204)))

        adb = get_adb()
        acct = _authenticate_request(adb, path_token=path_token)
        if not acct:
            base = external_base_url()
            resp = app.make_response(
                (jsonify(error="Unauthorized. Provide Authorization: Bearer <token> or sign in via OAuth."), 401)
            )
            resp.headers["WWW-Authenticate"] = (
                f'Bearer resource_metadata="{base}/.well-known/oauth-protected-resource"'
            )
            return _with_cors(resp)

        if request.method == "DELETE":
            return _with_cors(app.make_response(("", 204)))

        if request.method == "GET":
            accept = (request.headers.get("Accept") or "").lower()
            if "text/event-stream" in accept and "application/json" not in accept:
                return _with_cors(app.make_response(("", 405)))
            return _with_cors(
                app.make_response(
                    jsonify(
                        name="Home Gym MCP",
                        protocol=PROTOCOL_VERSION,
                        account=acct["username"],
                        admin=bool(acct["is_admin"]),
                    )
                )
            )

        payload = request.get_json(silent=True)
        if isinstance(payload, list):
            responses = []
            for item in payload:
                body, _status = _handle_rpc_message(adb, acct, item)
                if body is not None:
                    responses.append(body)
            if not responses:
                return _with_cors(app.make_response(("", 202)))
            return _with_cors(app.make_response((jsonify(responses), 200)))

        body, status = _handle_rpc_message(adb, acct, payload)
        if body is None:
            return _with_cors(app.make_response(("", status)))
        return _with_cors(app.make_response((jsonify(body), status)))
