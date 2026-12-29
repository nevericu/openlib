from __future__ import annotations

import asyncio
import hashlib
import io
import json
import os
import tarfile
import zipfile
from pathlib import Path

from backend.db.connection import ensure_personal_default_shelf, get_db, new_id, utc_now
from backend.services.blobs import save_blob
from backend.services.crawler.sync import upsert_entry_blocks_preserving_state
from backend.services.language import refine_entry_block_languages
from backend.services.parser import (
    ParsedEntryDraft,
    parse_markdown_to_blocks,
    parse_pdf_bytes_to_entries,
    parse_text_to_blocks,
    slugify,
)
from backend.services.rag import embed_blocks_for_entry

SUPPORTED_DOC_EXTS = {".md", ".markdown", ".txt", ".pdf"}
SUPPORTED_ARCHIVE_EXTS = {".zip", ".tar.gz", ".tgz"}


def _decode_text_bytes(raw: bytes) -> str:
    for enc in ("utf-8-sig", "utf-8", "gb18030", "gbk", "latin-1"):
        try:
            return raw.decode(enc)
        except UnicodeDecodeError:
            continue
    return raw.decode("utf-8", errors="replace")


def _safe_rel_path(member_name: str) -> str | None:
    norm = os.path.normpath(member_name.replace("\\", "/")).lstrip("/")
    if not norm or norm.startswith("..") or "/../" in f"/{norm}/":
        return None
    parts = [p for p in norm.split("/") if p and p != "."]
    if not parts:
        return None
    if any(p.startswith(".") or p == "__MACOSX" for p in parts):
        return None
    return "/".join(parts)


def _extract_archive_files(filename: str, data: bytes) -> list[tuple[str, bytes]]:
    lower = filename.lower()
    files: list[tuple[str, bytes]] = []
    if lower.endswith(".zip"):
        with zipfile.ZipFile(io.BytesIO(data)) as zf:
            for info in sorted(zf.infolist(), key=lambda x: x.filename):
                if info.is_dir():
                    continue
                rel = _safe_rel_path(info.filename)
                if not rel:
                    continue
                ext = Path(rel).suffix.lower()
                if ext in SUPPORTED_DOC_EXTS:
                    files.append((rel, zf.read(info)))
    elif lower.endswith((".tar.gz", ".tgz")):
        with tarfile.open(fileobj=io.BytesIO(data), mode="r:gz") as tf:
            for member in sorted(tf.getmembers(), key=lambda x: x.name):
                if not member.isfile():
                    continue
                rel = _safe_rel_path(member.name)
                if not rel:
                    continue
                ext = Path(rel).suffix.lower()
                if ext in SUPPORTED_DOC_EXTS:
                    fobj = tf.extractfile(member)
                    if fobj:
                        files.append((rel, fobj.read()))
    else:
        raise ValueError("不支持的压缩包格式，请上传 .zip 或 .tar.gz / .tgz 文件")
    return files


def _parse_single_document(
    rel_path: str,
    raw_bytes: bytes,
    pdf_split_mode: str = "auto_toc",
    pdf_chunk_pages: int = 20,
) -> tuple[list[tuple[ParsedEntryDraft, bytes | None]], bool]:
    """Return list of (ParsedEntryDraft, optional_raw_pdf_bytes) and scanned_warning flag."""
    p = Path(rel_path)
    ext = p.suffix.lower()
    stem = p.stem or "Untitled"

    if ext == ".pdf":
        prefix = str(p.with_suffix("")).replace("\\", "/")
        entries, is_scanned = parse_pdf_bytes_to_entries(
            raw_bytes,
            base_title=stem,
            split_mode=pdf_split_mode,
            chunk_pages=pdf_chunk_pages,
            path_prefix=prefix,
        )
        return [(e, raw_bytes) for e in entries], is_scanned

    text = _decode_text_bytes(raw_bytes)
    if ext in (".md", ".markdown"):
        blocks = parse_markdown_to_blocks(text)
        # Extract H1 as nicer title if present
        title = stem
        for b in blocks[:3]:
            if b.block_type == "heading" and b.level == 1:
                title = b.raw_text
                break
    elif ext == ".txt":
        blocks = parse_text_to_blocks(text)
        title = stem
    else:
        raise ValueError(f"不支持的文件格式：{ext}")

    entry = ParsedEntryDraft(
        path=rel_path,
        slug=slugify(stem),
        title=title,
        blocks=blocks,
        meta={"source_ext": ext},
    )
    return [(entry, None)], False


async def ingest_offline_upload(
    *,
    filename: str,
    data: bytes,
    user_id: str,
    scope: str = "personal",
    shelf_id: str | None = None,
    title: str | None = None,
    description: str = "",
    language_mode: str = "auto",
    translation_style: str = "academic",
    custom_prompt: str = "",
    keep_original_terms: bool = True,
    pdf_split_mode: str = "auto_toc",
    pdf_chunk_pages: int = 20,
    existing_source_id: str | None = None,
    schedule_embeddings: bool = True,
) -> dict:
    lower = filename.lower()
    is_archive = lower.endswith((".zip", ".tar.gz", ".tgz"))
    if is_archive:
        raw_files = _extract_archive_files(filename, data)
        if not raw_files:
            raise ValueError("压缩包中未发现可解析的 PDF / MD / TXT 文档")
        adapter_type = "archive"
    else:
        ext = Path(filename).suffix.lower()
        if ext not in SUPPORTED_DOC_EXTS:
            raise ValueError("仅支持上传 PDF、MD、TXT 以及包含它们的 .zip / .tar.gz 压缩包")
        raw_files = [(Path(filename).name, data)]
        adapter_type = {".pdf": "pdf", ".md": "markdown", ".markdown": "markdown", ".txt": "text"}[ext]

    parsed_items: list[tuple[ParsedEntryDraft, bytes | None]] = []
    scanned_pdfs: list[str] = []

    for rel_path, file_bytes in raw_files:
        items, is_scanned = _parse_single_document(
            rel_path,
            file_bytes,
            pdf_split_mode=pdf_split_mode,
            pdf_chunk_pages=pdf_chunk_pages,
        )
        if is_scanned:
            scanned_pdfs.append(rel_path)
        parsed_items.extend(items)

    now = utc_now()
    entry_ids_created_or_updated: list[str] = []
    entry_ids_needing_embeddings: list[str] = []
    preserved_total = 0
    changed_total = 0

    if existing_source_id:
        from backend.services.translator import translation_manager

        await translation_manager.cancel_source(existing_source_id)

    with get_db() as conn:
        orig_blob_sha = save_blob(conn, data, original_filename=filename)

        if existing_source_id:
            source = conn.execute("SELECT * FROM sources WHERE id = ?", (existing_source_id,)).fetchone()
            if not source:
                raise ValueError("目标书源不存在")
            source_id = existing_source_id
            effective_lang_mode = source["language_mode"]
            conn.execute(
                "UPDATE sources SET original_blob_sha256 = ?, last_synced_at = ?, updated_at = ? WHERE id = ?",
                (orig_blob_sha, now, now, source_id),
            )
        else:
            if not shelf_id:
                if scope == "public":
                    pub = conn.execute("SELECT id FROM shelves WHERE scope = 'public' AND is_default = 1").fetchone()
                    shelf_id = pub["id"] if pub else None
                else:
                    shelf_id = ensure_personal_default_shelf(conn, user_id)

            source_id = new_id()
            source_title = (title or "").strip() or Path(filename).stem
            if source_title.lower().endswith(".tar"):
                source_title = source_title[:-4]
            effective_lang_mode = language_mode
            conn.execute(
                """
                INSERT INTO sources(
                    id, scope, owner_id, shelf_id, title, description, source_type, adapter_type,
                    sync_mode, language_mode, translation_style, custom_prompt, keep_original_terms,
                    original_blob_sha256, last_synced_at, sync_status, created_at, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, 'offline', ?, 'full', ?, ?, ?, ?, ?, ?, 'idle', ?, ?)
                """,
                (
                    source_id,
                    scope,
                    None if scope == "public" else user_id,
                    shelf_id,
                    source_title,
                    description,
                    adapter_type,
                    language_mode,
                    translation_style,
                    custom_prompt,
                    1 if keep_original_terms else 0,
                    orig_blob_sha,
                    now,
                    now,
                    now,
                ),
            )

        # Upsert entries by path so incremental re-upload preserves unchanged translations & annotations!
        for sort_idx, (draft, raw_pdf_bytes) in enumerate(parsed_items):
            raw_pdf_sha = save_blob(conn, raw_pdf_bytes, mime_type="application/pdf", original_filename=f"{draft.slug}.pdf") if raw_pdf_bytes else None
            entry_hash = hashlib.sha256(
                "\n".join(b.content_hash for b in draft.blocks).encode("utf-8")
            ).hexdigest()

            existing_entry = conn.execute(
                "SELECT id, content_hash FROM entries WHERE source_id = ? AND path = ?",
                (source_id, draft.path),
            ).fetchone()
            if existing_entry:
                entry_id = existing_entry["id"]
                existing_blk_cnt = conn.execute(
                    "SELECT COUNT(*) FROM blocks WHERE entry_id = ?",
                    (entry_id,),
                ).fetchone()[0]
                conn.execute(
                    """
                    UPDATE entries
                    SET title = ?, sort_order = ?, status = 'fetched', content_hash = ?,
                        raw_blob_sha256 = COALESCE(?, raw_blob_sha256), meta_json = ?,
                        fetched_at = ?, updated_at = ?
                    WHERE id = ?
                    """,
                    (
                        draft.title,
                        sort_idx,
                        entry_hash,
                        raw_pdf_sha,
                        json.dumps(draft.meta, ensure_ascii=False),
                        now,
                        now,
                        entry_id,
                    ),
                )
                if existing_entry["content_hash"] == entry_hash and existing_blk_cnt == len(draft.blocks):
                    preserved_total += existing_blk_cnt
                    entry_ids_created_or_updated.append(entry_id)
                    continue
            else:
                entry_id = new_id()
                conn.execute(
                    """
                    INSERT INTO entries(
                        id, source_id, slug, path, title, sort_order, status, content_hash,
                        raw_blob_sha256, meta_json, fetched_at, created_at, updated_at
                    ) VALUES (?, ?, ?, ?, ?, ?, 'fetched', ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        entry_id,
                        source_id,
                        draft.slug,
                        draft.path,
                        draft.title,
                        sort_idx,
                        entry_hash,
                        raw_pdf_sha,
                        json.dumps(draft.meta, ensure_ascii=False),
                        now,
                        now,
                        now,
                    ),
                )

            changed_ids: list[str] = []
            p_cnt, c_cnt = upsert_entry_blocks_preserving_state(
                conn, entry_id, draft.blocks, changed_block_ids_out=changed_ids
            )
            preserved_total += p_cnt
            changed_total += c_cnt
            if p_cnt > 0:
                await refine_entry_block_languages(
                    conn,
                    entry_id,
                    effective_lang_mode,
                    user_id=user_id,
                    only_block_ids=set(changed_ids),
                )
            else:
                await refine_entry_block_languages(conn, entry_id, effective_lang_mode, user_id=user_id)
            entry_ids_created_or_updated.append(entry_id)
            if c_cnt > 0:
                entry_ids_needing_embeddings.append(entry_id)

        source_row = conn.execute("SELECT * FROM sources WHERE id = ?", (source_id,)).fetchone()

    if schedule_embeddings:
        for eid in entry_ids_needing_embeddings:
            asyncio.create_task(embed_blocks_for_entry(eid, user_id=user_id, content_kinds=("original",)))

    return {
        "source": dict(source_row),
        "entry_count": len(entry_ids_created_or_updated),
        "preserved_blocks": preserved_total,
        "changed_blocks": changed_total,
        "scanned_pdfs": scanned_pdfs,
    }
