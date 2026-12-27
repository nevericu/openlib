from __future__ import annotations

import asyncio
import logging
import sqlite3
from typing import Any, AsyncIterator

from backend.auth.deps import CurrentUser
from backend.db.connection import get_db, new_id, utc_now
from backend.services.annotations import reanchor_entry_annotations
from backend.services.llm import chat_complete, chat_stream, resolve_model_config
from backend.services.rag import embed_single_block_translation, upsert_block_translation_fts

logger = logging.getLogger(__name__)

STYLE_PROMPTS: dict[str, str] = {
    "academic": (
        "译文风格为严谨流畅的现代汉语学术白话文：忠实于原意与论证逻辑，句式自然易读，避免生硬机翻腔。"
    ),
    "technical": (
        "译文风格为清晰准确的技术文档现代汉语：准确传达 API、架构与工程语义，保留代码标识符、命令行与专有名词原样。"
    ),
    "classical": (
        "原文为文言文或古籍文献，请将其准确意译为通顺、雅致且忠于古义的现代汉语白话文，必要时补足省略的主语与逻辑衔接。"
    ),
}


def build_translation_system_prompt(
    source_row: sqlite3.Row,
    block_lang: str,
    terminology: list[sqlite3.Row],
) -> str:
    style = source_row["translation_style"] or "academic"
    parts = [
        "你是 SmartLibrary 的专业双语翻译引擎，负责将英文或文言文内容块翻译为现代汉语白话文。",
    ]
    if block_lang == "classical_zh" and style != "custom":
        parts.append(STYLE_PROMPTS["classical"])
    elif style in STYLE_PROMPTS:
        parts.append(STYLE_PROMPTS[style])

    if source_row["custom_prompt"]:
        parts.append(f"附加风格要求：{source_row['custom_prompt']}")

    if source_row["keep_original_terms"]:
        parts.append("对于首次出现的关键专业术语、哲学概念或核心古文词，可在译文后用括号保留原词，例如「先验（transcendental）」。")

    if terminology:
        terms_lines = [
            f"- {t['source_term']} => {t['target_term']}" + (f"（{t['note']}）" if t["note"] else "")
            for t in terminology
        ]
        parts.append("必须严格遵循以下书源术语对照表：\n" + "\n".join(terms_lines))

    parts.append(
        "格式要求：\n"
        "1. 保留原有的 Markdown 行内格式（加粗、斜体、行内代码 `...`、LaTeX 公式 $...$、列表符号、表格列数以及链接 `[文本](目标)` 中的目标地址不变）。\n"
        "2. 只输出翻译后的现代汉语正文，不要添加「译文：」前缀、解释性旁白或多余引号。"
    )
    return "\n\n".join(parts)


async def translate_block_once(
    block_id: str,
    user_id: str | None = None,
    force: bool = False,
) -> dict[str, Any]:
    with get_db() as conn:
        row = conn.execute(
            """
            SELECT b.*, e.source_id, e.title AS entry_title,
                   bt.translated_text AS cached_text, bt.source_content_hash AS cached_hash
            FROM blocks b
            JOIN entries e ON e.id = b.entry_id
            LEFT JOIN block_translations bt ON bt.block_id = b.id
            WHERE b.id = ?
            """,
            (block_id,),
        ).fetchone()
        if not row:
            raise ValueError("内容块不存在")
        if not force and row["cached_text"] and row["cached_hash"] == row["content_hash"]:
            return {"block_id": block_id, "translated_text": row["cached_text"], "cached": True}

        source = conn.execute("SELECT * FROM sources WHERE id = ?", (row["source_id"],)).fetchone()
        terms = conn.execute(
            "SELECT source_term, target_term, note FROM source_terminology WHERE source_id = ?",
            (row["source_id"],),
        ).fetchall()
        cfg = resolve_model_config(conn, "translation", user_id)

    sys_prompt = build_translation_system_prompt(source, row["detected_language"], terms)
    translated = await chat_complete(
        cfg,
        messages=[
            {"role": "system", "content": sys_prompt},
            {"role": "user", "content": row["raw_text"]},
        ],
        temperature=0.15,
    )

    now = utc_now()
    with get_db() as conn:
        conn.execute(
            """
            INSERT INTO block_translations(id, block_id, source_content_hash, translated_text, model_used, style_used, edited_by_admin, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, 0, ?)
            ON CONFLICT(block_id) DO UPDATE SET
                source_content_hash = excluded.source_content_hash,
                translated_text = excluded.translated_text,
                model_used = excluded.model_used,
                style_used = excluded.style_used,
                edited_by_admin = 0,
                updated_at = excluded.updated_at
            """,
            (new_id(), block_id, row["content_hash"], translated, cfg.model, source["translation_style"], now),
        )
        upsert_block_translation_fts(conn, block_id, translated)
        reanchor_entry_annotations(conn, row["entry_id"], side="translated", only_block_ids={block_id})

    asyncio.create_task(embed_single_block_translation(block_id, user_id=user_id))
    return {"block_id": block_id, "translated_text": translated, "cached": False}


async def stream_entry_translations(
    entry_id: str,
    user: CurrentUser,
    force: bool = False,
) -> AsyncIterator[dict[str, Any]]:
    """Stream translations block-by-block over SSE, skipping cached blocks unless force=True."""
    with get_db() as conn:
        entry = conn.execute("SELECT * FROM entries WHERE id = ?", (entry_id,)).fetchone()
        if not entry:
            yield {"event": "error", "data": {"message": "条目不存在"}}
            return
        source = conn.execute("SELECT * FROM sources WHERE id = ?", (entry["source_id"],)).fetchone()
        terms = conn.execute(
            "SELECT source_term, target_term, note FROM source_terminology WHERE source_id = ?",
            (entry["source_id"],),
        ).fetchall()
        blocks = conn.execute(
            """
            SELECT b.*, bt.translated_text AS cached_text, bt.source_content_hash AS cached_hash
            FROM blocks b
            LEFT JOIN block_translations bt ON bt.block_id = b.id
            WHERE b.entry_id = ?
            ORDER BY b.block_index ASC
            """,
            (entry_id,),
        ).fetchall()
        cfg = resolve_model_config(conn, "translation", user.id)

    pending = [
        b
        for b in blocks
        if b["needs_translation"]
        and (force or not b["cached_text"] or b["cached_hash"] != b["content_hash"])
    ]
    if not pending:
        yield {"event": "done", "data": {"translated_count": 0, "message": "全部内容块已有缓存译文或无需翻译"}}
        return

    if not cfg.is_configured:
        yield {
            "event": "error",
            "data": {"message": "尚未配置翻译 LLM 模型，请先前往「设置」页填写 OpenAI 兼容 API Base URL、API Key 与 Model。"},
        }
        return

    yield {"event": "start", "data": {"total": len(pending)}}
    done_cnt = 0

    for blk in pending:
        bid = blk["id"]
        sys_prompt = build_translation_system_prompt(source, blk["detected_language"], terms)
        yield {"event": "block_start", "data": {"block_id": bid, "block_index": blk["block_index"]}}
        chunks: list[str] = []
        try:
            async for delta in chat_stream(
                cfg,
                messages=[
                    {"role": "system", "content": sys_prompt},
                    {"role": "user", "content": blk["raw_text"]},
                ],
                temperature=0.15,
            ):
                chunks.append(delta)
                yield {"event": "block_delta", "data": {"block_id": bid, "delta": delta}}
        except Exception as exc:
            yield {"event": "block_error", "data": {"block_id": bid, "message": str(exc)}}
            continue

        translated_text = "".join(chunks).strip()
        now = utc_now()
        with get_db() as conn:
            conn.execute(
                """
                INSERT INTO block_translations(id, block_id, source_content_hash, translated_text, model_used, style_used, edited_by_admin, updated_at)
                VALUES (?, ?, ?, ?, ?, ?, 0, ?)
                ON CONFLICT(block_id) DO UPDATE SET
                    source_content_hash = excluded.source_content_hash,
                    translated_text = excluded.translated_text,
                    model_used = excluded.model_used,
                    style_used = excluded.style_used,
                    edited_by_admin = 0,
                    updated_at = excluded.updated_at
                """,
                (new_id(), bid, blk["content_hash"], translated_text, cfg.model, source["translation_style"], now),
            )
            upsert_block_translation_fts(conn, bid, translated_text)
            reanchor_entry_annotations(conn, entry_id, side="translated", only_block_ids={bid})

        asyncio.create_task(embed_single_block_translation(bid, user_id=user.id))
        done_cnt += 1
        yield {
            "event": "block_done",
            "data": {"block_id": bid, "translated_text": translated_text, "done": done_cnt, "total": len(pending)},
        }

    yield {"event": "done", "data": {"translated_count": done_cnt}}


def save_manual_translation_edit(
    conn: sqlite3.Connection,
    block_id: str,
    translated_text: str,
    user: CurrentUser,
) -> dict[str, Any]:
    """
    On a Public Source: Admin edits update shared block_translations; regular users save a Personal Translation Override.
    On a Personal Source: Owner edits update block_translations directly.
    """
    row = conn.execute(
        """
        SELECT b.id, b.entry_id, b.content_hash, s.scope, s.owner_id, s.translation_style
        FROM blocks b
        JOIN entries e ON e.id = b.entry_id
        JOIN sources s ON s.id = e.source_id
        WHERE b.id = ?
        """,
        (block_id,),
    ).fetchone()
    if not row:
        raise ValueError("内容块不存在")

    now = utc_now()
    if row["scope"] == "public" and not user.is_admin:
        conn.execute(
            """
            INSERT INTO user_translation_overrides(id, user_id, block_id, translated_text, updated_at)
            VALUES (?, ?, ?, ?, ?)
            ON CONFLICT(user_id, block_id) DO UPDATE SET
                translated_text = excluded.translated_text,
                updated_at = excluded.updated_at
            """,
            (new_id(), user.id, block_id, translated_text, now),
        )
        reanchor_entry_annotations(conn, row["entry_id"], side="translated", only_block_ids={block_id})
        return {"mode": "personal_override", "translated_text": translated_text}

    conn.execute(
        """
        INSERT INTO block_translations(id, block_id, source_content_hash, translated_text, model_used, style_used, edited_by_admin, updated_at)
        VALUES (?, ?, ?, ?, 'manual', ?, 1, ?)
        ON CONFLICT(block_id) DO UPDATE SET
            source_content_hash = excluded.source_content_hash,
            translated_text = excluded.translated_text,
            edited_by_admin = 1,
            updated_at = excluded.updated_at
        """,
        (new_id(), block_id, row["content_hash"], translated_text, row["translation_style"], now),
    )
    upsert_block_translation_fts(conn, block_id, translated_text)
    reanchor_entry_annotations(conn, row["entry_id"], side="translated", only_block_ids={block_id})
    return {"mode": "shared", "translated_text": translated_text}


async def batch_translate_source(source_id: str, job_id: str, user_id: str | None = None) -> None:
    try:
        with get_db() as conn:
            blocks = conn.execute(
                """
                SELECT b.id
                FROM blocks b
                JOIN entries e ON e.id = b.entry_id
                LEFT JOIN block_translations bt ON bt.block_id = b.id
                WHERE e.source_id = ?
                  AND b.needs_translation = 1
                  AND (bt.id IS NULL OR bt.source_content_hash != b.content_hash)
                ORDER BY e.sort_order ASC, b.block_index ASC
                """,
                (source_id,),
            ).fetchall()
            block_ids = [r["id"] for r in blocks]
            conn.execute(
                "UPDATE background_jobs SET status = 'running', progress_total = ?, progress_done = 0, message = ?, updated_at = ? WHERE id = ?",
                (len(block_ids), f"开始批量预翻译 {len(block_ids)} 个内容块...", utc_now(), job_id),
            )

        ok = 0
        failed = 0
        for idx, bid in enumerate(block_ids, start=1):
            try:
                await translate_block_once(bid, user_id=user_id, force=False)
                ok += 1
            except Exception as exc:
                logger.warning("Batch translate failed for block %s: %s", bid, exc)
                failed += 1
            with get_db() as conn:
                conn.execute(
                    "UPDATE background_jobs SET progress_done = ?, message = ?, updated_at = ? WHERE id = ?",
                    (idx, f"批量预翻译：{idx}/{len(block_ids)}（成功 {ok}，失败 {failed}）", utc_now(), job_id),
                )

        with get_db() as conn:
            conn.execute(
                "UPDATE background_jobs SET status = 'completed', message = ?, updated_at = ? WHERE id = ?",
                (f"批量预翻译完成：成功 {ok}，失败 {failed}", utc_now(), job_id),
            )
    except Exception as exc:
        with get_db() as conn:
            conn.execute(
                "UPDATE background_jobs SET status = 'failed', error = ?, message = '批量预翻译失败', updated_at = ? WHERE id = ?",
                (str(exc), utc_now(), job_id),
            )
