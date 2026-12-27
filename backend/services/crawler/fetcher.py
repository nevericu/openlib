from __future__ import annotations

import asyncio
import logging
import sqlite3
from urllib.parse import urlparse

import httpx

from backend.config import settings
from backend.services.blobs import save_blob
from backend.services.crawler.base import FetchResponse
from backend.services.parser import BlockDraft

logger = logging.getLogger(__name__)

DEFAULT_HEADERS = {
    "User-Agent": "SmartLibrary/0.1 (+https://local.smartlibrary; polite personal knowledge archiver)",
    "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
    "Accept-Language": "en-US,en;q=0.9,zh-CN;q=0.8",
}

_host_locks: dict[str, asyncio.Semaphore] = {}


def _get_host_semaphore(url: str) -> asyncio.Semaphore:
    host = urlparse(url).netloc or "default"
    sem = _host_locks.get(host)
    if sem is None:
        sem = asyncio.Semaphore(settings.crawler_concurrency)
        _host_locks[host] = sem
    return sem


async def fetch_url_http(
    url: str,
    etag: str | None = None,
    last_modified: str | None = None,
    client: httpx.AsyncClient | None = None,
) -> FetchResponse:
    headers = dict(DEFAULT_HEADERS)
    if etag:
        headers["If-None-Match"] = etag
    if last_modified:
        headers["If-Modified-Since"] = last_modified

    sem = _get_host_semaphore(url)
    async with sem:
        own_client = client is None
        http = client or httpx.AsyncClient(
            timeout=settings.default_http_timeout,
            follow_redirects=True,
            headers=DEFAULT_HEADERS,
        )
        try:
            last_exc: Exception | None = None
            for attempt in range(3):
                try:
                    resp = await http.get(url, headers=headers)
                    if resp.status_code == 304:
                        return FetchResponse(
                            url=str(resp.url),
                            status_code=304,
                            etag=resp.headers.get("etag") or etag,
                            last_modified=resp.headers.get("last-modified") or last_modified,
                            not_modified=True,
                        )
                    if resp.status_code in (404, 410):
                        return FetchResponse(url=str(resp.url), status_code=resp.status_code, not_found=True)
                    resp.raise_for_status()
                    return FetchResponse(
                        url=str(resp.url),
                        status_code=resp.status_code,
                        html=resp.text,
                        etag=resp.headers.get("etag"),
                        last_modified=resp.headers.get("last-modified"),
                    )
                except (httpx.TimeoutException, httpx.TransportError, httpx.HTTPStatusError) as exc:
                    last_exc = exc
                    if isinstance(exc, httpx.HTTPStatusError) and exc.response.status_code < 500 and exc.response.status_code != 429:
                        raise
                    await asyncio.sleep(0.6 * (attempt + 1))
            assert last_exc is not None
            raise last_exc
        finally:
            if settings.crawler_delay_seconds > 0:
                await asyncio.sleep(settings.crawler_delay_seconds)
            if own_client:
                await http.aclose()


async def fetch_url_playwright(url: str) -> FetchResponse:
    try:
        from playwright.async_api import async_playwright
    except ImportError as exc:
        raise RuntimeError(
            "当前环境未安装 Playwright。如需抓取纯 JS 动态渲染站点，请运行 `uv sync --extra playwright && uv run playwright install chromium`。"
        ) from exc

    async with async_playwright() as p:
        browser = await p.chromium.launch(headless=True)
        try:
            page = await browser.new_page(user_agent=DEFAULT_HEADERS["User-Agent"])
            resp = await page.goto(url, wait_until="networkidle", timeout=35000)
            status = resp.status if resp else 200
            if status in (404, 410):
                return FetchResponse(url=page.url, status_code=status, not_found=True)
            html = await page.content()
            return FetchResponse(url=page.url, status_code=status, html=html)
        finally:
            await browser.close()


async def localize_block_images(
    conn: sqlite3.Connection,
    blocks: list[BlockDraft],
    client: httpx.AsyncClient | None = None,
) -> None:
    """Download embedded image blocks to data/blobs/ for offline viewing; gracefully retain remote src on failure."""
    img_blocks = [b for b in blocks if b.block_type == "image" and b.meta.get("src")]
    if not img_blocks:
        return
    own_client = client is None
    http = client or httpx.AsyncClient(timeout=15.0, follow_redirects=True, headers=DEFAULT_HEADERS)
    try:
        for blk in img_blocks:
            src = str(blk.meta.get("src") or "")
            if not src.startswith(("http://", "https://")):
                continue
            try:
                resp = await http.get(src)
                if resp.status_code != 200 or len(resp.content) > 15 * 1024 * 1024:
                    continue
                ctype = (resp.headers.get("content-type") or "").split(";")[0].strip()
                if not ctype.startswith("image/"):
                    continue
                sha = save_blob(conn, resp.content, mime_type=ctype, original_filename=src.rsplit("/", 1)[-1][:120])
                blk.blob_sha256 = sha
                blk.meta["blob_sha256"] = sha
            except Exception as exc:
                logger.debug("Failed to localize image %s: %s", src, exc)
    finally:
        if own_client:
            await http.aclose()
