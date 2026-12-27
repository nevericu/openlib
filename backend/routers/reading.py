from __future__ import annotations

import json

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field

from backend.auth.deps import CurrentUser, assert_can_view_entry, assert_can_view_source, get_current_user
from backend.db.connection import get_db, new_id, utc_now

router = APIRouter(prefix="/api", tags=["reading"])


class ProgressPayload(BaseModel):
    last_block_id: str | None = None
    last_block_index: int = 0
    status: str = Field(default="reading", pattern="^(unread|reading|done)$")


class AnnotationCreate(BaseModel):
    entry_id: str
    block_id: str | None = None
    side: str = Field(default="original", pattern="^(original|translated)$")
    quote_text: str = Field(min_length=1, max_length=2000)
    prefix_context: str = ""
    suffix_context: str = ""
    start_offset: int = 0
    end_offset: int = 0
    color: str = Field(default="yellow", pattern="^(yellow|green|blue|pink)$")
    note_md: str = ""


class AnnotationUpdate(BaseModel):
    color: str | None = Field(default=None, pattern="^(yellow|green|blue|pink)$")
    note_md: str | None = None
    block_id: str | None = None
    is_orphaned: bool | None = None


class BookmarkPayload(BaseModel):
    target_type: str = Field(pattern="^(source|entry)$")
    target_id: str


class TagCreate(BaseModel):
    name: str = Field(min_length=1, max_length=60)
    color: str = Field(default="#6366f1", max_length=20)


class TagLinkPayload(BaseModel):
    tag_id: str
    target_type: str = Field(pattern="^(source|entry|annotation)$")
    target_id: str


@router.put("/entries/{entry_id}/progress")
def upsert_progress(entry_id: str, payload: ProgressPayload, user: CurrentUser = Depends(get_current_user)) -> dict:
    with get_db() as conn:
        assert_can_view_entry(conn, entry_id, user)
        now = utc_now()
        conn.execute(
            """
            INSERT INTO reading_progress(user_id, entry_id, last_block_id, last_block_index, status, updated_at)
            VALUES (?, ?, ?, ?, ?, ?)
            ON CONFLICT(user_id, entry_id) DO UPDATE SET
                last_block_id = COALESCE(excluded.last_block_id, reading_progress.last_block_id),
                last_block_index = excluded.last_block_index,
                status = excluded.status,
                updated_at = excluded.updated_at
            """,
            (user.id, entry_id, payload.last_block_id, payload.last_block_index, payload.status, now),
        )
        row = conn.execute(
            "SELECT * FROM reading_progress WHERE user_id = ? AND entry_id = ?",
            (user.id, entry_id),
        ).fetchone()
    return {"progress": dict(row)}


@router.get("/annotations")
def list_annotations(
    entry_id: str | None = None,
    orphaned_only: bool = False,
    tag_id: str | None = None,
    user: CurrentUser = Depends(get_current_user),
) -> dict:
    with get_db() as conn:
        clauses = ["a.user_id = ?"]
        params: list[object] = [user.id]
        if entry_id:
            clauses.append("a.entry_id = ?")
            params.append(entry_id)
        if orphaned_only:
            clauses.append("a.is_orphaned = 1")
        if tag_id:
            clauses.append(
                "EXISTS(SELECT 1 FROM tag_links tl WHERE tl.tag_id = ? AND tl.target_type = 'annotation' AND tl.target_id = a.id)"
            )
            params.append(tag_id)
        rows = conn.execute(
            f"""
            SELECT a.*, e.title AS entry_title, e.source_id, s.title AS source_title,
                   (SELECT json_group_array(json_object('id', t.id, 'name', t.name, 'color', t.color))
                    FROM tag_links tl JOIN tags t ON t.id = tl.tag_id
                    WHERE tl.target_type = 'annotation' AND tl.target_id = a.id) AS tags_json
            FROM annotations a
            JOIN entries e ON e.id = a.entry_id
            JOIN sources s ON s.id = e.source_id
            WHERE {' AND '.join(clauses)}
            ORDER BY a.updated_at DESC
            """,
            params,
        ).fetchall()
    out = []
    for r in rows:
        d = dict(r)
        raw_t = json.loads(d.pop("tags_json", "[]") or "[]")
        d["tags"] = [t for t in raw_t if t and t.get("id")]
        out.append(d)
    return {"annotations": out}


@router.post("/annotations")
def create_annotation(payload: AnnotationCreate, user: CurrentUser = Depends(get_current_user)) -> dict:
    with get_db() as conn:
        assert_can_view_entry(conn, payload.entry_id, user)
        aid = new_id()
        now = utc_now()
        conn.execute(
            """
            INSERT INTO annotations(
                id, user_id, entry_id, block_id, side, quote_text, prefix_context, suffix_context,
                start_offset, end_offset, color, note_md, is_orphaned, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)
            """,
            (
                aid,
                user.id,
                payload.entry_id,
                payload.block_id,
                payload.side,
                payload.quote_text,
                payload.prefix_context[:120],
                payload.suffix_context[:120],
                payload.start_offset,
                payload.end_offset,
                payload.color,
                payload.note_md,
                now,
                now,
            ),
        )
        row = conn.execute("SELECT * FROM annotations WHERE id = ?", (aid,)).fetchone()
    d = dict(row)
    d["tags"] = []
    return {"annotation": d}


@router.put("/annotations/{annotation_id}")
def update_annotation(
    annotation_id: str,
    payload: AnnotationUpdate,
    user: CurrentUser = Depends(get_current_user),
) -> dict:
    with get_db() as conn:
        ann = conn.execute(
            "SELECT * FROM annotations WHERE id = ? AND user_id = ?",
            (annotation_id, user.id),
        ).fetchone()
        if not ann:
            raise HTTPException(status_code=404, detail="批注不存在")
        fields = payload.model_dump(exclude_unset=True)
        if not fields:
            return {"annotation": dict(ann)}
        sets = []
        vals: list[object] = []
        for k, v in fields.items():
            if k == "is_orphaned" and v is not None:
                v = 1 if v else 0
            sets.append(f"{k} = ?")
            vals.append(v)
        sets.append("updated_at = ?")
        vals.append(utc_now())
        vals.append(annotation_id)
        conn.execute(f"UPDATE annotations SET {', '.join(sets)} WHERE id = ?", vals)
        updated = conn.execute("SELECT * FROM annotations WHERE id = ?", (annotation_id,)).fetchone()
    return {"annotation": dict(updated)}


@router.delete("/annotations/{annotation_id}")
def delete_annotation(annotation_id: str, user: CurrentUser = Depends(get_current_user)) -> dict:
    with get_db() as conn:
        res = conn.execute(
            "DELETE FROM annotations WHERE id = ? AND user_id = ?",
            (annotation_id, user.id),
        )
        if res.rowcount == 0:
            raise HTTPException(status_code=404, detail="批注不存在")
    return {"ok": True}


@router.get("/bookmarks")
def list_bookmarks(user: CurrentUser = Depends(get_current_user)) -> dict:
    with get_db() as conn:
        src_rows = conn.execute(
            """
            SELECT bm.id AS bookmark_id, bm.created_at AS bookmarked_at, s.id, s.title, s.source_type, s.scope
            FROM bookmarks bm JOIN sources s ON s.id = bm.target_id
            WHERE bm.user_id = ? AND bm.target_type = 'source'
              AND (s.scope = 'public' OR s.owner_id = ?)
            ORDER BY bm.created_at DESC
            """,
            (user.id, user.id),
        ).fetchall()
        entry_rows = conn.execute(
            """
            SELECT bm.id AS bookmark_id, bm.created_at AS bookmarked_at,
                   e.id, e.title, e.source_id, s.title AS source_title, e.status
            FROM bookmarks bm
            JOIN entries e ON e.id = bm.target_id
            JOIN sources s ON s.id = e.source_id
            WHERE bm.user_id = ? AND bm.target_type = 'entry'
              AND (s.scope = 'public' OR s.owner_id = ?)
            ORDER BY bm.created_at DESC
            """,
            (user.id, user.id),
        ).fetchall()
    return {"sources": [dict(r) for r in src_rows], "entries": [dict(r) for r in entry_rows]}


@router.post("/bookmarks/toggle")
def toggle_bookmark(payload: BookmarkPayload, user: CurrentUser = Depends(get_current_user)) -> dict:
    with get_db() as conn:
        if payload.target_type == "source":
            assert_can_view_source(conn, payload.target_id, user)
        else:
            assert_can_view_entry(conn, payload.target_id, user)
        ex = conn.execute(
            "SELECT id FROM bookmarks WHERE user_id = ? AND target_type = ? AND target_id = ?",
            (user.id, payload.target_type, payload.target_id),
        ).fetchone()
        if ex:
            conn.execute("DELETE FROM bookmarks WHERE id = ?", (ex["id"],))
            return {"bookmarked": False}
        conn.execute(
            "INSERT INTO bookmarks(id, user_id, target_type, target_id, created_at) VALUES (?, ?, ?, ?, ?)",
            (new_id(), user.id, payload.target_type, payload.target_id, utc_now()),
        )
        return {"bookmarked": True}


@router.get("/tags")
def list_tags(user: CurrentUser = Depends(get_current_user)) -> dict:
    with get_db() as conn:
        rows = conn.execute(
            """
            SELECT t.*,
                   (SELECT COUNT(*) FROM tag_links tl WHERE tl.tag_id = t.id) AS usage_count
            FROM tags t
            WHERE t.user_id = ?
            ORDER BY t.name ASC
            """,
            (user.id,),
        ).fetchall()
    return {"tags": [dict(r) for r in rows]}


@router.post("/tags")
def create_tag(payload: TagCreate, user: CurrentUser = Depends(get_current_user)) -> dict:
    name = payload.name.strip()
    with get_db() as conn:
        ex = conn.execute("SELECT * FROM tags WHERE user_id = ? AND name = ?", (user.id, name)).fetchone()
        if ex:
            return {"tag": dict(ex)}
        tid = new_id()
        conn.execute(
            "INSERT INTO tags(id, user_id, name, color, created_at) VALUES (?, ?, ?, ?, ?)",
            (tid, user.id, name, payload.color, utc_now()),
        )
        row = conn.execute("SELECT * FROM tags WHERE id = ?", (tid,)).fetchone()
    return {"tag": dict(row)}


@router.delete("/tags/{tag_id}")
def delete_tag(tag_id: str, user: CurrentUser = Depends(get_current_user)) -> dict:
    with get_db() as conn:
        res = conn.execute("DELETE FROM tags WHERE id = ? AND user_id = ?", (tag_id, user.id))
        if res.rowcount == 0:
            raise HTTPException(status_code=404, detail="标签不存在")
    return {"ok": True}


@router.post("/tags/link")
def link_tag(payload: TagLinkPayload, user: CurrentUser = Depends(get_current_user)) -> dict:
    with get_db() as conn:
        tag = conn.execute("SELECT * FROM tags WHERE id = ? AND user_id = ?", (payload.tag_id, user.id)).fetchone()
        if not tag:
            raise HTTPException(status_code=404, detail="标签不存在")
        conn.execute(
            "INSERT OR IGNORE INTO tag_links(tag_id, target_type, target_id, created_at) VALUES (?, ?, ?, ?)",
            (payload.tag_id, payload.target_type, payload.target_id, utc_now()),
        )
    return {"ok": True}


@router.post("/tags/unlink")
def unlink_tag(payload: TagLinkPayload, user: CurrentUser = Depends(get_current_user)) -> dict:
    with get_db() as conn:
        tag = conn.execute("SELECT id FROM tags WHERE id = ? AND user_id = ?", (payload.tag_id, user.id)).fetchone()
        if not tag:
            raise HTTPException(status_code=404, detail="标签不存在")
        conn.execute(
            "DELETE FROM tag_links WHERE tag_id = ? AND target_type = ? AND target_id = ?",
            (payload.tag_id, payload.target_type, payload.target_id),
        )
    return {"ok": True}


@router.get("/tags/{tag_id}/items")
def get_tag_items(tag_id: str, user: CurrentUser = Depends(get_current_user)) -> dict:
    with get_db() as conn:
        tag = conn.execute("SELECT * FROM tags WHERE id = ? AND user_id = ?", (tag_id, user.id)).fetchone()
        if not tag:
            raise HTTPException(status_code=404, detail="标签不存在")
        sources = conn.execute(
            """
            SELECT s.id, s.title, s.source_type, s.scope
            FROM tag_links tl JOIN sources s ON s.id = tl.target_id
            WHERE tl.tag_id = ? AND tl.target_type = 'source'
              AND (s.scope = 'public' OR s.owner_id = ?)
            """,
            (tag_id, user.id),
        ).fetchall()
        entries = conn.execute(
            """
            SELECT e.id, e.title, e.source_id, s.title AS source_title
            FROM tag_links tl JOIN entries e ON e.id = tl.target_id JOIN sources s ON s.id = e.source_id
            WHERE tl.tag_id = ? AND tl.target_type = 'entry'
              AND (s.scope = 'public' OR s.owner_id = ?)
            """,
            (tag_id, user.id),
        ).fetchall()
        annotations = conn.execute(
            """
            SELECT a.*, e.title AS entry_title
            FROM tag_links tl JOIN annotations a ON a.id = tl.target_id JOIN entries e ON e.id = a.entry_id
            WHERE tl.tag_id = ? AND tl.target_type = 'annotation' AND a.user_id = ?
            """,
            (tag_id, user.id),
        ).fetchall()
    return {
        "tag": dict(tag),
        "sources": [dict(r) for r in sources],
        "entries": [dict(r) for r in entries],
        "annotations": [dict(r) for r in annotations],
    }
