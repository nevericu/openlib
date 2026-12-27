from __future__ import annotations

import io
import json
import sqlite3
import zipfile
from typing import Any

from backend.auth.deps import CurrentUser, assert_can_view_entry, assert_can_view_source
from backend.db.connection import ensure_personal_default_shelf, get_db, new_id, utc_now
from backend.services.blobs import read_blob, save_blob
from backend.services.rag import reindex_entry_fts


def _rows_to_dicts(rows: list[sqlite3.Row]) -> list[dict[str, Any]]:
    return [dict(r) for r in rows]


def export_archive_bundle(
    user: CurrentUser,
    export_scope: str = "personal",  # full | public | personal | source
    source_id: str | None = None,
    include_personal_data: bool = True,
) -> tuple[bytes, str]:
    """
    Export a restorable Archive Bundle (.zip) excluding regenerable sqlite-vec embeddings (ADR 0006).
    Returns (zip_bytes, suggested_filename).
    """
    if export_scope in ("full", "public") and not user.is_admin:
        raise PermissionError("仅管理员可导出整库或公共书库归档包")

    with get_db() as conn:
        if export_scope == "source":
            if not source_id:
                raise ValueError("请指定要导出的书源")
            src = assert_can_view_source(conn, source_id, user)
            sources = [dict(src)]
            fname = f"smartlibrary-source-{src['title'][:30]}.zip"
        elif export_scope == "full":
            sources = _rows_to_dicts(conn.execute("SELECT * FROM sources").fetchall())
            fname = "smartlibrary-full-archive.zip"
        elif export_scope == "public":
            sources = _rows_to_dicts(conn.execute("SELECT * FROM sources WHERE scope = 'public'").fetchall())
            fname = "smartlibrary-public-archive.zip"
        else:
            sources = _rows_to_dicts(
                conn.execute("SELECT * FROM sources WHERE scope = 'personal' AND owner_id = ?", (user.id,)).fetchall()
            )
            fname = f"smartlibrary-personal-{user.username}.zip"

        source_ids = [s["id"] for s in sources]
        shelf_ids = list({s["shelf_id"] for s in sources if s.get("shelf_id")})

        # Include ancestor shelves for complete tree preservation
        shelves: list[dict[str, Any]] = []
        if export_scope == "full":
            shelves = _rows_to_dicts(conn.execute("SELECT * FROM shelves").fetchall())
        elif export_scope == "public":
            shelves = _rows_to_dicts(conn.execute("SELECT * FROM shelves WHERE scope = 'public'").fetchall())
        elif export_scope == "personal":
            shelves = _rows_to_dicts(
                conn.execute("SELECT * FROM shelves WHERE scope = 'personal' AND owner_id = ?", (user.id,)).fetchall()
            )
        elif shelf_ids:
            ph = ",".join("?" for _ in shelf_ids)
            shelves = _rows_to_dicts(
                conn.execute(
                    f"""
                    WITH RECURSIVE anc AS (
                        SELECT * FROM shelves WHERE id IN ({ph})
                        UNION
                        SELECT s.* FROM shelves s JOIN anc a ON s.id = a.parent_id
                    )
                    SELECT * FROM anc
                    """,
                    shelf_ids,
                ).fetchall()
            )

        terminology: list[dict[str, Any]] = []
        entries: list[dict[str, Any]] = []
        blocks: list[dict[str, Any]] = []
        block_translations: list[dict[str, Any]] = []
        overrides: list[dict[str, Any]] = []
        progress: list[dict[str, Any]] = []
        annotations: list[dict[str, Any]] = []
        bookmarks: list[dict[str, Any]] = []
        tags: list[dict[str, Any]] = []
        tag_links: list[dict[str, Any]] = []

        if source_ids:
            sph = ",".join("?" for _ in source_ids)
            terminology = _rows_to_dicts(
                conn.execute(f"SELECT * FROM source_terminology WHERE source_id IN ({sph})", source_ids).fetchall()
            )
            entries = _rows_to_dicts(
                conn.execute(f"SELECT * FROM entries WHERE source_id IN ({sph})", source_ids).fetchall()
            )
            entry_ids = [e["id"] for e in entries]
            if entry_ids:
                eph = ",".join("?" for _ in entry_ids)
                blocks = _rows_to_dicts(
                    conn.execute(f"SELECT * FROM blocks WHERE entry_id IN ({eph})", entry_ids).fetchall()
                )
                block_ids = [b["id"] for b in blocks]
                if block_ids:
                    bph = ",".join("?" for _ in block_ids)
                    block_translations = _rows_to_dicts(
                        conn.execute(f"SELECT * FROM block_translations WHERE block_id IN ({bph})", block_ids).fetchall()
                    )
                    if include_personal_data:
                        if export_scope == "full":
                            overrides = _rows_to_dicts(
                                conn.execute(f"SELECT * FROM user_translation_overrides WHERE block_id IN ({bph})", block_ids).fetchall()
                            )
                        else:
                            overrides = _rows_to_dicts(
                                conn.execute(
                                    f"SELECT * FROM user_translation_overrides WHERE user_id = ? AND block_id IN ({bph})",
                                    [user.id, *block_ids],
                                ).fetchall()
                            )

                if include_personal_data:
                    if export_scope == "full":
                        progress = _rows_to_dicts(
                            conn.execute(f"SELECT * FROM reading_progress WHERE entry_id IN ({eph})", entry_ids).fetchall()
                        )
                        annotations = _rows_to_dicts(
                            conn.execute(f"SELECT * FROM annotations WHERE entry_id IN ({eph})", entry_ids).fetchall()
                        )
                    else:
                        progress = _rows_to_dicts(
                            conn.execute(
                                f"SELECT * FROM reading_progress WHERE user_id = ? AND entry_id IN ({eph})",
                                [user.id, *entry_ids],
                            ).fetchall()
                        )
                        annotations = _rows_to_dicts(
                            conn.execute(
                                f"SELECT * FROM annotations WHERE user_id = ? AND entry_id IN ({eph})",
                                [user.id, *entry_ids],
                            ).fetchall()
                        )

        if include_personal_data:
            if export_scope == "full":
                bookmarks = _rows_to_dicts(conn.execute("SELECT * FROM bookmarks").fetchall())
                tags = _rows_to_dicts(conn.execute("SELECT * FROM tags").fetchall())
                tag_links = _rows_to_dicts(conn.execute("SELECT * FROM tag_links").fetchall())
            else:
                bookmarks = _rows_to_dicts(
                    conn.execute("SELECT * FROM bookmarks WHERE user_id = ?", (user.id,)).fetchall()
                )
                tags = _rows_to_dicts(conn.execute("SELECT * FROM tags WHERE user_id = ?", (user.id,)).fetchall())
                if tags:
                    tph = ",".join("?" for _ in tags)
                    tag_links = _rows_to_dicts(
                        conn.execute(f"SELECT * FROM tag_links WHERE tag_id IN ({tph})", [t["id"] for t in tags]).fetchall()
                    )

        # Collect all referenced blobs
        blob_shas: set[str] = set()
        for s in sources:
            if s.get("original_blob_sha256"):
                blob_shas.add(s["original_blob_sha256"])
        for e in entries:
            if e.get("raw_blob_sha256"):
                blob_shas.add(e["raw_blob_sha256"])
        for b in blocks:
            if b.get("blob_sha256"):
                blob_shas.add(b["blob_sha256"])

        blobs_meta: list[dict[str, Any]] = []
        if blob_shas:
            bph = ",".join("?" for _ in blob_shas)
            blobs_meta = _rows_to_dicts(
                conn.execute(f"SELECT * FROM blobs WHERE sha256 IN ({bph})", list(blob_shas)).fetchall()
            )

    manifest = {
        "format": "smartlibrary-archive",
        "version": 1,
        "exported_at": utc_now(),
        "export_scope": export_scope,
        "exported_by": user.username,
        "excludes_embeddings": True,
        "counts": {
            "shelves": len(shelves),
            "sources": len(sources),
            "entries": len(entries),
            "blocks": len(blocks),
            "translations": len(block_translations),
            "annotations": len(annotations),
            "blobs": len(blob_shas),
        },
    }
    payload = {
        "shelves": shelves,
        "sources": sources,
        "source_terminology": terminology,
        "entries": entries,
        "blocks": blocks,
        "block_translations": block_translations,
        "user_translation_overrides": overrides,
        "reading_progress": progress,
        "annotations": annotations,
        "bookmarks": bookmarks,
        "tags": tags,
        "tag_links": tag_links,
        "blobs_meta": blobs_meta,
    }

    buf = io.BytesIO()
    with zipfile.ZipFile(buf, mode="w", compression=zipfile.ZIP_DEFLATED) as zf:
        zf.writestr("manifest.json", json.dumps(manifest, ensure_ascii=False, indent=2))
        zf.writestr("data.json", json.dumps(payload, ensure_ascii=False))
        for sha in sorted(blob_shas):
            raw = read_blob(sha)
            if raw is not None:
                zf.writestr(f"blobs/{sha}", raw)

    safe_fname = "".join(ch if ch.isalnum() or ch in "._-" else "_" for ch in fname)
    return buf.getvalue(), safe_fname


def import_archive_bundle(
    user: CurrentUser,
    zip_bytes: bytes,
    conflict_mode: str = "skip",  # skip | overwrite | copy
) -> dict[str, Any]:
    if conflict_mode not in ("skip", "overwrite", "copy"):
        raise ValueError("无效的冲突处理模式")

    with zipfile.ZipFile(io.BytesIO(zip_bytes), mode="r") as zf:
        if "manifest.json" not in zf.namelist() or "data.json" not in zf.namelist():
            raise ValueError("无效的 SmartLibrary 归档包（缺少 manifest.json 或 data.json）")
        manifest = json.loads(zf.read("manifest.json").decode("utf-8"))
        if manifest.get("format") != "smartlibrary-archive":
            raise ValueError("不是有效的 SmartLibrary 归档格式")
        data = json.loads(zf.read("data.json").decode("utf-8"))

        blob_files: dict[str, bytes] = {}
        for name in zf.namelist():
            if name.startswith("blobs/") and len(name) > 6:
                sha = name.split("/", 1)[1]
                blob_files[sha] = zf.read(name)

    blobs_meta_map = {m["sha256"]: m for m in data.get("blobs_meta", [])}
    imported_source_ids: list[str] = []
    skipped_sources = 0
    overwritten_sources = 0
    copied_sources = 0
    created_sources = 0
    imported_entries = 0
    imported_annotations = 0

    with get_db() as conn:
        # 1. Restore blobs first
        for sha, raw in blob_files.items():
            meta = blobs_meta_map.get(sha, {})
            save_blob(
                conn,
                raw,
                mime_type=meta.get("mime_type"),
                original_filename=meta.get("original_filename"),
            )

        default_personal_shelf = ensure_personal_default_shelf(conn, user.id)
        pub_shelf_row = conn.execute(
            "SELECT id FROM shelves WHERE scope = 'public' AND is_default = 1"
        ).fetchone()
        default_public_shelf = pub_shelf_row["id"] if pub_shelf_row else default_personal_shelf

        # 2. Restore shelves (map old shelf IDs -> target shelf IDs)
        shelf_id_map: dict[str, str] = {}
        raw_shelves = data.get("shelves", [])
        # Topological order: roots first
        remaining = list(raw_shelves)
        processed_old: set[str] = set()
        for _ in range(10):
            if not remaining:
                break
            next_rem = []
            for sh in remaining:
                old_parent = sh.get("parent_id")
                if old_parent and old_parent not in processed_old and any(r["id"] == old_parent for r in raw_shelves):
                    next_rem.append(sh)
                    continue
                target_scope = sh["scope"] if user.is_admin else "personal"
                target_owner = None if target_scope == "public" else user.id
                if sh.get("is_default"):
                    shelf_id_map[sh["id"]] = default_public_shelf if target_scope == "public" else default_personal_shelf
                    processed_old.add(sh["id"])
                    continue
                mapped_parent = shelf_id_map.get(old_parent) if old_parent else None
                existing_sh = conn.execute(
                    """
                    SELECT id FROM shelves
                    WHERE scope = ? AND COALESCE(owner_id, '') = COALESCE(?, '')
                      AND COALESCE(parent_id, '') = COALESCE(?, '') AND name = ?
                    """,
                    (target_scope, target_owner, mapped_parent, sh["name"]),
                ).fetchone()
                if existing_sh:
                    shelf_id_map[sh["id"]] = existing_sh["id"]
                else:
                    new_sh_id = sh["id"] if not conn.execute("SELECT 1 FROM shelves WHERE id = ?", (sh["id"],)).fetchone() else new_id()
                    now = utc_now()
                    conn.execute(
                        """
                        INSERT INTO shelves(id, scope, owner_id, parent_id, name, is_default, sort_order, created_at, updated_at)
                        VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?)
                        """,
                        (new_sh_id, target_scope, target_owner, mapped_parent, sh["name"], sh.get("sort_order", 0), now, now),
                    )
                    shelf_id_map[sh["id"]] = new_sh_id
                processed_old.add(sh["id"])
            remaining = next_rem

        # Group child records by parent ID
        terms_by_src: dict[str, list[dict[str, Any]]] = {}
        for t in data.get("source_terminology", []):
            terms_by_src.setdefault(t["source_id"], []).append(t)

        entries_by_src: dict[str, list[dict[str, Any]]] = {}
        for e in data.get("entries", []):
            entries_by_src.setdefault(e["source_id"], []).append(e)

        blocks_by_entry: dict[str, list[dict[str, Any]]] = {}
        for b in data.get("blocks", []):
            blocks_by_entry.setdefault(b["entry_id"], []).append(b)

        tr_by_block = {t["block_id"]: t for t in data.get("block_translations", [])}

        source_id_map: dict[str, str] = {}
        entry_id_map: dict[str, str] = {}
        block_id_map: dict[str, str] = {}

        # 3. Restore sources + entries + blocks + translations
        for src in data.get("sources", []):
            target_scope = src["scope"] if user.is_admin else "personal"
            target_owner = None if target_scope == "public" else user.id
            target_shelf = shelf_id_map.get(src.get("shelf_id") or "") or (
                default_public_shelf if target_scope == "public" else default_personal_shelf
            )

            # Check conflict by ID or natural key
            existing = conn.execute("SELECT * FROM sources WHERE id = ?", (src["id"],)).fetchone()
            if existing and not user.is_admin and existing["scope"] == "public":
                # Non-admin cannot overwrite a public source; check personal conflict instead
                existing = None
            if not existing:
                existing = conn.execute(
                    """
                    SELECT * FROM sources
                    WHERE scope = ? AND COALESCE(owner_id, '') = COALESCE(?, '')
                      AND title = ? AND COALESCE(root_url, '') = COALESCE(?, '')
                    """,
                    (target_scope, target_owner, src["title"], src.get("root_url")),
                ).fetchone()

            is_copy = False
            if existing:
                if conflict_mode == "skip":
                    skipped_sources += 1
                    source_id_map[src["id"]] = existing["id"]
                    continue
                if conflict_mode == "overwrite":
                    overwritten_sources += 1
                    new_src_id = existing["id"]
                    conn.execute("DELETE FROM entries WHERE source_id = ?", (new_src_id,))
                    conn.execute("DELETE FROM source_terminology WHERE source_id = ?", (new_src_id,))
                    conn.execute("DELETE FROM blocks_fts WHERE source_id = ?", (new_src_id,))
                    conn.execute(
                        """
                        UPDATE sources SET shelf_id = ?, title = ?, description = ?, adapter_type = ?, root_url = ?,
                            use_playwright = ?, sync_mode = ?, sync_interval_hours = ?, ttl_hours = ?,
                            language_mode = ?, translation_style = ?, custom_prompt = ?, keep_original_terms = ?,
                            original_blob_sha256 = ?, last_synced_at = ?, updated_at = ?
                        WHERE id = ?
                        """,
                        (
                            target_shelf,
                            src["title"],
                            src.get("description", ""),
                            src.get("adapter_type", "auto"),
                            src.get("root_url"),
                            src.get("use_playwright", 0),
                            src.get("sync_mode", "on_demand"),
                            src.get("sync_interval_hours"),
                            src.get("ttl_hours", 168),
                            src.get("language_mode", "auto"),
                            src.get("translation_style", "academic"),
                            src.get("custom_prompt", ""),
                            src.get("keep_original_terms", 1),
                            src.get("original_blob_sha256"),
                            src.get("last_synced_at"),
                            utc_now(),
                            new_src_id,
                        ),
                    )
                else:  # copy
                    copied_sources += 1
                    is_copy = True
                    new_src_id = new_id()
            else:
                created_sources += 1
                id_taken = conn.execute("SELECT 1 FROM sources WHERE id = ?", (src["id"],)).fetchone() is not None
                new_src_id = new_id() if id_taken else src["id"]
                if id_taken:
                    is_copy = True

            if not existing or conflict_mode == "copy":
                now = utc_now()
                new_title = f"{src['title']} (导入副本)" if (existing and conflict_mode == "copy") else src["title"]
                conn.execute(
                    """
                    INSERT INTO sources(
                        id, scope, owner_id, shelf_id, title, description, source_type, adapter_type, root_url,
                        use_playwright, sync_mode, sync_interval_hours, ttl_hours, language_mode,
                        translation_style, custom_prompt, keep_original_terms, original_blob_sha256,
                        last_synced_at, sync_status, created_at, updated_at
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'idle', ?, ?)
                    """,
                    (
                        new_src_id,
                        target_scope,
                        target_owner,
                        target_shelf,
                        new_title,
                        src.get("description", ""),
                        src["source_type"],
                        src.get("adapter_type", "auto"),
                        src.get("root_url"),
                        src.get("use_playwright", 0),
                        src.get("sync_mode", "on_demand"),
                        src.get("sync_interval_hours"),
                        src.get("ttl_hours", 168),
                        src.get("language_mode", "auto"),
                        src.get("translation_style", "academic"),
                        src.get("custom_prompt", ""),
                        src.get("keep_original_terms", 1),
                        src.get("original_blob_sha256"),
                        src.get("last_synced_at"),
                        src.get("created_at", now),
                        now,
                    ),
                )

            source_id_map[src["id"]] = new_src_id
            imported_source_ids.append(new_src_id)

            for term in terms_by_src.get(src["id"], []):
                conn.execute(
                    """
                    INSERT OR IGNORE INTO source_terminology(id, source_id, source_term, target_term, note, created_at)
                    VALUES (?, ?, ?, ?, ?, ?)
                    """,
                    (new_id(), new_src_id, term["source_term"], term["target_term"], term.get("note", ""), term.get("created_at", utc_now())),
                )

            for ent in entries_by_src.get(src["id"], []):
                id_taken = conn.execute("SELECT 1 FROM entries WHERE id = ?", (ent["id"],)).fetchone() is not None
                new_ent_id = new_id() if (is_copy or id_taken) else ent["id"]
                entry_id_map[ent["id"]] = new_ent_id
                now = utc_now()
                conn.execute(
                    """
                    INSERT INTO entries(
                        id, source_id, slug, path, title, parent_entry_id, sort_order, source_url, status,
                        detected_language, etag, last_modified, content_hash, raw_blob_sha256, meta_json,
                        summary_md, summary_updated_at, fetched_at, created_at, updated_at
                    ) VALUES (?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        new_ent_id,
                        new_src_id,
                        ent["slug"],
                        ent["path"],
                        ent["title"],
                        ent.get("sort_order", 0),
                        ent.get("source_url"),
                        ent.get("status", "fetched"),
                        ent.get("detected_language"),
                        ent.get("etag"),
                        ent.get("last_modified"),
                        ent.get("content_hash"),
                        ent.get("raw_blob_sha256"),
                        ent.get("meta_json", "{}"),
                        ent.get("summary_md"),
                        ent.get("summary_updated_at"),
                        ent.get("fetched_at"),
                        ent.get("created_at", now),
                        now,
                    ),
                )
                imported_entries += 1

                for blk in blocks_by_entry.get(ent["id"], []):
                    b_taken = conn.execute("SELECT 1 FROM blocks WHERE id = ?", (blk["id"],)).fetchone() is not None
                    new_blk_id = new_id() if (is_copy or b_taken) else blk["id"]
                    block_id_map[blk["id"]] = new_blk_id
                    conn.execute(
                        """
                        INSERT INTO blocks(
                            id, entry_id, block_index, block_type, level, raw_text, meta_json,
                            content_hash, detected_language, needs_translation, blob_sha256, created_at, updated_at
                        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                        """,
                        (
                            new_blk_id,
                            new_ent_id,
                            blk["block_index"],
                            blk["block_type"],
                            blk.get("level", 0),
                            blk["raw_text"],
                            blk.get("meta_json", "{}"),
                            blk["content_hash"],
                            blk.get("detected_language", "unknown"),
                            blk.get("needs_translation", 0),
                            blk.get("blob_sha256"),
                            blk.get("created_at", now),
                            now,
                        ),
                    )
                    tr = tr_by_block.get(blk["id"])
                    if tr:
                        conn.execute(
                            """
                            INSERT OR REPLACE INTO block_translations(
                                id, block_id, source_content_hash, translated_text, model_used, style_used, edited_by_admin, updated_at
                            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                            """,
                            (
                                new_id(),
                                new_blk_id,
                                tr["source_content_hash"],
                                tr["translated_text"],
                                tr.get("model_used", ""),
                                tr.get("style_used", ""),
                                tr.get("edited_by_admin", 0),
                                tr.get("updated_at", now),
                            ),
                        )

                reindex_entry_fts(conn, new_ent_id)

        # 4. Restore personal data (mapped to importing user unless matching existing user in full restore)
        existing_user_ids = {r["id"] for r in conn.execute("SELECT id FROM users").fetchall()}

        def _target_uid(orig_uid: str | None) -> str:
            if user.is_admin and orig_uid and orig_uid in existing_user_ids:
                return orig_uid
            return user.id

        for ov in data.get("user_translation_overrides", []):
            nbid = block_id_map.get(ov["block_id"])
            if not nbid:
                continue
            conn.execute(
                """
                INSERT OR REPLACE INTO user_translation_overrides(id, user_id, block_id, translated_text, updated_at)
                VALUES (?, ?, ?, ?, ?)
                """,
                (new_id(), _target_uid(ov.get("user_id")), nbid, ov["translated_text"], ov.get("updated_at", utc_now())),
            )

        for pr in data.get("reading_progress", []):
            neid = entry_id_map.get(pr["entry_id"])
            if not neid:
                continue
            nbid = block_id_map.get(pr.get("last_block_id") or "")
            conn.execute(
                """
                INSERT OR REPLACE INTO reading_progress(user_id, entry_id, last_block_id, last_block_index, status, updated_at)
                VALUES (?, ?, ?, ?, ?, ?)
                """,
                (_target_uid(pr.get("user_id")), neid, nbid, pr.get("last_block_index", 0), pr.get("status", "unread"), pr.get("updated_at", utc_now())),
            )

        ann_id_map: dict[str, str] = {}
        for ann in data.get("annotations", []):
            neid = entry_id_map.get(ann["entry_id"])
            if not neid:
                continue
            nbid = block_id_map.get(ann.get("block_id") or "")
            new_aid = new_id()
            ann_id_map[ann["id"]] = new_aid
            conn.execute(
                """
                INSERT INTO annotations(
                    id, user_id, entry_id, block_id, side, quote_text, prefix_context, suffix_context,
                    start_offset, end_offset, color, note_md, is_orphaned, created_at, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    new_aid,
                    _target_uid(ann.get("user_id")),
                    neid,
                    nbid,
                    ann.get("side", "original"),
                    ann["quote_text"],
                    ann.get("prefix_context", ""),
                    ann.get("suffix_context", ""),
                    ann.get("start_offset", 0),
                    ann.get("end_offset", 0),
                    ann.get("color", "yellow"),
                    ann.get("note_md", ""),
                    ann.get("is_orphaned", 0),
                    ann.get("created_at", utc_now()),
                    ann.get("updated_at", utc_now()),
                ),
            )
            imported_annotations += 1

        tag_id_map: dict[str, str] = {}
        for tg in data.get("tags", []):
            uid = _target_uid(tg.get("user_id"))
            ex = conn.execute("SELECT id FROM tags WHERE user_id = ? AND name = ?", (uid, tg["name"])).fetchone()
            if ex:
                tag_id_map[tg["id"]] = ex["id"]
            else:
                ntid = new_id()
                conn.execute(
                    "INSERT INTO tags(id, user_id, name, color, created_at) VALUES (?, ?, ?, ?, ?)",
                    (ntid, uid, tg["name"], tg.get("color", "#6366f1"), tg.get("created_at", utc_now())),
                )
                tag_id_map[tg["id"]] = ntid

        for tl in data.get("tag_links", []):
            ntid = tag_id_map.get(tl["tag_id"])
            if not ntid:
                continue
            ttype = tl["target_type"]
            mapped_target = (
                source_id_map.get(tl["target_id"])
                if ttype == "source"
                else entry_id_map.get(tl["target_id"])
                if ttype == "entry"
                else ann_id_map.get(tl["target_id"])
            )
            if mapped_target:
                conn.execute(
                    "INSERT OR IGNORE INTO tag_links(tag_id, target_type, target_id, created_at) VALUES (?, ?, ?, ?)",
                    (ntid, ttype, mapped_target, tl.get("created_at", utc_now())),
                )

        for bm in data.get("bookmarks", []):
            ttype = bm["target_type"]
            mapped_target = source_id_map.get(bm["target_id"]) if ttype == "source" else entry_id_map.get(bm["target_id"])
            if mapped_target:
                conn.execute(
                    "INSERT OR IGNORE INTO bookmarks(id, user_id, target_type, target_id, created_at) VALUES (?, ?, ?, ?, ?)",
                    (new_id(), _target_uid(bm.get("user_id")), ttype, mapped_target, bm.get("created_at", utc_now())),
                )

    return {
        "imported_source_ids": imported_source_ids,
        "created_sources": created_sources,
        "overwritten_sources": overwritten_sources,
        "copied_sources": copied_sources,
        "skipped_sources": skipped_sources,
        "imported_entries": imported_entries,
        "imported_annotations": imported_annotations,
        "restored_blobs": len(blob_files),
    }


def _render_block_markdown(block: sqlite3.Row, text: str) -> str:
    btype = block["block_type"]
    if btype == "heading":
        lvl = max(1, min(6, int(block["level"] or 2)))
        return f"{'#' * lvl} {text}"
    if btype == "code":
        meta = json.loads(block["meta_json"] or "{}")
        lang = meta.get("language", "")
        return f"```{lang}\n{block['raw_text']}\n```"
    if btype == "math":
        return f"$$\n{block['raw_text']}\n$$"
    if btype == "blockquote":
        return "\n".join(f"> {ln}" for ln in text.splitlines())
    if btype == "image":
        meta = json.loads(block["meta_json"] or "{}")
        return f"![{meta.get('alt', text)}]({meta.get('src', '')})"
    if btype == "hr":
        return "---"
    return text


def export_entry_markdown(
    user: CurrentUser,
    entry_id: str,
    mode: str = "bilingual",  # bilingual | original | translated
) -> tuple[str, str]:
    with get_db() as conn:
        entry, source = assert_can_view_entry(conn, entry_id, user)
        blocks = conn.execute(
            """
            SELECT b.*, COALESCE(uo.translated_text, bt.translated_text) AS translated_text
            FROM blocks b
            LEFT JOIN block_translations bt ON bt.block_id = b.id
            LEFT JOIN user_translation_overrides uo ON uo.block_id = b.id AND uo.user_id = ?
            WHERE b.entry_id = ?
            ORDER BY b.block_index ASC
            """,
            (user.id, entry_id),
        ).fetchall()

    parts = [f"# {entry['title']}", ""]
    meta_line = f"> 来源书源：{source['title']}"
    if entry["source_url"]:
        meta_line += f" | 原文链接：{entry['source_url']}"
    parts.append(meta_line)
    parts.append("")

    for b in blocks:
        orig = b["raw_text"]
        trans = b["translated_text"]
        if b["block_type"] in ("code", "math", "image", "hr"):
            parts.append(_render_block_markdown(b, orig))
            parts.append("")
            continue

        if mode == "original":
            parts.append(_render_block_markdown(b, orig))
            parts.append("")
        elif mode == "translated":
            parts.append(_render_block_markdown(b, trans or orig))
            parts.append("")
        else:  # bilingual
            parts.append(_render_block_markdown(b, orig))
            if trans:
                parts.append("")
                if b["block_type"] == "heading":
                    lvl = max(1, min(6, int(b["level"] or 2)))
                    parts.append(f"{'#' * lvl} {trans}")
                else:
                    parts.append("\n".join(f"> {ln}" for ln in trans.splitlines()))
            parts.append("")

    filename = f"{entry['slug']}-{mode}.md"
    return "\n".join(parts).strip() + "\n", filename


def export_source_markdown_zip(
    user: CurrentUser,
    source_id: str,
    mode: str = "bilingual",
) -> tuple[bytes, str]:
    with get_db() as conn:
        source = assert_can_view_source(conn, source_id, user)
        entries = conn.execute(
            "SELECT id, path, title, status FROM entries WHERE source_id = ? ORDER BY sort_order ASC",
            (source_id,),
        ).fetchall()

    buf = io.BytesIO()
    index_lines = [f"# {source['title']}（{mode} 导出）", ""]
    with zipfile.ZipFile(buf, mode="w", compression=zipfile.ZIP_DEFLATED) as zf:
        for idx, ent in enumerate(entries, start=1):
            md_text, _ = export_entry_markdown(user, ent["id"], mode=mode)
            rel_path = ent["path"].strip("/")
            if not rel_path.endswith(".md"):
                rel_path = f"{rel_path}.md"
            zf.writestr(rel_path, md_text)
            index_lines.append(f"{idx}. [{ent['title']}]({rel_path})")
        zf.writestr("INDEX.md", "\n".join(index_lines) + "\n")

    safe_title = "".join(ch if ch.isalnum() or ch in "._-" else "_" for ch in source["title"][:40])
    return buf.getvalue(), f"{safe_title}-{mode}-markdown.zip"
