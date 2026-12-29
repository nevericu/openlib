from __future__ import annotations

import asyncio
import hashlib
import json
import mimetypes
import re
import sqlite3
from dataclasses import dataclass
from pathlib import Path

from backend.auth.deps import CurrentUser
from backend.config import settings
from backend.db.connection import ensure_personal_default_shelf, get_db, new_id, utc_now
from backend.services.blobs import save_blob
from backend.services.crawler.sync import upsert_entry_blocks_preserving_state
from backend.services.language import refine_entry_block_languages
from backend.services.parser import parse_markdown_to_blocks, slugify
from backend.services.rag import embed_blocks_for_entry

GUIDE_ADAPTER_TYPE = "guide"
GUIDE_SOURCE_TITLE = "OpenLib 使用指南"
GUIDE_SOURCE_DESCRIPTION = (
    "OpenLib 官方内置使用指南示例书源，包含完整功能说明与真实系统截图，"
    "可用于体验目录浏览、全文与语义检索、划词批注以及 AI 知识问答。"
)

ALLOWED_ASSET_EXTS = {".png", ".jpg", ".jpeg", ".webp", ".gif", ".svg"}

_CHAPTER_FILE_RE = re.compile(r"^(\d+)-(.+)\.md$")
_HEADING_RE = re.compile(r"^(#{1,3})\s+(.+?)\s*#*$")
_FENCE_RE = re.compile(r"^(`{3,}|~{3,})")
_ASSET_IMG_RE = re.compile(r"(!\[[^\]]*\]\()\.\./assets/([^)\s]+)(\))")
_CHAPTER_LINK_RE = re.compile(r"(\[[^\]]+\]\()(?:\./)?(\d+-[a-zA-Z0-9_-]+)\.md(#[^)\s]+)?(\))")


@dataclass
class GuideHeading:
    id: str
    text: str
    level: int


@dataclass
class GuideChapter:
    slug: str
    order: int
    title: str
    summary: str
    headings: list[GuideHeading]
    raw_md: str
    import_md: str
    body_md: str
    file_path: Path


def heading_anchor_id(text: str, seen: dict[str, int]) -> str:
    clean = re.sub(r"[`*_~\[\]()]", "", text).strip()
    base = slugify(clean) or "section"
    count = seen.get(base, 0) + 1
    seen[base] = count
    return base if count == 1 else f"{base}-{count}"


def _strip_md_inline(text: str) -> str:
    s = re.sub(r"!\[[^\]]*\]\([^)]+\)", "", text)
    s = re.sub(r"\[([^\]]+)\]\([^)]+\)", r"\1", s)
    s = re.sub(r"[`*_~]", "", s)
    return re.sub(r"\s+", " ", s).strip()


def _parse_chapter_file(path: Path, order: int) -> GuideChapter:
    raw_md = path.read_text(encoding="utf-8")
    lines = raw_md.replace("\r\n", "\n").replace("\r", "\n").split("\n")

    title = path.stem
    title_line_idx: int | None = None
    summary = ""
    headings: list[GuideHeading] = []
    seen_anchors: dict[str, int] = {}

    in_fence = False
    para_buf: list[str] = []

    def _flush_summary_candidate() -> None:
        nonlocal summary
        if summary or not para_buf:
            para_buf.clear()
            return
        candidate = _strip_md_inline(" ".join(para_buf))
        para_buf.clear()
        if candidate:
            summary = candidate[:160] + ("…" if len(candidate) > 160 else "")

    for idx, line in enumerate(lines):
        stripped = line.strip()
        if _FENCE_RE.match(stripped):
            _flush_summary_candidate()
            in_fence = not in_fence
            continue
        if in_fence:
            continue

        hm = _HEADING_RE.match(stripped)
        if hm:
            _flush_summary_candidate()
            lvl = len(hm.group(1))
            htext = hm.group(2).strip()
            if lvl == 1 and title_line_idx is None:
                title = htext
                title_line_idx = idx
            elif lvl in (2, 3):
                headings.append(
                    GuideHeading(
                        id=heading_anchor_id(htext, seen_anchors),
                        text=_strip_md_inline(htext),
                        level=lvl,
                    )
                )
            continue

        if not stripped:
            _flush_summary_candidate()
            continue

        if not summary:
            if stripped.startswith(("![", ">", "|", "-", "*", "+", "---")):
                continue
            para_buf.append(stripped)

    _flush_summary_candidate()

    # Remove the top H1 from body_md/import_md since the header & entry title already show it
    body_lines = list(lines)
    if title_line_idx is not None:
        del body_lines[title_line_idx]
        while body_lines and not body_lines[0].strip():
            del body_lines[0]
    import_md = "\n".join(body_lines)
    body_md = _ASSET_IMG_RE.sub(r"\1/api/guide/assets/\2\3", import_md)
    body_md = _CHAPTER_LINK_RE.sub(
        lambda m: f"{m.group(1)}/guide/{m.group(2)}{m.group(3) or ''}{m.group(4)}",
        body_md,
    )

    return GuideChapter(
        slug=path.stem,
        order=order,
        title=title,
        summary=summary,
        headings=headings,
        raw_md=raw_md,
        import_md=import_md,
        body_md=body_md,
        file_path=path,
    )


def load_guide_chapters() -> list[GuideChapter]:
    guide_dir = settings.docs_dir / "guide"
    if not guide_dir.exists() or not guide_dir.is_dir():
        return []

    matched: list[tuple[int, Path]] = []
    for p in sorted(guide_dir.iterdir(), key=lambda x: x.name):
        if not p.is_file():
            continue
        m = _CHAPTER_FILE_RE.match(p.name)
        if m:
            matched.append((int(m.group(1)), p))

    matched.sort(key=lambda item: (item[0], item[1].name))
    return [_parse_chapter_file(path, order) for order, path in matched]


def resolve_guide_asset_path(asset_rel_path: str) -> Path | None:
    assets_root = (settings.docs_dir / "assets").resolve()
    if not assets_root.exists():
        return None
    norm = asset_rel_path.lstrip("/").replace("\\", "/")
    if not norm or ".." in Path(norm).parts:
        return None
    candidate = (assets_root / norm).resolve()
    if not candidate.is_relative_to(assets_root):
        return None
    if not candidate.exists() or not candidate.is_file():
        return None
    if candidate.suffix.lower() not in ALLOWED_ASSET_EXTS:
        return None
    return candidate


def get_sample_guide_status(conn: sqlite3.Connection, user: CurrentUser) -> dict:
    personal = conn.execute(
        """
        SELECT id FROM sources
        WHERE scope = 'personal' AND owner_id = ? AND source_type = 'offline' AND adapter_type = ?
        ORDER BY updated_at DESC LIMIT 1
        """,
        (user.id, GUIDE_ADAPTER_TYPE),
    ).fetchone()
    public = conn.execute(
        """
        SELECT id FROM sources
        WHERE scope = 'public' AND source_type = 'offline' AND adapter_type = ?
        ORDER BY updated_at DESC LIMIT 1
        """,
        (GUIDE_ADAPTER_TYPE,),
    ).fetchone()
    return {
        "personal_source_id": personal["id"] if personal else None,
        "public_source_id": public["id"] if public else None,
    }


def _find_existing_sample_source(
    conn: sqlite3.Connection,
    scope: str,
    user_id: str,
) -> sqlite3.Row | None:
    if scope == "public":
        return conn.execute(
            """
            SELECT * FROM sources
            WHERE scope = 'public' AND source_type = 'offline' AND adapter_type = ?
            ORDER BY updated_at DESC LIMIT 1
            """,
            (GUIDE_ADAPTER_TYPE,),
        ).fetchone()
    return conn.execute(
        """
        SELECT * FROM sources
        WHERE scope = 'personal' AND owner_id = ? AND source_type = 'offline' AND adapter_type = ?
        ORDER BY updated_at DESC LIMIT 1
        """,
        (user_id, GUIDE_ADAPTER_TYPE),
    ).fetchone()


async def import_sample_guide_source(
    *,
    user: CurrentUser,
    scope: str = "personal",
    shelf_id: str | None = None,
    schedule_embeddings: bool = True,
) -> dict:
    if scope not in ("personal", "public"):
        raise ValueError("空间参数无效，仅支持 personal 或 public")
    if scope == "public" and not user.is_admin:
        raise PermissionError("仅管理员可将示例使用指南导入公共书库")

    chapters = load_guide_chapters()
    if not chapters:
        raise ValueError("未找到内置使用指南 Markdown 文件")

    now = utc_now()
    entry_ids_needing_embeddings: list[str] = []
    preserved_total = 0
    changed_total = 0
    first_entry_id: str | None = None

    with get_db() as conn:
        existing_source = _find_existing_sample_source(conn, scope, user.id)
        updated_existing = existing_source is not None

        if existing_source:
            source_id = existing_source["id"]
            if shelf_id:
                conn.execute(
                    "UPDATE sources SET shelf_id = ?, title = ?, description = ?, last_synced_at = ?, updated_at = ? WHERE id = ?",
                    (shelf_id, GUIDE_SOURCE_TITLE, GUIDE_SOURCE_DESCRIPTION, now, now, source_id),
                )
            else:
                conn.execute(
                    "UPDATE sources SET title = ?, description = ?, last_synced_at = ?, updated_at = ? WHERE id = ?",
                    (GUIDE_SOURCE_TITLE, GUIDE_SOURCE_DESCRIPTION, now, now, source_id),
                )
        else:
            target_shelf_id = shelf_id
            if target_shelf_id:
                sh = conn.execute("SELECT id, scope, owner_id FROM shelves WHERE id = ?", (target_shelf_id,)).fetchone()
                if not sh or sh["scope"] != scope or (scope == "personal" and sh["owner_id"] != user.id):
                    target_shelf_id = None
            if not target_shelf_id:
                if scope == "public":
                    pub = conn.execute("SELECT id FROM shelves WHERE scope = 'public' AND is_default = 1").fetchone()
                    target_shelf_id = pub["id"] if pub else None
                else:
                    target_shelf_id = ensure_personal_default_shelf(conn, user.id)

            source_id = new_id()
            conn.execute(
                """
                INSERT INTO sources(
                    id, scope, owner_id, shelf_id, title, description, source_type, adapter_type,
                    sync_mode, language_mode, translation_style, custom_prompt, keep_original_terms,
                    last_synced_at, sync_status, created_at, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, 'offline', ?, 'full', 'modern_zh', 'technical', '', 1, ?, 'idle', ?, ?)
                """,
                (
                    source_id,
                    scope,
                    None if scope == "public" else user.id,
                    target_shelf_id,
                    GUIDE_SOURCE_TITLE,
                    GUIDE_SOURCE_DESCRIPTION,
                    GUIDE_ADAPTER_TYPE,
                    now,
                    now,
                    now,
                ),
            )

        # Pass 1: ensure every guide chapter has a stable entry row so cross-chapter links can resolve
        slug_to_entry_id: dict[str, str] = {}
        for sort_idx, ch in enumerate(chapters):
            entry_path = f"guide/{ch.slug}.md"
            entry_title = f"{ch.order:02d} · {ch.title}"
            existing_entry = conn.execute(
                "SELECT id FROM entries WHERE source_id = ? AND path = ?",
                (source_id, entry_path),
            ).fetchone()
            if existing_entry:
                eid = existing_entry["id"]
                conn.execute(
                    "UPDATE entries SET title = ?, sort_order = ?, status = 'fetched', fetched_at = ?, updated_at = ? WHERE id = ?",
                    (entry_title, sort_idx, now, now, eid),
                )
            else:
                eid = new_id()
                conn.execute(
                    """
                    INSERT INTO entries(
                        id, source_id, slug, path, title, sort_order, status,
                        meta_json, fetched_at, created_at, updated_at
                    ) VALUES (?, ?, ?, ?, ?, ?, 'fetched', ?, ?, ?, ?)
                    """,
                    (
                        eid,
                        source_id,
                        ch.slug,
                        entry_path,
                        entry_title,
                        sort_idx,
                        json.dumps({"guide_slug": ch.slug}, ensure_ascii=False),
                        now,
                        now,
                        now,
                    ),
                )
            slug_to_entry_id[ch.slug] = eid
            if first_entry_id is None:
                first_entry_id = eid

        # Pass 2: parse Markdown blocks, localize guide screenshots into blobs, rewrite cross-chapter links
        def _rewrite_chapter_link(m: re.Match[str]) -> str:
            target_slug = m.group(2)
            target_eid = slug_to_entry_id.get(target_slug)
            if not target_eid:
                return m.group(0)
            return f"{m.group(1)}smartlibrary://entry/{target_eid}{m.group(4)}"

        for ch in chapters:
            eid = slug_to_entry_id[ch.slug]
            blocks = parse_markdown_to_blocks(ch.import_md)
            for blk in blocks:
                if blk.block_type == "image":
                    src = str(blk.meta.get("src") or "")
                    if src.startswith("../assets/"):
                        rel = src[len("../assets/") :]
                        asset_path = resolve_guide_asset_path(rel)
                        if asset_path is not None:
                            raw_bytes = asset_path.read_bytes()
                            mime, _ = mimetypes.guess_type(asset_path.name)
                            sha = save_blob(
                                conn,
                                raw_bytes,
                                mime_type=mime,
                                original_filename=asset_path.name,
                            )
                            blk.blob_sha256 = sha
                            blk.meta["src"] = f"/api/blobs/{sha}"
                elif blk.block_type not in ("code", "math", "hr"):
                    if ".md" in blk.raw_text:
                        blk.raw_text = _CHAPTER_LINK_RE.sub(_rewrite_chapter_link, blk.raw_text)

            entry_hash = hashlib.sha256(
                "\n".join(f"{b.content_hash}:{b.blob_sha256 or ''}" for b in blocks).encode("utf-8")
            ).hexdigest()

            changed_ids: list[str] = []
            p_cnt, c_cnt = upsert_entry_blocks_preserving_state(
                conn, eid, blocks, changed_block_ids_out=changed_ids
            )
            preserved_total += p_cnt
            changed_total += c_cnt

            conn.execute(
                "UPDATE entries SET content_hash = ?, detected_language = 'modern_zh', updated_at = ? WHERE id = ?",
                (entry_hash, now, eid),
            )
            if p_cnt > 0:
                await refine_entry_block_languages(
                    conn, eid, "modern_zh", user_id=user.id, only_block_ids=set(changed_ids)
                )
            else:
                await refine_entry_block_languages(conn, eid, "modern_zh", user_id=user.id)

            if c_cnt > 0:
                entry_ids_needing_embeddings.append(eid)

        source_row = conn.execute("SELECT * FROM sources WHERE id = ?", (source_id,)).fetchone()

    if schedule_embeddings:
        for eid in entry_ids_needing_embeddings:
            asyncio.create_task(embed_blocks_for_entry(eid, user_id=user.id, content_kinds=("original",)))

    return {
        "source": dict(source_row),
        "entry_count": len(chapters),
        "first_entry_id": first_entry_id,
        "updated": updated_existing,
        "preserved_blocks": preserved_total,
        "changed_blocks": changed_total,
    }
