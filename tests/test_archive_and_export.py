from __future__ import annotations

import io
import json
import zipfile

from tests.conftest import register_and_headers


def test_archive_bundle_export_import_conflicts_and_markdown_export(client):
    _, admin_h = register_and_headers(client, "admin_ex")
    _, user_h = register_and_headers(client, "member_ex")

    r = client.post(
        "/api/sources/offline/upload",
        data={"scope": "public", "title": "Analects"},
        files={"file": ("analects.md", b"# Analects\n\n\xe5\xad\x90\xe6\x9b\xb0\xef\xbc\x9a\xe6\xb8\xa9\xe6\x95\x85\xe8\x80\x8c\xe7\x9f\xa5\xe6\x96\xb0\xef\xbc\x8c\xe5\x8f\xaf\xe4\xbb\xa5\xe4\xb8\xba\xe5\xb8\x88\xe7\x9f\xa3\xe3\x80\x82", "text/markdown")},
        headers=admin_h,
    )
    src_id = r.json()["source"]["id"]
    entry_id = client.get(f"/api/sources/{src_id}", headers=admin_h).json()["entries"][0]["id"]
    blocks = client.get(f"/api/entries/{entry_id}", headers=admin_h).json()["blocks"]
    p_blk = [b for b in blocks if b["block_type"] == "paragraph"][0]

    # Admin saves shared translation & annotation
    client.put(
        f"/api/blocks/{p_blk['id']}/translation",
        json={"translated_text": "孔子说：温习旧知识而能领悟新道理，就可以凭此做老师了。"},
        headers=admin_h,
    )
    client.post(
        "/api/annotations",
        json={
            "entry_id": entry_id,
            "block_id": p_blk["id"],
            "side": "original",
            "quote_text": "温故而知新",
            "note_md": "经典名句",
        },
        headers=admin_h,
    )

    # 1. Export Bilingual Markdown (single entry & source zip)
    md_resp = client.get(f"/api/transfer/export/markdown/entry/{entry_id}?mode=bilingual", headers=user_h)
    assert md_resp.status_code == 200
    assert "子曰：温故而知新" in md_resp.text
    assert "孔子说：温习旧知识而能领悟新道理" in md_resp.text

    src_md_zip = client.get(f"/api/transfer/export/markdown/source/{src_id}?mode=bilingual", headers=user_h)
    assert src_md_zip.status_code == 200
    with zipfile.ZipFile(io.BytesIO(src_md_zip.content)) as zf:
        assert "INDEX.md" in zf.namelist()

    # 2. Export Full Archive Bundle (Admin only; excludes embeddings)
    assert client.get("/api/transfer/export/archive?export_scope=full", headers=user_h).status_code == 403
    arch_resp = client.get("/api/transfer/export/archive?export_scope=full", headers=admin_h)
    assert arch_resp.status_code == 200
    archive_bytes = arch_resp.content

    with zipfile.ZipFile(io.BytesIO(archive_bytes)) as zf:
        manifest = json.loads(zf.read("manifest.json").decode("utf-8"))
        assert manifest["format"] == "smartlibrary-archive"
        assert manifest["excludes_embeddings"] is True
        assert manifest["counts"]["sources"] == 1
        assert manifest["counts"]["translations"] == 1
        assert manifest["counts"]["annotations"] == 1
        assert any(name.startswith("blobs/") for name in zf.namelist())

    # 3. Conflict resolution: skip vs copy vs overwrite
    imp_skip = client.post(
        "/api/transfer/import/archive",
        data={"conflict_mode": "skip"},
        files={"file": ("backup.zip", archive_bytes, "application/zip")},
        headers=admin_h,
    )
    assert imp_skip.status_code == 200
    assert imp_skip.json()["skipped_sources"] == 1

    imp_copy = client.post(
        "/api/transfer/import/archive",
        data={"conflict_mode": "copy"},
        files={"file": ("backup.zip", archive_bytes, "application/zip")},
        headers=admin_h,
    )
    assert imp_copy.status_code == 200
    assert imp_copy.json()["copied_sources"] == 1
    assert imp_copy.json()["embedding_job_id"] is not None

    # 4. Non-admin importing an archive containing public source safely places it in personal space!
    imp_user = client.post(
        "/api/transfer/import/archive",
        data={"conflict_mode": "copy"},
        files={"file": ("backup.zip", archive_bytes, "application/zip")},
        headers=user_h,
    )
    assert imp_user.status_code == 200
    new_sid = imp_user.json()["imported_source_ids"][0]
    new_src = client.get(f"/api/sources/{new_sid}", headers=user_h).json()["source"]
    assert new_src["scope"] == "personal"
