from __future__ import annotations

import json
import logging
import sqlite3
import threading
import uuid
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Iterator

from backend.config import settings

logger = logging.getLogger(__name__)

_db_lock = threading.RLock()
_vec_available: bool | None = None

SCHEMA_PATH = Path(__file__).resolve().parent / "schema.sql"


def utc_now() -> str:
    return datetime.now(timezone.utc).isoformat()


def new_id() -> str:
    return str(uuid.uuid4())


def _load_sqlite_vec(conn: sqlite3.Connection) -> bool:
    global _vec_available
    if _vec_available is False:
        return False
    if not hasattr(conn, "enable_load_extension"):
        _vec_available = False
        logger.warning("SQLite build does not support enable_load_extension; vector search disabled.")
        return False
    try:
        import sqlite_vec

        conn.enable_load_extension(True)
        sqlite_vec.load(conn)
        conn.enable_load_extension(False)
        _vec_available = True
        return True
    except Exception as exc:
        _vec_available = False
        logger.warning("Failed to load sqlite-vec extension: %s", exc)
        return False


def is_vec_available() -> bool:
    return bool(_vec_available)


def create_connection(db_path: Path | None = None) -> sqlite3.Connection:
    path = db_path or settings.db_path
    path.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(str(path), timeout=30.0, check_same_thread=False)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode = WAL;")
    conn.execute("PRAGMA foreign_keys = ON;")
    conn.execute("PRAGMA busy_timeout = 10000;")
    conn.execute("PRAGMA synchronous = NORMAL;")
    _load_sqlite_vec(conn)
    return conn


@contextmanager
def get_db(db_path: Path | None = None) -> Iterator[sqlite3.Connection]:
    conn = create_connection(db_path)
    try:
        yield conn
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()


def ensure_vec_table(conn: sqlite3.Connection, dim: int) -> bool:
    if not _vec_available or dim <= 0:
        return False
    row = conn.execute(
        "SELECT value_json FROM system_settings WHERE key = 'embedding_dim'"
    ).fetchone()
    current_dim = json.loads(row["value_json"]) if row else None
    table_exists = conn.execute(
        "SELECT 1 FROM sqlite_master WHERE type='table' AND name='vec_blocks'"
    ).fetchone() is not None

    if table_exists and current_dim == dim:
        return True

    if table_exists and current_dim != dim:
        conn.execute("DROP TABLE IF EXISTS vec_blocks")
        conn.execute("DELETE FROM block_embeddings")

    conn.execute(
        f"CREATE VIRTUAL TABLE IF NOT EXISTS vec_blocks USING vec0("
        f"embedding_id INTEGER PRIMARY KEY, embedding float[{int(dim)}])"
    )
    now = utc_now()
    conn.execute(
        """
        INSERT INTO system_settings(key, value_json, updated_at)
        VALUES ('embedding_dim', ?, ?)
        ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at
        """,
        (json.dumps(int(dim)), now),
    )
    return True


def _ensure_column(conn: sqlite3.Connection, table: str, column: str, definition: str) -> None:
    cols = {r["name"] for r in conn.execute(f"PRAGMA table_info({table})").fetchall()}
    if column not in cols:
        conn.execute(f"ALTER TABLE {table} ADD COLUMN {column} {definition}")


def init_db(db_path: Path | None = None) -> None:
    settings.ensure_dirs()
    schema_sql = SCHEMA_PATH.read_text(encoding="utf-8")
    with _db_lock:
        with get_db(db_path) as conn:
            conn.executescript(schema_sql)
            # Safe additive migrations for existing databases
            _ensure_column(conn, "user_settings", "web_search_override_json", "TEXT NOT NULL DEFAULT '{}'")
            _ensure_column(conn, "rag_messages", "meta_json", "TEXT NOT NULL DEFAULT '{}'")
            now = utc_now()
            defaults: dict[str, Any] = {
                "allow_registration": True,
                "llm_config": {
                    "translation": {"base_url": "", "api_key": "", "model": ""},
                    "chat": {"base_url": "", "api_key": "", "model": ""},
                    "embedding": {"base_url": "", "api_key": "", "model": ""},
                },
                "web_search_config": {
                    "enabled": True,
                    "provider": "builtin",
                    "api_key": "",
                    "base_url": "",
                    "max_results": 4,
                },
            }
            for key, val in defaults.items():
                conn.execute(
                    """
                    INSERT OR IGNORE INTO system_settings(key, value_json, updated_at)
                    VALUES (?, ?, ?)
                    """,
                    (key, json.dumps(val, ensure_ascii=False), now),
                )
            # Ensure default Public Shelf exists
            pub_default = conn.execute(
                "SELECT id FROM shelves WHERE scope = 'public' AND is_default = 1"
            ).fetchone()
            if not pub_default:
                conn.execute(
                    """
                    INSERT INTO shelves(id, scope, owner_id, parent_id, name, is_default, sort_order, created_at, updated_at)
                    VALUES (?, 'public', NULL, NULL, '公共默认书架', 1, 0, ?, ?)
                    """,
                    (new_id(), now, now),
                )


def ensure_personal_default_shelf(conn: sqlite3.Connection, user_id: str) -> str:
    row = conn.execute(
        "SELECT id FROM shelves WHERE scope = 'personal' AND owner_id = ? AND is_default = 1",
        (user_id,),
    ).fetchone()
    if row:
        return str(row["id"])
    shelf_id = new_id()
    now = utc_now()
    conn.execute(
        """
        INSERT INTO shelves(id, scope, owner_id, parent_id, name, is_default, sort_order, created_at, updated_at)
        VALUES (?, 'personal', ?, NULL, '我的默认书架', 1, 0, ?, ?)
        """,
        (shelf_id, user_id, now, now),
    )
    return shelf_id


def get_system_setting(conn: sqlite3.Connection, key: str, default: Any = None) -> Any:
    row = conn.execute(
        "SELECT value_json FROM system_settings WHERE key = ?",
        (key,),
    ).fetchone()
    if not row:
        return default
    return json.loads(row["value_json"])


def set_system_setting(conn: sqlite3.Connection, key: str, value: Any) -> None:
    now = utc_now()
    conn.execute(
        """
        INSERT INTO system_settings(key, value_json, updated_at)
        VALUES (?, ?, ?)
        ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at
        """,
        (key, json.dumps(value, ensure_ascii=False), now),
    )
