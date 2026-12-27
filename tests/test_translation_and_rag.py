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
