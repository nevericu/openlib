from __future__ import annotations

import asyncio
import logging
from datetime import datetime, timedelta, timezone
from typing import Awaitable, Callable

from backend.db.connection import get_db, new_id, utc_now
from backend.services.crawler.sync import sync_source_catalog, sync_source_full

logger = logging.getLogger(__name__)

_active_tasks: set[asyncio.Task] = set()
_scheduler_task: asyncio.Task | None = None


def create_job_record(
    job_type: str,
    user_id: str | None = None,
    source_id: str | None = None,
    message: str = "任务已加入队列...",
) -> str:
    job_id = new_id()
    now = utc_now()
    with get_db() as conn:
        conn.execute(
            """
            INSERT INTO background_jobs(id, user_id, source_id, job_type, status, progress_done, progress_total, message, created_at, updated_at)
            VALUES (?, ?, ?, ?, 'queued', 0, 0, ?, ?, ?)
            """,
            (job_id, user_id, source_id, job_type, message, now, now),
        )
    return job_id


def spawn_background_job(
    job_type: str,
    coro_fn: Callable[[str], Awaitable[object]],
    user_id: str | None = None,
    source_id: str | None = None,
    message: str = "任务已加入队列...",
) -> str:
    job_id = create_job_record(job_type, user_id=user_id, source_id=source_id, message=message)

    async def _runner() -> None:
        try:
            await coro_fn(job_id)
        except Exception as exc:
            logger.exception("Background job %s (%s) failed: %s", job_id, job_type, exc)
            with get_db() as conn:
                row = conn.execute("SELECT status FROM background_jobs WHERE id = ?", (job_id,)).fetchone()
                if row and row["status"] not in ("completed", "failed"):
                    conn.execute(
                        "UPDATE background_jobs SET status = 'failed', error = ?, updated_at = ? WHERE id = ?",
                        (str(exc), utc_now(), job_id),
                    )

    task = asyncio.create_task(_runner())
    _active_tasks.add(task)
    task.add_done_callback(_active_tasks.discard)
    return job_id


async def _scheduler_loop() -> None:
    while True:
        try:
            await asyncio.sleep(60)
            now = datetime.now(timezone.utc)
            with get_db() as conn:
                due_sources = conn.execute(
                    """
                    SELECT id, sync_mode, sync_interval_hours, last_synced_at
                    FROM sources
                    WHERE source_type = 'online'
                      AND sync_interval_hours IS NOT NULL
                      AND sync_interval_hours > 0
                      AND sync_status != 'syncing'
                    """
                ).fetchall()

            for src in due_sources:
                last_s = src["last_synced_at"]
                is_due = False
                if not last_s:
                    is_due = True
                else:
                    try:
                        dt = datetime.fromisoformat(last_s)
                        if dt.tzinfo is None:
                            dt = dt.replace(tzinfo=timezone.utc)
                        if now - dt >= timedelta(hours=int(src["sync_interval_hours"])):
                            is_due = True
                    except ValueError:
                        is_due = True

                if not is_due:
                    continue

                sid = src["id"]
                if src["sync_mode"] == "full":
                    spawn_background_job(
                        "full_sync",
                        lambda jid, s=sid: sync_source_full(s, job_id=jid),
                        source_id=sid,
                        message="定时全量同步已触发...",
                    )
                else:
                    async def _cat_job(jid: str, s: str = sid) -> None:
                        res = await sync_source_catalog(s)
                        with get_db() as conn:
                            conn.execute(
                                "UPDATE background_jobs SET status = 'completed', message = ?, updated_at = ? WHERE id = ?",
                                (f"定时目录索引更新完成：新增 {res['added']} 篇", utc_now(), jid),
                            )

                    spawn_background_job("catalog_sync", _cat_job, source_id=sid, message="定时目录索引更新已触发...")
        except asyncio.CancelledError:
            break
        except Exception as exc:
            logger.exception("Scheduler loop error: %s", exc)


def start_scheduler() -> None:
    global _scheduler_task
    # Mark orphaned running/queued jobs from previous process restarts as interrupted
    if not _active_tasks:
        try:
            with get_db() as conn:
                conn.execute(
                    """
                    UPDATE background_jobs
                    SET status = 'failed',
                        message = CASE
                            WHEN message != '' THEN message || '（服务重启中断，重新进入可增量继续）'
                            ELSE '服务重启导致任务中断，重新进入可增量继续'
                        END,
                        updated_at = ?
                    WHERE status IN ('queued', 'running')
                    """,
                    (utc_now(),),
                )
        except Exception as exc:
            logger.debug("Skipping orphan job cleanup on startup: %s", exc)
    if _scheduler_task is None or _scheduler_task.done():
        _scheduler_task = asyncio.create_task(_scheduler_loop())


async def stop_scheduler() -> None:
    global _scheduler_task
    if _scheduler_task and not _scheduler_task.done():
        _scheduler_task.cancel()
        try:
            await _scheduler_task
        except asyncio.CancelledError:
            pass
    _scheduler_task = None
    for t in list(_active_tasks):
        t.cancel()
