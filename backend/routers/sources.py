from __future__ import annotations

from fastapi import APIRouter, Depends, File, Form, HTTPException, UploadFile
from pydantic import BaseModel, Field

from backend.auth.deps import CurrentUser, assert_can_manage_source, assert_can_view_source, get_current_user
from backend.db.connection import ensure_personal_default_shelf, get_db, new_id, utc_now
from backend.services.blobs import gc_unreferenced_blobs
from backend.services.crawler.sync import sync_source_catalog, sync_source_full
from backend.services.offline import ingest_offline_upload
from backend.services.rag import generate_entry_summary, rebuild_embeddings_for_sources
from backend.services.scheduler import spawn_background_job
from backend.services.translator import batch_translate_source, translation_manager

router = APIRouter(prefix="/api/sources", tags=["sources"])


class OnlineSourceCreate(BaseModel):
    title: str = Field(default="", max_length=200)
    description: str = Field(default="", max_length=1000)
    scope: str = Field(default="personal", pattern="^(public|personal)$")
    shelf_id: str | None = None
    root_url: str = Field(min_length=4, max_length=2000)
    adapter_type: str = Field(default="auto", pattern="^(auto|sep|readthedocs|mkdocs|docusaurus|generic)$")
    use_playwright: bool = False
    sync_mode: str = Field(default="on_demand", pattern="^(full|on_demand)$")
    sync_interval_hours: int | None = Field(default=None, ge=1, le=8760)
    ttl_hours: int = Field(default=168, ge=0, le=8760)
    language_mode: str = Field(default="auto", pattern="^(auto|en|classical_zh|modern_zh)$")
    translation_style: str = Field(default="academic", pattern="^(academic|technical|classical|custom)$")
    custom_prompt: str = ""
    keep_original_terms: bool = True
    run_initial_sync: bool = True


class SourceUpdate(BaseModel):
    title: str | None = Field(default=None, min_length=1, max_length=200)
    description: str | None = None
    shelf_id: str | None = None
    adapter_type: str | None = None
    use_playwright: bool | None = None
    sync_mode: str | None = Field(default=None, pattern="^(full|on_demand)$")
    sync_interval_hours: int | None = None
    ttl_hours: int | None = Field(default=None, ge=0, le=8760)
    language_mode: str | None = Field(default=None, pattern="^(auto|en|classical_zh|modern_zh)$")
    translation_style: str | None = Field(default=None, pattern="^(academic|technical|classical|custom)$")
    custom_prompt: str | None = None
    keep_original_terms: bool | None = None


class TermCreate(BaseModel):
    source_term: str = Field(min_length=1, max_length=200)
    target_term: str = Field(min_length=1, max_length=200)
    note: str = Field(default="", max_length=500)


@router.get("")
def list_sources(
    shelf_id: str | None = None,
    scope: str | None = None,
    user: CurrentUser = Depends(get_current_user),
) -> dict:
    with get_db() as conn:
        clauses = ["(s.scope = 'public' OR s.owner_id = ?)"]
        params: list[object] = [user.id]
        if scope in ("public", "personal"):
            clauses.append("s.scope = ?")
            params.append(scope)
        if shelf_id:
            clauses.append(
                """
                s.shelf_id IN (
                    WITH RECURSIVE tree(id) AS (
                        SELECT id FROM shelves WHERE id = ?
                        UNION ALL
                        SELECT sh.id FROM shelves sh JOIN tree t ON sh.parent_id = t.id
                    )
                    SELECT id FROM tree
                )
                """
            )
            params.append(shelf_id)

        rows = conn.execute(
            f"""
            SELECT s.*,
                   sh.name AS shelf_name,
                   (SELECT COUNT(*) FROM entries e WHERE e.source_id = s.id) AS entry_count,
                   (SELECT COUNT(*) FROM entries e WHERE e.source_id = s.id AND e.status = 'fetched') AS fetched_count,
                   EXISTS(SELECT 1 FROM bookmarks bm WHERE bm.user_id = ? AND bm.target_type = 'source' AND bm.target_id = s.id) AS is_bookmarked
            FROM sources s
            LEFT JOIN shelves sh ON sh.id = s.shelf_id
            WHERE {' AND '.join(clauses)}
            ORDER BY s.updated_at DESC
            """,
            [user.id, *params],
        ).fetchall()
    return {"sources": [dict(r) for r in rows]}


@router.get("/jobs")
def list_jobs(limit: int = 30, user: CurrentUser = Depends(get_current_user)) -> dict:
    with get_db() as conn:
        if user.is_admin:
            rows = conn.execute(
                """
                SELECT j.*, s.title AS source_title
                FROM background_jobs j
                LEFT JOIN sources s ON s.id = j.source_id
                ORDER BY j.created_at DESC LIMIT ?
                """,
                (limit,),
            ).fetchall()
        else:
            rows = conn.execute(
                """
                SELECT j.*, s.title AS source_title
                FROM background_jobs j
                LEFT JOIN sources s ON s.id = j.source_id
                WHERE j.user_id = ? OR s.scope = 'public'
                ORDER BY j.created_at DESC LIMIT ?
                """,
                (user.id, limit),
            ).fetchall()
    return {"jobs": [dict(r) for r in rows]}


@router.post("/online")
async def create_online_source(payload: OnlineSourceCreate, user: CurrentUser = Depends(get_current_user)) -> dict:
    if payload.scope == "public" and not user.is_admin:
        raise HTTPException(status_code=403, detail="仅管理员可向公共书库添加书源")

    with get_db() as conn:
        shelf_id = payload.shelf_id
        if shelf_id:
            sh = conn.execute("SELECT * FROM shelves WHERE id = ?", (shelf_id,)).fetchone()
            if not sh or sh["scope"] != payload.scope or (sh["scope"] == "personal" and sh["owner_id"] != user.id):
                raise HTTPException(status_code=400, detail="目标书架无效或无权使用")
        else:
            if payload.scope == "public":
                row = conn.execute("SELECT id FROM shelves WHERE scope = 'public' AND is_default = 1").fetchone()
                shelf_id = row["id"] if row else None
            else:
                shelf_id = ensure_personal_default_shelf(conn, user.id)

        source_id = new_id()
        now = utc_now()
        conn.execute(
            """
            INSERT INTO sources(
                id, scope, owner_id, shelf_id, title, description, source_type, adapter_type,
                root_url, use_playwright, sync_mode, sync_interval_hours, ttl_hours,
                language_mode, translation_style, custom_prompt, keep_original_terms,
                sync_status, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, 'online', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'idle', ?, ?)
            """,
            (
                source_id,
                payload.scope,
                None if payload.scope == "public" else user.id,
                shelf_id,
                payload.title.strip() or payload.root_url.strip(),
                payload.description.strip(),
                payload.adapter_type,
                payload.root_url.strip(),
                1 if payload.use_playwright else 0,
                payload.sync_mode,
                payload.sync_interval_hours,
                payload.ttl_hours,
                payload.language_mode,
                payload.translation_style,
                payload.custom_prompt,
                1 if payload.keep_original_terms else 0,
                now,
                now,
            ),
        )
        source_row = conn.execute("SELECT * FROM sources WHERE id = ?", (source_id,)).fetchone()

    job_id: str | None = None
    catalog_result: dict | None = None
    if payload.run_initial_sync:
        if payload.sync_mode == "full":
            job_id = spawn_background_job(
                "full_sync",
                lambda jid: sync_source_full(source_id, job_id=jid, user_id=user.id),
                user_id=user.id,
                source_id=source_id,
                message="正在执行初始全量同步...",
            )
        else:
            # Build catalog index immediately so user sees TOC right away
            try:
                catalog_result = await sync_source_catalog(source_id)
                with get_db() as conn:
                    source_row = conn.execute("SELECT * FROM sources WHERE id = ?", (source_id,)).fetchone()
            except Exception as exc:
                catalog_result = {"error": str(exc)}

    return {"source": dict(source_row), "job_id": job_id, "catalog": catalog_result}


@router.post("/offline/upload")
async def upload_offline_source(
    file: UploadFile = File(...),
    scope: str = Form("personal"),
    shelf_id: str | None = Form(None),
    title: str | None = Form(None),
    description: str = Form(""),
    language_mode: str = Form("auto"),
    translation_style: str = Form("academic"),
    custom_prompt: str = Form(""),
    keep_original_terms: bool = Form(True),
    pdf_split_mode: str = Form("auto_toc"),
    pdf_chunk_pages: int = Form(20),
    user: CurrentUser = Depends(get_current_user),
) -> dict:
    if scope not in ("public", "personal"):
        raise HTTPException(status_code=400, detail="scope 必须为 public 或 personal")
    if scope == "public" and not user.is_admin:
        raise HTTPException(status_code=403, detail="仅管理员可向公共书库上传文档")

    raw = await file.read()
    if not raw:
        raise HTTPException(status_code=400, detail="上传文件为空")
    try:
        res = await ingest_offline_upload(
            filename=file.filename or "upload.txt",
            data=raw,
            user_id=user.id,
            scope=scope,
            shelf_id=shelf_id or None,
            title=title,
            description=description,
            language_mode=language_mode,
            translation_style=translation_style,
            custom_prompt=custom_prompt,
            keep_original_terms=keep_original_terms,
            pdf_split_mode=pdf_split_mode,
            pdf_chunk_pages=pdf_chunk_pages,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return res


@router.post("/{source_id}/reupload")
async def reupload_offline_source(
    source_id: str,
    file: UploadFile = File(...),
    pdf_split_mode: str = Form("auto_toc"),
    pdf_chunk_pages: int = Form(20),
    user: CurrentUser = Depends(get_current_user),
) -> dict:
    with get_db() as conn:
        src = assert_can_manage_source(conn, source_id, user)
        if src["source_type"] != "offline":
            raise HTTPException(status_code=400, detail="仅线下书源支持重新上传覆盖")
    raw = await file.read()
    if not raw:
        raise HTTPException(status_code=400, detail="上传文件为空")
    try:
        res = await ingest_offline_upload(
            filename=file.filename or "upload.txt",
            data=raw,
            user_id=user.id,
            existing_source_id=source_id,
            pdf_split_mode=pdf_split_mode,
            pdf_chunk_pages=pdf_chunk_pages,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return res


@router.get("/{source_id}")
def get_source_detail(source_id: str, user: CurrentUser = Depends(get_current_user)) -> dict:
    with get_db() as conn:
        src = assert_can_view_source(conn, source_id, user)
        terms = conn.execute(
            "SELECT * FROM source_terminology WHERE source_id = ? ORDER BY created_at ASC",
            (source_id,),
        ).fetchall()
        entries = conn.execute(
            """
            SELECT e.id, e.source_id, e.slug, e.path, e.title, e.sort_order, e.source_url, e.status,
                   e.detected_language, e.fetched_at, e.updated_at,
                   (e.summary_md IS NOT NULL AND e.summary_md != '') AS has_summary,
                   (e.raw_blob_sha256 IS NOT NULL) AS has_pdf,
                   COALESCE(rp.status, 'unread') AS read_status,
                   EXISTS(SELECT 1 FROM bookmarks bm WHERE bm.user_id = ? AND bm.target_type = 'entry' AND bm.target_id = e.id) AS is_bookmarked,
                   (SELECT COUNT(*) FROM blocks b WHERE b.entry_id = e.id) AS block_count,
                   (SELECT COUNT(*) FROM blocks b WHERE b.entry_id = e.id AND b.needs_translation = 1) AS translatable_block_count,
                   (
                       SELECT COUNT(*)
                       FROM blocks b
                       JOIN block_translations bt ON bt.block_id = b.id
                       WHERE b.entry_id = e.id
                         AND b.needs_translation = 1
                         AND TRIM(COALESCE(bt.translated_text, '')) != ''
                         AND bt.source_content_hash = b.content_hash
                   ) AS translated_block_count
            FROM entries e
            LEFT JOIN reading_progress rp ON rp.entry_id = e.id AND rp.user_id = ?
            WHERE e.source_id = ?
            ORDER BY e.sort_order ASC, e.path ASC
            """,
            (user.id, user.id, source_id),
        ).fetchall()
        tags = conn.execute(
            """
            SELECT t.* FROM tags t JOIN tag_links tl ON tl.tag_id = t.id
            WHERE t.user_id = ? AND tl.target_type = 'source' AND tl.target_id = ?
            """,
            (user.id, source_id),
        ).fetchall()
        bm = conn.execute(
            "SELECT 1 FROM bookmarks WHERE user_id = ? AND target_type = 'source' AND target_id = ?",
            (user.id, source_id),
        ).fetchone()

    running_entry_ids = translation_manager.get_running_entry_ids(source_id)
    entry_items = []
    for e in entries:
        item = dict(e)
        item["is_translating"] = item["id"] in running_entry_ids
        entry_items.append(item)

    return {
        "source": dict(src),
        "can_manage": (user.is_admin if src["scope"] == "public" else src["owner_id"] == user.id),
        "is_bookmarked": bm is not None,
        "terminology": [dict(t) for t in terms],
        "tags": [dict(t) for t in tags],
        "entries": entry_items,
    }


@router.put("/{source_id}")
def update_source(source_id: str, payload: SourceUpdate, user: CurrentUser = Depends(get_current_user)) -> dict:
    with get_db() as conn:
        src = assert_can_manage_source(conn, source_id, user)
        fields = payload.model_dump(exclude_unset=True)
        if "shelf_id" in fields and fields["shelf_id"]:
            sh = conn.execute("SELECT * FROM shelves WHERE id = ?", (fields["shelf_id"],)).fetchone()
            if not sh or sh["scope"] != src["scope"]:
                raise HTTPException(status_code=400, detail="目标书架无效")
        if not fields:
            return {"source": dict(src)}
        sets: list[str] = []
        vals: list[object] = []
        for k, v in fields.items():
            if k in ("use_playwright", "keep_original_terms") and v is not None:
                v = 1 if v else 0
            sets.append(f"{k} = ?")
            vals.append(v)
        sets.append("updated_at = ?")
        vals.append(utc_now())
        vals.append(source_id)
        conn.execute(f"UPDATE sources SET {', '.join(sets)} WHERE id = ?", vals)
        updated = conn.execute("SELECT * FROM sources WHERE id = ?", (source_id,)).fetchone()
    return {"source": dict(updated)}


@router.delete("/{source_id}")
async def delete_source(source_id: str, user: CurrentUser = Depends(get_current_user)) -> dict:
    with get_db() as conn:
        assert_can_manage_source(conn, source_id, user)
    await translation_manager.cancel_source(source_id)
    with get_db() as conn:
        assert_can_manage_source(conn, source_id, user)
        conn.execute("DELETE FROM blocks_fts WHERE source_id = ?", (source_id,))
        conn.execute("DELETE FROM sources WHERE id = ?", (source_id,))
        gc_unreferenced_blobs(conn)
    return {"ok": True}


@router.post("/{source_id}/sync")
async def trigger_source_sync(
    source_id: str,
    mode: str = "auto",  # auto | catalog | full
    user: CurrentUser = Depends(get_current_user),
) -> dict:
    with get_db() as conn:
        src = assert_can_manage_source(conn, source_id, user)
        if src["source_type"] != "online":
            raise HTTPException(status_code=400, detail="线下书源不支持线上抓取同步")
        effective_mode = src["sync_mode"] if mode == "auto" else mode

    if effective_mode == "catalog" or effective_mode == "on_demand":
        res = await sync_source_catalog(source_id)
        return {"mode": "catalog", "result": res}

    job_id = spawn_background_job(
        "full_sync",
        lambda jid: sync_source_full(source_id, job_id=jid, user_id=user.id),
        user_id=user.id,
        source_id=source_id,
        message="正在启动全量同步...",
    )
    return {"mode": "full", "job_id": job_id}


@router.post("/{source_id}/batch-translate")
def trigger_batch_translate(source_id: str, user: CurrentUser = Depends(get_current_user)) -> dict:
    with get_db() as conn:
        assert_can_manage_source(conn, source_id, user)
    job_id = spawn_background_job(
        "batch_translate",
        lambda jid: batch_translate_source(source_id, jid, user_id=user.id),
        user_id=user.id,
        source_id=source_id,
        message="正在启动书源批量预翻译...",
    )
    return {"job_id": job_id}


@router.post("/{source_id}/batch-summary")
def trigger_batch_summary(source_id: str, user: CurrentUser = Depends(get_current_user)) -> dict:
    with get_db() as conn:
        assert_can_manage_source(conn, source_id, user)

    async def _run(jid: str) -> None:
        with get_db() as conn:
            entries = conn.execute(
                "SELECT id FROM entries WHERE source_id = ? AND status != 'indexed' AND (summary_md IS NULL OR summary_md = '')",
                (source_id,),
            ).fetchall()
            eids = [r["id"] for r in entries]
            conn.execute(
                "UPDATE background_jobs SET status = 'running', progress_total = ?, progress_done = 0, message = ?, updated_at = ? WHERE id = ?",
                (len(eids), f"开始为 {len(eids)} 篇条目生成摘要...", utc_now(), jid),
            )
        ok = 0
        for idx, eid in enumerate(eids, start=1):
            try:
                await generate_entry_summary(eid, user_id=user.id, force=False)
                ok += 1
            except Exception:
                pass
            with get_db() as conn:
                conn.execute(
                    "UPDATE background_jobs SET progress_done = ?, message = ?, updated_at = ? WHERE id = ?",
                    (idx, f"批量摘要：{idx}/{len(eids)}（成功 {ok}）", utc_now(), jid),
                )
        with get_db() as conn:
            conn.execute(
                "UPDATE background_jobs SET status = 'completed', message = ?, updated_at = ? WHERE id = ?",
                (f"批量摘要完成：共生成 {ok} 篇", utc_now(), jid),
            )

    job_id = spawn_background_job("batch_summary", _run, user_id=user.id, source_id=source_id)
    return {"job_id": job_id}


@router.post("/{source_id}/rebuild-embeddings")
def trigger_rebuild_embeddings(source_id: str, user: CurrentUser = Depends(get_current_user)) -> dict:
    with get_db() as conn:
        assert_can_manage_source(conn, source_id, user)
    job_id = spawn_background_job(
        "rebuild_embeddings",
        lambda jid: rebuild_embeddings_for_sources([source_id], user_id=user.id, job_id=jid),
        user_id=user.id,
        source_id=source_id,
    )
    return {"job_id": job_id}


@router.post("/{source_id}/terminology")
def add_terminology(source_id: str, payload: TermCreate, user: CurrentUser = Depends(get_current_user)) -> dict:
    with get_db() as conn:
        assert_can_manage_source(conn, source_id, user)
        tid = new_id()
        now = utc_now()
        conn.execute(
            """
            INSERT INTO source_terminology(id, source_id, source_term, target_term, note, created_at)
            VALUES (?, ?, ?, ?, ?, ?)
            ON CONFLICT(source_id, source_term) DO UPDATE SET target_term = excluded.target_term, note = excluded.note
            """,
            (tid, source_id, payload.source_term.strip(), payload.target_term.strip(), payload.note.strip(), now),
        )
        row = conn.execute(
            "SELECT * FROM source_terminology WHERE source_id = ? AND source_term = ?",
            (source_id, payload.source_term.strip()),
        ).fetchone()
    return {"term": dict(row)}


@router.delete("/{source_id}/terminology/{term_id}")
def delete_terminology(source_id: str, term_id: str, user: CurrentUser = Depends(get_current_user)) -> dict:
    with get_db() as conn:
        assert_can_manage_source(conn, source_id, user)
        conn.execute("DELETE FROM source_terminology WHERE id = ? AND source_id = ?", (term_id, source_id))
    return {"ok": True}
