from __future__ import annotations

import os
import secrets
from pathlib import Path


class Settings:
    def __init__(self) -> None:
        self.project_root: Path = Path(__file__).resolve().parent.parent
        self.data_dir: Path = Path(os.environ.get("SMARTLIBRARY_DATA_DIR", self.project_root / "data")).resolve()
        self.db_path: Path = Path(os.environ.get("SMARTLIBRARY_DB_PATH", self.data_dir / "smartlibrary.db")).resolve()
        self.blobs_dir: Path = Path(os.environ.get("SMARTLIBRARY_BLOBS_DIR", self.data_dir / "blobs")).resolve()
        self.docs_dir: Path = Path(os.environ.get("SMARTLIBRARY_DOCS_DIR", self.project_root / "docs")).resolve()
        self.frontend_dist_dir: Path = self.project_root / "frontend" / "dist"
        self.jwt_secret: str = os.environ.get("SMARTLIBRARY_JWT_SECRET") or self._load_or_create_secret()
        self.jwt_algorithm: str = "HS256"
        self.jwt_expire_hours: int = int(os.environ.get("SMARTLIBRARY_JWT_EXPIRE_HOURS", "168"))
        self.default_http_timeout: float = float(os.environ.get("SMARTLIBRARY_HTTP_TIMEOUT", "25"))
        self.crawler_concurrency: int = int(os.environ.get("SMARTLIBRARY_CRAWLER_CONCURRENCY", "3"))
        self.crawler_delay_seconds: float = float(os.environ.get("SMARTLIBRARY_CRAWLER_DELAY", "0.4"))
        self.cookie_secure: bool = os.environ.get("SMARTLIBRARY_COOKIE_SECURE", "0") == "1"

    def _load_or_create_secret(self) -> str:
        self.data_dir.mkdir(parents=True, exist_ok=True)
        secret_file = self.data_dir / ".jwt_secret"
        if secret_file.exists():
            val = secret_file.read_text(encoding="utf-8").strip()
            if val:
                return val
        val = secrets.token_urlsafe(48)
        secret_file.write_text(val, encoding="utf-8")
        try:
            secret_file.chmod(0o600)
        except OSError:
            pass
        return val

    def ensure_dirs(self) -> None:
        self.data_dir.mkdir(parents=True, exist_ok=True)
        self.blobs_dir.mkdir(parents=True, exist_ok=True)


settings = Settings()
