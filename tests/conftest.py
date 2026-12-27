from __future__ import annotations

from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from backend.config import settings
from backend.db.connection import init_db
from backend.main import app


@pytest.fixture()
def test_env(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    data_dir = tmp_path / "data"
    db_path = data_dir / "test.db"
    blobs_dir = data_dir / "blobs"
    monkeypatch.setattr(settings, "data_dir", data_dir)
    monkeypatch.setattr(settings, "db_path", db_path)
    monkeypatch.setattr(settings, "blobs_dir", blobs_dir)
    init_db(db_path)
    return {"data_dir": data_dir, "db_path": db_path, "blobs_dir": blobs_dir}


@pytest.fixture()
def client(test_env):
    with TestClient(app) as c:
        yield c


def register_and_headers(client: TestClient, username: str, password: str = "secret123") -> tuple[dict, dict[str, str]]:
    resp = client.post("/api/auth/register", json={"username": username, "password": password})
    assert resp.status_code == 200, resp.text
    body = resp.json()
    return body["user"], {"Authorization": f"Bearer {body['token']}"}
