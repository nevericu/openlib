from __future__ import annotations

import hashlib
import re
from dataclasses import dataclass, field
from typing import Any
from urllib.parse import urljoin

from bs4 import BeautifulSoup, NavigableString, Tag


@dataclass
class BlockDraft:
    block_type: str  # heading | paragraph | blockquote | code | math | list | table | image | hr
    raw_text: str
    level: int = 0
    meta: dict[str, Any] = field(default_factory=dict)
    blob_sha256: str | None = None

    @property
    def content_hash(self) -> str:
        payload = f"{self.block_type}:{self.level}:{self.raw_text.strip()}"
        return hashlib.sha256(payload.encode("utf-8")).hexdigest()


@dataclass
class ParsedEntryDraft:
    path: str
    slug: str
    title: str
    blocks: list[BlockDraft]
    meta: dict[str, Any] = field(default_factory=dict)
    parent_path: str | None = None
    sort_order: int = 0


def slugify(text: str) -> str:
    s = re.sub(r"[^\w\u4e00-\u9fff-]+", "-", text.strip().lower()).strip("-")
    return s[:80] or "untitled"


def _split_long_paragraph(text: str, max_len: int = 1600) -> list[str]:
    text = text.strip()
    if len(text) <= max_len:
        return [text] if text else []
    parts: list[str] = []
    sentences = re.split(r"(?<=[。！？.!?\n])\s*", text)
    buf = ""
    for sent in sentences:
        if not sent:
            continue
        if buf and len(buf) + len(sent) + 1 > max_len:
            parts.append(buf.strip())
            buf = sent
        else:
            buf = f"{buf} {sent}".strip() if buf else sent
    if buf.strip():
        parts.append(buf.strip())
    return parts


def parse_markdown_to_blocks(md_text: str) -> list[BlockDraft]:
    lines = md_text.replace("\r\n", "\n").replace("\r", "\n").split("\n")
    blocks: list[BlockDraft] = []
    i = 0
    n = len(lines)

    while i < n:
        line = lines[i]
        stripped = line.strip()

        if not stripped:
            i += 1
            continue

        # Fenced code block
        fence_m = re.match(r"^(`{3,}|~{3,})\s*([^\s`~]*)\s*$", stripped)
        if fence_m:
            fence_char = fence_m.group(1)[0]
            fence_len = len(fence_m.group(1))
            code_lang = fence_m.group(2)
            code_lines: list[str] = []
            i += 1
            while i < n:
                if re.match(rf"^{re.escape(fence_char)}{{{fence_len},}}\s*$", lines[i].strip()):
                    i += 1
                    break
                code_lines.append(lines[i])
                i += 1
            blocks.append(BlockDraft("code", "\n".join(code_lines), meta={"language": code_lang}))
            continue

        # Display math block $$ ... $$
        if stripped.startswith("$$"):
            if stripped.endswith("$$") and len(stripped) > 4:
                blocks.append(BlockDraft("math", stripped[2:-2].strip()))
                i += 1
                continue
            math_lines = [stripped[2:]]
            i += 1
            while i < n:
                if lines[i].strip().endswith("$$"):
                    math_lines.append(lines[i].strip()[:-2])
                    i += 1
                    break
                math_lines.append(lines[i])
                i += 1
            blocks.append(BlockDraft("math", "\n".join(math_lines).strip()))
            continue

        # Horizontal rule
        if re.match(r"^(\*{3,}|-{3,}|_{3,})\s*$", stripped):
            blocks.append(BlockDraft("hr", "---"))
            i += 1
            continue

        # ATX Heading
        h_m = re.match(r"^(#{1,6})\s+(.+?)\s*#*$", stripped)
        if h_m:
            blocks.append(BlockDraft("heading", h_m.group(2).strip(), level=len(h_m.group(1))))
            i += 1
            continue

        # Standalone image ![alt](src)
        img_m = re.match(r"^!\[([^\]]*)\]\(([^)\s]+)(?:\s+\"([^\"]*)\")?\)\s*$", stripped)
        if img_m:
            alt, src = img_m.group(1), img_m.group(2)
            blocks.append(BlockDraft("image", alt or src, meta={"src": src, "alt": alt}))
            i += 1
            continue

        # Blockquote
        if stripped.startswith(">"):
            q_lines: list[str] = []
            while i < n and lines[i].strip().startswith(">"):
                q_lines.append(re.sub(r"^\s*>\s?", "", lines[i]))
                i += 1
            q_text = "\n".join(q_lines).strip()
            if q_text:
                blocks.append(BlockDraft("blockquote", q_text))
            continue

        # Markdown Table
        if "|" in stripped and i + 1 < n and re.match(r"^\s*\|?[\s:-]+\|[\s|:-]*$", lines[i + 1]):
            t_lines = [lines[i], lines[i + 1]]
            i += 2
            while i < n and lines[i].strip() and "|" in lines[i]:
                t_lines.append(lines[i])
                i += 1
            blocks.append(BlockDraft("table", "\n".join(t_lines)))
            continue

        # List (bullet or ordered)
        if re.match(r"^\s*([-*+]|\d+\.)\s+", line):
            l_lines: list[str] = []
            while i < n and (
                re.match(r"^\s*([-*+]|\d+\.)\s+", lines[i])
                or (lines[i].startswith("  ") and lines[i].strip())
            ):
                l_lines.append(lines[i])
                i += 1
            blocks.append(BlockDraft("list", "\n".join(l_lines).strip()))
            continue

        # Paragraph (with setext heading check)
        p_lines = [line]
        i += 1
        while i < n:
            nxt = lines[i]
            nxt_s = nxt.strip()
            if not nxt_s:
                break
            if re.match(r"^(=+|-{2,})\s*$", nxt_s) and len(p_lines) == 1:
                lvl = 1 if nxt_s.startswith("=") else 2
                blocks.append(BlockDraft("heading", p_lines[0].strip(), level=lvl))
                p_lines = []
                i += 1
                break
            if (
                re.match(r"^(#{1,6})\s+", nxt_s)
                or re.match(r"^(`{3,}|~{3,})", nxt_s)
                or nxt_s.startswith("$$")
                or nxt_s.startswith(">")
                or re.match(r"^\s*([-*+]|\d+\.)\s+", nxt)
                or re.match(r"^!\[([^\]]*)\]\(([^)\s]+)\)\s*$", nxt_s)
            ):
                break
            p_lines.append(nxt)
            i += 1
        if p_lines:
            para = "\n".join(p_lines).strip()
            for chunk in _split_long_paragraph(para):
                blocks.append(BlockDraft("paragraph", chunk))

    return blocks


def parse_text_to_blocks(txt: str) -> list[BlockDraft]:
    normalized = txt.replace("\r\n", "\n").replace("\r", "\n")
    raw_paras = re.split(r"\n\s*\n+", normalized)
    blocks: list[BlockDraft] = []
    heading_re = re.compile(
        r"^(第[一二三四五六七八九十百千万0-9]+[章节卷回篇节].{0,40}|卷[一二三四五六七八九十0-9]+.{0,30}|Chapter\s+\d+.*|Section\s+\d+.*|PART\s+[IVX\d]+.*)$",
        re.IGNORECASE,
    )
    for para in raw_paras:
        cleaned = para.strip()
        if not cleaned:
            continue
        lines = [ln.strip() for ln in cleaned.split("\n") if ln.strip()]
        if len(lines) == 1 and len(lines[0]) <= 80 and heading_re.match(lines[0]):
            blocks.append(BlockDraft("heading", lines[0], level=2))
            continue
        merged = " ".join(lines) if all(ord(c) < 128 for c in lines[0][:20]) else "\n".join(lines)
        for chunk in _split_long_paragraph(merged):
            blocks.append(BlockDraft("paragraph", chunk))
    return blocks


def _inline_html_to_md(node: Tag | NavigableString, base_url: str | None = None) -> str:
    if isinstance(node, NavigableString):
        return re.sub(r"\s+", " ", str(node))

    name = (node.name or "").lower()
    if name in ("script", "style", "noscript", "button", "svg"):
        if name == "script" and "math/tex" in (node.get("type") or ""):
            tex = node.get_text().strip()
            if "mode=display" in (node.get("type") or ""):
                return f"\n$${tex}$$\n"
            return f"${tex}$"
        return ""

    # KaTeX / MathJax annotation extraction
    if name in ("span", "mjx-container") and (
        "katex" in (node.get("class") or [])
        or "math" in (node.get("class") or [])
        or name == "mjx-container"
    ):
        ann = node.find("annotation", attrs={"encoding": "application/x-tex"})
        if ann and ann.get_text().strip():
            return f"${ann.get_text().strip()}$"

    if name == "br":
        return "\n"
    if name == "code":
        txt = node.get_text()
        return f"`{txt}`"
    if name in ("strong", "b"):
        inner = "".join(_inline_html_to_md(c, base_url) for c in node.children).strip()
        return f"**{inner}**" if inner else ""
    if name in ("em", "i"):
        inner = "".join(_inline_html_to_md(c, base_url) for c in node.children).strip()
        return f"*{inner}*" if inner else ""
    if name == "a":
        inner = "".join(_inline_html_to_md(c, base_url) for c in node.children).strip()
        href = (node.get("href") or "").strip()
        if not inner:
            return ""
        if href and not href.startswith(("javascript:", "mailto:")):
            resolved = urljoin(base_url, href) if base_url else href
            return f"[{inner}]({resolved})"
        return inner
    if name == "img":
        src = (node.get("src") or "").strip()
        alt = (node.get("alt") or "").strip()
        if src:
            resolved = urljoin(base_url, src) if base_url else src
            return f"![{alt}]({resolved})"
        return ""
    if name == "sup":
        inner = "".join(_inline_html_to_md(c, base_url) for c in node.children).strip()
        return f"^{inner}" if inner else ""

    return "".join(_inline_html_to_md(c, base_url) for c in node.children)


def _extract_code_language(tag: Tag) -> str:
    for el in (tag, tag.find("code")):
        if not el:
            continue
        for cls in el.get("class") or []:
            m = re.match(r"(?:language-|lang-|highlight-)([A-Za-z0-9_+-]+)", str(cls))
            if m:
                return m.group(1)
    return ""


def _table_to_markdown(table: Tag, base_url: str | None) -> str:
    rows = table.find_all("tr")
    if not rows:
        return ""
    grid: list[list[str]] = []
    for tr in rows:
        cells = tr.find_all(["th", "td"])
        if not cells:
            continue
        grid.append([_inline_html_to_md(c, base_url).strip().replace("|", "\\|").replace("\n", " ") for c in cells])
    if not grid:
        return ""
    max_cols = max(len(r) for r in grid)
    norm = [r + [""] * (max_cols - len(r)) for r in grid]
    header = "| " + " | ".join(norm[0]) + " |"
    sep = "| " + " | ".join(["---"] * max_cols) + " |"
    body = ["| " + " | ".join(r) + " |" for r in norm[1:]]
    return "\n".join([header, sep, *body])


def parse_html_to_blocks(root: Tag | BeautifulSoup, base_url: str | None = None) -> list[BlockDraft]:
    blocks: list[BlockDraft] = []
    skip_tags = {"script", "style", "noscript", "nav", "footer", "header", "aside", "form", "button", "iframe"}

    def _walk(el: Tag) -> None:
        for child in el.children:
            if isinstance(child, NavigableString):
                txt = re.sub(r"\s+", " ", str(child)).strip()
                if len(txt) >= 3:
                    blocks.append(BlockDraft("paragraph", txt))
                continue
            if not isinstance(child, Tag):
                continue
            name = (child.name or "").lower()
            if name in skip_tags:
                if name == "script" and "math/tex" in (child.get("type") or "") and "display" in (child.get("type") or ""):
                    tex = child.get_text().strip()
                    if tex:
                        blocks.append(BlockDraft("math", tex))
                continue

            # Skip common TOC/sidebar/edit widgets
            cls_str = " ".join(str(c) for c in (child.get("class") or [])).lower()
            el_id = (child.get("id") or "").lower()
            if any(k in cls_str for k in ("headerlink", "toc-backref", "breadcrumbs", "sphinxsidebar", "edit-this-page", "nav-links")):
                continue
            if el_id in ("toc", "site-credits", "footer", "article-copyright", "header-wrapper", "navigation"):
                continue

            if name in ("h1", "h2", "h3", "h4", "h5", "h6"):
                # Remove permalink symbols like ¶ or #
                for a in child.find_all("a", class_=re.compile(r"headerlink|hash-link|anchor")):
                    a.decompose()
                text = _inline_html_to_md(child, base_url).strip()
                text = re.sub(r"\s*[¶#§]\s*$", "", text).strip()
                if text:
                    blocks.append(BlockDraft("heading", text, level=int(name[1])))
                continue

            if name == "hr":
                blocks.append(BlockDraft("hr", "---"))
                continue

            if name == "pre":
                code_text = child.get_text().strip("\n")
                if code_text:
                    blocks.append(BlockDraft("code", code_text, meta={"language": _extract_code_language(child)}))
                continue

            if "math" in cls_str and name in ("div", "section"):
                ann = child.find("annotation", attrs={"encoding": "application/x-tex"})
                tex = ann.get_text().strip() if ann else child.get_text().strip()
                tex = tex.strip("$").strip()
                if tex:
                    blocks.append(BlockDraft("math", tex))
                continue

            if name == "blockquote":
                text = "\n".join(
                    _inline_html_to_md(p, base_url).strip()
                    for p in (child.find_all("p") or [child])
                    if _inline_html_to_md(p, base_url).strip()
                ).strip()
                if text:
                    blocks.append(BlockDraft("blockquote", text))
                continue

            if name == "figure":
                img = child.find("img")
                cap = child.find("figcaption")
                if img and img.get("src"):
                    src = urljoin(base_url, str(img["src"])) if base_url else str(img["src"])
                    alt = (cap.get_text(" ", strip=True) if cap else (img.get("alt") or "")).strip()
                    blocks.append(BlockDraft("image", alt or src, meta={"src": src, "alt": alt}))
                    continue

            if name == "img":
                src = (child.get("src") or "").strip()
                if src:
                    resolved = urljoin(base_url, src) if base_url else src
                    alt = (child.get("alt") or "").strip()
                    blocks.append(BlockDraft("image", alt or resolved, meta={"src": resolved, "alt": alt}))
                continue

            if name == "table":
                md_table = _table_to_markdown(child, base_url)
                if md_table:
                    blocks.append(BlockDraft("table", md_table))
                continue

            if name in ("ul", "ol"):
                items: list[str] = []
                for idx, li in enumerate(child.find_all("li", recursive=False), start=1):
                    prefix = f"{idx}. " if name == "ol" else "- "
                    txt = _inline_html_to_md(li, base_url).strip()
                    if txt:
                        items.append(f"{prefix}{txt}")
                if items:
                    blocks.append(BlockDraft("list", "\n".join(items)))
                continue

            if name == "p":
                imgs = child.find_all("img")
                text_only = child.get_text(strip=True)
                if len(imgs) == 1 and not text_only and imgs[0].get("src"):
                    src = urljoin(base_url, str(imgs[0]["src"])) if base_url else str(imgs[0]["src"])
                    alt = (imgs[0].get("alt") or "").strip()
                    blocks.append(BlockDraft("image", alt or src, meta={"src": src, "alt": alt}))
                    continue
                md = _inline_html_to_md(child, base_url).strip()
                if md:
                    if md.startswith("$$") and md.endswith("$$") and len(md) > 4:
                        blocks.append(BlockDraft("math", md[2:-2].strip()))
                    else:
                        for chunk in _split_long_paragraph(md):
                            blocks.append(BlockDraft("paragraph", chunk))
                continue

            if name == "dl":
                for dt in child.find_all(["dt", "dd"], recursive=False):
                    md = _inline_html_to_md(dt, base_url).strip()
                    if md:
                        prefix = "**" + md + "**" if dt.name == "dt" else md
                        blocks.append(BlockDraft("paragraph", prefix))
                continue

            # Container divs/sections/articles
            if name in ("div", "section", "article", "main", "dd", "body"):
                if "highlight" in cls_str and child.find("pre"):
                    pre = child.find("pre")
                    if pre:
                        code_text = pre.get_text().strip("\n")
                        if code_text:
                            blocks.append(
                                BlockDraft("code", code_text, meta={"language": _extract_code_language(child)})
                            )
                        continue
                _walk(child)
                continue

            # Fallback inline element
            md = _inline_html_to_md(child, base_url).strip()
            if md:
                blocks.append(BlockDraft("paragraph", md))

    _walk(root)
    return blocks


def parse_pdf_bytes_to_entries(
    pdf_bytes: bytes,
    base_title: str,
    split_mode: str = "auto_toc",  # auto_toc | fixed_pages | single
    chunk_pages: int = 20,
    path_prefix: str = "",
) -> tuple[list[ParsedEntryDraft], bool]:
    """Parse PDF bytes into structured chapter/chunk entries using pypdf. Returns (entries, is_scanned)."""
    import io

    from pypdf import PdfReader

    reader = PdfReader(io.BytesIO(pdf_bytes))
    page_count = len(reader.pages)
    if page_count == 0:
        return [], False

    # Extract text per page & detect scanned image-only PDFs
    sample_pages = min(page_count, 8)
    page_texts: dict[int, str] = {}
    extracted_chars = 0
    for pno in range(sample_pages):
        txt = (reader.pages[pno].extract_text() or "").strip()
        page_texts[pno] = txt
        extracted_chars += len(txt)

    is_scanned = extracted_chars < max(30, sample_pages * 15)
    if is_scanned:
        warning_blocks = [
            BlockDraft("heading", base_title, level=1),
            BlockDraft(
                "blockquote",
                f"检测到该 PDF（共 {page_count} 页）缺少可提取的电子文本层，疑似为纯扫描图片版 PDF。"
                "当前版本暂不支持自动 OCR 识别，你可以直接点击上方「查看原 PDF」按钮浏览或下载原始文档。",
            ),
        ]
        p = f"{path_prefix}/{slugify(base_title)}".strip("/") if path_prefix else slugify(base_title)
        return [
            ParsedEntryDraft(
                path=p,
                slug=slugify(base_title),
                title=base_title,
                blocks=warning_blocks,
                meta={"is_scanned": True, "page_start": 1, "page_end": page_count, "page_count": page_count},
            )
        ], True

    def _get_page_text(pno: int) -> str:
        if pno not in page_texts:
            page_texts[pno] = (reader.pages[pno].extract_text() or "").strip()
        return page_texts[pno]

    def _extract_range(start_p: int, end_p: int) -> list[BlockDraft]:
        out: list[BlockDraft] = []
        heading_re = re.compile(
            r"^(Chapter\s+\d+.*|Section\s+\d+.*|PART\s+[IVX\d]+.*|第[一二三四五六七八九十百千万0-9]+[章节卷回篇].{0,40}|\d+(?:\.\d+)*\s+[A-Z\u4e00-\u9fff].{1,80})$",
            re.IGNORECASE,
        )
        for pno in range(start_p, end_p + 1):
            raw = _get_page_text(pno)
            if not raw:
                continue
            lines = [ln.strip() for ln in raw.replace("\r\n", "\n").split("\n")]
            para_buf: list[str] = []

            def _flush_buf() -> None:
                if not para_buf:
                    return
                merged = ""
                for ln in para_buf:
                    if not merged:
                        merged = ln
                    elif merged.endswith("-") and len(merged) > 1 and merged[-2].isalpha():
                        merged = merged[:-1] + ln
                    elif any("\u4e00" <= ch <= "\u9fff" for ch in merged[-2:] + ln[:2]):
                        merged = merged + ln
                    else:
                        merged = merged + " " + ln
                merged = re.sub(r"\s+", " ", merged).strip()
                para_buf.clear()
                if not merged or re.fullmatch(r"\d{1,4}", merged):
                    return
                for chunk in _split_long_paragraph(merged):
                    out.append(BlockDraft("paragraph", chunk, meta={"page": pno + 1}))

            for ln in lines:
                if not ln:
                    _flush_buf()
                    continue
                if re.fullmatch(r"\d{1,4}", ln):
                    continue
                if len(ln) <= 100 and heading_re.match(ln):
                    _flush_buf()
                    out.append(BlockDraft("heading", ln, level=2, meta={"page": pno + 1}))
                    continue
                para_buf.append(ln)
            _flush_buf()
        return out

    # Parse nested PDF Outline / TOC bookmarks
    def _flatten_outline(items: list[Any], depth: int = 1) -> list[tuple[int, str, int]]:
        flat: list[tuple[int, str, int]] = []
        for item in items:
            if isinstance(item, list):
                flat.extend(_flatten_outline(item, depth + 1))
            else:
                try:
                    t = str(getattr(item, "title", "") or "").strip()
                    pidx = reader.get_destination_page_number(item)
                    if t and pidx is not None and 0 <= pidx < page_count:
                        flat.append((depth, t, int(pidx)))
                except Exception:
                    continue
        return flat

    ranges: list[tuple[str, int, int]] = []
    if split_mode == "auto_toc":
        try:
            raw_outline = reader.outline or []
        except Exception:
            raw_outline = []
        toc = _flatten_outline(raw_outline)
        if toc:
            top_entries = [t for t in toc if t[0] == 1]
            chosen = top_entries if len(top_entries) >= 2 else [t for t in toc if t[0] <= 2]
            if len(chosen) >= 2:
                deduped: list[tuple[str, int]] = []
                for _, title, sp in chosen:
                    if not deduped or sp > deduped[-1][1]:
                        deduped.append((title, sp))
                if deduped and deduped[0][1] > 0:
                    deduped.insert(0, ("前言 / 扉页", 0))
                for idx, (title, sp) in enumerate(deduped):
                    ep = deduped[idx + 1][1] - 1 if idx + 1 < len(deduped) else page_count - 1
                    ranges.append((title, sp, max(sp, ep)))

    if not ranges:
        if split_mode == "single" or (split_mode == "auto_toc" and page_count <= chunk_pages):
            ranges.append((base_title, 0, page_count - 1))
        else:
            step = max(1, chunk_pages)
            for sp in range(0, page_count, step):
                ep = min(page_count - 1, sp + step - 1)
                ranges.append((f"{base_title}（第 {sp + 1}-{ep + 1} 页）", sp, ep))

    entries: list[ParsedEntryDraft] = []
    for idx, (ch_title, sp, ep) in enumerate(ranges):
        ch_blocks = _extract_range(sp, ep)
        if not ch_blocks:
            ch_blocks = [BlockDraft("paragraph", f"（第 {sp + 1}-{ep + 1} 页无纯文本内容，可切换查看原 PDF）")]
        ch_slug = f"{idx + 1:03d}-{slugify(ch_title)}" if len(ranges) > 1 else slugify(base_title)
        full_path = f"{path_prefix}/{ch_slug}".strip("/") if path_prefix else ch_slug
        entries.append(
            ParsedEntryDraft(
                path=full_path,
                slug=ch_slug,
                title=ch_title,
                blocks=ch_blocks,
                sort_order=idx,
                meta={"page_start": sp + 1, "page_end": ep + 1, "page_count": page_count, "is_scanned": False},
            )
        )
    return entries, False
