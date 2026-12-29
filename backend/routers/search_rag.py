from __future__ import annotations

import json
from typing import Any

from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field

from backend.auth.deps import CurrentUser, assert_can_view_entry, get_current_user
from backend.db.connection import get_db, new_id, utc_now
from backend.services.rag import hybrid_search, quick_lookup_stream, rag_answer_stream

router = APIRouter(prefix="/api", tags=["search_rag"])


class SelectionAnchorPayload(BaseModel):
    entry_id: str | None = None
    block_id: str | None = None
    side: str = Field(default="original", pattern="^(original|translated)$")
    quote_text: str = Field(min_length=1, max_length=2000)
    prefix_context: str = ""
    suffix_context: str = ""
    start_offset: int = 0
    end_offset: int = 0


class QuickLookupPayload(BaseModel):
    entry_id: str
    block_id: str | None = None
    side: str = Field(default="original", pattern="^(original|translated)$")
    quote: str = Field(min_length=1, max_length=2000)
    mode: str = Field(default="auto", pattern="^(auto|translate|encyclopedia)$")
    target_lang: str = Field(default="auto", pattern="^(auto|zh|en)$")
    library_scope: str = Field(default="all", pattern="^(entry|source|all)$")
    web_mode: str = Field(default="auto", pattern="^(auto|force|off)$")


class RagSessionCreate(BaseModel):
    title: str = Field(default="新问答会话", max_length=120)
    scope_type: str = Field(default="all", pattern="^(entry|source|shelf|all)$")
    scope_id: str | None = None


class RagMessagePayload(BaseModel):
    question: str = Field(min_length=1, max_length=4000)
    selection: SelectionAnchorPayload | None = None
    retrieval_scope_type: str | None = Field(default=None, pattern="^(entry|source|shelf|all)$")
    retrieval_scope_id: str | None = None
    web_mode: str = Field(default="off", pattern="^(auto|force|off)$")


class ImportLookupPayload(BaseModel):
    prompt_label: str = Field(min_length=1, max_length=500)
    answer_md: str = Field(min_length=1, max_length=20000)
    selection: SelectionAnchorPayload | None = None
    citations: list[dict[str, Any]] = Field(default_factory=list)
    web_sources: list[dict[str, Any]] = Field(default_factory=list)


@router.get("/search")
async def search_library(
    q: str,
    scope_type: str = "all",
    scope_id: str | None = None,
    tag_id: str | None = None,
    limit: int = 20,
    use_vector: bool = True,
    user: CurrentUser = Depends(get_current_user),
) -> dict:
    hits = await hybrid_search(
        user=user,
        query=q,
        scope_type=scope_type,
        scope_id=scope_id,
        tag_id=tag_id,
        limit=min(max(limit, 1), 50),
        use_vector=use_vector,
    )
    return {"query": q, "hits": hits}


@router.post("/lookup/stream")
async def stream_quick_lookup(
    payload: QuickLookupPayload,
    user: CurrentUser = Depends(get_current_user),
) -> StreamingResponse:
    with get_db() as conn:
        assert_can_view_entry(conn, payload.entry_id, user)

    async def gen():
        async for ev in quick_lookup_stream(
            user=user,
            entry_id=payload.entry_id,
            block_id=payload.block_id,
            side=payload.side,
            quote=payload.quote,
            mode=payload.mode,
            target_lang=payload.target_lang,
            library_scope=payload.library_scope,
            web_mode=payload.web_mode,
        ):
            yield f"event: {ev['event']}\ndata: {json.dumps(ev['data'], ensure_ascii=False)}\n\n"

    return StreamingResponse(
        gen(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


@router.get("/rag/sessions")
def list_rag_sessions(
    scope_type: str | None = None,
    scope_id: str | None = None,
    limit: int = 50,
    user: CurrentUser = Depends(get_current_user),
) -> dict:
    with get_db() as conn:
        clauses = ["user_id = ?"]
        params: list[Any] = [user.id]
        if scope_type:
            clauses.append("scope_type = ?")
            params.append(scope_type)
        if scope_id:
            clauses.append("scope_id = ?")
            params.append(scope_id)
        params.append(min(max(limit, 1), 100))
        rows = conn.execute(
            f"SELECT * FROM rag_sessions WHERE {' AND '.join(clauses)} ORDER BY updated_at DESC LIMIT ?",
            params,
        ).fetchall()
    return {"sessions": [dict(r) for r in rows]}


@router.post("/rag/sessions")
def create_rag_session(payload: RagSessionCreate, user: CurrentUser = Depends(get_current_user)) -> dict:
    sid = new_id()
    now = utc_now()
    with get_db() as conn:
        conn.execute(
            """
            INSERT INTO rag_sessions(id, user_id, title, scope_type, scope_id, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?)
            """,
            (sid, user.id, payload.title.strip() or "新问答会话", payload.scope_type, payload.scope_id, now, now),
        )
        row = conn.execute("SELECT * FROM rag_sessions WHERE id = ?", (sid,)).fetchone()
    return {"session": dict(row)}


@router.get("/rag/sessions/{session_id}")
def get_rag_session(session_id: str, user: CurrentUser = Depends(get_current_user)) -> dict:
    with get_db() as conn:
        sess = conn.execute(
            "SELECT * FROM rag_sessions WHERE id = ? AND user_id = ?",
            (session_id, user.id),
        ).fetchone()
        if not sess:
            raise HTTPException(status_code=404, detail="对话会话不存在")
        msgs = conn.execute(
            "SELECT * FROM rag_messages WHERE session_id = ? ORDER BY created_at ASC",
            (session_id,),
        ).fetchall()
    formatted = []
    for m in msgs:
        d = dict(m)
        d["citations"] = json.loads(d.pop("citations_json", "[]") or "[]")
        meta = json.loads(d.pop("meta_json", "{}") or "{}")
        d["meta"] = meta
        if meta.get("selection"):
            d["selection"] = meta["selection"]
        if meta.get("web_sources"):
            d["web_sources"] = meta["web_sources"]
        formatted.append(d)
    return {"session": dict(sess), "messages": formatted}


@router.post("/rag/sessions/{session_id}/import-lookup")
def import_lookup_into_session(
    session_id: str,
    payload: ImportLookupPayload,
    user: CurrentUser = Depends(get_current_user),
) -> dict:
    """Escalate an ephemeral Quick Lookup exchange into a persistent RAG session for follow-up Q&A."""
    with get_db() as conn:
        sess = conn.execute(
            "SELECT * FROM rag_sessions WHERE id = ? AND user_id = ?",
            (session_id, user.id),
        ).fetchone()
        if not sess:
            raise HTTPException(status_code=404, detail="对话会话不存在")

        sel_dict = payload.selection.model_dump() if payload.selection else None
        now_u = utc_now()
        user_id_msg = new_id()
        user_meta: dict[str, Any] = {"from_quick_lookup": True}
        if sel_dict:
            user_meta["selection"] = sel_dict

        asst_id_msg = new_id()
        now_a = utc_now()
        asst_meta: dict[str, Any] = {
            "from_quick_lookup": True,
            "web_sources": payload.web_sources,
        }
        if sel_dict:
            asst_meta["selection"] = sel_dict

        conn.execute(
            "INSERT INTO rag_messages(id, session_id, role, content_md, citations_json, meta_json, created_at) VALUES (?, ?, 'user', ?, '[]', ?, ?)",
            (user_id_msg, session_id, payload.prompt_label.strip(), json.dumps(user_meta, ensure_ascii=False), now_u),
        )
        conn.execute(
            "INSERT INTO rag_messages(id, session_id, role, content_md, citations_json, meta_json, created_at) VALUES (?, ?, 'assistant', ?, ?, ?, ?)",
            (
                asst_id_msg,
                session_id,
                payload.answer_md.strip(),
                json.dumps(payload.citations, ensure_ascii=False),
                json.dumps(asst_meta, ensure_ascii=False),
                now_a,
            ),
        )
        conn.execute("UPDATE rag_sessions SET updated_at = ? WHERE id = ?", (now_a, session_id))

    return {
        "messages": [
            {
                "id": user_id_msg,
                "role": "user",
                "content_md": payload.prompt_label.strip(),
                "citations": [],
                "selection": sel_dict,
                "meta": user_meta,
                "created_at": now_u,
            },
            {
                "id": asst_id_msg,
                "role": "assistant",
                "content_md": payload.answer_md.strip(),
                "citations": payload.citations,
                "web_sources": payload.web_sources,
                "selection": sel_dict,
                "meta": asst_meta,
                "created_at": now_a,
            },
        ]
    }


@router.delete("/rag/sessions/{session_id}")
def delete_rag_session(session_id: str, user: CurrentUser = Depends(get_current_user)) -> dict:
    with get_db() as conn:
        res = conn.execute("DELETE FROM rag_sessions WHERE id = ? AND user_id = ?", (session_id, user.id))
        if res.rowcount == 0:
            raise HTTPException(status_code=404, detail="对话会话不存在")
    return {"ok": True}


@router.post("/rag/sessions/{session_id}/ask")
async def ask_rag_session(
    session_id: str,
    payload: RagMessagePayload,
    user: CurrentUser = Depends(get_current_user),
) -> StreamingResponse:
    sel_dict = payload.selection.model_dump() if payload.selection else None

    async def gen():
        async for ev in rag_answer_stream(
            user=user,
            session_id=session_id,
            question=payload.question.strip(),
            selection=sel_dict,
            retrieval_scope_type=payload.retrieval_scope_type,
            retrieval_scope_id=payload.retrieval_scope_id,
            web_mode=payload.web_mode,
        ):
            yield f"event: {ev['event']}\ndata: {json.dumps(ev['data'], ensure_ascii=False)}\n\n"

    return StreamingResponse(
        gen(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )
