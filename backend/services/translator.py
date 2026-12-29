from __future__ import annotations

import asyncio
from dataclasses import dataclass, field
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


def has_valid_cached_translation(
    cached_text: str | None,
    cached_hash: str | None,
    content_hash: str,
) -> bool:
    return bool((cached_text or "").strip()) and bool(cached_hash) and cached_hash == content_hash


def block_needs_translation_work(
    *,
    needs_translation: Any,
    cached_text: str | None,
    cached_hash: str | None,
    content_hash: str,
    force: bool = False,
) -> bool:
    if not needs_translation:
        return False
    if force:
        return True
    return not has_valid_cached_translation(cached_text, cached_hash, content_hash)


def _schedule_block_embedding(block_id: str, user_id: str | None) -> None:
    async def _embed() -> None:
        try:
            await embed_single_block_translation(block_id, user_id=user_id)
        except Exception as exc:
            logger.debug("Background block translation embedding failed for %s: %s", block_id, exc)

    try:
        asyncio.create_task(_embed())
    except RuntimeError:
        pass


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


@dataclass
class EntryTranslationTask:
    entry_id: str
    source_id: str
    entry_title: str
    user_id: str
    force: bool
    job_id: str | None
    total_translatable: int
    initial_cached: int
    batch_total: int
    pending_blocks: list[dict[str, Any]]
    source_data: dict[str, Any]
    terminology: list[dict[str, Any]]
    cfg: Any
    batch_done: int = 0
    batch_failed: int = 0
    failed_blocks: dict[str, str] = field(default_factory=dict)
    active_block_id: str | None = None
    active_block_index: int | None = None
    active_chunks: list[str] = field(default_factory=list)
    completed_blocks: list[tuple[str, str, str]] = field(default_factory=list)
    status: str = "running"  # running | completed | cancelled | failed
    last_error: str | None = None
    final_event: dict[str, Any] | None = None
    subscribers: set[asyncio.Queue[dict[str, Any] | None]] = field(default_factory=set)
    cancel_event: asyncio.Event = field(default_factory=asyncio.Event)
    asyncio_task: asyncio.Task[None] | None = None

    @property
    def is_finished(self) -> bool:
        return self.status != "running"

    @property
    def entry_done(self) -> int:
        base = 0 if self.force else self.initial_cached
        return min(self.total_translatable, base + self.batch_done)

    def broadcast(self, event: dict[str, Any] | None) -> None:
        for q in list(self.subscribers):
            q.put_nowait(event)

    def build_start_payload(self, *, resumed: bool) -> dict[str, Any]:
        return {
            "total": self.batch_total,
            "done": self.batch_done,
            "entry_total": self.total_translatable,
            "entry_done": self.entry_done,
            "cached_count": 0 if self.force else self.initial_cached,
            "incremental": (not self.force) and self.initial_cached > 0,
            "force": self.force,
            "resumed": resumed,
            "job_id": self.job_id,
        }


class EntryTranslationManager:
    """
    Coordinates decoupled, server-side background translation tasks per entry.
    - At most one active task per entry_id (prevents duplicate LLM calls across tabs/re-entries).
    - Disconnecting an SSE client does NOT terminate the background translation task.
    - Re-entering an entry seamlessly re-attaches to the running task without restarting.
    - Explicit cancellation stops the task cleanly while keeping all already-saved block translations.
    """

    def __init__(self) -> None:
        self._active_tasks: dict[str, EntryTranslationTask] = {}
        self._paused_entries: dict[str, str | None] = {}
        self._last_errors: dict[str, str] = {}

    def get_active_task(self, entry_id: str) -> EntryTranslationTask | None:
        task = self._active_tasks.get(entry_id)
        if task and not task.is_finished:
            return task
        return None

    def is_running(self, entry_id: str) -> bool:
        return self.get_active_task(entry_id) is not None

    def get_running_entry_ids(self, source_id: str | None = None) -> set[str]:
        out: set[str] = set()
        for eid, task in list(self._active_tasks.items()):
            if not task.is_finished and (source_id is None or task.source_id == source_id):
                out.add(eid)
        return out

    def is_paused(self, entry_id: str, current_content_hash: str | None) -> bool:
        if entry_id not in self._paused_entries:
            return False
        paused_hash = self._paused_entries[entry_id]
        if paused_hash != current_content_hash:
            # Content has changed since the user paused -> clear pause so updates auto-translate.
            self._paused_entries.pop(entry_id, None)
            return False
        return True

    def clear_paused(self, entry_id: str) -> None:
        self._paused_entries.pop(entry_id, None)

    def get_entry_status(self, conn: sqlite3.Connection, entry_id: str) -> dict[str, Any]:
        snapshot_at = utc_now()
        entry = conn.execute(
            "SELECT id, content_hash FROM entries WHERE id = ?",
            (entry_id,),
        ).fetchone()
        rows = conn.execute(
            """
            SELECT b.id, b.needs_translation, b.content_hash,
                   bt.translated_text AS cached_text,
                   bt.source_content_hash AS cached_hash
            FROM blocks b
            LEFT JOIN block_translations bt ON bt.block_id = b.id
            WHERE b.entry_id = ?
            """,
            (entry_id,),
        ).fetchall()

        total_translatable = 0
        translated_count = 0
        pending_count = 0
        stale_count = 0
        for r in rows:
            if not r["needs_translation"]:
                continue
            total_translatable += 1
            cached_text = (r["cached_text"] or "").strip()
            if has_valid_cached_translation(cached_text, r["cached_hash"], r["content_hash"]):
                translated_count += 1
            elif cached_text and r["cached_hash"] != r["content_hash"]:
                stale_count += 1
            else:
                pending_count += 1

        remaining_count = pending_count + stale_count
        task = self.get_active_task(entry_id)
        entry_hash = entry["content_hash"] if entry else None

        if task is not None:
            status = "running"
        elif total_translatable == 0 or remaining_count == 0:
            self._paused_entries.pop(entry_id, None)
            self._last_errors.pop(entry_id, None)
            status = "completed"
        elif self.is_paused(entry_id, entry_hash):
            status = "paused"
        else:
            status = "idle"

        return {
            "status": status,
            "is_running": task is not None,
            "total_translatable": total_translatable,
            "translated_count": translated_count,
            "pending_count": pending_count,
            "stale_count": stale_count,
            "remaining_count": remaining_count,
            "active_block_id": task.active_block_id if task else None,
            "failed_block_ids": list(task.failed_blocks.keys()) if task else [],
            "last_error": (task.last_error if task else self._last_errors.get(entry_id)),
            "force_mode": bool(task.force) if task else False,
            "job_id": task.job_id if task else None,
            "snapshot_at": snapshot_at,
        }

    async def cancel_entry(self, entry_id: str, *, mark_paused: bool = True) -> dict[str, Any]:
        if mark_paused:
            with get_db() as conn:
                row = conn.execute("SELECT content_hash FROM entries WHERE id = ?", (entry_id,)).fetchone()
                self._paused_entries[entry_id] = row["content_hash"] if row else None
        else:
            self._paused_entries.pop(entry_id, None)

        task = self._active_tasks.get(entry_id)
        if not task or task.is_finished:
            return {"cancelled": False, "was_running": False}

        task.cancel_event.set()
        bg = task.asyncio_task
        if bg and not bg.done():
            bg.cancel()
            try:
                await bg
            except asyncio.CancelledError:
                pass
            except Exception:
                pass
        # Safety net if task was cancelled before entering _run_task's try block
        if self._active_tasks.get(entry_id) is task:
            self._active_tasks.pop(entry_id, None)
        if not task.is_finished:
            task.status = "cancelled"
            if task.job_id:
                try:
                    with get_db() as conn:
                        conn.execute(
                            "UPDATE background_jobs SET status = 'completed', progress_done = ?, message = ?, updated_at = ? WHERE id = ? AND status = 'running'",
                            (
                                task.entry_done,
                                f"已暂停翻译「{task.entry_title}」：已保存 {task.entry_done}/{task.total_translatable} 段译文缓存",
                                utc_now(),
                                task.job_id,
                            ),
                        )
                except Exception:
                    pass
            task.broadcast(
                {
                    "event": "cancelled",
                    "data": {
                        "translated_count": task.batch_done,
                        "failed_count": task.batch_failed,
                        "entry_done": task.entry_done,
                        "entry_total": task.total_translatable,
                        "cached_count": 0 if task.force else task.initial_cached,
                        "message": f"已停止翻译，已保存 {task.entry_done}/{task.total_translatable} 段译文缓存",
                    },
                }
            )
            task.broadcast(None)
        return {
            "cancelled": True,
            "was_running": True,
            "translated_count": task.batch_done,
            "entry_done": task.entry_done,
            "entry_total": task.total_translatable,
        }

    async def cancel_source(self, source_id: str) -> None:
        eids = [eid for eid, t in list(self._active_tasks.items()) if t.source_id == source_id]
        for eid in eids:
            await self.cancel_entry(eid, mark_paused=False)

    async def shutdown(self) -> None:
        tasks = list(self._active_tasks.values())
        for task in tasks:
            task.cancel_event.set()
            if task.asyncio_task and not task.asyncio_task.done():
                task.asyncio_task.cancel()
        for task in tasks:
            if task.asyncio_task:
                try:
                    await task.asyncio_task
                except asyncio.CancelledError:
                    pass
                except Exception:
                    pass
        self._active_tasks.clear()
        self._paused_entries.clear()
        self._last_errors.clear()

    async def ensure_task(
        self,
        entry_id: str,
        user: CurrentUser,
        *,
        force: bool = False,
    ) -> tuple[EntryTranslationTask | None, bool, dict[str, Any] | None]:
        """
        Return (task, already_running, immediate_event).
        If no translation is needed (or an immediate error occurred), returns (None, False, event).
        """
        existing = self.get_active_task(entry_id)
        if existing is not None:
            if not force or existing.force:
                self._paused_entries.pop(entry_id, None)
                return existing, True, None
            # Escalating from incremental task to explicit force full re-translation.
            await self.cancel_entry(entry_id, mark_paused=False)

        with get_db() as conn:
            entry = conn.execute("SELECT * FROM entries WHERE id = ?", (entry_id,)).fetchone()
            if not entry:
                return None, False, {"event": "error", "data": {"message": "条目不存在"}}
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

        # Re-check after DB read in case another coroutine created a task concurrently
        existing = self.get_active_task(entry_id)
        if existing is not None and (not force or existing.force):
            self._paused_entries.pop(entry_id, None)
            return existing, True, None

        translatable_blocks = [b for b in blocks if b["needs_translation"]]
        total_translatable = len(translatable_blocks)
        cached_count = sum(
            1
            for b in translatable_blocks
            if has_valid_cached_translation(b["cached_text"], b["cached_hash"], b["content_hash"])
        )
        pending = [
            dict(b)
            for b in translatable_blocks
            if block_needs_translation_work(
                needs_translation=b["needs_translation"],
                cached_text=b["cached_text"],
                cached_hash=b["cached_hash"],
                content_hash=b["content_hash"],
                force=force,
            )
        ]

        if not pending:
            self._paused_entries.pop(entry_id, None)
            self._last_errors.pop(entry_id, None)
            return (
                None,
                False,
                {
                    "event": "done",
                    "data": {
                        "translated_count": 0,
                        "failed_count": 0,
                        "entry_done": total_translatable,
                        "entry_total": total_translatable,
                        "cached_count": cached_count,
                        "message": "全部内容块已有缓存译文或无需翻译",
                    },
                },
            )

        if not cfg.is_configured:
            msg = "尚未配置翻译 LLM 模型，请先前往「设置」页填写 OpenAI 兼容 API Base URL、API Key 与 Model。"
            self._last_errors[entry_id] = msg
            return None, False, {"event": "error", "data": {"message": msg}}

        self._paused_entries.pop(entry_id, None)
        self._last_errors.pop(entry_id, None)

        job_id = new_id()
        now = utc_now()
        init_done = 0 if force else cached_count
        if force:
            init_msg = f"强制重译「{entry['title']}」：0/{total_translatable} 段..."
        elif cached_count > 0:
            init_msg = f"增量翻译「{entry['title']}」：待译 {len(pending)} 段（已缓存 {cached_count}/{total_translatable}）..."
        else:
            init_msg = f"后台翻译「{entry['title']}」：0/{total_translatable} 段..."

        with get_db() as conn:
            conn.execute(
                """
                INSERT INTO background_jobs(
                    id, user_id, source_id, job_type, status, progress_done, progress_total, message, created_at, updated_at
                ) VALUES (?, ?, ?, 'entry_translate', 'running', ?, ?, ?, ?, ?)
                """,
                (job_id, user.id, entry["source_id"], init_done, total_translatable, init_msg, now, now),
            )

        task = EntryTranslationTask(
            entry_id=entry_id,
            source_id=entry["source_id"],
            entry_title=entry["title"],
            user_id=user.id,
            force=force,
            job_id=job_id,
            total_translatable=total_translatable,
            initial_cached=cached_count,
            batch_total=len(pending),
            pending_blocks=pending,
            source_data=dict(source),
            terminology=[dict(t) for t in terms],
            cfg=cfg,
        )
        self._active_tasks[entry_id] = task
        task.asyncio_task = asyncio.create_task(self._run_task(task))
        return task, False, None

    async def _run_task(self, task: EntryTranslationTask) -> None:
        entry_id = task.entry_id
        was_cancelled = False
        try:
            for blk in task.pending_blocks:
                if task.cancel_event.is_set():
                    was_cancelled = True
                    break

                bid = blk["id"]
                blk_index = blk["block_index"]
                expected_hash = blk["content_hash"]

                # Re-check DB right before LLM call to avoid duplicate work or stale writes
                with get_db() as conn:
                    live = conn.execute(
                        """
                        SELECT b.id, b.raw_text, b.content_hash, b.detected_language, b.needs_translation,
                               bt.translated_text AS cached_text, bt.source_content_hash AS cached_hash
                        FROM blocks b
                        LEFT JOIN block_translations bt ON bt.block_id = b.id
                        WHERE b.id = ?
                        """,
                        (bid,),
                    ).fetchone()

                if not live:
                    # Block was removed during a concurrent entry refresh
                    continue
                if live["content_hash"] != expected_hash:
                    # Block changed concurrently; skip stale draft
                    continue
                if not task.force and (
                    not live["needs_translation"]
                    or has_valid_cached_translation(live["cached_text"], live["cached_hash"], live["content_hash"])
                ):
                    cached_text = (live["cached_text"] or "").strip()
                    task.batch_done += 1
                    now = utc_now()
                    if cached_text:
                        task.completed_blocks.append((now, bid, cached_text))
                        task.broadcast(
                            {
                                "event": "block_done",
                                "data": {
                                    "block_id": bid,
                                    "translated_text": cached_text,
                                    "done": task.batch_done,
                                    "total": task.batch_total,
                                    "entry_done": task.entry_done,
                                    "entry_total": task.total_translatable,
                                    "cached_count": 0 if task.force else task.initial_cached,
                                },
                            }
                        )
                    continue

                sys_prompt = build_translation_system_prompt(
                    task.source_data,  # type: ignore[arg-type]
                    live["detected_language"],
                    task.terminology,  # type: ignore[arg-type]
                )

                task.active_block_id = bid
                task.active_block_index = blk_index
                task.active_chunks = []
                task.broadcast({"event": "block_start", "data": {"block_id": bid, "block_index": blk_index}})

                try:
                    async for delta in chat_stream(
                        task.cfg,
                        messages=[
                            {"role": "system", "content": sys_prompt},
                            {"role": "user", "content": live["raw_text"]},
                        ],
                        temperature=0.15,
                    ):
                        if task.cancel_event.is_set():
                            was_cancelled = True
                            break
                        task.active_chunks.append(delta)
                        task.broadcast({"event": "block_delta", "data": {"block_id": bid, "delta": delta}})
                except asyncio.CancelledError:
                    was_cancelled = True
                    break
                except Exception as exc:
                    err_msg = str(exc) or "翻译请求失败"
                    task.batch_failed += 1
                    task.failed_blocks[bid] = err_msg
                    task.last_error = err_msg
                    task.active_block_id = None
                    task.active_block_index = None
                    task.active_chunks = []
                    task.broadcast({"event": "block_error", "data": {"block_id": bid, "message": err_msg}})
                    continue

                if was_cancelled or task.cancel_event.is_set():
                    was_cancelled = True
                    break

                translated_text = "".join(task.active_chunks).strip()
                if not translated_text:
                    err_msg = "模型返回了空译文，未写入缓存"
                    task.batch_failed += 1
                    task.failed_blocks[bid] = err_msg
                    task.last_error = err_msg
                    task.active_block_id = None
                    task.active_block_index = None
                    task.active_chunks = []
                    task.broadcast({"event": "block_error", "data": {"block_id": bid, "message": err_msg}})
                    continue

                now = utc_now()
                saved = False
                with get_db() as conn:
                    still_live = conn.execute(
                        "SELECT content_hash FROM blocks WHERE id = ?",
                        (bid,),
                    ).fetchone()
                    if still_live and still_live["content_hash"] == expected_hash:
                        conn.execute(
                            """
                            INSERT INTO block_translations(
                                id, block_id, source_content_hash, translated_text,
                                model_used, style_used, edited_by_admin, updated_at
                            )
                            VALUES (?, ?, ?, ?, ?, ?, 0, ?)
                            ON CONFLICT(block_id) DO UPDATE SET
                                source_content_hash = excluded.source_content_hash,
                                translated_text = excluded.translated_text,
                                model_used = excluded.model_used,
                                style_used = excluded.style_used,
                                edited_by_admin = 0,
                                updated_at = excluded.updated_at
                            """,
                            (
                                new_id(),
                                bid,
                                expected_hash,
                                translated_text,
                                task.cfg.model,
                                task.source_data["translation_style"],
                                now,
                            ),
                        )
                        upsert_block_translation_fts(conn, bid, translated_text)
                        reanchor_entry_annotations(conn, entry_id, side="translated", only_block_ids={bid})
                        saved = True

                        next_entry_done = min(
                            task.total_translatable,
                            (0 if task.force else task.initial_cached) + task.batch_done + 1,
                        )
                        if task.job_id:
                            job_msg = (
                                f"翻译「{task.entry_title}」：{next_entry_done}/{task.total_translatable} 段"
                                + (f"（本次增量 {task.batch_done + 1}/{task.batch_total}）" if not task.force and task.initial_cached > 0 else "")
                            )
                            conn.execute(
                                "UPDATE background_jobs SET progress_done = ?, message = ?, updated_at = ? WHERE id = ?",
                                (next_entry_done, job_msg, now, task.job_id),
                            )

                task.active_block_id = None
                task.active_block_index = None
                task.active_chunks = []

                if saved:
                    _schedule_block_embedding(bid, task.user_id)
                    task.batch_done += 1
                    task.completed_blocks.append((now, bid, translated_text))
                    task.broadcast(
                        {
                            "event": "block_done",
                            "data": {
                                "block_id": bid,
                                "translated_text": translated_text,
                                "done": task.batch_done,
                                "total": task.batch_total,
                                "entry_done": task.entry_done,
                                "entry_total": task.total_translatable,
                                "cached_count": 0 if task.force else task.initial_cached,
                            },
                        }
                    )

        except asyncio.CancelledError:
            was_cancelled = True
        except Exception as exc:
            logger.exception("Entry translation task failed for %s: %s", entry_id, exc)
            task.status = "failed"
            task.last_error = str(exc)
            self._last_errors[entry_id] = str(exc)
            task.active_block_id = None
            task.active_block_index = None
            task.active_chunks = []
            if task.job_id:
                try:
                    with get_db() as conn:
                        conn.execute(
                            "UPDATE background_jobs SET status = 'failed', error = ?, message = ?, updated_at = ? WHERE id = ?",
                            (str(exc), f"翻译「{task.entry_title}」异常中断", utc_now(), task.job_id),
                        )
                except Exception:
                    pass
            ev = {"event": "error", "data": {"message": str(exc)}}
            task.final_event = ev
            task.broadcast(ev)
            task.broadcast(None)
            if self._active_tasks.get(entry_id) is task:
                self._active_tasks.pop(entry_id, None)
            return

        task.active_block_id = None
        task.active_block_index = None
        task.active_chunks = []
        now = utc_now()

        if was_cancelled or task.cancel_event.is_set():
            task.status = "cancelled"
            if task.job_id:
                try:
                    with get_db() as conn:
                        conn.execute(
                            "UPDATE background_jobs SET status = 'completed', progress_done = ?, message = ?, updated_at = ? WHERE id = ?",
                            (
                                task.entry_done,
                                f"已暂停翻译「{task.entry_title}」：已保存 {task.entry_done}/{task.total_translatable} 段译文缓存",
                                now,
                                task.job_id,
                            ),
                        )
                except Exception:
                    pass
            ev = {
                "event": "cancelled",
                "data": {
                    "translated_count": task.batch_done,
                    "failed_count": task.batch_failed,
                    "entry_done": task.entry_done,
                    "entry_total": task.total_translatable,
                    "cached_count": 0 if task.force else task.initial_cached,
                    "message": f"已停止翻译，已保存 {task.entry_done}/{task.total_translatable} 段译文缓存",
                },
            }
            task.final_event = ev
            task.broadcast(ev)
            task.broadcast(None)
        else:
            task.status = "completed"
            if task.batch_failed > 0 and task.batch_done == 0:
                if task.last_error:
                    self._last_errors[entry_id] = task.last_error
                if task.job_id:
                    try:
                        with get_db() as conn:
                            conn.execute(
                                "UPDATE background_jobs SET status = 'failed', progress_done = ?, error = ?, message = ?, updated_at = ? WHERE id = ?",
                                (
                                    task.entry_done,
                                    task.last_error or "翻译失败",
                                    f"翻译「{task.entry_title}」失败：{task.batch_failed} 段出错",
                                    now,
                                    task.job_id,
                                ),
                            )
                    except Exception:
                        pass
            else:
                if task.batch_failed == 0:
                    self._last_errors.pop(entry_id, None)
                if task.job_id:
                    try:
                        msg = f"完成翻译「{task.entry_title}」：本次译 {task.batch_done} 段（共 {task.entry_done}/{task.total_translatable} 段"
                        if task.batch_failed > 0:
                            msg += f"，失败 {task.batch_failed} 段"
                        msg += "）"
                        with get_db() as conn:
                            conn.execute(
                                "UPDATE background_jobs SET status = 'completed', progress_done = ?, message = ?, updated_at = ? WHERE id = ?",
                                (task.entry_done, msg, now, task.job_id),
                            )
                    except Exception:
                        pass
            ev = {
                "event": "done",
                "data": {
                    "translated_count": task.batch_done,
                    "failed_count": task.batch_failed,
                    "entry_done": task.entry_done,
                    "entry_total": task.total_translatable,
                    "cached_count": 0 if task.force else task.initial_cached,
                },
            }
            task.final_event = ev
            task.broadcast(ev)
            task.broadcast(None)

        if self._active_tasks.get(entry_id) is task:
            self._active_tasks.pop(entry_id, None)

    async def subscribe(
        self,
        task: EntryTranslationTask,
        *,
        already_running: bool,
        since: str | None = None,
    ) -> AsyncIterator[dict[str, Any]]:
        # Register queue and capture consistent snapshot synchronously (no awaits in between)
        q: asyncio.Queue[dict[str, Any] | None] = asyncio.Queue()
        task.subscribers.add(q)
        replay_completed = [
            (bid, txt)
            for ts, bid, txt in task.completed_blocks
            if not since or ts >= since
        ]
        replay_failed = dict(task.failed_blocks)
        cur_active_id = task.active_block_id
        cur_active_index = task.active_block_index
        cur_active_text = "".join(task.active_chunks) if cur_active_id else ""
        start_payload = task.build_start_payload(resumed=already_running)
        already_finished = task.is_finished
        final_event = task.final_event

        try:
            yield {"event": "start", "data": start_payload}
            sent_done_ids: set[str] = set()

            for bid, txt in replay_completed:
                sent_done_ids.add(bid)
                yield {
                    "event": "block_done",
                    "data": {
                        "block_id": bid,
                        "translated_text": txt,
                        "done": task.batch_done,
                        "total": task.batch_total,
                        "entry_done": task.entry_done,
                        "entry_total": task.total_translatable,
                        "cached_count": 0 if task.force else task.initial_cached,
                    },
                }

            for bid, err_msg in replay_failed.items():
                yield {"event": "block_error", "data": {"block_id": bid, "message": err_msg}}

            if cur_active_id and cur_active_id not in sent_done_ids:
                yield {
                    "event": "block_start",
                    "data": {"block_id": cur_active_id, "block_index": cur_active_index},
                }
                if cur_active_text:
                    yield {
                        "event": "block_delta",
                        "data": {"block_id": cur_active_id, "delta": cur_active_text},
                    }

            if already_finished:
                if final_event is not None:
                    yield final_event
                return

            while True:
                ev = await q.get()
                if ev is None:
                    break
                ev_name = ev["event"]
                ev_data = ev["data"]
                if ev_name == "block_done":
                    bid = ev_data.get("block_id")
                    if bid in sent_done_ids:
                        continue
                    if bid:
                        sent_done_ids.add(bid)
                    if bid == cur_active_id:
                        cur_active_id = None
                elif ev_name == "block_start":
                    bid = ev_data.get("block_id")
                    if bid == cur_active_id:
                        cur_active_id = None
                        continue
                elif ev_name == "block_delta":
                    bid = ev_data.get("block_id")
                    if bid in sent_done_ids:
                        continue
                yield ev
        finally:
            task.subscribers.discard(q)


translation_manager = EntryTranslationManager()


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
        if not force and has_valid_cached_translation(row["cached_text"], row["cached_hash"], row["content_hash"]):
            return {"block_id": block_id, "translated_text": row["cached_text"].strip(), "cached": True}

        source = conn.execute("SELECT * FROM sources WHERE id = ?", (row["source_id"],)).fetchone()
        terms = conn.execute(
            "SELECT source_term, target_term, note FROM source_terminology WHERE source_id = ?",
            (row["source_id"],),
        ).fetchall()
        cfg = resolve_model_config(conn, "translation", user_id)

    sys_prompt = build_translation_system_prompt(source, row["detected_language"], terms)
    translated = (
        await chat_complete(
            cfg,
            messages=[
                {"role": "system", "content": sys_prompt},
                {"role": "user", "content": row["raw_text"]},
            ],
            temperature=0.15,
        )
    ).strip()
    if not translated:
        raise ValueError("模型返回了空译文")

    now = utc_now()
    with get_db() as conn:
        still_live = conn.execute("SELECT content_hash FROM blocks WHERE id = ?", (block_id,)).fetchone()
        if not still_live:
            raise ValueError("内容块已被更新移除")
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
            (new_id(), block_id, still_live["content_hash"], translated, cfg.model, source["translation_style"], now),
        )
        upsert_block_translation_fts(conn, block_id, translated)
        reanchor_entry_annotations(conn, row["entry_id"], side="translated", only_block_ids={block_id})

    _schedule_block_embedding(block_id, user_id=user_id)
    return {"block_id": block_id, "translated_text": translated, "cached": False}


async def stream_entry_translations(
    entry_id: str,
    user: CurrentUser,
    force: bool = False,
    since: str | None = None,
    attach_only: bool = False,
) -> AsyncIterator[dict[str, Any]]:
    """
    Subscribe to an entry's server-side background translation task over SSE.
    - Only translates blocks that are missing or whose content_hash changed (unless force=True).
    - Re-attaches cleanly if a translation task is already running for this entry.
    - Disconnecting the SSE stream leaves the background task running to completion.
    """
    if attach_only:
        existing = translation_manager.get_active_task(entry_id)
        if existing is None:
            with get_db() as conn:
                st = translation_manager.get_entry_status(conn, entry_id)
            yield {
                "event": "done",
                "data": {
                    "translated_count": 0,
                    "failed_count": 0,
                    "entry_done": st["translated_count"],
                    "entry_total": st["total_translatable"],
                    "cached_count": st["translated_count"],
                    "message": "当前无正在运行的翻译任务",
                },
            }
            return
        async for ev in translation_manager.subscribe(existing, already_running=True, since=since):
            yield ev
        return

    task, already_running, immediate_event = await translation_manager.ensure_task(
        entry_id, user=user, force=force
    )
    if immediate_event is not None or task is None:
        if immediate_event is not None:
            yield immediate_event
        return

    async for ev in translation_manager.subscribe(task, already_running=already_running, since=since):
        yield ev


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
            cfg = resolve_model_config(conn, "translation", user_id)
            if not cfg.is_configured:
                conn.execute(
                    "UPDATE background_jobs SET status = 'failed', error = ?, message = '尚未配置翻译 LLM 模型', updated_at = ? WHERE id = ?",
                    ("尚未配置翻译 LLM 模型，请先前往「设置」页配置。", utc_now(), job_id),
                )
                return
            blocks = conn.execute(
                """
                SELECT b.id
                FROM blocks b
                JOIN entries e ON e.id = b.entry_id
                LEFT JOIN block_translations bt ON bt.block_id = b.id
                WHERE e.source_id = ?
                  AND b.needs_translation = 1
                  AND (bt.id IS NULL OR TRIM(COALESCE(bt.translated_text, '')) = '' OR bt.source_content_hash != b.content_hash)
                ORDER BY e.sort_order ASC, b.block_index ASC
                """,
                (source_id,),
            ).fetchall()
            block_ids = [r["id"] for r in blocks]
            if not block_ids:
                conn.execute(
                    "UPDATE background_jobs SET status = 'completed', progress_total = 0, progress_done = 0, message = ?, updated_at = ? WHERE id = ?",
                    ("全部内容块已有有效译文缓存，无需翻译", utc_now(), job_id),
                )
                return
            conn.execute(
                "UPDATE background_jobs SET status = 'running', progress_total = ?, progress_done = 0, message = ?, updated_at = ? WHERE id = ?",
                (len(block_ids), f"开始增量预翻译 {len(block_ids)} 个未译/变更内容块...", utc_now(), job_id),
            )

        ok = 0
        skipped = 0
        failed = 0
        for idx, bid in enumerate(block_ids, start=1):
            try:
                res = await translate_block_once(bid, user_id=user_id, force=False)
                if res.get("cached"):
                    skipped += 1
                else:
                    ok += 1
            except Exception as exc:
                logger.warning("Batch translate failed for block %s: %s", bid, exc)
                failed += 1
            with get_db() as conn:
                conn.execute(
                    "UPDATE background_jobs SET progress_done = ?, message = ?, updated_at = ? WHERE id = ?",
                    (
                        idx,
                        f"批量增量预翻译：{idx}/{len(block_ids)}（新译 {ok}，命中缓存 {skipped}，失败 {failed}）",
                        utc_now(),
                        job_id,
                    ),
                )

        with get_db() as conn:
            conn.execute(
                "UPDATE background_jobs SET status = 'completed', message = ?, updated_at = ? WHERE id = ?",
                (f"批量增量预翻译完成：新译 {ok}，命中缓存 {skipped}，失败 {failed}", utc_now(), job_id),
            )
    except Exception as exc:
        with get_db() as conn:
            conn.execute(
                "UPDATE background_jobs SET status = 'failed', error = ?, message = '批量预翻译失败', updated_at = ? WHERE id = ?",
                (str(exc), utc_now(), job_id),
            )
