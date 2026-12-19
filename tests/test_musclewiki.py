import json
import sqlite3
from datetime import datetime, timedelta
from urllib.parse import parse_qs, urlparse

import pytest

from app import musclewiki
from core import config
from tests.conftest import setup_admin_and_member

CATALOG = [
    {"id": 10, "name": "Barbell Curl"},
    {"id": 11, "name": "Barbell Drag Curl"},
    {"id": 12, "name": "Dumbbell Hammer Curl"},
    {"id": 13, "name": "Barbell Squat"},
    {"id": 14, "name": "Barbell Front Squat"},
    {"id": 15, "name": "Plank"},
]


class FakeMuscleWiki:
    """Stands in for api.musclewiki.com and musclewiki.com pages."""

    def __init__(self, pages=None, details=None, key="mw_testkey_1234"):
        self.pages = set(pages or {"barbell-curl", "dumbbell-hammer-curl", "barbell-squat", "plank"})
        self.details = details or {}
        self.key = key
        self.api_requests = []
        self.page_requests = []

    def get_json(self, url, headers, timeout=20):
        self.api_requests.append(url)
        if headers.get("X-API-Key") != self.key:
            return 403, {"detail": "Invalid API key"}
        u = urlparse(url)
        q = {k: v[0] for k, v in parse_qs(u.query).items()}
        if u.path == "/exercises":
            off, lim = int(q.get("offset", 0)), int(q.get("limit", 20))
            page = CATALOG[off:off + min(lim, 4)]  # serve 4 per page to exercise pagination
            return 200, {"total": len(CATALOG), "limit": lim, "offset": off, "count": len(page), "results": page}
        if u.path.startswith("/exercises/"):
            ex_id = int(u.path.rsplit("/", 1)[-1])
            if ex_id in self.details:
                return 200, self.details[ex_id]
            return 404, {"detail": "Not found"}
        return 404, None

    def page_status(self, url, timeout=15):
        self.page_requests.append(url)
        slug = url[len(musclewiki.PAGE_PREFIX):]
        return (200 if slug in self.pages else 404), url


@pytest.fixture()
def fake(monkeypatch):
    f = FakeMuscleWiki()
    monkeypatch.setattr(musclewiki, "http_get_json", f.get_json)
    monkeypatch.setattr(musclewiki, "http_page_status", f.page_status)
    return f


def _exercise(admin, name):
    rows = admin.get("/api/exercises?include_unavailable=1").get_json()["exercises"]
    return next(e for e in rows if e["name"] == name)


def test_key_is_admin_only_and_never_returned(app_ctx, fake):
    admin, member, _ = setup_admin_and_member(app_ctx)
    assert member.get("/api/admin/musclewiki").status_code == 403
    assert member.put("/api/admin/musclewiki/key", json={"api_key": "mw_x"}).status_code == 403

    st = admin.get("/api/admin/musclewiki").get_json()
    assert st["configured"] is False
    assert admin.post("/api/admin/musclewiki/auto-link", json={}).status_code == 400

    r = admin.put("/api/admin/musclewiki/key", json={"api_key": fake.key})
    assert r.status_code == 200
    body = r.get_data(as_text=True)
    assert fake.key not in body
    assert r.get_json()["configured"] is True
    assert r.get_json()["key_hint"].endswith("1234")

    t = admin.post("/api/admin/musclewiki/test").get_json()
    assert t == {"ok": True, "musclewiki_exercises": len(CATALOG)}
    assert admin.get("/api/admin/musclewiki").get_json()["api_calls_this_month"] == 1

    admin.put("/api/admin/musclewiki/key", json={"api_key": "mw_wrong"})
    bad = admin.post("/api/admin/musclewiki/test")
    assert bad.status_code == 400
    assert "rejected" in bad.get_json()["error"]

    admin.put("/api/admin/musclewiki/key", json={"api_key": ""})
    assert admin.get("/api/admin/musclewiki").get_json()["configured"] is False


def test_auto_link_saves_confident_matches_and_lists_unsure(app_ctx, fake):
    admin, _, _ = setup_admin_and_member(app_ctx)
    admin.put("/api/admin/musclewiki/key", json={"api_key": fake.key})

    # A non-MuscleWiki link must never be touched.
    hammer = _exercise(admin, "Dumbbell Hammer Curl")
    admin.put(f"/api/admin/exercises/{hammer['id']}", json={"url": "https://youtube.com/watch?v=abc"})

    res = admin.post("/api/admin/musclewiki/auto-link", json={}).get_json()
    linked = {x["name"]: x["url"] for x in res["linked"]}
    assert linked["Barbell Bicep Curl"] == "https://musclewiki.com/exercise/barbell-curl"
    assert linked["Barbell Back Squat"] == "https://musclewiki.com/exercise/barbell-squat"
    assert "Dumbbell Hammer Curl" not in linked
    assert res["catalog_count"] == len(CATALOG)
    assert res["api_calls_used"] == 2  # two catalog pages, no per-exercise calls
    assert res["unsure"], "unmatched stock exercises are returned for review"
    assert all(len(u["candidates"]) <= 3 for u in res["unsure"])

    assert _exercise(admin, "Barbell Bicep Curl")["url"] == "https://musclewiki.com/exercise/barbell-curl"
    assert _exercise(admin, "Dumbbell Hammer Curl")["url"] == "https://youtube.com/watch?v=abc"

    # Second run reuses the cached list and skips already-linked exercises.
    fake.api_requests.clear()
    res2 = admin.post("/api/admin/musclewiki/auto-link", json={}).get_json()
    assert fake.api_requests == []
    assert res2["linked"] == []
    assert res2["skipped_already_linked"] >= 2

    st = admin.get("/api/admin/musclewiki").get_json()
    assert st["catalog_count"] == len(CATALOG)
    assert st["exercises_linked"] >= 2
    assert st["exercises_other_url"] == 1


def test_slug_falls_back_to_video_file_name(app_ctx, fake):
    admin, _, _ = setup_admin_and_member(app_ctx)
    admin.put("/api/admin/musclewiki/key", json={"api_key": fake.key})
    fake.pages = {"barbell-biceps-curl"}
    fake.details[10] = {
        "id": 10,
        "name": "Barbell Curl",
        "videos": [{"url": "https://api.musclewiki.com/stream/videos/branded/male-Barbell-barbell-biceps-curl-front.mp4"}],
    }
    curl = _exercise(admin, "Barbell Bicep Curl")
    res = admin.post("/api/admin/musclewiki/auto-link", json={"exercise_ids": [curl["id"]]}).get_json()
    assert res["linked"][0]["url"] == "https://musclewiki.com/exercise/barbell-biceps-curl"
    assert res["api_calls_used"] == 3  # 2 catalog pages + 1 detail lookup


def test_good_match_without_a_page_becomes_unsure(app_ctx, fake):
    admin, _, _ = setup_admin_and_member(app_ctx)
    admin.put("/api/admin/musclewiki/key", json={"api_key": fake.key})
    fake.pages = set()
    curl = _exercise(admin, "Barbell Bicep Curl")
    res = admin.post("/api/admin/musclewiki/auto-link", json={"exercise_ids": [curl["id"]]}).get_json()
    assert res["linked"] == []
    assert [u["name"] for u in res["unsure"]] == ["Barbell Bicep Curl"]
    assert _exercise(admin, "Barbell Bicep Curl")["url"] == ""


def test_apply_picks_search_and_manual_urls(app_ctx, fake):
    admin, _, _ = setup_admin_and_member(app_ctx)
    admin.put("/api/admin/musclewiki/key", json={"api_key": fake.key})
    assert admin.get("/api/admin/musclewiki/search?q=plank").status_code == 400  # list not loaded yet
    admin.post("/api/admin/musclewiki/auto-link", json={})

    found = admin.get("/api/admin/musclewiki/search?q=plank").get_json()["results"]
    assert found[0] == {"musclewiki_id": 15, "name": "Plank", "score": 1.0}

    side = _exercise(admin, "Wall Sit")
    other = _exercise(admin, "Dead Hang")
    third = _exercise(admin, "Dumbbell Bicep Curl (Simultaneous)")
    res = admin.post("/api/admin/musclewiki/apply", json={"links": [
        {"exercise_id": side["id"], "musclewiki_id": 15},
        {"exercise_id": other["id"], "url": "https://musclewiki.com/exercise/barbell-squat"},
        {"exercise_id": third["id"], "url": "https://example.com/curl"},
    ]}).get_json()["results"]
    assert res[0]["ok"] and res[0]["url"] == "https://musclewiki.com/exercise/plank"
    assert res[1]["ok"]
    assert not res[2]["ok"] and "must start with" in res[2]["error"]
    assert _exercise(admin, "Wall Sit")["url"] == "https://musclewiki.com/exercise/plank"
    assert _exercise(admin, "Dumbbell Bicep Curl (Simultaneous)")["url"] == ""


def test_catalog_expires_after_30_days(app_ctx, fake):
    admin, _, _ = setup_admin_and_member(app_ctx)
    admin.put("/api/admin/musclewiki/key", json={"api_key": fake.key})
    admin.post("/api/admin/musclewiki/auto-link", json={})
    old = (datetime.now() - timedelta(days=31)).isoformat(timespec="seconds")
    conn = sqlite3.connect(config.gym_db())
    conn.execute("UPDATE settings SET value=? WHERE key=?", (old, musclewiki.CATALOG_AT_SETTING))
    conn.commit()
    conn.close()
    assert admin.get("/api/admin/musclewiki").get_json()["catalog_count"] == 0
    conn = sqlite3.connect(config.gym_db())
    left = conn.execute("SELECT COUNT(*) FROM settings WHERE key=?", (musclewiki.CATALOG_SETTING,)).fetchone()[0]
    conn.close()
    assert left == 0


def test_name_matching():
    toks = musclewiki.name_tokens
    assert toks("Chin-Up") == toks("Chin Ups")
    assert toks("DB Lateral Lunge") == ["dumbbell", "lateral", "lunge"]
    cands = musclewiki.rank_candidates("Barbell Bicep Curl", CATALOG, {"barbell"})
    assert cands[0]["name"] == "Barbell Curl"
    assert musclewiki._is_confident(cands)
    # Equipment conflict: a dumbbell exercise should not confidently match a barbell one.
    cands = musclewiki.rank_candidates("Dumbbell Front Squat", CATALOG, {"free_weights"})
    assert not musclewiki._is_confident(cands)
    assert musclewiki.slug_from_video_url("x/male-Smith-Machine-smith-machine-squat-side.mp4?t=1") == "smith-machine-squat"
    assert musclewiki.slug_from_video_url("og-female-Dumbbells-dumbbell-curl-front.jpg") == "dumbbell-curl"


def test_mcp_tools(app_ctx, fake):
    admin, member, _ = setup_admin_and_member(app_ctx)
    admin.put("/api/admin/musclewiki/key", json={"api_key": fake.key})
    admin_tok = admin.post("/api/account/mcp/tokens", json={"label": "AI"}).get_json()["secret"]
    member_tok = member.post("/api/account/mcp/tokens", json={"label": "AI"}).get_json()["secret"]
    anon = app_ctx.test_client()

    def call(tok, name, args=None):
        r = anon.post("/mcp", headers={"Authorization": f"Bearer {tok}"}, json={
            "jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": {"name": name, "arguments": args or {}},
        }).get_json()["result"]
        return r["isError"], r["content"][0]["text"]

    m_tools = [t["name"] for t in anon.post("/mcp", headers={"Authorization": f"Bearer {member_tok}"}, json={
        "jsonrpc": "2.0", "id": 1, "method": "tools/list"}).get_json()["result"]["tools"]]
    assert not any(t.startswith("musclewiki_") for t in m_tools)
    assert call(member_tok, "musclewiki_auto_link")[0] is True

    err, text = call(admin_tok, "musclewiki_auto_link")
    assert err is False
    res = json.loads(text)
    assert any(x["name"] == "Barbell Bicep Curl" for x in res["linked"])

    err, text = call(admin_tok, "musclewiki_search", {"query": "plank"})
    assert json.loads(text)["results"][0]["musclewiki_id"] == 15

    err, text = call(admin_tok, "musclewiki_apply_links", {"links": [{"exercise_name": "Wall Sit", "musclewiki_id": 15}]})
    assert err is False and json.loads(text)["results"][0]["ok"] is True

    err, text = call(admin_tok, "musclewiki_status")
    assert json.loads(text)["configured"] is True
