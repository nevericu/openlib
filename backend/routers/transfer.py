from __future__ import annotations

from urllib.parse import quote

from fastapi import APIRouter, Depends, File, Form, HTTPException, Response, UploadFile

from backend.auth.deps import CurrentUser, get_current_user
from backend.services.archive import (
    export_archive_bundle,
    export_entry_markdown,
    export_source_markdown_zip,
    import_archive_bundle,
)
from backend.services.rag import rebuild_embeddings_for_sources
from backend.services.scheduler import spawn_background_job

router = APIRouter(prefix="/api/transfer", tags=["transfer"])


@router.get("/export/archive")
def api_export_archive(
    export_scope: str = "personal",
    source_id: str | None = None,
    include_personal_data: bool = True,
    user: CurrentUser = Depends(get_current_user),
) -> Response:
    try:
        zip_bytes, filename = export_archive_bundle(
            user=user,
            export_scope=export_scope,
            source_id=source_id,
            include_personal_data=include_personal_data,
        )
    except PermissionError as exc:
        raise HTTPException(status_code=403, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return Response(
        content=zip_bytes,
        media_type="application/zip",
        headers={"Content-Disposition": f"attachment; filename*=UTF-8''{quote(filename)}"},
    )


@router.post("/import/archive")
async def api_import_archive(
    file: UploadFile = File(...),
    conflict_mode: str = Form("skip"),
    user: CurrentUser = Depends(get_current_user),
) -> dict:
    raw = await file.read()
    if not raw:
        raise HTTPException(status_code=400, detail="上传的归档包为空")
    try:
        result = import_archive_bundle(user=user, zip_bytes=raw, conflict_mode=conflict_mode)
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"导入归档包失败：{exc}") from exc

    job_id: str | None = None
    if result["imported_source_ids"]:
        sids = list(result["imported_source_ids"])
        job_id = spawn_background_job(
            "rebuild_embeddings",
            lambda jid: rebuild_embeddings_for_sources(sids, user_id=user.id, job_id=jid),
            user_id=user.id,
            message="归档导入完成，正在后台重建向量索引...",
        )
    result["embedding_job_id"] = job_id
    return result


@router.get("/export/markdown/entry/{entry_id}")
def api_export_entry_md(
    entry_id: str,
    mode: str = "bilingual",
    user: CurrentUser = Depends(get_current_user),
) -> Response:
    if mode not in ("bilingual", "original", "translated"):
        raise HTTPException(status_code=400, detail="mode 必须为 bilingual / original / translated")
    md_text, filename = export_entry_markdown(user=user, entry_id=entry_id, mode=mode)
    return Response(
        content=md_text.encode("utf-8"),
        media_type="text/markdown; charset=utf-8",
        headers={"Content-Disposition": f"attachment; filename*=UTF-8''{quote(filename)}"},
    )


@router.get("/export/markdown/source/{source_id}")
def api_export_source_md(
    source_id: str,
    mode: str = "bilingual",
    user: CurrentUser = Depends(get_current_user),
) -> Response:
    if mode not in ("bilingual", "original", "translated"):
        raise HTTPException(status_code=400, detail="mode 必须为 bilingual / original / translated")
    zip_bytes, filename = export_source_markdown_zip(user=user, source_id=source_id, mode=mode)
    return Response(
        content=zip_bytes,
        media_type="application/zip",
        headers={"Content-Disposition": f"attachment; filename*=UTF-8''{quote(filename)}"},
    )
