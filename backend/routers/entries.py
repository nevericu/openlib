from __future__ import annotations

import json

from fastapi import APIRouter, Depends, HTTPException, Response
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field

from backend.auth.deps import CurrentUser, assert_can_view_entry, get_current_user
from backend.db.connection import get_db
from backend.services.blobs import read_blob
from backend.services.crawler.sync import fetch_entry_content, is_entry_stale
from backend.services.rag import generate_entry_summary
from backend.services.translator import (
    save_manual_translation_edit,
    stream_entry_translations,
    translate_block_once,
    translation_manager,
)
from backend.services.web_search import resolve_web_search_config

router = APIRouter(prefix="/api", tags=["entries"])


class ManualTranslationPayload(BaseModel):
    translated_text: str = Field(min_length=1)


def _format_sse(event: str, data: dict) -> str:
    return f"event: {event}\ndata: {json.dumps(data, ensure_ascii=False)}\n\n"


@router.get("/entries/{entry_id}")
async def get_entry(
    entry_id: str,
    auto_sync: bool = True,
    user: CurrentUser = Depends(get_current_user),
) -> dict:
    with get_db() as conn:
        entry, source = assert_can_view_entry(conn, entry_id, user)
        should_fetch = auto_sync and is_entry_stale(entry, source)

    sync_info: dict | None = None
    sync_error: str | None = None
    if should_fetch:
        try:
            sync_info = await fetch_entry_content(entry_id, force=False, user_id=user.id)
        except Exception as exc:
            sync_error = str(exc)

    with get_db() as conn:
        entry, source = assert_can_view_entry(conn, entry_id, user)
        translation_status = translation_manager.get_entry_status(conn, entry_id)
        web_cfg = resolve_web_search_config(conn, user.id)
        blocks = conn.execute(
            """
            SELECT b.*,
                   bt.translated_text AS shared_translation,
                   bt.source_content_hash AS translation_hash,
                   bt.model_used,
                   bt.edited_by_admin,
                   uo.translated_text AS personal_override,
                   COALESCE(uo.translated_text, bt.translated_text) AS effective_translation
            FROM blocks b
            LEFT JOIN block_translations bt ON bt.block_id = b.id
            LEFT JOIN user_translation_overrides uo ON uo.block_id = b.id AND uo.user_id = ?
            WHERE b.entry_id = ?
            ORDER BY b.block_index ASC
            """,
            (user.id, entry_id),
        ).fetchall()

        progress = conn.execute(
            "SELECT * FROM reading_progress WHERE user_id = ? AND entry_id = ?",
            (user.id, entry_id),
        ).fetchone()
        annotations = conn.execute(
            """
            SELECT a.*,
                   (SELECT json_group_array(json_object('id', t.id, 'name', t.name, 'color', t.color))
                    FROM tag_links tl JOIN tags t ON t.id = tl.tag_id
                    WHERE tl.target_type = 'annotation' AND tl.target_id = a.id) AS tags_json
            FROM annotations a
            WHERE a.user_id = ? AND a.entry_id = ?
            ORDER BY a.is_orphaned ASC, a.created_at ASC
            """,
            (user.id, entry_id),
        ).fetchall()
        tags = conn.execute(
            """
            SELECT t.* FROM tags t JOIN tag_links tl ON tl.tag_id = t.id
            WHERE t.user_id = ? AND tl.target_type = 'entry' AND tl.target_id = ?
            """,
            (user.id, entry_id),
        ).fetchall()
        bm = conn.execute(
            "SELECT 1 FROM bookmarks WHERE user_id = ? AND target_type = 'entry' AND target_id = ?",
            (user.id, entry_id),
        ).fetchone()

        # Neighbor entries for Prev/Next navigation
        siblings = conn.execute(
            "SELECT id, title FROM entries WHERE source_id = ? ORDER BY sort_order ASC, path ASC",
            (source["id"],),
        ).fetchall()
        prev_entry = None
        next_entry = None
        for idx, s in enumerate(siblings):
            if s["id"] == entry_id:
                if idx > 0:
                    prev_entry = dict(siblings[idx - 1])
                if idx + 1 < len(siblings):
                    next_entry = dict(siblings[idx + 1])
                break

    formatted_blocks = []
    for b in blocks:
        d = dict(b)
        d["meta"] = json.loads(d.pop("meta_json", "{}") or "{}")
        d["is_stale_translation"] = bool(
            (d["shared_translation"] or "").strip()
            and d["translation_hash"]
            and d["translation_hash"] != d["content_hash"]
        )
        formatted_blocks.append(d)

    formatted_anns = []
    for a in annotations:
        d = dict(a)
        raw_t = json.loads(d.pop("tags_json", "[]") or "[]")
        d["tags"] = [t for t in raw_t if t and t.get("id")]
        formatted_anns.append(d)

    entry_dict = dict(entry)
    entry_dict["meta"] = json.loads(entry_dict.pop("meta_json", "{}") or "{}")

    return {
        "entry": entry_dict,
        "source": dict(source),
        "blocks": formatted_blocks,
        "progress": dict(progress) if progress else {"status": "unread", "last_block_id": None, "last_block_index": 0},
        "annotations": formatted_anns,
        "tags": [dict(t) for t in tags],
        "is_bookmarked": bm is not None,
        "prev_entry": prev_entry,
        "next_entry": next_entry,
        "sync_info": sync_info,
        "sync_error": sync_error,
        "translation_status": translation_status,
        "can_manage_source": (user.is_admin if source["scope"] == "public" else source["owner_id"] == user.id),
        "web_search_enabled": web_cfg.is_configured,
    }


@router.post("/entries/{entry_id}/refresh")
async def refresh_entry(entry_id: str, user: CurrentUser = Depends(get_current_user)) -> dict:
    with get_db() as conn:
        _, source = assert_can_view_entry(conn, entry_id, user)
        if source["source_type"] != "online":
            raise HTTPException(status_code=400, detail="线下条目不支持线上刷新")
    try:
        info = await fetch_entry_content(entry_id, force=True, user_id=user.id)
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"刷新条目失败：{exc}") from exc
    return {"ok": True, "sync_info": info}


@router.get("/entries/{entry_id}/translate/status")
def get_entry_translation_status(entry_id: str, user: CurrentUser = Depends(get_current_user)) -> dict:
    with get_db() as conn:
        assert_can_view_entry(conn, entry_id, user)
        status = translation_manager.get_entry_status(conn, entry_id)
    return {"translation_status": status}


@router.post("/entries/{entry_id}/translate/cancel")
async def cancel_entry_translation(entry_id: str, user: CurrentUser = Depends(get_current_user)) -> dict:
    with get_db() as conn:
        assert_can_view_entry(conn, entry_id, user)
    res = await translation_manager.cancel_entry(entry_id, mark_paused=True)
    with get_db() as conn:
        status = translation_manager.get_entry_status(conn, entry_id)
    return {"ok": True, **res, "translation_status": status}


@router.get("/entries/{entry_id}/translate/stream")
async def stream_translate_entry(
    entry_id: str,
    force: bool = False,
    since: str | None = None,
    attach_only: bool = False,
    user: CurrentUser = Depends(get_current_user),
) -> StreamingResponse:
    with get_db() as conn:
        assert_can_view_entry(conn, entry_id, user)

    async def event_gen():
        async for ev in stream_entry_translations(
            entry_id,
            user=user,
            force=force,
            since=since,
            attach_only=attach_only,
        ):
            yield _format_sse(ev["event"], ev["data"])

    return StreamingResponse(
        event_gen(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


@router.post("/blocks/{block_id}/retranslate")
async def retranslate_block(block_id: str, user: CurrentUser = Depends(get_current_user)) -> dict:
    with get_db() as conn:
        blk = conn.execute("SELECT entry_id FROM blocks WHERE id = ?", (block_id,)).fetchone()
        if not blk:
            raise HTTPException(status_code=404, detail="内容块不存在")
        assert_can_view_entry(conn, blk["entry_id"], user)
    try:
        res = await translate_block_once(block_id, user_id=user.id, force=True)
    except Exception as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    return res


@router.put("/blocks/{block_id}/translation")
def edit_block_translation(
    block_id: str,
    payload: ManualTranslationPayload,
    user: CurrentUser = Depends(get_current_user),
) -> dict:
    with get_db() as conn:
        blk = conn.execute("SELECT entry_id FROM blocks WHERE id = ?", (block_id,)).fetchone()
        if not blk:
            raise HTTPException(status_code=404, detail="内容块不存在")
        assert_can_view_entry(conn, blk["entry_id"], user)
        res = save_manual_translation_edit(conn, block_id, payload.translated_text.strip(), user)
    return res


@router.delete("/blocks/{block_id}/translation/override")
def clear_personal_override(block_id: str, user: CurrentUser = Depends(get_current_user)) -> dict:
    with get_db() as conn:
        conn.execute(
            "DELETE FROM user_translation_overrides WHERE user_id = ? AND block_id = ?",
            (user.id, block_id),
        )
    return {"ok": True}


@router.post("/entries/{entry_id}/summary")
async def create_or_get_summary(
    entry_id: str,
    force: bool = False,
    user: CurrentUser = Depends(get_current_user),
) -> dict:
    with get_db() as conn:
        assert_can_view_entry(conn, entry_id, user)
    try:
        summary_md = await generate_entry_summary(entry_id, user_id=user.id, force=force)
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return {"summary_md": summary_md}


@router.get("/blobs/{sha256}")
def serve_blob(sha256: str, user: CurrentUser = Depends(get_current_user)) -> Response:
    with get_db() as conn:
        row = conn.execute("SELECT * FROM blobs WHERE sha256 = ?", (sha256,)).fetchone()
    if not row:
        raise HTTPException(status_code=404, detail="附件不存在")
    raw = read_blob(sha256)
    if raw is None:
        raise HTTPException(status_code=404, detail="附件文件缺失")
    headers = {"Cache-Control": "private, max-age=86400"}
    if row["original_filename"]:
        headers["Content-Disposition"] = f'inline; filename="{row["original_filename"]}"'
    return Response(content=raw, media_type=row["mime_type"], headers=headers)
