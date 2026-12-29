from __future__ import annotations

import pytest

from backend.db.connection import is_vec_available
from backend.services.rag import embed_blocks_for_entry
from tests.conftest import register_and_headers


@pytest.mark.asyncio
async def test_streaming_translation_terminology_overrides_and_hybrid_rag(client, monkeypatch: pytest.MonkeyPatch):
    _, admin_h = register_and_headers(client, "admin_tr")
    _, bob_h = register_and_headers(client, "bob_tr")

    # Configure mock system LLM + Embedding
    client.put(
        "/api/settings/system-llm",
        json={
            "translation": {"base_url": "https://mock.local/v1", "api_key": "sk-mock", "model": "mock-tr"},
            "chat": {"base_url": "https://mock.local/v1", "api_key": "sk-mock", "model": "mock-chat"},
            "embedding": {"base_url": "https://mock.local/v1", "api_key": "sk-mock", "model": "mock-emb"},
        },
        headers=admin_h,
    )

    # Admin uploads a Public Source & adds Terminology
    r = client.post(
        "/api/sources/offline/upload",
        data={"scope": "public", "title": "Kant SEP", "language_mode": "en"},
        files={"file": ("kant.md", b"# Kant\n\nTranscendental idealism explains synthetic a priori knowledge.", "text/markdown")},
        headers=admin_h,
    )
    pub_src_id = r.json()["source"]["id"]
    entry_id = client.get(f"/api/sources/{pub_src_id}", headers=admin_h).json()["entries"][0]["id"]

    client.post(
        f"/api/sources/{pub_src_id}/terminology",
        json={"source_term": "Transcendental", "target_term": "先验"},
        headers=admin_h,
    )

    # Bob uploads a Private Source that Admin must NOT see in search/RAG
    r_priv = client.post(
        "/api/sources/offline/upload",
        data={"scope": "personal", "title": "Bob Private", "language_mode": "en"},
        files={"file": ("priv.md", b"# Private\n\nSecret transcendental recipe only for Bob.", "text/markdown")},
        headers=bob_h,
    )
    priv_src_id = r_priv.json()["source"]["id"]
    priv_entry_id = client.get(f"/api/sources/{priv_src_id}", headers=bob_h).json()["entries"][0]["id"]

    captured_prompts: list[str] = []

    async def fake_chat_stream(cfg, messages, temperature=0.2):
        captured_prompts.append(messages[0]["content"])
        if "参考书库片段" in messages[-1]["content"]:
            yield "根据书库 [1]，"
            yield "先验唯心论解释了先天综合知识。"
        else:
            yield "先验唯心论"
            yield "解释了先天综合知识。"

    async def fake_chat_complete(cfg, messages, temperature=0.2, max_tokens=None):
        return "**核心主旨**：康德先验唯心论概述。"

    async def fake_embeddings(cfg, texts):
        vecs = []
        for t in texts:
            low = t.lower()
            v0 = 1.0 if ("transcendental" in low or "先验" in low) else 0.1
            v1 = 1.0 if ("secret" in low or "recipe" in low) else 0.1
            v2 = 0.5
            v3 = 0.2
            vecs.append([v0, v1, v2, v3])
        return vecs

    monkeypatch.setattr("backend.services.translator.chat_stream", fake_chat_stream)
    monkeypatch.setattr("backend.services.rag.chat_stream", fake_chat_stream)
    monkeypatch.setattr("backend.services.rag.chat_complete", fake_chat_complete)
    monkeypatch.setattr("backend.services.rag.create_embeddings", fake_embeddings)

    # 1. Stream translation over SSE (triggered by regular user Bob on Public Source -> writes shared cache!)
    sse_resp = client.get(f"/api/entries/{entry_id}/translate/stream", headers=bob_h)
    assert sse_resp.status_code == 200
    assert "event: block_done" in sse_resp.text
    assert "先验唯心论解释了先天综合知识。" in sse_resp.text
    assert any("Transcendental => 先验" in p for p in captured_prompts)

    # Second stream skips cached blocks
    sse_resp2 = client.get(f"/api/entries/{entry_id}/translate/stream", headers=admin_h)
    assert '"translated_count": 0' in sse_resp2.text

    # 2. Bob edits a block on Public Source -> saved as personal override only!
    ed = client.get(f"/api/entries/{entry_id}", headers=bob_h).json()
    p_block = [b for b in ed["blocks"] if b["block_type"] == "paragraph"][0]
    ov_res = client.put(
        f"/api/blocks/{p_block['id']}/translation",
        json={"translated_text": "鲍勃的个人白话译本。"},
        headers=bob_h,
    )
    assert ov_res.status_code == 200
    assert ov_res.json()["mode"] == "personal_override"

    bob_view = client.get(f"/api/entries/{entry_id}", headers=bob_h).json()
    admin_view = client.get(f"/api/entries/{entry_id}", headers=admin_h).json()
    assert [b for b in bob_view["blocks"] if b["id"] == p_block["id"]][0]["effective_translation"] == "鲍勃的个人白话译本。"
    assert [b for b in admin_view["blocks"] if b["id"] == p_block["id"]][0]["effective_translation"] == "先验唯心论解释了先天综合知识。"

    # 3. Hybrid Search (FTS5 + sqlite-vec) + Tenant isolation
    assert is_vec_available() is True
    await embed_blocks_for_entry(entry_id)
    await embed_blocks_for_entry(priv_entry_id)

    admin_search = client.get("/api/search?q=先验", headers=admin_h).json()
    assert len(admin_search["hits"]) >= 1
    assert all(h["source_id"] != priv_src_id for h in admin_search["hits"])
    assert any(h["match_source"] == "hybrid" for h in admin_search["hits"])

    bob_search = client.get("/api/search?q=recipe", headers=bob_h).json()
    assert any(h["source_id"] == priv_src_id for h in bob_search["hits"])

    # 4. RAG Q&A streaming with clickable citations
    sess = client.post(
        "/api/rag/sessions",
        json={"title": "哲学问答", "scope_type": "source", "scope_id": pub_src_id},
        headers=admin_h,
    ).json()["session"]
    rag_resp = client.post(
        f"/api/rag/sessions/{sess['id']}/ask",
        json={"question": "先验唯心论解释了什么？"},
        headers=admin_h,
    )
    assert rag_resp.status_code == 200
    assert "event: citations" in rag_resp.text
    assert p_block["id"] in rag_resp.text
    assert "先验唯心论解释了先天综合知识" in rag_resp.text

    # 5. Entry Summary generation & cache
    sum_resp = client.post(f"/api/entries/{entry_id}/summary", headers=admin_h)
    assert sum_resp.status_code == 200
    assert "康德先验唯心论概述" in sum_resp.json()["summary_md"]


@pytest.mark.asyncio
async def test_background_translation_survives_disconnect_and_deduplicates_subscribers(
    client, monkeypatch: pytest.MonkeyPatch
):
    import asyncio
    from backend.auth.deps import CurrentUser
    from backend.services.translator import stream_entry_translations, translation_manager

    user_dict, admin_h = register_and_headers(client, "admin_bg_tr")
    client.put(
        "/api/settings/system-llm",
        json={"translation": {"base_url": "https://mock.local/v1", "api_key": "sk-mock", "model": "mock-tr"}},
        headers=admin_h,
    )

    md = (
        "# Chapter One\n\n"
        "First English paragraph about epistemology.\n\n"
        "Second English paragraph about metaphysics."
    ).encode("utf-8")
    r = client.post(
        "/api/sources/offline/upload",
        data={"scope": "personal", "title": "Philosophy Notes", "language_mode": "en"},
        files={"file": ("notes.md", md, "text/markdown")},
        headers=admin_h,
    )
    src_id = r.json()["source"]["id"]
    entry_id = client.get(f"/api/sources/{src_id}", headers=admin_h).json()["entries"][0]["id"]

    block2_started = asyncio.Event()
    release_block2 = asyncio.Event()
    llm_calls: list[str] = []

    async def fake_chat_stream(cfg, messages, temperature=0.2):
        src_text = messages[-1]["content"]
        llm_calls.append(src_text)
        if "First English" in src_text:
            yield "第一段"
            block2_started.set()
            await release_block2.wait()
            yield "认识论译文。"
        else:
            yield f"译：{src_text}"

    monkeypatch.setattr("backend.services.translator.chat_stream", fake_chat_stream)
    current_user = CurrentUser(id=user_dict["id"], username=user_dict["username"], role=user_dict["role"])

    # Subscriber 1 starts translation, reads block 1 done and block 2 start, then exits early!
    gen1 = stream_entry_translations(entry_id, user=current_user, force=False)
    seen_ev1: list[str] = []
    async for ev in gen1:
        seen_ev1.append(ev["event"])
        if ev["event"] == "block_delta" and ev["data"]["delta"] == "第一段":
            break
    await gen1.aclose()

    # Wait briefly to verify server background task is STILL alive after client 1 disconnected!
    await asyncio.wait_for(block2_started.wait(), timeout=2.0)
    assert translation_manager.is_running(entry_id) is True

    # Source detail reports is_translating=True while running in background
    src_detail = client.get(f"/api/sources/{src_id}", headers=admin_h).json()
    assert src_detail["entries"][0]["is_translating"] is True
    assert src_detail["entries"][0]["translatable_block_count"] == 3

    # Subscriber 2 re-enters the same entry while block 2 is mid-stream -> re-attaches without restarting!
    gen2 = stream_entry_translations(entry_id, user=current_user, force=False)
    first_ev2 = await gen2.__anext__()
    assert first_ev2["event"] == "start"
    assert first_ev2["data"]["resumed"] is True
    assert first_ev2["data"]["entry_total"] == 3

    release_block2.set()
    events2 = [first_ev2]
    async for ev in gen2:
        events2.append(ev)

    assert any(e["event"] == "done" for e in events2)
    assert translation_manager.is_running(entry_id) is False
    # Exactly 3 LLM calls total across 3 blocks — zero duplicate calls!
    assert len(llm_calls) == 3

    # Entry detail now shows completed status with 0 remaining blocks
    ed = client.get(f"/api/entries/{entry_id}", headers=admin_h).json()
    assert ed["translation_status"]["status"] == "completed"
    assert ed["translation_status"]["remaining_count"] == 0
    assert ed["translation_status"]["translated_count"] == 3

    # Calling stream again does ZERO LLM calls
    sse_again = client.get(f"/api/entries/{entry_id}/translate/stream", headers=admin_h)
    assert sse_again.status_code == 200
    assert '"translated_count": 0' in sse_again.text
    assert len(llm_calls) == 3


@pytest.mark.asyncio
async def test_incremental_translation_skips_unchanged_and_translates_only_updated_blocks(
    client, monkeypatch: pytest.MonkeyPatch
):
    from backend.services.crawler.base import FetchResponse

    _, admin_h = register_and_headers(client, "admin_inc_tr")
    client.put(
        "/api/settings/system-llm",
        json={"translation": {"base_url": "https://mock.local/v1", "api_key": "sk-mock", "model": "mock-tr"}},
        headers=admin_h,
    )

    html_v1 = """
    <html><body><div id="aueditable">
      <h1>Logic</h1>
      <p>Paragraph one stays completely unchanged.</p>
      <p>Paragraph two will be updated later.</p>
      <p>Paragraph three also stays unchanged.</p>
    </div></body></html>
    """
    html_v2 = """
    <html><body><div id="aueditable">
      <h1>Logic</h1>
      <p>Paragraph one stays completely unchanged.</p>
      <p>Paragraph two has been revised with new content.</p>
      <p>Paragraph three also stays unchanged.</p>
      <p>Paragraph four is newly added.</p>
    </div></body></html>
    """
    state = {"version": 1}

    async def fake_fetch_http(url: str, etag=None, last_modified=None, client=None) -> FetchResponse:
        if "contents.html" in url or url.rstrip("/") == "https://plato.stanford.edu":
            return FetchResponse(
                url="https://plato.stanford.edu/contents.html",
                status_code=200,
                html='<html><body><a href="entries/logic/">Logic</a></body></html>',
            )
        return FetchResponse(
            url="https://plato.stanford.edu/entries/logic/",
            status_code=200,
            html=html_v1 if state["version"] == 1 else html_v2,
        )

    translated_inputs: list[str] = []

    async def fake_chat_stream(cfg, messages, temperature=0.2):
        text = messages[-1]["content"]
        translated_inputs.append(text)
        yield f"中文：{text}"

    monkeypatch.setattr("backend.services.crawler.adapters.fetch_url_http", fake_fetch_http)
    monkeypatch.setattr("backend.services.translator.chat_stream", fake_chat_stream)

    r = client.post(
        "/api/sources/online",
        json={
            "title": "SEP Logic",
            "scope": "public",
            "root_url": "https://plato.stanford.edu/",
            "adapter_type": "sep",
            "sync_mode": "on_demand",
            "ttl_hours": 24,
        },
        headers=admin_h,
    )
    src_id = r.json()["source"]["id"]
    entry_id = client.get(f"/api/sources/{src_id}", headers=admin_h).json()["entries"][0]["id"]

    # Initial fetch + translate all 4 blocks (h1 + 3 paragraphs)
    ed1 = client.get(f"/api/entries/{entry_id}", headers=admin_h).json()
    assert ed1["translation_status"]["remaining_count"] == 4
    res1 = client.get(f"/api/entries/{entry_id}/translate/stream", headers=admin_h)
    assert res1.status_code == 200
    assert len(translated_inputs) == 4

    # Force refresh when upstream content is UNCHANGED -> changed=False, ZERO re-translations!
    ref_same = client.post(f"/api/entries/{entry_id}/refresh", headers=admin_h).json()
    assert ref_same["sync_info"]["changed"] is False
    ed_same = client.get(f"/api/entries/{entry_id}", headers=admin_h).json()
    assert ed_same["translation_status"]["status"] == "completed"
    assert ed_same["translation_status"]["remaining_count"] == 0
    translated_inputs.clear()
    res_same = client.get(f"/api/entries/{entry_id}/translate/stream", headers=admin_h)
    assert '"translated_count": 0' in res_same.text
    assert len(translated_inputs) == 0

    # Upstream updates ONLY paragraph 2 and adds paragraph 4
    state["version"] = 2
    ref_upd = client.post(f"/api/entries/{entry_id}/refresh", headers=admin_h).json()
    assert ref_upd["sync_info"]["changed"] is True
    assert ref_upd["sync_info"]["preserved_blocks"] == 3
    assert ref_upd["sync_info"]["changed_blocks"] == 2

    ed_upd = client.get(f"/api/entries/{entry_id}", headers=admin_h).json()
    assert ed_upd["translation_status"]["total_translatable"] == 5
    assert ed_upd["translation_status"]["translated_count"] == 3
    assert ed_upd["translation_status"]["remaining_count"] == 2

    # Stream translates ONLY the 2 updated/new blocks; unchanged 3 blocks are NOT sent to LLM!
    res_upd = client.get(f"/api/entries/{entry_id}/translate/stream", headers=admin_h)
    assert res_upd.status_code == 200
    assert '"incremental": true' in res_upd.text
    assert '"cached_count": 3' in res_upd.text
    assert len(translated_inputs) == 2
    assert any("revised with new content" in t for t in translated_inputs)
    assert any("newly added" in t for t in translated_inputs)
    assert not any("Paragraph one" in t for t in translated_inputs)
    assert not any("Paragraph three" in t for t in translated_inputs)


@pytest.mark.asyncio
async def test_cancel_pauses_translation_and_empty_output_not_cached(
    client, monkeypatch: pytest.MonkeyPatch
):
    import asyncio
    from backend.auth.deps import CurrentUser
    from backend.services.translator import translation_manager

    user_dict, admin_h = register_and_headers(client, "admin_cancel_tr")
    client.put(
        "/api/settings/system-llm",
        json={"translation": {"base_url": "https://mock.local/v1", "api_key": "sk-mock", "model": "mock-tr"}},
        headers=admin_h,
    )

    md = (
        "# Title\n\n"
        "Paragraph alpha needs translation.\n\n"
        "Paragraph beta also needs translation."
    ).encode("utf-8")
    r = client.post(
        "/api/sources/offline/upload",
        data={"scope": "personal", "title": "Cancel Test", "language_mode": "en"},
        files={"file": ("cancel.md", md, "text/markdown")},
        headers=admin_h,
    )
    src_id = r.json()["source"]["id"]
    entry_id = client.get(f"/api/sources/{src_id}", headers=admin_h).json()["entries"][0]["id"]

    alpha_started = asyncio.Event()
    never_finish = asyncio.Event()
    calls: list[str] = []

    async def slow_stream(cfg, messages, temperature=0.2):
        txt = messages[-1]["content"]
        calls.append(txt)
        if "alpha" in txt:
            yield "部分..."
            alpha_started.set()
            await never_finish.wait()
        else:
            yield f"已译：{txt}"

    monkeypatch.setattr("backend.services.translator.chat_stream", slow_stream)
    current_user = CurrentUser(id=user_dict["id"], username=user_dict["username"], role=user_dict["role"])

    task, already, err = await translation_manager.ensure_task(entry_id, user=current_user, force=False)
    assert task is not None and not already and err is None
    await asyncio.wait_for(alpha_started.wait(), timeout=2.0)

    # Explicitly cancel via manager (same path as POST /translate/cancel)
    cancel_res = await translation_manager.cancel_entry(entry_id, mark_paused=True)
    assert cancel_res["cancelled"] is True
    assert translation_manager.is_running(entry_id) is False

    ed_paused = client.get(f"/api/entries/{entry_id}", headers=admin_h).json()
    assert ed_paused["translation_status"]["status"] == "paused"
    assert ed_paused["translation_status"]["translated_count"] == 1
    assert ed_paused["translation_status"]["remaining_count"] == 2

    # Test empty LLM output is NOT cached and emits block_error
    async def empty_on_alpha_stream(cfg, messages, temperature=0.2):
        txt = messages[-1]["content"]
        calls.append(txt)
        if "alpha" in txt:
            yield "   "
        else:
            yield f"已译：{txt}"

    monkeypatch.setattr("backend.services.translator.chat_stream", empty_on_alpha_stream)
    calls.clear()
    sse_resume = client.get(f"/api/entries/{entry_id}/translate/stream", headers=admin_h)
    assert sse_resume.status_code == 200
    assert "event: block_error" in sse_resume.text
    # Only the 2 remaining blocks were attempted (Title was skipped via cache!)
    assert len(calls) == 2
    assert not any(c == "Title" for c in calls)

    ed_after = client.get(f"/api/entries/{entry_id}", headers=admin_h).json()
    # Title + beta translated; alpha failed (empty) and was NOT written as empty cache
    assert ed_after["translation_status"]["translated_count"] == 2
    assert ed_after["translation_status"]["remaining_count"] == 1
