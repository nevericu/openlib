from __future__ import annotations

import asyncio
import hashlib
import json
import logging
import re
import sqlite3
from datetime import datetime, timedelta, timezone
from urllib.parse import urlparse

import httpx

from backend.db.connection import get_db, new_id, utc_now
from backend.services.annotations import reanchor_entry_annotations
from backend.services.crawler.adapters import (
    detect_adapter_type,
    get_adapter,
    normalize_url,
    url_to_rel_path,
)
from backend.services.crawler.fetcher import DEFAULT_HEADERS, localize_block_images
from backend.services.language import refine_entry_block_languages
from backend.services.parser import BlockDraft, slugify
from backend.services.rag import delete_block_embeddings, embed_blocks_for_entry, reindex_entry_fts

logger = logging.getLogger(__name__)

_MD_LINK_RE = re.compile(r"\[([^\]]+)\]\((https?://[^)\s]+)\)")


def _compute_entry_hash(blocks: list[BlockDraft]) -> str:
    h = hashlib.sha256()
    for b in blocks:
        h.update(b.content_hash.encode("utf-8"))
        h.update(b"\n")
    return h.hexdigest()


def _rewrite_internal_links(
    conn: sqlite3.Connection,
    source_row: sqlite3.Row,
    blocks: list[BlockDraft],
) -> None:
    """Rewrite in-scope source links to smartlibrary://entry/{id} so clicking navigates in-app & triggers on-demand sync."""
    root_url = source_row["root_url"]
    if not root_url:
        return
    parsed_root = urlparse(normalize_url(root_url))
    root_prefix = parsed_root.path.rstrip("/")
    if root_prefix.endswith(".html"):
        root_prefix = root_prefix.rsplit("/", 1)[0]

    existing_rows = conn.execute(
        "SELECT id, source_url, path FROM entries WHERE source_id = ?",
        (source_row["id"],),
    ).fetchall()
    url_to_entry = {normalize_url(r["source_url"]): r["id"] for r in existing_rows if r["source_url"]}
    path_to_entry = {r["path"]: r["id"] for r in existing_rows}

    def _is_in_scope(u: str) -> bool:
        pu = urlparse(u)
        if pu.netloc != parsed_root.netloc:
            return False
        if source_row["adapter_type"] == "sep":
            return "/entries/" in pu.path
        if root_prefix and not pu.path.startswith(root_prefix):
            return False
        if any(pu.path.lower().endswith(ext) for ext in (".png", ".jpg", ".jpeg", ".gif", ".svg", ".pdf", ".zip")):
            return False
        return True

    now = utc_now()

    def _replace_match(m: re.Match[str]) -> str:
        label, href = m.group(1), m.group(2)
        base_href = href.split("#", 1)[0]
        norm = normalize_url(base_href)
        if not _is_in_scope(norm):
            return m.group(0)
        target_id = url_to_entry.get(norm)
        if not target_id:
            rel = url_to_rel_path(norm, root_url)
            target_id = path_to_entry.get(rel)
            if not target_id:
                # Auto-register newly discovered in-scope internal target as indexed for on-demand fetch!
                target_id = new_id()
                conn.execute(
                    """
                    INSERT OR IGNORE INTO entries(
                        id, source_id, slug, path, title, sort_order, source_url, status, created_at, updated_at
                    ) VALUES (?, ?, ?, ?, ?, 9999, ?, 'indexed', ?, ?)
                    """,
                    (target_id, source_row["id"], slugify(label or rel), rel, label.strip() or rel, norm, now, now),
                )
                row = conn.execute(
                    "SELECT id FROM entries WHERE source_id = ? AND path = ?",
                    (source_row["id"], rel),
                ).fetchone()
                if row:
                    target_id = row["id"]
                url_to_entry[norm] = target_id
                path_to_entry[rel] = target_id
        return f"[{label}](smartlibrary://entry/{target_id})"

    for blk in blocks:
        if blk.block_type in ("code", "math", "hr", "image"):
            continue
        if "http://" in blk.raw_text or "https://" in blk.raw_text:
            blk.raw_text = _MD_LINK_RE.sub(_replace_match, blk.raw_text)


def upsert_entry_blocks_preserving_state(
    conn: sqlite3.Connection,
    entry_id: str,
    blocks: list[BlockDraft],
    changed_block_ids_out: list[str] | None = None,
) -> tuple[int, int]:
    """
    Replace an entry's blocks while preserving existing block IDs (and therefore translations,
    personal overrides, embeddings, reading progress, and annotations) for blocks whose
    content_hash matches. Returns (preserved_count, changed_or_new_count).
    """
    now = utc_now()
    old_rows = conn.execute(
        "SELECT id, content_hash FROM blocks WHERE entry_id = ? ORDER BY block_index ASC",
        (entry_id,),
    ).fetchall()

    # Queue old block IDs by content_hash to preserve identity cleanly even for duplicate blocks
    hash_to_old_ids: dict[str, list[str]] = {}
    for r in old_rows:
        hash_to_old_ids.setdefault(r["content_hash"], []).append(r["id"])

    all_old_ids = {r["id"] for r in old_rows}
    assigned: list[tuple[str, int, BlockDraft, bool]] = []  # (block_id, idx, draft, was_preserved)
    reused_ids: set[str] = set()

    for idx, draft in enumerate(blocks):
        chash = draft.content_hash
        bucket = hash_to_old_ids.get(chash)
        if bucket:
            bid = bucket.pop(0)
            reused_ids.add(bid)
            assigned.append((bid, idx, draft, True))
        else:
            assigned.append((new_id(), idx, draft, False))

    removed_ids = list(all_old_ids - reused_ids)
    if removed_ids:
        delete_block_embeddings(conn, removed_ids)
        # Detach annotations first so ON DELETE SET NULL doesn't happen before re-anchoring inspect
        placeholders = ",".join("?" for _ in removed_ids)
        conn.execute(
            f"UPDATE annotations SET block_id = NULL WHERE block_id IN ({placeholders})",
            removed_ids,
        )
        conn.execute(f"DELETE FROM blocks WHERE id IN ({placeholders})", removed_ids)

    # Shift preserved block_index to temporary negative offsets to avoid UNIQUE(entry_id, block_index) collision
    for bid in reused_ids:
        conn.execute("UPDATE blocks SET block_index = -1000000 - block_index WHERE id = ?", (bid,))

    preserved = 0
    changed = 0
    for bid, idx, draft, was_preserved in assigned:
        meta_s = json.dumps(draft.meta, ensure_ascii=False)
        if was_preserved:
            conn.execute(
                """
                UPDATE blocks
                SET block_index = ?, meta_json = ?, blob_sha256 = COALESCE(?, blob_sha256), updated_at = ?
                WHERE id = ?
                """,
                (idx, meta_s, draft.blob_sha256, now, bid),
            )
            preserved += 1
        else:
            conn.execute(
                """
                INSERT INTO blocks(
                    id, entry_id, block_index, block_type, level, raw_text, meta_json,
                    content_hash, detected_language, needs_translation, blob_sha256, created_at, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'unknown', 0, ?, ?, ?)
                """,
                (
                    bid,
                    entry_id,
                    idx,
                    draft.block_type,
                    draft.level,
                    draft.raw_text,
                    meta_s,
                    draft.content_hash,
                    draft.blob_sha256,
                    now,
                    now,
                ),
            )
            if changed_block_ids_out is not None:
                changed_block_ids_out.append(bid)
            changed += 1

    reindex_entry_fts(conn, entry_id)
    reanchor_entry_annotations(conn, entry_id, side="original")
    return preserved, changed


def is_entry_stale(entry_row: sqlite3.Row, source_row: sqlite3.Row) -> bool:
    if source_row["source_type"] != "online":
        return False
    if entry_row["status"] == "archived_offline":
        return False
    if entry_row["status"] == "indexed" or not entry_row["fetched_at"]:
        return True
    ttl_hours = int(source_row["ttl_hours"] or 168)
    if ttl_hours <= 0:
        return False
    try:
        fetched = datetime.fromisoformat(entry_row["fetched_at"])
        if fetched.tzinfo is None:
            fetched = fetched.replace(tzinfo=timezone.utc)
        return datetime.now(timezone.utc) - fetched > timedelta(hours=ttl_hours)
    except ValueError:
        return True


async def sync_source_catalog(source_id: str) -> dict[str, int]:
    with get_db() as conn:
        source = conn.execute("SELECT * FROM sources WHERE id = ?", (source_id,)).fetchone()
        if not source or source["source_type"] != "online" or not source["root_url"]:
            raise ValueError("仅线上书源支持目录同步")
        conn.execute("UPDATE sources SET sync_status = 'syncing', sync_error = NULL WHERE id = ?", (source_id,))

    adapter = get_adapter(source["adapter_type"], source["root_url"])
    try:
        async with httpx.AsyncClient(timeout=25.0, follow_redirects=True, headers=DEFAULT_HEADERS) as client:
            if source["adapter_type"] == "auto":
                # Peek root HTML to refine adapter type
                try:
                    peek = await client.get(source["root_url"])
                    detected = detect_adapter_type(str(peek.url), peek.text)
                    adapter = get_adapter(detected, str(peek.url))
                except Exception:
                    detected = detect_adapter_type(source["root_url"])
                    adapter = get_adapter(detected, source["root_url"])
            else:
                detected = source["adapter_type"]

            site_title, items = await adapter.discover_catalog(
                source["root_url"],
                use_playwright=bool(source["use_playwright"]),
                client=client,
            )
    except Exception as exc:
        with get_db() as conn:
            conn.execute(
                "UPDATE sources SET sync_status = 'error', sync_error = ?, updated_at = ? WHERE id = ?",
                (str(exc), utc_now(), source_id),
            )
        raise

    now = utc_now()
    added = 0
    updated = 0
    with get_db() as conn:
        if source["adapter_type"] == "auto":
            conn.execute("UPDATE sources SET adapter_type = ? WHERE id = ?", (detected, source_id))
        if not source["title"].strip() and site_title:
            conn.execute("UPDATE sources SET title = ? WHERE id = ?", (site_title[:160], source_id))

        for item in items:
            existing = conn.execute(
                "SELECT id, title FROM entries WHERE source_id = ? AND path = ?",
                (source_id, item.path),
            ).fetchone()
            if existing:
                conn.execute(
                    "UPDATE entries SET sort_order = ?, source_url = ?, updated_at = ? WHERE id = ?",
                    (item.sort_order, item.url, now, existing["id"]),
                )
                updated += 1
            else:
                eid = new_id()
                conn.execute(
                    """
                    INSERT INTO entries(
                        id, source_id, slug, path, title, sort_order, source_url, status, created_at, updated_at
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, 'indexed', ?, ?)
                    """,
                    (eid, source_id, slugify(item.title or item.path), item.path, item.title, item.sort_order, item.url, now, now),
                )
                reindex_entry_fts(conn, eid)
                added += 1

        conn.execute(
            "UPDATE sources SET sync_status = 'idle', sync_error = NULL, last_synced_at = ?, updated_at = ? WHERE id = ?",
            (now, now, source_id),
        )

    return {"discovered": len(items), "added": added, "updated": updated}


async def fetch_entry_content(
    entry_id: str,
    force: bool = False,
    user_id: str | None = None,
    client: httpx.AsyncClient | None = None,
    schedule_embeddings: bool = True,
) -> dict[str, object]:
    with get_db() as conn:
        entry = conn.execute("SELECT * FROM entries WHERE id = ?", (entry_id,)).fetchone()
        if not entry:
            raise ValueError("条目不存在")
        source = conn.execute("SELECT * FROM sources WHERE id = ?", (entry["source_id"],)).fetchone()
        if not source or source["source_type"] != "online" or not entry["source_url"]:
            return {"status": entry["status"], "changed": False}
        if not force and not is_entry_stale(entry, source):
            return {"status": entry["status"], "changed": False}

    adapter = get_adapter(source["adapter_type"], source["root_url"] or entry["source_url"])
    page = await adapter.fetch_and_parse(
        entry["source_url"],
        etag=None if force else entry["etag"],
        last_modified=None if force else entry["last_modified"],
        use_playwright=bool(source["use_playwright"]),
        client=client,
    )

    now = utc_now()
    if page.not_found:
        with get_db() as conn:
            conn.execute(
                "UPDATE entries SET status = 'archived_offline', updated_at = ? WHERE id = ?",
                (now, entry_id),
            )
        return {"status": "archived_offline", "changed": False}

    if page.not_modified:
        with get_db() as conn:
            conn.execute(
                "UPDATE entries SET fetched_at = ?, updated_at = ? WHERE id = ?",
                (now, now, entry_id),
            )
        return {"status": "fetched", "changed": False}

    with get_db() as conn:
        await localize_block_images(conn, page.blocks, client=client)
        _rewrite_internal_links(conn, source, page.blocks)
        new_hash = _compute_entry_hash(page.blocks)
        existing_block_count = conn.execute(
            "SELECT COUNT(*) FROM blocks WHERE entry_id = ?",
            (entry_id,),
        ).fetchone()[0]

        if (
            entry["status"] == "fetched"
            and entry["content_hash"] == new_hash
            and existing_block_count == len(page.blocks)
        ):
            new_title = page.title.strip() if page.title and page.title != entry["source_url"] else entry["title"]
            conn.execute(
                "UPDATE entries SET title = ?, etag = ?, last_modified = ?, fetched_at = ?, updated_at = ? WHERE id = ?",
                (new_title, page.etag, page.last_modified, now, now, entry_id),
            )
            return {
                "status": "fetched",
                "changed": False,
                "preserved_blocks": len(page.blocks),
                "changed_blocks": 0,
            }

    # Content changed: cancel any in-flight entry translation so stale block IDs are not translated
    from backend.services.translator import translation_manager

    await translation_manager.cancel_entry(entry_id, mark_paused=False)

    changed_block_ids: list[str] = []
    with get_db() as conn:
        preserved, changed = upsert_entry_blocks_preserving_state(
            conn, entry_id, page.blocks, changed_block_ids_out=changed_block_ids
        )
        new_title = page.title.strip() if page.title and page.title != entry["source_url"] else entry["title"]
        conn.execute(
            """
            UPDATE entries
            SET title = ?, status = 'fetched', etag = ?, last_modified = ?, content_hash = ?,
                fetched_at = ?, updated_at = ?
            WHERE id = ?
            """,
            (new_title, page.etag, page.last_modified, new_hash, now, now, entry_id),
        )
        if preserved > 0:
            await refine_entry_block_languages(
                conn,
                entry_id,
                source["language_mode"],
                user_id=user_id,
                only_block_ids=set(changed_block_ids),
            )
        else:
            await refine_entry_block_languages(conn, entry_id, source["language_mode"], user_id=user_id)

    if schedule_embeddings and changed > 0:
        asyncio.create_task(embed_blocks_for_entry(entry_id, user_id=user_id, content_kinds=("original",)))

    return {"status": "fetched", "changed": changed > 0 or preserved != existing_block_count, "preserved_blocks": preserved, "changed_blocks": changed}


async def sync_source_full(source_id: str, job_id: str | None = None, user_id: str | None = None) -> dict[str, int]:
    try:
        if job_id:
            with get_db() as conn:
                conn.execute(
                    "UPDATE background_jobs SET status = 'running', message = '正在发现站点目录...', updated_at = ? WHERE id = ?",
                    (utc_now(), job_id),
                )
        await sync_source_catalog(source_id)

        with get_db() as conn:
            entries = conn.execute(
                "SELECT id FROM entries WHERE source_id = ? AND status != 'archived_offline' ORDER BY sort_order ASC",
                (source_id,),
            ).fetchall()
            entry_ids = [r["id"] for r in entries]
            conn.execute("UPDATE sources SET sync_status = 'syncing', sync_error = NULL WHERE id = ?", (source_id,))
            if job_id:
                conn.execute(
                    "UPDATE background_jobs SET progress_total = ?, progress_done = 0, message = ?, updated_at = ? WHERE id = ?",
                    (len(entry_ids), f"开始全量同步 {len(entry_ids)} 篇条目...", utc_now(), job_id),
                )

        fetched_ok = 0
        archived = 0
        errors = 0

        async with httpx.AsyncClient(timeout=25.0, follow_redirects=True, headers=DEFAULT_HEADERS) as client:
            for idx, eid in enumerate(entry_ids, start=1):
                try:
                    res = await fetch_entry_content(
                        eid, force=False, user_id=user_id, client=client, schedule_embeddings=False
                    )
                    if res.get("status") == "archived_offline":
                        archived += 1
                    else:
                        fetched_ok += 1
                        if res.get("changed"):
                            await embed_blocks_for_entry(eid, user_id=user_id, content_kinds=("original",))
                except Exception as exc:
                    logger.warning("Full sync failed for entry %s: %s", eid, exc)
                    errors += 1

                if job_id:
                    with get_db() as conn:
                        conn.execute(
                            "UPDATE background_jobs SET progress_done = ?, message = ?, updated_at = ? WHERE id = ?",
                            (idx, f"全量同步进度：{idx}/{len(entry_ids)}（成功 {fetched_ok}，下线 {archived}，失败 {errors}）", utc_now(), job_id),
                        )

        now = utc_now()
        with get_db() as conn:
            conn.execute(
                "UPDATE sources SET sync_status = 'idle', sync_error = ?, last_synced_at = ?, updated_at = ? WHERE id = ?",
                (f"{errors} 篇条目抓取失败" if errors else None, now, now, source_id),
            )
            if job_id:
                conn.execute(
                    "UPDATE background_jobs SET status = 'completed', message = ?, updated_at = ? WHERE id = ?",
                    (f"全量同步完成：成功 {fetched_ok}，下线归档 {archived}，失败 {errors}", now, job_id),
                )
        return {"total": len(entry_ids), "fetched": fetched_ok, "archived": archived, "errors": errors}
    except Exception as exc:
        now = utc_now()
        with get_db() as conn:
            conn.execute(
                "UPDATE sources SET sync_status = 'error', sync_error = ?, updated_at = ? WHERE id = ?",
                (str(exc), now, source_id),
            )
            if job_id:
                conn.execute(
                    "UPDATE background_jobs SET status = 'failed', error = ?, message = '全量同步失败', updated_at = ? WHERE id = ?",
                    (str(exc), now, job_id),
                )
        raise
