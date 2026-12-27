from __future__ import annotations

import hashlib
import mimetypes
import sqlite3
from pathlib import Path

from backend.config import settings
from backend.db.connection import utc_now


def blob_disk_path(sha256: str) -> Path:
    return settings.blobs_dir / sha256[:2] / sha256


def save_blob(
    conn: sqlite3.Connection,
    data: bytes,
    mime_type: str | None = None,
    original_filename: str | None = None,
) -> str:
    sha = hashlib.sha256(data).hexdigest()
    guessed = mime_type
    if not guessed and original_filename:
        guessed, _ = mimetypes.guess_type(original_filename)
    guessed = guessed or "application/octet-stream"

    disk_path = blob_disk_path(sha)
    disk_path.parent.mkdir(parents=True, exist_ok=True)
    if not disk_path.exists():
        disk_path.write_bytes(data)

    conn.execute(
        """
        INSERT OR IGNORE INTO blobs(sha256, mime_type, size_bytes, original_filename, created_at)
        VALUES (?, ?, ?, ?, ?)
        """,
        (sha, guessed, len(data), original_filename, utc_now()),
    )
    return sha


def read_blob(sha256: str) -> bytes | None:
    path = blob_disk_path(sha256)
    if not path.exists():
        return None
    return path.read_bytes()


def gc_unreferenced_blobs(conn: sqlite3.Connection) -> int:
    rows = conn.execute(
        """
        SELECT b.sha256 FROM blobs b
        WHERE NOT EXISTS (SELECT 1 FROM sources s WHERE s.original_blob_sha256 = b.sha256)
          AND NOT EXISTS (SELECT 1 FROM entries e WHERE e.raw_blob_sha256 = b.sha256)
          AND NOT EXISTS (SELECT 1 FROM blocks blk WHERE blk.blob_sha256 = b.sha256)
        """
    ).fetchall()
    removed = 0
    for row in rows:
        sha = row["sha256"]
        conn.execute("DELETE FROM blobs WHERE sha256 = ?", (sha,))
        path = blob_disk_path(sha)
        if path.exists():
            try:
                path.unlink()
            except OSError:
                pass
        removed += 1
    return removed
