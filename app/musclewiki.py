"""MuscleWiki API integration: link each exercise's URL to its musclewiki.com page.

All matching runs here on the server (no AI needed):
1. The MuscleWiki exercise list (id + name only) is downloaded once and cached for at most
   30 days, as the API terms allow (about 20 API calls).
2. Each exercise name is scored against that list locally, for free.
3. Confident matches are checked by loading their musclewiki.com page, then saved to the
   exercise's `url`. Only unsure exercises are returned for a person (or AI) to pick from.

The API key is an admin setting kept in gym.db's `settings` table and never sent to browsers.
"""
import difflib
import json
import re
import threading
import urllib.error
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta

from flask import jsonify, request

from app.database import get_gdb

API_BASE = "https://api.musclewiki.com"
SITE_BASE = "https://musclewiki.com"
PAGE_PREFIX = SITE_BASE + "/exercise/"
USER_AGENT = "Mozilla/5.0 (compatible; HomeGym/1.0)"

CATALOG_MAX_AGE = timedelta(days=30)  # API terms: text metadata may be cached up to 30 days
CATALOG_PAGE_SIZE = 100
CATALOG_MAX_PAGES = 60

CONFIDENT_SCORE = 0.8   # best candidate must score at least this...
CONFIDENT_GAP = 0.05    # ...and beat the runner-up by this much to be linked automatically
CANDIDATE_COUNT = 3
CHECK_WORKERS = 6

KEY_SETTING = "musclewiki_api_key"
CATALOG_SETTING = "musclewiki_catalog"
CATALOG_AT_SETTING = "musclewiki_catalog_at"
CALLS_SETTING = "musclewiki_calls"

_catalog_lock = threading.Lock()


class MuscleWikiError(ValueError):
    """User-facing MuscleWiki problem (bad key, quota used up, site unreachable...)."""


# --- Settings storage -------------------------------------------------------


def _get_setting(gdb, key, default=""):
    row = gdb.execute("SELECT value FROM settings WHERE key=?", (key,)).fetchone()
    return row["value"] if row else default


def _set_setting(gdb, key, value):
    gdb.execute(
        "INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
        (key, value),
    )


def _del_setting(gdb, key):
    gdb.execute("DELETE FROM settings WHERE key=?", (key,))


def get_api_key(gdb):
    return _get_setting(gdb, KEY_SETTING, "").strip()


def set_api_key(gdb, key):
    key = str(key or "").strip()
    if key and (len(key) > 200 or any(c.isspace() for c in key)):
        raise MuscleWikiError("That doesn't look like a MuscleWiki API key.")
    if key:
        _set_setting(gdb, KEY_SETTING, key)
    else:
        _del_setting(gdb, KEY_SETTING)
    gdb.commit()


def _key_hint(key):
    if not key:
        return ""
    return f"{key[:3]}…{key[-4:]}" if len(key) > 10 else "…"


def _month():
    return datetime.now().strftime("%Y-%m")


def _calls_this_month(gdb):
    try:
        data = json.loads(_get_setting(gdb, CALLS_SETTING, "{}") or "{}")
    except ValueError:
        data = {}
    return int(data.get("count") or 0) if data.get("month") == _month() else 0


def _add_calls(gdb, n):
    if n <= 0:
        return
    _set_setting(gdb, CALLS_SETTING, json.dumps({"month": _month(), "count": _calls_this_month(gdb) + n}))


# --- HTTP (module-level so tests can replace them) --------------------------


def http_get_json(url, headers, timeout=20):
    """GET a JSON document. Returns (status, data); data is None when the body isn't JSON."""
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT, "Accept": "application/json", **headers})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            status, raw = resp.status, resp.read()
    except urllib.error.HTTPError as e:
        status, raw = e.code, e.read() or b""
    except (urllib.error.URLError, OSError) as e:
        raise MuscleWikiError(f"Couldn't reach the MuscleWiki API ({getattr(e, 'reason', e)}).") from None
    try:
        return status, json.loads(raw.decode("utf-8") or "null")
    except ValueError:
        return status, None


def http_page_status(url, timeout=15):
    """Load a web page. Returns (status, final_url); status is None if the site couldn't be reached."""
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT, "Accept": "text/html"})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            resp.read(2048)
            return resp.status, resp.geturl()
    except urllib.error.HTTPError as e:
        return e.code, url
    except (urllib.error.URLError, OSError):
        return None, url


class _Api:
    """Small MuscleWiki API client that counts the calls it spends."""

    def __init__(self, key):
        if not key:
            raise MuscleWikiError("Add a MuscleWiki API key in Settings first.")
        self.key = key
        self.calls = 0
        self._lock = threading.Lock()

    def get(self, path, **params):
        query = urllib.parse.urlencode({k: v for k, v in params.items() if v is not None})
        url = f"{API_BASE}{path}" + (f"?{query}" if query else "")
        status, data = http_get_json(url, {"X-API-Key": self.key})
        if status != 503:
            with self._lock:
                self.calls += 1
        if status == 200:
            return data
        if status == 404:
            return None
        if status in (401, 403):
            detail = data.get("detail") or data.get("message") if isinstance(data, dict) else ""
            raise MuscleWikiError(f"MuscleWiki rejected the API key{': ' + str(detail) if detail else ''}.")
        if status == 402:
            raise MuscleWikiError("MuscleWiki says the subscription payment is due.")
        if status == 429:
            raise MuscleWikiError("This month's MuscleWiki API calls are used up.")
        raise MuscleWikiError(f"MuscleWiki API error (HTTP {status}).")


# --- Catalog cache ------------------------------------------------------------


def _load_catalog(gdb):
    """Cached [{id, name}] list, or None when missing or older than 30 days (expired data is deleted)."""
    at = _get_setting(gdb, CATALOG_AT_SETTING, "")
    try:
        fetched = datetime.fromisoformat(at) if at else None
    except ValueError:
        fetched = None
    if not fetched or datetime.now() - fetched > CATALOG_MAX_AGE:
        if at or _get_setting(gdb, CATALOG_SETTING, ""):
            _del_setting(gdb, CATALOG_SETTING)
            _del_setting(gdb, CATALOG_AT_SETTING)
            gdb.commit()
        return None
    try:
        items = json.loads(_get_setting(gdb, CATALOG_SETTING, "[]"))
    except ValueError:
        return None
    return items or None


def _fetch_catalog(api):
    items, offset = [], 0
    for _ in range(CATALOG_MAX_PAGES):
        data = api.get("/exercises", limit=CATALOG_PAGE_SIZE, offset=offset)
        results = (data or {}).get("results") or []
        for r in results:
            if r.get("id") is not None and r.get("name"):
                items.append({"id": int(r["id"]), "name": str(r["name"])})
        offset += len(results)
        total = (data or {}).get("total")
        if not results or (isinstance(total, int) and offset >= total):
            break
    if not items:
        raise MuscleWikiError("MuscleWiki returned no exercises.")
    return items


def ensure_catalog(gdb, api, refresh=False):
    with _catalog_lock:
        items = None if refresh else _load_catalog(gdb)
        if items is None:
            items = _fetch_catalog(api)
            _set_setting(gdb, CATALOG_SETTING, json.dumps(items, separators=(",", ":")))
            _set_setting(gdb, CATALOG_AT_SETTING, datetime.now().isoformat(timespec="seconds"))
            gdb.commit()
        return items


def clear_catalog(gdb):
    _del_setting(gdb, CATALOG_SETTING)
    _del_setting(gdb, CATALOG_AT_SETTING)
    gdb.commit()


# --- Name matching ------------------------------------------------------------

_TOKEN_MAP = {
    "db": "dumbbell", "dbs": "dumbbell", "dumbell": "dumbbell",
    "kb": "kettlebell", "bb": "barbell",
    "biceps": "bicep", "triceps": "tricep",
    "pushup": "push up", "pullup": "pull up", "chinup": "chin up", "situp": "sit up",
    "rdl": "romanian deadlift", "ohp": "overhead press", "sldl": "stiff leg deadlift",
    "delt": "deltoid", "flye": "fly", "flie": "fly", "bentover": "bent over",
}
_EQUIPMENT_TOKENS = {"barbell", "dumbbell", "kettlebell", "cable", "band", "machine", "smith", "ez", "trx"}
_WEAK_TOKENS = {"bicep", "tricep", "exercise", "the", "a", "with", "and", "to", "on", "of", "simultaneous"}
_KEEP_S = {"press", "cross", "abs", "glutes", "cars", "plus"}


def _norm_token(t):
    if t in ("ups", "sits"):
        return t[:-1]
    if t in _KEEP_S or t.endswith(("ss", "us", "is")) or len(t) <= 3:
        return t
    if t.endswith("ies") and len(t) > 4:
        return t[:-3] + "y"
    if t.endswith("s"):
        return t[:-1]
    return t


def name_tokens(name):
    s = str(name or "").lower().replace("&", " and ")
    s = re.sub(r"\(([^)]*)\)", r" \1 ", s)
    s = re.sub(r"[^a-z0-9]+", " ", s)
    out = []
    for raw in s.split():
        mapped = _TOKEN_MAP.get(raw, raw)
        for t in mapped.split():
            t = _norm_token(t)
            out.append(_TOKEN_MAP.get(t, t))
    return out


def _weight(t):
    if t in _EQUIPMENT_TOKENS:
        return 1.5
    if t in _WEAK_TOKENS:
        return 0.3
    return 1.0


def _exercise_equipment(ex_tokens, categories):
    eq = set(ex_tokens) & _EQUIPMENT_TOKENS
    if not eq:
        if "barbell" in categories:
            eq.add("barbell")
    return eq


def score_names(ex_tokens, mw_tokens, ex_equipment=frozenset()):
    a, b = set(ex_tokens), set(mw_tokens)
    if not a or not b:
        return 0.0
    inter = sum(_weight(t) for t in a & b)
    dice = 2 * inter / (sum(_weight(t) for t in a) + sum(_weight(t) for t in b))
    ratio = difflib.SequenceMatcher(None, " ".join(ex_tokens), " ".join(mw_tokens)).ratio()
    score = 0.75 * dice + 0.25 * ratio
    mw_eq = b & _EQUIPMENT_TOKENS
    if ex_equipment and mw_eq and not (ex_equipment & mw_eq):
        score *= 0.6  # e.g. a dumbbell exercise should not match the barbell version
    return round(score, 3)


def rank_candidates(name, catalog, categories=(), limit=CANDIDATE_COUNT):
    ex_tokens = name_tokens(name)
    ex_eq = _exercise_equipment(ex_tokens, set(categories or ()))
    scored = []
    for item in catalog:
        toks = item.get("_tokens")
        if toks is None:
            toks = name_tokens(item["name"])
        scored.append((score_names(ex_tokens, toks, ex_eq), item))
    scored.sort(key=lambda p: (-p[0], p[1]["name"]))
    return [{"musclewiki_id": it["id"], "name": it["name"], "score": sc} for sc, it in scored[:limit]]


def _is_confident(cands):
    if not cands or cands[0]["score"] < CONFIDENT_SCORE:
        return False
    second = cands[1]["score"] if len(cands) > 1 else 0.0
    return cands[0]["score"] - second >= CONFIDENT_GAP


def _prepared(catalog):
    return [{**it, "_tokens": name_tokens(it["name"])} for it in catalog]


# --- Page URLs ----------------------------------------------------------------


def slugify(name):
    return re.sub(r"[^a-z0-9]+", "-", str(name or "").lower()).strip("-")


def slug_from_video_url(url):
    """'.../male-Barbell-barbell-curl-front.mp4' -> 'barbell-curl' (equipment part is capitalized)."""
    base = urllib.parse.urlparse(str(url or "")).path.rsplit("/", 1)[-1]
    base = re.sub(r"\.[a-z0-9]+$", "", base, flags=re.I)
    base = re.sub(r"^(og-)?(male|female)-", "", base)
    base = re.sub(r"-(front|side|back)(-\d+)?$", "", base)
    parts = [p for p in base.split("-") if p]
    slug_parts = []
    for p in reversed(parts):
        if p != p.lower():
            break
        slug_parts.append(p)
    return "-".join(reversed(slug_parts))


def is_musclewiki_url(url):
    try:
        host = (urllib.parse.urlparse(str(url or "")).hostname or "").lower()
    except ValueError:
        return False
    return host == "musclewiki.com" or host.endswith(".musclewiki.com")


def _check_page(slug):
    """Returns (url, None) when the page loads, else (None, reason)."""
    if not slug:
        return None, "no page name"
    status, final = http_page_status(PAGE_PREFIX + slug)
    if status is None:
        return None, "couldn't reach musclewiki.com"
    if status == 200:
        return (final if final.startswith(PAGE_PREFIX) else PAGE_PREFIX + slug), None
    if status == 404:
        return None, "page not found"
    return None, f"musclewiki.com answered HTTP {status}"


def resolve_page_url(api, mw_id, mw_name):
    """Find and verify the musclewiki.com page for one MuscleWiki exercise.

    Tries the slug made from its name first (free); only if that page doesn't exist does it
    spend one API call to read the exercise's video file names, which contain the real slug.
    """
    first = slugify(mw_name)
    url, reason = _check_page(first)
    if url or reason != "page not found":
        return url, reason
    data = api.get(f"/exercises/{int(mw_id)}")
    tried = {first}
    for v in (data or {}).get("videos") or []:
        for field in ("url", "og_image"):
            slug = slug_from_video_url(v.get(field))
            if slug and slug not in tried:
                tried.add(slug)
                url, reason = _check_page(slug)
                if url or reason != "page not found":
                    return url, reason
    return None, "page not found"


# --- Linking --------------------------------------------------------------------


def _exercise_rows(gdb, exercise_ids=None):
    rows = gdb.execute("SELECT * FROM exercises ORDER BY name COLLATE NOCASE ASC").fetchall()
    if exercise_ids:
        wanted = {int(i) for i in exercise_ids}
        rows = [r for r in rows if r["id"] in wanted]
    return rows


def _categories(row):
    try:
        cats = json.loads(row["required_equipment_json"] or "[]")
    except ValueError:
        cats = []
    return set(cats or [row["equipment_category"]])


def _save_url(gdb, ex_id, url):
    gdb.execute("UPDATE exercises SET url=? WHERE id=?", (url, ex_id))


def auto_link(gdb, include_linked=False, exercise_ids=None):
    """Link every unlinked exercise that has a confident match whose page loads.

    Exercises whose URL points somewhere other than MuscleWiki are never touched.
    Returns what was linked, the unsure exercises with their top candidates, and failures.
    """
    api = _Api(get_api_key(gdb))
    try:
        catalog = _prepared(ensure_catalog(gdb, api))
        rows = []
        skipped_linked = 0
        for r in _exercise_rows(gdb, exercise_ids):
            url = r["url"] or ""
            if url and not is_musclewiki_url(url):
                continue
            if url and not include_linked:
                skipped_linked += 1
                continue
            rows.append(r)

        confident, unsure = [], []
        for r in rows:
            cands = rank_candidates(r["name"], catalog, _categories(r))
            entry = {"exercise_id": r["id"], "name": r["name"], "current_url": r["url"] or "", "candidates": cands}
            (confident if _is_confident(cands) else unsure).append(entry)

        def work(entry):
            best = entry["candidates"][0]
            try:
                return entry, resolve_page_url(api, best["musclewiki_id"], best["name"])
            except MuscleWikiError as e:
                return entry, (None, str(e))

        linked, failed = [], []
        with ThreadPoolExecutor(max_workers=CHECK_WORKERS) as pool:
            results = list(pool.map(work, confident))
        for entry, (url, reason) in results:
            best = entry["candidates"][0]
            if url:
                if url != entry["current_url"]:
                    _save_url(gdb, entry["exercise_id"], url)
                linked.append({
                    "exercise_id": entry["exercise_id"], "name": entry["name"], "url": url,
                    "musclewiki_name": best["name"], "score": best["score"],
                })
            elif reason == "page not found":
                unsure.append(entry)  # good name match but no page: let a person pick
            else:
                failed.append({"exercise_id": entry["exercise_id"], "name": entry["name"], "error": reason})
        unsure.sort(key=lambda e: e["name"].lower())
        return {
            "linked": linked,
            "unsure": unsure,
            "failed": failed,
            "skipped_already_linked": skipped_linked,
            "catalog_count": len(catalog),
            "api_calls_used": api.calls,
        }
    finally:
        _add_calls(gdb, api.calls)
        gdb.commit()


def apply_links(gdb, links):
    """Save picked links. Each item: {exercise_id, musclewiki_id} or {exercise_id, url}; pages are checked first."""
    if not isinstance(links, list) or not links:
        raise MuscleWikiError("Provide at least one link.")
    if len(links) > 200:
        raise MuscleWikiError("Too many links at once (max 200).")
    key = get_api_key(gdb)
    api = _Api(key) if key else None
    names = {}
    catalog = _load_catalog(gdb) or []
    for it in catalog:
        names[it["id"]] = it["name"]

    def work(item):
        ex_id = int(item.get("exercise_id") or 0)
        if item.get("url"):
            url = str(item["url"]).strip()
            if not url.startswith(PAGE_PREFIX):
                return ex_id, None, f"URL must start with {PAGE_PREFIX}"
            slug = url[len(PAGE_PREFIX):].split("?")[0].split("#")[0].strip("/")
            found, reason = _check_page(slug)
            return ex_id, found, reason
        mw_id = item.get("musclewiki_id")
        if mw_id is None:
            return ex_id, None, "musclewiki_id or url is required"
        mw_name = names.get(int(mw_id))
        if not mw_name:
            if api is None:
                return ex_id, None, "MuscleWiki list not loaded; run auto-link first"
            data = api.get(f"/exercises/{int(mw_id)}")
            if not data:
                return ex_id, None, "MuscleWiki exercise not found"
            mw_name = data.get("name") or ""
        if api is None:
            found, reason = _check_page(slugify(mw_name))
            return ex_id, found, reason
        try:
            found, reason = resolve_page_url(api, mw_id, mw_name)
        except MuscleWikiError as e:
            return ex_id, None, str(e)
        return ex_id, found, reason

    existing = {r["id"]: r for r in gdb.execute("SELECT id, name FROM exercises").fetchall()}
    try:
        with ThreadPoolExecutor(max_workers=CHECK_WORKERS) as pool:
            results = list(pool.map(work, links))
        out = []
        for ex_id, url, reason in results:
            row = existing.get(ex_id)
            if not row:
                out.append({"exercise_id": ex_id, "ok": False, "error": "exercise not found"})
                continue
            if url:
                _save_url(gdb, ex_id, url)
                out.append({"exercise_id": ex_id, "name": row["name"], "ok": True, "url": url})
            else:
                out.append({"exercise_id": ex_id, "name": row["name"], "ok": False, "error": reason})
        return {"results": out, "api_calls_used": api.calls if api else 0}
    finally:
        if api:
            _add_calls(gdb, api.calls)
        gdb.commit()


def search_catalog(gdb, query, limit=10):
    """Search the cached MuscleWiki list by name (no API calls)."""
    catalog = _load_catalog(gdb)
    if catalog is None:
        raise MuscleWikiError("MuscleWiki list isn't loaded (or is over 30 days old). Run auto-link first.")
    q = str(query or "").strip()
    if len(q) < 2:
        raise MuscleWikiError("Type at least 2 characters.")
    limit = max(1, min(int(limit or 10), 25))
    q_tokens = set(name_tokens(q))
    ranked = rank_candidates(q, catalog, limit=len(catalog))
    # Favor names that contain every typed word, then by score.
    ranked.sort(key=lambda c: (not q_tokens <= set(name_tokens(c["name"])), -c["score"]))
    return {"results": ranked[:limit]}


def test_key(gdb):
    api = _Api(get_api_key(gdb))
    try:
        data = api.get("/exercises", limit=1)
        return {"ok": True, "musclewiki_exercises": (data or {}).get("total")}
    finally:
        _add_calls(gdb, api.calls)
        gdb.commit()


def status(gdb):
    key = get_api_key(gdb)
    catalog = _load_catalog(gdb)
    at = _get_setting(gdb, CATALOG_AT_SETTING, "") if catalog else ""
    expires = ""
    if at:
        expires = (datetime.fromisoformat(at) + CATALOG_MAX_AGE).isoformat(timespec="seconds")
    rows = gdb.execute("SELECT url FROM exercises").fetchall()
    linked = sum(1 for r in rows if is_musclewiki_url(r["url"]))
    other = sum(1 for r in rows if r["url"] and not is_musclewiki_url(r["url"]))
    return {
        "configured": bool(key),
        "key_hint": _key_hint(key),
        "catalog_count": len(catalog) if catalog else 0,
        "catalog_fetched_at": at,
        "catalog_expires_at": expires,
        "api_calls_this_month": _calls_this_month(gdb),
        "exercises_total": len(rows),
        "exercises_linked": linked,
        "exercises_other_url": other,
        "exercises_unlinked": len(rows) - linked - other,
    }


# --- Routes -----------------------------------------------------------------------


def register_musclewiki_routes(app):
    def _err(e, code=400):
        return jsonify(error=str(e)), code

    @app.get("/api/admin/musclewiki")
    def mw_status():
        return jsonify(status(get_gdb()))

    @app.put("/api/admin/musclewiki/key")
    def mw_set_key():
        body = request.get_json(silent=True) or {}
        try:
            set_api_key(get_gdb(), body.get("api_key"))
        except MuscleWikiError as e:
            return _err(e)
        return jsonify(status(get_gdb()))

    @app.post("/api/admin/musclewiki/test")
    def mw_test():
        try:
            return jsonify(test_key(get_gdb()))
        except MuscleWikiError as e:
            return _err(e)

    @app.post("/api/admin/musclewiki/auto-link")
    def mw_auto_link():
        body = request.get_json(silent=True) or {}
        try:
            return jsonify(auto_link(
                get_gdb(),
                include_linked=bool(body.get("include_linked")),
                exercise_ids=body.get("exercise_ids") or None,
            ))
        except MuscleWikiError as e:
            return _err(e)

    @app.post("/api/admin/musclewiki/apply")
    def mw_apply():
        body = request.get_json(silent=True) or {}
        try:
            return jsonify(apply_links(get_gdb(), body.get("links")))
        except MuscleWikiError as e:
            return _err(e)

    @app.get("/api/admin/musclewiki/search")
    def mw_search():
        try:
            return jsonify(search_catalog(get_gdb(), request.args.get("q"), request.args.get("limit") or 10))
        except MuscleWikiError as e:
            return _err(e)
