from __future__ import annotations

import re
import unicodedata

from backend.config import settings
from tests.conftest import register_and_headers


def test_guide_and_readme_have_no_broken_commonmark_bold_delimiters():
    """Ensure CJK punctuation adjacent to **...** never breaks CommonMark flanking rules."""

    def is_ws(ch: str) -> bool:
        return ch == "" or ch.isspace()

    def is_punct(ch: str) -> bool:
        if not ch:
            return False
        cat = unicodedata.category(ch)
        return cat.startswith(("P", "S"))

    md_files = [
        settings.project_root / "README.md",
        settings.project_root / "GLOSSARY.md",
        *sorted((settings.docs_dir / "guide").glob("*.md")),
    ]
    failures: list[str] = []
    for path in md_files:
        in_code = False
        for lineno, line in enumerate(path.read_text(encoding="utf-8").splitlines(), 1):
            if line.strip().startswith("```"):
                in_code = not in_code
                continue
            if in_code or "**" not in line:
                continue
            for m in re.finditer(r"\*\*(.+?)\*\*", line):
                s, e = m.span()
                inner = m.group(1)
                before = line[s - 1] if s > 0 else ""
                after = line[e] if e < len(line) else ""
                first_ch, last_ch = inner[0], inner[-1]
                left_ok = (not is_ws(first_ch)) and ((not is_punct(first_ch)) or is_ws(before) or is_punct(before))
                right_ok = (not is_ws(last_ch)) and ((not is_punct(last_ch)) or is_ws(after) or is_punct(after))
                if not left_ok or not right_ok:
                    failures.append(f"{path.name}:{lineno}: {m.group(0)}")
    assert not failures, f"Broken CommonMark bold spans found: {failures}"


def test_guide_api_returns_chapters_and_serves_real_screenshots(client):
    res = client.get("/api/guide")
    assert res.status_code == 200, res.text
    body = res.json()
    assert body["title"] == "OpenLib 使用指南"
    chapters = body["chapters"]
    assert len(chapters) >= 6
    assert chapters[0]["slug"] == "01-quickstart"
    assert chapters[0]["headings"], "Chapter should expose structured TOC headings"
    assert "/api/guide/assets/screenshots/library-overview.png" in chapters[0]["content_md"]
    assert "/guide/05-settings-and-transfer" in chapters[0]["content_md"]

    # Every referenced screenshot asset must exist and serve cleanly
    for fname in [
        "library-overview.png",
        "source-detail.png",
        "reader-bilingual.png",
        "reader-classical-dark.png",
        "search-hybrid.png",
        "rag-chat.png",
        "settings-llm.png",
        "guide-inapp.png",
    ]:
        img = client.get(f"/api/guide/assets/screenshots/{fname}")
        assert img.status_code == 200, f"Missing guide screenshot {fname}"
        assert img.headers.get("content-type", "").startswith("image/png")
        assert len(img.content) > 10_000

    # Path traversal outside docs/assets must be rejected
    bad = client.get("/api/guide/assets/../../README.md")
    assert bad.status_code == 404


def test_import_sample_guide_source_permissions_blobs_links_and_idempotency(client):
    _, admin_headers = register_and_headers(client, "guide_admin")
    _, user_headers = register_and_headers(client, "guide_member")

    # Initial status is empty
    st0 = client.get("/api/guide/sample-status", headers=user_headers)
    assert st0.status_code == 200
    assert st0.json() == {"personal_source_id": None, "public_source_id": None}

    # Regular member cannot import sample guide into public library
    forbidden = client.post("/api/guide/import-sample", json={"scope": "public"}, headers=user_headers)
    assert forbidden.status_code == 403

    # Regular member imports sample guide into personal space
    imp1 = client.post("/api/guide/import-sample", json={"scope": "personal"}, headers=user_headers)
    assert imp1.status_code == 200, imp1.text
    d1 = imp1.json()
    assert d1["updated"] is False
    assert d1["entry_count"] >= 6
    src_id = d1["source"]["id"]
    first_eid = d1["first_entry_id"]
    assert d1["source"]["scope"] == "personal"
    assert d1["source"]["adapter_type"] == "guide"

    # Sample status now reports personal_source_id
    st1 = client.get("/api/guide/sample-status", headers=user_headers)
    assert st1.json()["personal_source_id"] == src_id

    # First entry contains localized screenshot blob AND rewritten smartlibrary://entry/... cross-chapter links
    entry_res = client.get(f"/api/entries/{first_eid}", headers=user_headers)
    assert entry_res.status_code == 200, entry_res.text
    blocks = entry_res.json()["blocks"]
    img_blocks = [b for b in blocks if b["block_type"] == "image"]
    assert img_blocks, "Sample guide entry should include localized screenshot image block"
    sha = img_blocks[0]["blob_sha256"]
    assert sha, "Screenshot image block should be stored in blob store"
    blob_resp = client.get(f"/api/blobs/{sha}", headers=user_headers)
    assert blob_resp.status_code == 200
    assert blob_resp.headers.get("content-type", "").startswith("image/png")

    all_text = "\n".join(b["raw_text"] for b in blocks)
    assert "smartlibrary://entry/" in all_text, "Cross-chapter links should resolve to in-app entry links"

    # FTS5 search immediately finds content inside the imported sample guide
    search_res = client.get(
        "/api/search",
        params={"q": "悬空批注", "scope_type": "source", "scope_id": src_id, "use_vector": "false"},
        headers=user_headers,
    )
    assert search_res.status_code == 200
    assert len(search_res.json()["hits"]) >= 1

    # Re-importing updates in place without duplicating the source and preserves unchanged blocks
    imp2 = client.post("/api/guide/import-sample", json={"scope": "personal"}, headers=user_headers)
    assert imp2.status_code == 200
    d2 = imp2.json()
    assert d2["updated"] is True
    assert d2["source"]["id"] == src_id
    assert d2["preserved_blocks"] > 0

    # Admin can import into public library and member sees public_source_id
    pub_imp = client.post("/api/guide/import-sample", json={"scope": "public"}, headers=admin_headers)
    assert pub_imp.status_code == 200
    pub_src_id = pub_imp.json()["source"]["id"]
    st2 = client.get("/api/guide/sample-status", headers=user_headers)
    assert st2.json()["public_source_id"] == pub_src_id
