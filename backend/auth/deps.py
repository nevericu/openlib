from __future__ import annotations

import sqlite3
from dataclasses import dataclass

from fastapi import Cookie, Depends, Header, HTTPException, Query, status

from backend.auth.security import decode_access_token
from backend.db.connection import get_db

AUTH_COOKIE_NAME = "sl_session"


@dataclass
class CurrentUser:
    id: str
    username: str
    role: str

    @property
    def is_admin(self) -> bool:
        return self.role == "admin"


def _extract_token(
    authorization: str | None = Header(default=None),
    sl_session: str | None = Cookie(default=None),
    token: str | None = Query(default=None),
) -> str | None:
    if authorization and authorization.lower().startswith("bearer "):
        return authorization.split(" ", 1)[1].strip()
    if sl_session:
        return sl_session
    if token:
        return token
    return None


def get_current_user(raw_token: str | None = Depends(_extract_token)) -> CurrentUser:
    if not raw_token:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="请先登录")
    payload = decode_access_token(raw_token)
    if not payload or "sub" not in payload:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="登录状态已失效，请重新登录")
    with get_db() as conn:
        row = conn.execute(
            "SELECT id, username, role FROM users WHERE id = ?",
            (payload["sub"],),
        ).fetchone()
    if not row:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="用户不存在")
    return CurrentUser(id=row["id"], username=row["username"], role=row["role"])


def require_admin(user: CurrentUser = Depends(get_current_user)) -> CurrentUser:
    if not user.is_admin:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="仅管理员可执行此操作")
    return user


def can_view_source(row: sqlite3.Row, user: CurrentUser) -> bool:
    if row["scope"] == "public":
        return True
    return row["owner_id"] == user.id


def can_manage_source(row: sqlite3.Row, user: CurrentUser) -> bool:
    if row["scope"] == "public":
        return user.is_admin
    return row["owner_id"] == user.id


def assert_can_view_source(conn: sqlite3.Connection, source_id: str, user: CurrentUser) -> sqlite3.Row:
    row = conn.execute("SELECT * FROM sources WHERE id = ?", (source_id,)).fetchone()
    if not row:
        raise HTTPException(status_code=404, detail="书源不存在")
    if not can_view_source(row, user):
        raise HTTPException(status_code=403, detail="无权访问此书源")
    return row


def assert_can_manage_source(conn: sqlite3.Connection, source_id: str, user: CurrentUser) -> sqlite3.Row:
    row = assert_can_view_source(conn, source_id, user)
    if not can_manage_source(row, user):
        raise HTTPException(status_code=403, detail="无权管理此书源（公共书源仅管理员可修改）")
    return row


def assert_can_view_entry(conn: sqlite3.Connection, entry_id: str, user: CurrentUser) -> tuple[sqlite3.Row, sqlite3.Row]:
    entry = conn.execute("SELECT * FROM entries WHERE id = ?", (entry_id,)).fetchone()
    if not entry:
        raise HTTPException(status_code=404, detail="条目不存在")
    source = assert_can_view_source(conn, entry["source_id"], user)
    return entry, source


def get_visible_source_ids(
    conn: sqlite3.Connection,
    user: CurrentUser,
    scope_type: str = "all",
    scope_id: str | None = None,
) -> list[str]:
    if scope_type == "entry" and scope_id:
        entry, source = assert_can_view_entry(conn, scope_id, user)
        return [source["id"]]
    if scope_type == "source" and scope_id:
        source = assert_can_view_source(conn, scope_id, user)
        return [source["id"]]
    if scope_type == "shelf" and scope_id:
        shelf = conn.execute("SELECT * FROM shelves WHERE id = ?", (scope_id,)).fetchone()
        if not shelf:
            raise HTTPException(status_code=404, detail="书架不存在")
        if shelf["scope"] == "personal" and shelf["owner_id"] != user.id:
            raise HTTPException(status_code=403, detail="无权访问此书架")
        # Gather recursive child shelves
        rows = conn.execute(
            """
            WITH RECURSIVE tree(id) AS (
                SELECT id FROM shelves WHERE id = ?
                UNION ALL
                SELECT s.id FROM shelves s JOIN tree t ON s.parent_id = t.id
            )
            SELECT src.id FROM sources src
            WHERE src.shelf_id IN (SELECT id FROM tree)
              AND (src.scope = 'public' OR src.owner_id = ?)
            """,
            (scope_id, user.id),
        ).fetchall()
        return [r["id"] for r in rows]
    rows = conn.execute(
        "SELECT id FROM sources WHERE scope = 'public' OR owner_id = ?",
        (user.id,),
    ).fetchall()
    return [r["id"] for r in rows]
