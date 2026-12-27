from __future__ import annotations

import json

from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field

from backend.auth.deps import CurrentUser, get_current_user
from backend.db.connection import get_db, new_id, utc_now
from backend.services.rag import hybrid_search, rag_answer_stream

router = APIRouter(prefix="/api", tags=["search_rag"])


class RagSessionCreate(BaseModel):
    title: str = Field(default="新问答会话", max_length=120)
    scope_type: str = Field(default="all", pattern="^(entry|source|shelf|all)$")
    scope_id: str | None = None


class RagMessagePayload(BaseModel):
    question: str = Field(min_length=1, max_length=4000)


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


@router.get("/rag/sessions")
def list_rag_sessions(user: CurrentUser = Depends(get_current_user)) -> dict:
    with get_db() as conn:
        rows = conn.execute(
            "SELECT * FROM rag_sessions WHERE user_id = ? ORDER BY updated_at DESC LIMIT 50",
            (user.id,),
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
        formatted.append(d)
    return {"session": dict(sess), "messages": formatted}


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
    async def gen():
        async for ev in rag_answer_stream(user=user, session_id=session_id, question=payload.question.strip()):
            yield f"event: {ev['event']}\ndata: {json.dumps(ev['data'], ensure_ascii=False)}\n\n"

    return StreamingResponse(
        gen(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )
