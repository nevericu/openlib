from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException, Response
from pydantic import BaseModel, Field

from backend.auth.deps import AUTH_COOKIE_NAME, CurrentUser, get_current_user, require_admin
from backend.auth.security import create_access_token, hash_password, verify_password
from backend.config import settings
from backend.db.connection import (
    ensure_personal_default_shelf,
    get_db,
    get_system_setting,
    new_id,
    set_system_setting,
    utc_now,
)

router = APIRouter(prefix="/api/auth", tags=["auth"])


class AuthPayload(BaseModel):
    username: str = Field(min_length=2, max_length=64)
    password: str = Field(min_length=6, max_length=128)


class AdminCreateUserPayload(BaseModel):
    username: str = Field(min_length=2, max_length=64)
    password: str = Field(min_length=6, max_length=128)
    role: str = Field(default="user", pattern="^(admin|user)$")


class RegistrationTogglePayload(BaseModel):
    allow_registration: bool


def _set_auth_cookie(response: Response, token: str) -> None:
    response.set_cookie(
        key=AUTH_COOKIE_NAME,
        value=token,
        httponly=True,
        samesite="lax",
        secure=settings.cookie_secure,
        max_age=settings.jwt_expire_hours * 3600,
    )


@router.get("/status")
def auth_status() -> dict:
    with get_db() as conn:
        count = conn.execute("SELECT COUNT(*) AS c FROM users").fetchone()["c"]
        allow_reg = bool(get_system_setting(conn, "allow_registration", True))
    return {"has_users": count > 0, "allow_registration": allow_reg or count == 0}


@router.post("/register")
def register(payload: AuthPayload, response: Response) -> dict:
    username = payload.username.strip()
    with get_db() as conn:
        user_count = conn.execute("SELECT COUNT(*) AS c FROM users").fetchone()["c"]
        allow_reg = bool(get_system_setting(conn, "allow_registration", True))
        if user_count > 0 and not allow_reg:
            raise HTTPException(status_code=403, detail="管理员已关闭公开注册，请联系管理员创建账号")

        exists = conn.execute("SELECT 1 FROM users WHERE username = ?", (username,)).fetchone()
        if exists:
            raise HTTPException(status_code=409, detail="用户名已存在")

        role = "admin" if user_count == 0 else "user"
        user_id = new_id()
        now = utc_now()
        conn.execute(
            "INSERT INTO users(id, username, password_hash, role, created_at) VALUES (?, ?, ?, ?, ?)",
            (user_id, username, hash_password(payload.password), role, now),
        )
        conn.execute(
            "INSERT INTO user_settings(user_id, llm_override_json, reader_prefs_json, updated_at) VALUES (?, '{}', '{}', ?)",
            (user_id, now),
        )
        ensure_personal_default_shelf(conn, user_id)

    token = create_access_token(user_id, username, role)
    _set_auth_cookie(response, token)
    return {"token": token, "user": {"id": user_id, "username": username, "role": role}}


@router.post("/login")
def login(payload: AuthPayload, response: Response) -> dict:
    username = payload.username.strip()
    with get_db() as conn:
        row = conn.execute(
            "SELECT id, username, password_hash, role FROM users WHERE username = ?",
            (username,),
        ).fetchone()
    if not row or not verify_password(payload.password, row["password_hash"]):
        raise HTTPException(status_code=401, detail="用户名或密码错误")

    token = create_access_token(row["id"], row["username"], row["role"])
    _set_auth_cookie(response, token)
    return {
        "token": token,
        "user": {"id": row["id"], "username": row["username"], "role": row["role"]},
    }


@router.post("/logout")
def logout(response: Response) -> dict:
    response.delete_cookie(AUTH_COOKIE_NAME)
    return {"ok": True}


@router.get("/me")
def me(user: CurrentUser = Depends(get_current_user)) -> dict:
    return {"id": user.id, "username": user.username, "role": user.role}


@router.get("/users")
def list_users(_: CurrentUser = Depends(require_admin)) -> dict:
    with get_db() as conn:
        rows = conn.execute(
            "SELECT id, username, role, created_at FROM users ORDER BY created_at ASC"
        ).fetchall()
        allow_reg = bool(get_system_setting(conn, "allow_registration", True))
    return {
        "allow_registration": allow_reg,
        "users": [dict(r) for r in rows],
    }


@router.post("/users")
def admin_create_user(payload: AdminCreateUserPayload, _: CurrentUser = Depends(require_admin)) -> dict:
    username = payload.username.strip()
    with get_db() as conn:
        if conn.execute("SELECT 1 FROM users WHERE username = ?", (username,)).fetchone():
            raise HTTPException(status_code=409, detail="用户名已存在")
        user_id = new_id()
        now = utc_now()
        conn.execute(
            "INSERT INTO users(id, username, password_hash, role, created_at) VALUES (?, ?, ?, ?, ?)",
            (user_id, username, hash_password(payload.password), payload.role, now),
        )
        conn.execute(
            "INSERT INTO user_settings(user_id, llm_override_json, reader_prefs_json, updated_at) VALUES (?, '{}', '{}', ?)",
            (user_id, now),
        )
        ensure_personal_default_shelf(conn, user_id)
    return {"id": user_id, "username": username, "role": payload.role}


@router.delete("/users/{target_user_id}")
def admin_delete_user(target_user_id: str, admin: CurrentUser = Depends(require_admin)) -> dict:
    if target_user_id == admin.id:
        raise HTTPException(status_code=400, detail="不能删除当前登录的管理员账号")
    with get_db() as conn:
        res = conn.execute("DELETE FROM users WHERE id = ?", (target_user_id,))
        if res.rowcount == 0:
            raise HTTPException(status_code=404, detail="用户不存在")
    return {"ok": True}


@router.put("/registration")
def toggle_registration(payload: RegistrationTogglePayload, _: CurrentUser = Depends(require_admin)) -> dict:
    with get_db() as conn:
        set_system_setting(conn, "allow_registration", payload.allow_registration)
    return {"allow_registration": payload.allow_registration}
