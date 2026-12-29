from __future__ import annotations

import mimetypes

from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field

from backend.auth.deps import CurrentUser, get_current_user
from backend.db.connection import get_db
from backend.services.guide import (
    get_sample_guide_status,
    import_sample_guide_source,
    load_guide_chapters,
    resolve_guide_asset_path,
)

router = APIRouter(prefix="/api/guide", tags=["guide"])


class ImportSampleGuidePayload(BaseModel):
    scope: str = Field(default="personal", pattern="^(personal|public)$")
    shelf_id: str | None = None


@router.get("")
def get_guide() -> dict:
    chapters = load_guide_chapters()
    return {
        "title": "OpenLib 使用指南",
        "subtitle": "多用户双语智能书库与沉浸式阅读系统完整操作手册",
        "chapters": [
            {
                "slug": ch.slug,
                "order": ch.order,
                "title": ch.title,
                "summary": ch.summary,
                "headings": [{"id": h.id, "text": h.text, "level": h.level} for h in ch.headings],
                "content_md": ch.body_md,
            }
            for ch in chapters
        ],
    }


@router.get("/assets/{asset_path:path}")
def serve_guide_asset(asset_path: str):
    resolved = resolve_guide_asset_path(asset_path)
    if resolved is None:
        raise HTTPException(status_code=404, detail="指南图片资源不存在")
    mime, _ = mimetypes.guess_type(resolved.name)
    return FileResponse(
        str(resolved),
        media_type=mime or "application/octet-stream",
        headers={"Cache-Control": "public, max-age=3600"},
    )


@router.get("/sample-status")
def sample_guide_status(user: CurrentUser = Depends(get_current_user)) -> dict:
    with get_db() as conn:
        return get_sample_guide_status(conn, user)


@router.post("/import-sample")
async def import_sample_guide(
    payload: ImportSampleGuidePayload | None = None,
    user: CurrentUser = Depends(get_current_user),
) -> dict:
    req = payload or ImportSampleGuidePayload()
    try:
        return await import_sample_guide_source(
            user=user,
            scope=req.scope,
            shelf_id=req.shelf_id,
            schedule_embeddings=True,
        )
    except PermissionError as exc:
        raise HTTPException(status_code=403, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
