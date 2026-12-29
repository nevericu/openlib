from __future__ import annotations

import pytest

from backend.config import settings


@pytest.mark.skipif(
    not (settings.frontend_dist_dir / "index.html").exists(),
    reason="frontend/dist not built",
)
def test_spa_deep_links_serve_index_and_api_404_preserved(client):
    for path in [
        "/",
        "/shelves/shelf-123",
        "/sources/source-123",
        "/sources/source-123?tab=terminology",
        "/entries/entry-456",
        "/entries/entry-456?block=blk-9",
        "/bookmarks",
        "/search?q=kant&tag=t1",
        "/rag",
        "/rag/session-789",
        "/transfer",
        "/settings",
        "/guide",
        "/guide/01-quickstart",
    ]:
        r = client.get(path)
        assert r.status_code == 200, f"{path} failed: {r.status_code}"
        assert "text/html" in r.headers.get("content-type", "")
        assert "no-cache" in r.headers.get("cache-control", "")
        assert '<div id="root"></div>' in r.text

    # Static public asset in dist root is served directly, not index.html
    fav = client.get("/favicon.svg")
    assert fav.status_code == 200
    assert "svg" in fav.headers.get("content-type", "")

    # Unknown API routes must return 404 JSON, never HTML SPA fallback
    missing_api = client.get("/api/does-not-exist")
    assert missing_api.status_code == 404
    assert "application/json" in missing_api.headers.get("content-type", "")
