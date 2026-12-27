from __future__ import annotations

import io
import zipfile

from pypdf import PdfReader, PdfWriter

from backend.db.connection import get_db, new_id, utc_now
from tests.conftest import register_and_headers


def _make_minimal_text_pdf_page(lines: list[str]) -> bytes:
    """Create a valid single-page PDF with real Helvetica text stream (no extra library needed)."""
    escaped = [s.replace("\\", "\\\\").replace("(", "\\(").replace(")", "\\)") for s in lines]
    content_cmds = ["BT", "/F1 12 Tf", "72 720 Td", "16 TL"]
    for idx, line in enumerate(escaped):
        content_cmds.append(f"({line}) Tj" if idx == 0 else f"T* ({line}) Tj")
    content_cmds.append("ET")
    stream_bytes = "\n".join(content_cmds).encode("latin-1")

    objs = [
        b"1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n",
        b"2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj\n",
        b"3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >> endobj\n",
        b"4 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj\n",
        f"5 0 obj << /Length {len(stream_bytes)} >> stream\n".encode("latin-1") + stream_bytes + b"\nendstream endobj\n",
    ]
    buf = io.BytesIO()
    buf.write(b"%PDF-1.4\n")
    offsets = [0]
    for obj in objs:
        offsets.append(buf.tell())
        buf.write(obj)
    xref_pos = buf.tell()
    buf.write(f"xref\n0 {len(objs) + 1}\n0000000000 65535 f \n".encode("latin-1"))
    for off in offsets[1:]:
        buf.write(f"{off:010d} 00000 n \n".encode("latin-1"))
    buf.write(f"trailer << /Size {len(objs) + 1} /Root 1 0 R >>\nstartxref\n{xref_pos}\n%%EOF\n".encode("latin-1"))
    return buf.getvalue()


def _make_sample_pdf_with_toc() -> bytes:
    p1 = PdfReader(io.BytesIO(_make_minimal_text_pdf_page(["Chapter 1 Introduction", "Philosophy begins in wonder and reasoned inquiry into first principles."])))
    p2 = PdfReader(io.BytesIO(_make_minimal_text_pdf_page(["Chapter 2 Moral Law", "Act only according to that maxim whereby you can will it universal."])))
    writer = PdfWriter()
    writer.add_page(p1.pages[0])
    writer.add_page(p2.pages[0])
    writer.add_outline_item(title="Chapter 1 Introduction", page_number=0)
    writer.add_outline_item(title="Chapter 2 Moral Law", page_number=1)
    out = io.BytesIO()
    writer.write(out)
    return out.getvalue()


def _make_scanned_pdf() -> bytes:
    writer = PdfWriter()
    writer.add_blank_page(width=612, height=792)
    out = io.BytesIO()
    writer.write(out)
    return out.getvalue()


def test_offline_md_classical_en_detection_and_reupload(client):
    _, headers = register_and_headers(client, "reader1")

    md_content = (
        "# Mixed Philosophy Sample\n\n"
        "Kant argues that the categorical imperative binds all rational agents.\n\n"
        "子曰：学而时习之，不亦说乎？有朋自远方来，不亦乐乎？\n\n"
        "这是一段现代汉语白话文的说明，因此系统应当自动跳过翻译。\n\n"
        "```python\ndef hello():\n    return 'unchanged code'\n```\n\n"
        "$$\nE = mc^2\n$$\n"
    ).encode("utf-8")

    r = client.post(
        "/api/sources/offline/upload",
        data={"scope": "personal", "title": "Mixed Sample", "language_mode": "auto"},
        files={"file": ("sample.md", md_content, "text/markdown")},
        headers=headers,
    )
    assert r.status_code == 200, r.text
    src_id = r.json()["source"]["id"]

    src_detail = client.get(f"/api/sources/{src_id}", headers=headers).json()
    entry_id = src_detail["entries"][0]["id"]
    entry_detail = client.get(f"/api/entries/{entry_id}", headers=headers).json()
    blocks = entry_detail["blocks"]

    by_type = {b["block_type"]: b for b in blocks}
    assert by_type["code"]["needs_translation"] == 0
    assert by_type["math"]["needs_translation"] == 0

    paras = [b for b in blocks if b["block_type"] == "paragraph"]
    assert len(paras) == 3
    assert paras[0]["detected_language"] == "en" and paras[0]["needs_translation"] == 1
    assert paras[1]["detected_language"] == "classical_zh" and paras[1]["needs_translation"] == 1
    assert paras[2]["detected_language"] == "modern_zh" and paras[2]["needs_translation"] == 0

    # Cache a translation on the unchanged English block, and add an annotation
    en_block = paras[0]
    with get_db() as conn:
        conn.execute(
            """
            INSERT INTO block_translations(id, block_id, source_content_hash, translated_text, model_used, style_used, edited_by_admin, updated_at)
            VALUES (?, ?, ?, '康德认为绝对命令约束一切理性存在者。', 'mock', 'academic', 0, ?)
            """,
            (new_id(), en_block["id"], en_block["content_hash"], utc_now()),
        )

    # Incremental re-upload: modify the classical block, keep English block identical
    md_v2 = md_content.replace("有朋自远方来，不亦乐乎？".encode("utf-8"), "人不知而不愠，不亦君子乎？".encode("utf-8"))
    r2 = client.post(
        f"/api/sources/{src_id}/reupload",
        files={"file": ("sample.md", md_v2, "text/markdown")},
        headers=headers,
    )
    assert r2.status_code == 200, r2.text
    assert r2.json()["preserved_blocks"] >= 4
    assert r2.json()["changed_blocks"] == 1

    # Verify unchanged English block kept its cached translation!
    entry_v2 = client.get(f"/api/entries/{entry_id}", headers=headers).json()
    en_block_v2 = [b for b in entry_v2["blocks"] if b["id"] == en_block["id"]][0]
    assert en_block_v2["effective_translation"] == "康德认为绝对命令约束一切理性存在者。"


def test_pdf_toc_splitting_scanned_warning_and_zip_archive(client):
    _, headers = register_and_headers(client, "pdf_user")

    # 1. PDF with TOC splits into 2 chapter entries & serves original PDF blob
    pdf_bytes = _make_sample_pdf_with_toc()
    r = client.post(
        "/api/sources/offline/upload",
        data={"scope": "personal", "title": "Ethics Book", "pdf_split_mode": "auto_toc"},
        files={"file": ("ethics.pdf", pdf_bytes, "application/pdf")},
        headers=headers,
    )
    assert r.status_code == 200, r.text
    assert r.json()["entry_count"] == 2
    assert r.json()["scanned_pdfs"] == []

    src_id = r.json()["source"]["id"]
    entries = client.get(f"/api/sources/{src_id}", headers=headers).json()["entries"]
    assert entries[0]["title"] == "Chapter 1 Introduction"
    assert entries[1]["title"] == "Chapter 2 Moral Law"

    ed = client.get(f"/api/entries/{entries[0]['id']}", headers=headers).json()
    blob_sha = ed["entry"]["raw_blob_sha256"]
    assert blob_sha
    blob_resp = client.get(f"/api/blobs/{blob_sha}", headers=headers)
    assert blob_resp.status_code == 200
    assert blob_resp.headers["content-type"] == "application/pdf"

    # 2. Scanned PDF returns clear warning
    scanned = _make_scanned_pdf()
    r_scan = client.post(
        "/api/sources/offline/upload",
        data={"scope": "personal", "title": "Scanned Book"},
        files={"file": ("scan.pdf", scanned, "application/pdf")},
        headers=headers,
    )
    assert r_scan.status_code == 200
    assert r_scan.json()["scanned_pdfs"] == ["scan.pdf"]

    # 3. ZIP archive preserving directory tree
    zbuf = io.BytesIO()
    with zipfile.ZipFile(zbuf, "w") as zf:
        zf.writestr("docs/intro.md", "# Intro\n\nWelcome to the guide.")
        zf.writestr("docs/chapter1/notes.txt", "第一章 概论\n\n道可道，非常道。")
        zf.writestr("__MACOSX/._hidden.md", "ignore me")
    r_zip = client.post(
        "/api/sources/offline/upload",
        data={"scope": "personal", "title": "Archive Bundle"},
        files={"file": ("docs.zip", zbuf.getvalue(), "application/zip")},
        headers=headers,
    )
    assert r_zip.status_code == 200
    assert r_zip.json()["entry_count"] == 2
