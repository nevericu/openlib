from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field

from backend.auth.deps import CurrentUser, get_current_user
from backend.db.connection import ensure_personal_default_shelf, get_db, new_id, utc_now

router = APIRouter(prefix="/api/shelves", tags=["shelves"])


class ShelfCreate(BaseModel):
    name: str = Field(min_length=1, max_length=100)
    scope: str = Field(default="personal", pattern="^(public|personal)$")
    parent_id: str | None = None
    sort_order: int = 0


class ShelfUpdate(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=100)
    parent_id: str | None = None
    sort_order: int | None = None


@router.get("")
def list_shelves(user: CurrentUser = Depends(get_current_user)) -> dict:
    with get_db() as conn:
        ensure_personal_default_shelf(conn, user.id)
        rows = conn.execute(
            """
            SELECT s.*,
                   (SELECT COUNT(*) FROM sources src WHERE src.shelf_id = s.id) AS source_count
            FROM shelves s
            WHERE s.scope = 'public' OR (s.scope = 'personal' AND s.owner_id = ?)
            ORDER BY s.scope ASC, s.is_default DESC, s.sort_order ASC, s.created_at ASC
            """,
            (user.id,),
        ).fetchall()
    return {"shelves": [dict(r) for r in rows]}


@router.post("")
def create_shelf(payload: ShelfCreate, user: CurrentUser = Depends(get_current_user)) -> dict:
    if payload.scope == "public" and not user.is_admin:
        raise HTTPException(status_code=403, detail="仅管理员可创建公共书架")

    with get_db() as conn:
        if payload.parent_id:
            parent = conn.execute("SELECT * FROM shelves WHERE id = ?", (payload.parent_id,)).fetchone()
            if not parent:
                raise HTTPException(status_code=404, detail="上级书架不存在")
            if parent["scope"] != payload.scope:
                raise HTTPException(status_code=400, detail="不能跨公共/个人空间嵌套书架")
            if parent["scope"] == "personal" and parent["owner_id"] != user.id:
                raise HTTPException(status_code=403, detail="无权在该书架下创建子书架")

        shelf_id = new_id()
        now = utc_now()
        owner_id = None if payload.scope == "public" else user.id
        conn.execute(
            """
            INSERT INTO shelves(id, scope, owner_id, parent_id, name, is_default, sort_order, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?)
            """,
            (shelf_id, payload.scope, owner_id, payload.parent_id, payload.name.strip(), payload.sort_order, now, now),
        )
        row = conn.execute("SELECT * FROM shelves WHERE id = ?", (shelf_id,)).fetchone()
    return {"shelf": dict(row)}


@router.put("/{shelf_id}")
def update_shelf(shelf_id: str, payload: ShelfUpdate, user: CurrentUser = Depends(get_current_user)) -> dict:
    with get_db() as conn:
        shelf = conn.execute("SELECT * FROM shelves WHERE id = ?", (shelf_id,)).fetchone()
        if not shelf:
            raise HTTPException(status_code=404, detail="书架不存在")
        if shelf["scope"] == "public" and not user.is_admin:
            raise HTTPException(status_code=403, detail="仅管理员可修改公共书架")
        if shelf["scope"] == "personal" and shelf["owner_id"] != user.id:
            raise HTTPException(status_code=403, detail="无权修改此书架")

        new_name = payload.name.strip() if payload.name is not None else shelf["name"]
        new_parent = payload.parent_id if "parent_id" in payload.model_fields_set else shelf["parent_id"]
        new_order = payload.sort_order if payload.sort_order is not None else shelf["sort_order"]

        if new_parent == shelf_id:
            raise HTTPException(status_code=400, detail="不能将书架设为自身的子书架")
        if new_parent:
            parent = conn.execute("SELECT * FROM shelves WHERE id = ?", (new_parent,)).fetchone()
            if not parent or parent["scope"] != shelf["scope"]:
                raise HTTPException(status_code=400, detail="目标上级书架无效")
            # Prevent cycle
            cycle = conn.execute(
                """
                WITH RECURSIVE anc(id) AS (
                    SELECT parent_id FROM shelves WHERE id = ?
                    UNION ALL
                    SELECT s.parent_id FROM shelves s JOIN anc a ON s.id = a.id WHERE s.parent_id IS NOT NULL
                )
                SELECT 1 FROM anc WHERE id = ?
                """,
                (new_parent, shelf_id),
            ).fetchone()
            if cycle:
                raise HTTPException(status_code=400, detail="不能形成循环嵌套书架")

        conn.execute(
            "UPDATE shelves SET name = ?, parent_id = ?, sort_order = ?, updated_at = ? WHERE id = ?",
            (new_name, new_parent, new_order, utc_now(), shelf_id),
        )
        updated = conn.execute("SELECT * FROM shelves WHERE id = ?", (shelf_id,)).fetchone()
    return {"shelf": dict(updated)}


@router.delete("/{shelf_id}")
def delete_shelf(shelf_id: str, user: CurrentUser = Depends(get_current_user)) -> dict:
    with get_db() as conn:
        shelf = conn.execute("SELECT * FROM shelves WHERE id = ?", (shelf_id,)).fetchone()
        if not shelf:
            raise HTTPException(status_code=404, detail="书架不存在")
        if shelf["is_default"]:
            raise HTTPException(status_code=400, detail="不能删除默认书架")
        if shelf["scope"] == "public" and not user.is_admin:
            raise HTTPException(status_code=403, detail="仅管理员可删除公共书架")
        if shelf["scope"] == "personal" and shelf["owner_id"] != user.id:
            raise HTTPException(status_code=403, detail="无权删除此书架")

        # Move sources in deleted shelf (and descendant shelves) to default shelf of same scope
        if shelf["scope"] == "public":
            default_row = conn.execute(
                "SELECT id FROM shelves WHERE scope = 'public' AND is_default = 1"
            ).fetchone()
            default_id = default_row["id"] if default_row else None
        else:
            default_id = ensure_personal_default_shelf(conn, user.id)

        conn.execute(
            """
            WITH RECURSIVE tree(id) AS (
                SELECT id FROM shelves WHERE id = ?
                UNION ALL
                SELECT s.id FROM shelves s JOIN tree t ON s.parent_id = t.id
            )
            UPDATE sources SET shelf_id = ?, updated_at = ?
            WHERE shelf_id IN (SELECT id FROM tree)
            """,
            (shelf_id, default_id, utc_now()),
        )
        conn.execute("DELETE FROM shelves WHERE id = ?", (shelf_id,))
    return {"ok": True}
