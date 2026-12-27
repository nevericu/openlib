from __future__ import annotations

import json
from typing import Any

from fastapi import APIRouter, Depends
from pydantic import BaseModel

from backend.auth.deps import CurrentUser, get_current_user, require_admin
from backend.db.connection import (
    get_db,
    get_system_setting,
    is_vec_available,
    set_system_setting,
    utc_now,
)
from backend.services.llm import mask_llm_config, merge_llm_config_update, resolve_model_config

router = APIRouter(prefix="/api/settings", tags=["settings"])


class LLMConfigUpdate(BaseModel):
    translation: dict[str, Any] | None = None
    chat: dict[str, Any] | None = None
    embedding: dict[str, Any] | None = None


class ReaderPrefsUpdate(BaseModel):
    reader_prefs: dict[str, Any]


@router.get("")
def get_settings(user: CurrentUser = Depends(get_current_user)) -> dict:
    with get_db() as conn:
        sys_llm = get_system_setting(conn, "llm_config", {}) or {}
        allow_reg = bool(get_system_setting(conn, "allow_registration", True))
        emb_dim = get_system_setting(conn, "embedding_dim", None)
        row = conn.execute(
            "SELECT llm_override_json, reader_prefs_json FROM user_settings WHERE user_id = ?",
            (user.id,),
        ).fetchone()
        user_override = json.loads(row["llm_override_json"]) if row and row["llm_override_json"] else {}
        reader_prefs = json.loads(row["reader_prefs_json"]) if row and row["reader_prefs_json"] else {}

        effective = {
            role: {
                "model": resolve_model_config(conn, role, user.id).model,
                "configured": resolve_model_config(conn, role, user.id).is_configured,
            }
            for role in ("translation", "chat", "embedding")
        }

    return {
        "system_llm": mask_llm_config(sys_llm) if user.is_admin else None,
        "user_llm_override": mask_llm_config(user_override),
        "effective_llm": effective,
        "reader_prefs": reader_prefs,
        "allow_registration": allow_reg,
        "vec_available": is_vec_available(),
        "embedding_dim": emb_dim,
    }


@router.put("/system-llm")
def update_system_llm(payload: LLMConfigUpdate, _: CurrentUser = Depends(require_admin)) -> dict:
    with get_db() as conn:
        existing = get_system_setting(conn, "llm_config", {}) or {}
        updated = merge_llm_config_update(existing, payload.model_dump(exclude_none=True))
        set_system_setting(conn, "llm_config", updated)
    return {"system_llm": mask_llm_config(updated)}


@router.put("/user-llm")
def update_user_llm(payload: LLMConfigUpdate, user: CurrentUser = Depends(get_current_user)) -> dict:
    with get_db() as conn:
        row = conn.execute(
            "SELECT llm_override_json FROM user_settings WHERE user_id = ?",
            (user.id,),
        ).fetchone()
        existing = json.loads(row["llm_override_json"]) if row and row["llm_override_json"] else {}
        updated = merge_llm_config_update(existing, payload.model_dump(exclude_none=True))
        now = utc_now()
        conn.execute(
            """
            INSERT INTO user_settings(user_id, llm_override_json, reader_prefs_json, updated_at)
            VALUES (?, ?, '{}', ?)
            ON CONFLICT(user_id) DO UPDATE SET llm_override_json = excluded.llm_override_json, updated_at = excluded.updated_at
            """,
            (user.id, json.dumps(updated, ensure_ascii=False), now),
        )
    return {"user_llm_override": mask_llm_config(updated)}


@router.put("/reader-prefs")
def update_reader_prefs(payload: ReaderPrefsUpdate, user: CurrentUser = Depends(get_current_user)) -> dict:
    with get_db() as conn:
        now = utc_now()
        conn.execute(
            """
            INSERT INTO user_settings(user_id, llm_override_json, reader_prefs_json, updated_at)
            VALUES (?, '{}', ?, ?)
            ON CONFLICT(user_id) DO UPDATE SET reader_prefs_json = excluded.reader_prefs_json, updated_at = excluded.updated_at
            """,
            (user.id, json.dumps(payload.reader_prefs, ensure_ascii=False), now),
        )
    return {"reader_prefs": payload.reader_prefs}
