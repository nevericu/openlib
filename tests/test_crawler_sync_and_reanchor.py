from __future__ import annotations

import pytest

from backend.services.crawler.adapters import SEPAdapter
from backend.services.crawler.base import FetchResponse
from tests.conftest import register_and_headers

SEP_CONTENTS_HTML = """
<html><body>
<ul>
  <li><a href="entries/kant-moral/">Kant's Moral Philosophy</a></li>
  <li><a href="entries/hume/">David Hume</a></li>
</ul>
</body></html>
"""

SEP_KANT_V1 = """
<html><body>
<div id="aueditable">
  <h1>Kant's Moral Philosophy</h1>
  <p>Immanuel Kant argued that morality is grounded in practical reason and the <a href="../hume/">Humean challenge</a>.</p>
  <p>The categorical imperative commands unconditionally across all rational beings.</p>
  <p>This third paragraph will be deleted in version two.</p>
</div>
</body></html>
"""

SEP_KANT_V2 = """
<html><body>
<div id="aueditable">
  <h1>Kant's Moral Philosophy</h1>
  <p>Immanuel Kant argued that morality is grounded in practical reason and the <a href="../hume/">Humean challenge</a>.</p>
  <p>The categorical imperative commands unconditionally for every rational being in nature.</p>
</div>
</body></html>
"""


def test_sep_on_demand_sync_internal_links_reanchoring_and_404_archive(client, monkeypatch: pytest.MonkeyPatch):
    _, headers = register_and_headers(client, "scholar")

    state = {"version": 1, "etag": '"v1"', "kant_404": False, "fetch_calls": 0}

    async def fake_fetch_http(url: str, etag=None, last_modified=None, client=None) -> FetchResponse:
        state["fetch_calls"] += 1
        if "contents.html" in url or url.rstrip("/") == "https://plato.stanford.edu":
            return FetchResponse(url="https://plato.stanford.edu/contents.html", status_code=200, html=SEP_CONTENTS_HTML)
        if "/entries/kant-moral" in url:
            if state["kant_404"]:
                return FetchResponse(url=url, status_code=404, not_found=True)
            if etag == state["etag"]:
                return FetchResponse(url=url, status_code=304, etag=etag, not_modified=True)
            html = SEP_KANT_V1 if state["version"] == 1 else SEP_KANT_V2
            return FetchResponse(url=url, status_code=200, html=html, etag=state["etag"])
        return FetchResponse(url=url, status_code=404, not_found=True)

    monkeypatch.setattr("backend.services.crawler.adapters.fetch_url_http", fake_fetch_http)

    # 1. Create SEP online source in on_demand mode -> discovers catalog without fetching entry bodies
    r = client.post(
        "/api/sources/online",
        json={
            "title": "SEP",
            "scope": "public",
            "root_url": "https://plato.stanford.edu/",
            "adapter_type": "sep",
            "sync_mode": "on_demand",
            "ttl_hours": 24,
        },
        headers=headers,
    )
    assert r.status_code == 200, r.text
    src_id = r.json()["source"]["id"]

    src_detail = client.get(f"/api/sources/{src_id}", headers=headers).json()
    entries = {e["title"]: e for e in src_detail["entries"]}
    assert "Kant's Moral Philosophy" in entries
    assert "David Hume" in entries
    kant_id = entries["Kant's Moral Philosophy"]["id"]
    hume_id = entries["David Hume"]["id"]
    assert entries["Kant's Moral Philosophy"]["status"] == "indexed"

    # 2. Opening Kant triggers On-Demand Sync and rewrites internal link to smartlibrary://entry/{hume_id}
    ed = client.get(f"/api/entries/{kant_id}", headers=headers).json()
    assert ed["entry"]["status"] == "fetched"
    raw_joined = "\n".join(b["raw_text"] for b in ed["blocks"])
    assert f"smartlibrary://entry/{hume_id}" in raw_joined

    calls_after_first = state["fetch_calls"]
    # Second open within TTL hits cache without refetching
    client.get(f"/api/entries/{kant_id}", headers=headers)
    assert state["fetch_calls"] == calls_after_first

    # 3. Add two annotations: one on paragraph 2 (will be slightly edited -> re-anchored), one on paragraph 3 (deleted -> orphaned)
    p2 = [b for b in ed["blocks"] if "categorical imperative" in b["raw_text"]][0]
    p3 = [b for b in ed["blocks"] if "third paragraph" in b["raw_text"]][0]

    a1 = client.post(
        "/api/annotations",
        json={
            "entry_id": kant_id,
            "block_id": p2["id"],
            "side": "original",
            "quote_text": "categorical imperative commands unconditionally",
            "note_md": "核心概念",
        },
        headers=headers,
    ).json()["annotation"]

    a2 = client.post(
        "/api/annotations",
        json={
            "entry_id": kant_id,
            "block_id": p3["id"],
            "side": "original",
            "quote_text": "third paragraph will be deleted",
            "note_md": "不可丢失的笔记",
        },
        headers=headers,
    ).json()["annotation"]

    # 4. Upstream edits page -> force refresh triggers fuzzy re-anchor & orphaned fallback
    state["version"] = 2
    state["etag"] = '"v2"'
    ref = client.post(f"/api/entries/{kant_id}/refresh", headers=headers)
    assert ref.status_code == 200

    ed2 = client.get(f"/api/entries/{kant_id}", headers=headers).json()
    anns_by_id = {a["id"]: a for a in ed2["annotations"]}
    assert anns_by_id[a1["id"]]["is_orphaned"] == 0
    assert anns_by_id[a1["id"]]["block_id"] is not None
    assert anns_by_id[a2["id"]]["is_orphaned"] == 1
    assert anns_by_id[a2["id"]]["quote_text"] == "third paragraph will be deleted"
    assert anns_by_id[a2["id"]]["note_md"] == "不可丢失的笔记"

    # 5. Upstream returns 404 -> marks archived_offline without deleting local content or annotations
    state["kant_404"] = True
    ref404 = client.post(f"/api/entries/{kant_id}/refresh", headers=headers)
    assert ref404.status_code == 200
    ed3 = client.get(f"/api/entries/{kant_id}", headers=headers).json()
    assert ed3["entry"]["status"] == "archived_offline"
    assert len(ed3["blocks"]) >= 2
    assert len(ed3["annotations"]) == 2


@pytest.mark.asyncio
async def test_readthedocs_full_sync_and_spa_serving(client, monkeypatch: pytest.MonkeyPatch):
    from backend.services.crawler.sync import sync_source_full

    _, headers = register_and_headers(client, "rtd_admin")

    rtd_index = """
    <html><head><title>DemoLib Docs</title><meta name="generator" content="Sphinx 7.0"></head>
    <body>
      <nav class="wy-menu-vertical">
        <a href="quickstart.html">Quickstart</a>
        <a href="api.html">API Reference</a>
      </nav>
      <div role="main"><div class="document"><h1>DemoLib</h1><p>Welcome to DemoLib documentation.</p></div></div>
    </body></html>
    """
    rtd_quick = """
    <html><body><div role="main"><div class="document"><h1>Quickstart</h1><p>Install DemoLib with uv add demolib.</p></div></div></body></html>
    """
    rtd_api = """
    <html><body><div role="main"><div class="document"><h1>API Reference</h1><p>Call run() to start the engine.</p></div></div></body></html>
    """

    async def fake_fetch(url: str, etag=None, last_modified=None, client=None) -> FetchResponse:
        if url.endswith("quickstart.html"):
            return FetchResponse(url=url, status_code=200, html=rtd_quick, etag='"q1"')
        if url.endswith("api.html"):
            return FetchResponse(url=url, status_code=200, html=rtd_api, etag='"a1"')
        return FetchResponse(url="https://demolib.readthedocs.io/en/latest/", status_code=200, html=rtd_index, etag='"i1"')

    monkeypatch.setattr("backend.services.crawler.adapters.fetch_url_http", fake_fetch)

    r = client.post(
        "/api/sources/online",
        json={
            "title": "DemoLib",
            "scope": "public",
            "root_url": "https://demolib.readthedocs.io/en/latest/",
            "adapter_type": "readthedocs",
            "sync_mode": "full",
            "run_initial_sync": False,
        },
        headers=headers,
    )
    assert r.status_code == 200
    src_id = r.json()["source"]["id"]

    res = await sync_source_full(src_id)
    assert res["total"] == 3
    assert res["fetched"] == 3
    assert res["errors"] == 0

    # Verify built frontend SPA is served cleanly by FastAPI
    spa = client.get("/")
    assert spa.status_code == 200
    assert "SmartLibrary" in spa.text

