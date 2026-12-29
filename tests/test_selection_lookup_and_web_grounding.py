from __future__ import annotations

import json

import pytest

from backend.services.web_search import classify_quick_lookup
from tests.conftest import register_and_headers


def _parse_sse_events(raw_text: str) -> list[tuple[str, dict]]:
    events: list[tuple[str, dict]] = []
    for chunk in raw_text.split("\n\n"):
        chunk = chunk.strip()
        if not chunk:
            continue
        ev_name = "message"
        data_lines: list[str] = []
        for line in chunk.splitlines():
            if line.startswith("event:"):
                ev_name = line[6:].strip()
            elif line.startswith("data:"):
                data_lines.append(line[5:].strip())
        if data_lines:
            events.append((ev_name, json.loads("\n".join(data_lines))))
    return events


def test_quick_lookup_heuristic_classification():
    # Single classical Chinese character -> contextual translation to modern Chinese
    c1 = classify_quick_lookup("仁", side="original", block_lang="classical_zh", source_lang_mode="classical_zh")
    assert c1["detected_lang"] == "classical_zh"
    assert c1["default_target_lang"] == "zh"
    assert c1["inferred_mode"] == "translate"

    # English proper noun / historical treaty -> encyclopedia
    c2 = classify_quick_lookup("Treaty of Westphalia", side="original", block_lang="en", source_lang_mode="en")
    assert c2["detected_lang"] == "en"
    assert c2["default_target_lang"] == "zh"
    assert c2["inferred_mode"] == "encyclopedia"

    # Long English clause -> translate (no auto web)
    c3 = classify_quick_lookup(
        "This principle establishes the necessary conditions for any possible experience.",
        side="original",
        block_lang="en",
        source_lang_mode="en",
    )
    assert c3["inferred_mode"] == "translate"
    assert c3["default_target_lang"] == "zh"

    # Chinese historical event -> encyclopedia
    c4 = classify_quick_lookup("安史之乱", side="original", block_lang="modern_zh", source_lang_mode="modern_zh")
    assert c4["detected_lang"] == "modern_zh"
    assert c4["inferred_mode"] == "encyclopedia"

    # Modern Chinese sentence -> translate to English by default
    c5 = classify_quick_lookup(
        "这是一个非常典型的现代汉语例句。",
        side="translated",
        block_lang="en",
        source_lang_mode="en",
    )
    assert c5["detected_lang"] == "modern_zh"
    assert c5["default_target_lang"] == "en"
    assert c5["inferred_mode"] == "translate"

    # Source terminology match routes to encyclopedia and returns matched term
    c6 = classify_quick_lookup(
        "supervenience",
        side="original",
        block_lang="en",
        source_lang_mode="en",
        source_terms=[{"source_term": "supervenience", "target_term": "随附性", "note": "心灵哲学"}],
    )
    assert c6["inferred_mode"] == "encyclopedia"
    assert c6["matched_term"]["target_term"] == "随附性"


@pytest.mark.asyncio
async def test_quick_lookup_privacy_boundary_web_grounding_and_ephemeral_behavior(
    client, monkeypatch: pytest.MonkeyPatch
):
    _, admin_h = register_and_headers(client, "admin_ql")
    _, bob_h = register_and_headers(client, "bob_ql")

    client.put(
        "/api/settings/system-llm",
        json={
            "translation": {"base_url": "https://mock.local/v1", "api_key": "sk-mock", "model": "mock-tr"},
            "chat": {"base_url": "https://mock.local/v1", "api_key": "sk-mock", "model": "mock-chat"},
        },
        headers=admin_h,
    )

    # Admin uploads a Public Source
    r_pub = client.post(
        "/api/sources/offline/upload",
        data={"scope": "public", "title": "European History", "language_mode": "en"},
        files={
            "file": (
                "westphalia.md",
                b"# Sovereignty\n\nThe Treaty of Westphalia in 1648 shaped modern state sovereignty.\n\nOther thinkers also discussed Treaty of Westphalia later.",
                "text/markdown",
            )
        },
        headers=admin_h,
    )
    pub_src_id = r_pub.json()["source"]["id"]
    pub_entry_id = client.get(f"/api/sources/{pub_src_id}", headers=admin_h).json()["entries"][0]["id"]
    pub_detail = client.get(f"/api/entries/{pub_entry_id}", headers=bob_h).json()
    assert pub_detail["can_manage_source"] is False
    assert pub_detail["web_search_enabled"] is True
    pub_block_id = [b for b in pub_detail["blocks"] if b["block_type"] == "paragraph"][0]["id"]

    # Bob uploads a Personal Source
    r_priv = client.post(
        "/api/sources/offline/upload",
        data={"scope": "personal", "title": "Bob Secret Notes", "language_mode": "en"},
        files={
            "file": (
                "secret.md",
                b"# Confidential\n\nInternal memo referencing Treaty of Westphalia and private code.",
                "text/markdown",
            )
        },
        headers=bob_h,
    )
    priv_src_id = r_priv.json()["source"]["id"]
    priv_entry_id = client.get(f"/api/sources/{priv_src_id}", headers=bob_h).json()["entries"][0]["id"]
    priv_detail = client.get(f"/api/entries/{priv_entry_id}", headers=bob_h).json()
    assert priv_detail["can_manage_source"] is True
    priv_block_id = [b for b in priv_detail["blocks"] if b["block_type"] == "paragraph"][0]["id"]

    # Admin cannot look up Bob's private entry -> HTTP 403
    unauth = client.post(
        "/api/lookup/stream",
        json={"entry_id": priv_entry_id, "block_id": priv_block_id, "quote": "Treaty of Westphalia"},
        headers=admin_h,
    )
    assert unauth.status_code == 403

    web_calls: list[str] = []

    async def fake_web_search(cfg, query, *, prefer_wiki=True, timeout=8.0):
        web_calls.append(query)
        return (
            [
                {
                    "index": 1,
                    "title": "Peace of Westphalia - Wikipedia (en)",
                    "url": "https://en.wikipedia.org/wiki/Peace_of_Westphalia",
                    "snippet": "Series of peace treaties signed in 1648 ending the Thirty Years' War.",
                    "provider": cfg.provider,
                }
            ],
            None,
        )

    async def fake_chat_stream(cfg, messages, temperature=0.2):
        yield "**核心译名**：威斯特伐利亚和约 [W1]。"

    monkeypatch.setattr("backend.services.rag.perform_web_search", fake_web_search)
    monkeypatch.setattr("backend.services.rag.chat_stream", fake_chat_stream)

    # 1. Public Library + auto web_mode on proper noun -> triggers web search + cross-block hits, zero rag_sessions created
    resp_pub = client.post(
        "/api/lookup/stream",
        json={
            "entry_id": pub_entry_id,
            "block_id": pub_block_id,
            "side": "original",
            "quote": "Treaty of Westphalia",
            "mode": "auto",
            "web_mode": "auto",
            "library_scope": "all",
        },
        headers=bob_h,
    )
    assert resp_pub.status_code == 200
    evs_pub = _parse_sse_events(resp_pub.text)
    meta_pub = next(d for e, d in evs_pub if e == "meta")
    assert meta_pub["resolved_mode"] == "encyclopedia"
    assert meta_pub["web_triggered"] is True
    assert len(web_calls) == 1
    web_ev = next(d for e, d in evs_pub if e == "web_sources")
    assert web_ev["sources"][0]["url"] == "https://en.wikipedia.org/wiki/Peace_of_Westphalia"
    done_ev = next(d for e, d in evs_pub if e == "done")
    assert done_ev["suggested_term"]["source_term"] == "Treaty of Westphalia"
    assert done_ev["suggested_term"]["target_term"] == "威斯特伐利亚和约"
    # Quick lookup must remain ephemeral (zero rag_sessions created)
    assert client.get("/api/rag/sessions", headers=bob_h).json()["sessions"] == []

    # 2. Personal Space + auto web_mode -> privacy guard blocks silent auto web search!
    web_calls.clear()
    resp_priv_auto = client.post(
        "/api/lookup/stream",
        json={
            "entry_id": priv_entry_id,
            "block_id": priv_block_id,
            "side": "original",
            "quote": "Treaty of Westphalia",
            "mode": "auto",
            "web_mode": "auto",
        },
        headers=bob_h,
    )
    assert resp_priv_auto.status_code == 200
    evs_priv_auto = _parse_sse_events(resp_priv_auto.text)
    meta_priv = next(d for e, d in evs_priv_auto if e == "meta")
    assert meta_priv["web_triggered"] is False
    assert web_calls == []

    # 3. Personal Space + explicit web_mode="force" -> allows web search when user explicitly requests it
    resp_priv_force = client.post(
        "/api/lookup/stream",
        json={
            "entry_id": priv_entry_id,
            "block_id": priv_block_id,
            "side": "original",
            "quote": "Treaty of Westphalia",
            "mode": "encyclopedia",
            "web_mode": "force",
        },
        headers=bob_h,
    )
    assert resp_priv_force.status_code == 200
    assert len(web_calls) == 1

    # 4. Admin global kill switch disables web grounding for all users even on force
    web_calls.clear()
    client.put(
        "/api/settings/system-web-search",
        json={"enabled": False, "provider": "builtin"},
        headers=admin_h,
    )
    settings_bob = client.get("/api/settings", headers=bob_h).json()
    assert settings_bob["effective_web_search"]["global_enabled"] is False
    assert settings_bob["effective_web_search"]["configured"] is False

    resp_killed = client.post(
        "/api/lookup/stream",
        json={
            "entry_id": pub_entry_id,
            "block_id": pub_block_id,
            "quote": "Treaty of Westphalia",
            "web_mode": "force",
        },
        headers=bob_h,
    )
    assert resp_killed.status_code == 200
    assert web_calls == []


@pytest.mark.asyncio
async def test_selection_rag_import_lookup_scope_override_and_two_tier_web_settings(
    client, monkeypatch: pytest.MonkeyPatch
):
    _, admin_h = register_and_headers(client, "admin_sel_rag")
    _, bob_h = register_and_headers(client, "bob_sel_rag")

    client.put(
        "/api/settings/system-llm",
        json={"chat": {"base_url": "https://mock.local/v1", "api_key": "sk-mock", "model": "mock-chat"}},
        headers=admin_h,
    )
    # Test two-tier web search settings & key masking
    client.put(
        "/api/settings/system-web-search",
        json={"enabled": True, "provider": "tavily", "api_key": "tvly-secret-12345678", "max_results": 5},
        headers=admin_h,
    )
    admin_st = client.get("/api/settings", headers=admin_h).json()
    assert admin_st["system_web_search"]["provider"] == "tavily"
    assert admin_st["system_web_search"]["has_api_key"] is True
    assert "secret" not in admin_st["system_web_search"]["api_key_masked"]

    # Bob overrides with self-hosted SearXNG
    client.put(
        "/api/settings/user-web-search",
        json={"enabled": True, "provider": "searxng", "base_url": "https://searx.local"},
        headers=bob_h,
    )
    bob_st = client.get("/api/settings", headers=bob_h).json()
    assert bob_st["effective_web_search"]["provider"] == "searxng"
    assert bob_st["effective_web_search"]["configured"] is True

    # Upload two public sources to test cross-library scope override from an entry-scoped session
    r1 = client.post(
        "/api/sources/offline/upload",
        data={"scope": "public", "title": "Analects", "language_mode": "classical_zh"},
        files={"file": ("analects.md", "# 颜渊\n\n子曰：克己复礼为仁。".encode("utf-8"), "text/markdown")},
        headers=admin_h,
    )
    src1_id = r1.json()["source"]["id"]
    e1_id = client.get(f"/api/sources/{src1_id}", headers=admin_h).json()["entries"][0]["id"]
    b1_id = [b for b in client.get(f"/api/entries/{e1_id}", headers=bob_h).json()["blocks"] if b["block_type"] == "paragraph"][0]["id"]

    r2 = client.post(
        "/api/sources/offline/upload",
        data={"scope": "public", "title": "Mencius", "language_mode": "classical_zh"},
        files={"file": ("mencius.md", "# 梁惠王\n\n孟子论述仁政与民本思想。".encode("utf-8"), "text/markdown")},
        headers=admin_h,
    )
    src2_id = r2.json()["source"]["id"]

    # Create entry-scoped session & import a Quick Lookup exchange
    sess = client.post(
        "/api/rag/sessions",
        json={"title": "条目问答：颜渊", "scope_type": "entry", "scope_id": e1_id},
        headers=bob_h,
    ).json()["session"]

    anchor = {
        "entry_id": e1_id,
        "block_id": b1_id,
        "side": "original",
        "quote_text": "仁",
        "prefix_context": "克己复礼为",
        "suffix_context": "。",
        "start_offset": 8,
        "end_offset": 9,
    }
    imp = client.post(
        f"/api/rag/sessions/{sess['id']}/import-lookup",
        json={
            "prompt_label": "【划词速查 · 精译】仁",
            "answer_md": "**语境译义**：仁德、仁爱。",
            "selection": anchor,
            "citations": [],
            "web_sources": [
                {"index": 1, "title": "仁 - 维基百科", "url": "https://zh.wikipedia.org/wiki/仁", "snippet": "儒家核心概念", "provider": "wikipedia"}
            ],
        },
        headers=bob_h,
    )
    assert imp.status_code == 200
    assert len(imp.json()["messages"]) == 2

    # Session filter by scope_type=entry&scope_id=e1_id auto-resumes this session
    listed = client.get(f"/api/rag/sessions?scope_type=entry&scope_id={e1_id}&limit=1", headers=bob_h).json()
    assert len(listed["sessions"]) == 1
    assert listed["sessions"][0]["id"] == sess["id"]

    captured_user_prompts: list[str] = []

    async def fake_web_search(cfg, query, *, prefer_wiki=True, timeout=8.0):
        return (
            [{"index": 1, "title": "儒家仁学", "url": "https://example.org/ren", "snippet": "仁是儒家最高道德准则", "provider": cfg.provider}],
            None,
        )

    async def fake_chat_stream(cfg, messages, temperature=0.2):
        captured_user_prompts.append(messages[-1]["content"])
        yield "结合论语与孟子 [1] 及外部资料 [W1]，仁既是个人修身也是仁政之本。"

    monkeypatch.setattr("backend.services.rag.perform_web_search", fake_web_search)
    monkeypatch.setattr("backend.services.rag.chat_stream", fake_chat_stream)

    # Ask follow-up overriding scope to 'all' (cross-library) + web_mode='force'
    ask_resp = client.post(
        f"/api/rag/sessions/{sess['id']}/ask",
        json={
            "question": "孟子如何发展了仁政思想？",
            "selection": anchor,
            "retrieval_scope_type": "all",
            "web_mode": "force",
        },
        headers=bob_h,
    )
    assert ask_resp.status_code == 200
    evs = _parse_sse_events(ask_resp.text)
    cites_ev = next(d for e, d in evs if e == "citations")
    assert any(c["source_id"] == src2_id for c in cites_ev["citations"])
    ws_ev = next(d for e, d in evs if e == "web_sources")
    assert ws_ev["sources"][0]["url"] == "https://example.org/ren"
    assert "子曰：克己复礼为仁" in captured_user_prompts[-1]

    # Reload session and confirm selection anchor + web_sources persisted in meta_json
    reloaded = client.get(f"/api/rag/sessions/{sess['id']}", headers=bob_h).json()
    assert len(reloaded["messages"]) == 4
    last_msg = reloaded["messages"][-1]
    assert last_msg["role"] == "assistant"
    assert last_msg["selection"]["quote_text"] == "仁"
    assert last_msg["web_sources"][0]["url"] == "https://example.org/ren"


@pytest.mark.asyncio
async def test_web_search_graceful_fallback_when_offline(client, monkeypatch: pytest.MonkeyPatch):
    _, admin_h = register_and_headers(client, "admin_offline_ws")
    client.put(
        "/api/settings/system-llm",
        json={"chat": {"base_url": "https://mock.local/v1", "api_key": "sk-mock", "model": "mock-chat"}},
        headers=admin_h,
    )
    r = client.post(
        "/api/sources/offline/upload",
        data={"scope": "public", "title": "History", "language_mode": "en"},
        files={"file": ("h.md", b"# Era\n\nTreaty of Westphalia changed Europe.", "text/markdown")},
        headers=admin_h,
    )
    src_id = r.json()["source"]["id"]
    entry_id = client.get(f"/api/sources/{src_id}", headers=admin_h).json()["entries"][0]["id"]
    block_id = [b for b in client.get(f"/api/entries/{entry_id}", headers=admin_h).json()["blocks"] if b["block_type"] == "paragraph"][0]["id"]

    async def failing_wiki(*args, **kwargs):
        raise RuntimeError("network unreachable")

    async def failing_ddg(*args, **kwargs):
        raise RuntimeError("network unreachable")

    async def fake_chat_stream(cfg, messages, temperature=0.2):
        yield "离线降级说明：威斯特伐利亚和约签订于 1648 年。"

    monkeypatch.setattr("backend.services.web_search._search_wikipedia", failing_wiki)
    monkeypatch.setattr("backend.services.web_search._search_duckduckgo", failing_ddg)
    monkeypatch.setattr("backend.services.rag.chat_stream", fake_chat_stream)

    resp = client.post(
        "/api/lookup/stream",
        json={
            "entry_id": entry_id,
            "block_id": block_id,
            "quote": "Treaty of Westphalia",
            "mode": "encyclopedia",
            "web_mode": "force",
        },
        headers=admin_h,
    )
    assert resp.status_code == 200
    evs = _parse_sse_events(resp.text)
    ws_ev = next(d for e, d in evs if e == "web_sources")
    assert ws_ev["sources"] == []
    assert ws_ev["warning"]
    deltas = "".join(d["content"] for e, d in evs if e == "delta")
    assert "威斯特伐利亚和约" in deltas
