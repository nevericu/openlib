from __future__ import annotations

import re
from urllib.parse import urljoin, urlparse, urlunparse
from xml.etree import ElementTree as ET

import httpx
from bs4 import BeautifulSoup, Tag

from backend.services.crawler.base import CatalogItem, FetchResponse, ParsedPage
from backend.services.crawler.fetcher import fetch_url_http, fetch_url_playwright
from backend.services.parser import BlockDraft, parse_html_to_blocks, slugify

MAX_CATALOG_ITEMS = 2500


def normalize_url(url: str) -> str:
    parsed = urlparse(url.strip())
    scheme = parsed.scheme.lower() or "https"
    netloc = parsed.netloc.lower()
    path = parsed.path or "/"
    return urlunparse((scheme, netloc, path, "", "", ""))


def url_to_rel_path(url: str, root_url: str) -> str:
    u = urlparse(normalize_url(url))
    r = urlparse(normalize_url(root_url))
    u_path = u.path.strip("/")
    r_path = r.path.strip("/")
    if r_path and not r_path.endswith(".html") and u_path.startswith(r_path + "/"):
        rel = u_path[len(r_path) + 1 :]
    else:
        rel = u_path
    return rel or "index"


def detect_adapter_type(root_url: str, html: str = "") -> str:
    host = urlparse(root_url).netloc.lower()
    if "plato.stanford.edu" in host:
        return "sep"
    if "readthedocs.io" in host or "readthedocs.org" in host:
        return "readthedocs"
    low = html.lower()
    if 'content="sphinx' in low or "wy-nav-side" in low or "readthedocs" in low:
        return "readthedocs"
    if "md-sidebar" in low or "mkdocs" in low:
        return "mkdocs"
    if "docusaurus" in low or "theme-doc-sidebar" in low:
        return "docusaurus"
    return "generic"


async def _try_fetch_sitemap(root_url: str, client: httpx.AsyncClient | None = None) -> list[str]:
    parsed = urlparse(root_url)
    base_origin = f"{parsed.scheme}://{parsed.netloc}"
    candidates = [
        urljoin(root_url.rstrip("/") + "/", "sitemap.xml"),
        f"{base_origin}/sitemap.xml",
    ]
    seen_cands: set[str] = set()
    urls: list[str] = []

    for cand in candidates:
        if cand in seen_cands:
            continue
        seen_cands.add(cand)
        try:
            resp = await fetch_url_http(cand, client=client)
            if resp.not_found or not resp.html:
                continue
            root_el = ET.fromstring(resp.html.encode("utf-8", errors="ignore"))
            for loc in root_el.iter():
                if loc.tag.endswith("loc") and loc.text:
                    u = normalize_url(loc.text)
                    if urlparse(u).netloc == parsed.netloc:
                        urls.append(u)
            if urls:
                break
        except Exception:
            continue

    # Restrict to root path prefix if root_url has a non-root prefix
    r_prefix = parsed.path.rstrip("/")
    if r_prefix and not r_prefix.endswith(".html"):
        filtered = [u for u in urls if urlparse(u).path.startswith(r_prefix)]
        if filtered:
            urls = filtered
    return list(dict.fromkeys(urls))[:MAX_CATALOG_ITEMS]


class SiteAdapter:
    name: str = "generic"

    async def discover_catalog(
        self,
        root_url: str,
        use_playwright: bool = False,
        client: httpx.AsyncClient | None = None,
    ) -> tuple[str, list[CatalogItem]]:
        raise NotImplementedError

    def extract_page(self, url: str, html: str) -> ParsedPage:
        raise NotImplementedError

    async def fetch_and_parse(
        self,
        url: str,
        etag: str | None = None,
        last_modified: str | None = None,
        use_playwright: bool = False,
        client: httpx.AsyncClient | None = None,
    ) -> ParsedPage:
        resp: FetchResponse
        if use_playwright:
            resp = await fetch_url_playwright(url)
        else:
            resp = await fetch_url_http(url, etag=etag, last_modified=last_modified, client=client)

        if resp.not_modified:
            return ParsedPage(
                url=resp.url,
                title="",
                etag=resp.etag,
                last_modified=resp.last_modified,
                not_modified=True,
            )
        if resp.not_found:
            return ParsedPage(url=resp.url, title="", not_found=True)

        parsed = self.extract_page(resp.url, resp.html)
        # Tiered fallback: if HTTP returned virtually empty content, try Playwright lazily if available
        if not use_playwright and len(parsed.blocks) == 0:
            try:
                pw_resp = await fetch_url_playwright(url)
                if pw_resp.html:
                    parsed = self.extract_page(pw_resp.url, pw_resp.html)
            except Exception:
                pass

        parsed.etag = resp.etag
        parsed.last_modified = resp.last_modified
        return parsed


class SEPAdapter(SiteAdapter):
    """Stanford Encyclopedia of Philosophy (plato.stanford.edu) adapter."""

    name = "sep"

    async def discover_catalog(
        self,
        root_url: str,
        use_playwright: bool = False,
        client: httpx.AsyncClient | None = None,
    ) -> tuple[str, list[CatalogItem]]:
        norm = normalize_url(root_url)
        parsed_u = urlparse(norm)

        # If user pointed directly to a single SEP entry, index that entry directly
        if "/entries/" in parsed_u.path and parsed_u.path.strip("/") != "entries":
            resp = await (fetch_url_playwright(norm) if use_playwright else fetch_url_http(norm, client=client))
            page = self.extract_page(resp.url, resp.html)
            rel = url_to_rel_path(resp.url, "https://plato.stanford.edu/")
            return page.title or "Stanford Encyclopedia of Philosophy Entry", [
                CatalogItem(path=rel, title=page.title or rel, url=normalize_url(resp.url), sort_order=0)
            ]

        contents_url = "https://plato.stanford.edu/contents.html"
        resp = await (fetch_url_playwright(contents_url) if use_playwright else fetch_url_http(contents_url, client=client))
        soup = BeautifulSoup(resp.html, "lxml")
        items: list[CatalogItem] = []
        seen: set[str] = set()
        for a in soup.select("a[href]"):
            href = str(a.get("href") or "")
            if "entries/" not in href:
                continue
            full = normalize_url(urljoin(contents_url, href))
            if full in seen or "/entries/" not in urlparse(full).path:
                continue
            seen.add(full)
            title = a.get_text(" ", strip=True)
            if not title:
                continue
            rel = url_to_rel_path(full, "https://plato.stanford.edu/")
            items.append(CatalogItem(path=rel, title=title, url=full, sort_order=len(items)))
            if len(items) >= MAX_CATALOG_ITEMS:
                break
        return "Stanford Encyclopedia of Philosophy", items

    def extract_page(self, url: str, html: str) -> ParsedPage:
        soup = BeautifulSoup(html, "lxml")
        title_el = soup.select_one("#aueditable h1") or soup.select_one("h1") or soup.select_one("title")
        title = title_el.get_text(" ", strip=True) if title_el else url
        title = re.sub(r"\s*\(Stanford Encyclopedia of Philosophy\)\s*$", "", title, flags=re.I)

        container = soup.select_one("#aueditable") or soup.select_one("#article-content") or soup.select_one("main") or soup.body
        blocks: list[BlockDraft] = []
        if container:
            # Remove SEP nav/metadata clutter
            for sel in ("#toc", "#article-copyright", "#academic-tools", "#other-internet-resources", "#related-entries"):
                for el in container.select(sel):
                    el.decompose()
            blocks = parse_html_to_blocks(container, base_url=url)
        return ParsedPage(url=url, title=title, blocks=blocks)


class DocsSiteAdapter(SiteAdapter):
    """Unified adapter for Read the Docs (Sphinx), MkDocs, and Docusaurus sites."""

    def __init__(self, name: str = "readthedocs") -> None:
        self.name = name

    async def discover_catalog(
        self,
        root_url: str,
        use_playwright: bool = False,
        client: httpx.AsyncClient | None = None,
    ) -> tuple[str, list[CatalogItem]]:
        norm_root = normalize_url(root_url)
        resp = await (fetch_url_playwright(norm_root) if use_playwright else fetch_url_http(norm_root, client=client))
        soup = BeautifulSoup(resp.html, "lxml")
        site_title = (soup.title.get_text(" ", strip=True) if soup.title else urlparse(norm_root).netloc) or norm_root

        nav_selectors = [
            ".wy-menu-vertical a[href]",
            ".toctree-wrapper a[href]",
            "nav.bd-links a[href]",
            ".md-nav__link[href]",
            ".menu__link[href]",
            ".theme-doc-sidebar-menu a[href]",
            ".VPSidebar a[href]",
            "aside a[href]",
            "nav a[href]",
        ]

        parsed_root = urlparse(norm_root)
        root_prefix = parsed_root.path.rstrip("/")
        if root_prefix.endswith(".html"):
            root_prefix = root_prefix.rsplit("/", 1)[0]

        items: list[CatalogItem] = []
        seen: set[str] = set()

        def _add(u: str, title: str) -> None:
            nu = normalize_url(u)
            pu = urlparse(nu)
            if pu.netloc != parsed_root.netloc:
                return
            if root_prefix and not pu.path.startswith(root_prefix):
                return
            if any(pu.path.lower().endswith(ext) for ext in (".png", ".jpg", ".jpeg", ".gif", ".svg", ".pdf", ".zip", ".css", ".js", ".xml", ".json")):
                return
            if nu in seen:
                return
            seen.add(nu)
            rel = url_to_rel_path(nu, norm_root)
            clean_title = title.strip() or rel.rsplit("/", 1)[-1].replace("-", " ").replace("_", " ").replace(".html", "")
            items.append(CatalogItem(path=rel, title=clean_title, url=nu, sort_order=len(items)))

        # Always include root page itself
        _add(norm_root, site_title)

        for sel in nav_selectors:
            links = soup.select(sel)
            if not links:
                continue
            for a in links:
                href = str(a.get("href") or "").strip()
                if not href or href.startswith(("#", "javascript:", "mailto:")):
                    continue
                _add(urljoin(resp.url, href), a.get_text(" ", strip=True))
                if len(items) >= MAX_CATALOG_ITEMS:
                    break
            if len(items) >= 5:
                break

        # Enrich with sitemap.xml if sidebar was sparse
        if len(items) < 5:
            sitemap_urls = await _try_fetch_sitemap(norm_root, client=client)
            for su in sitemap_urls:
                _add(su, "")

        return site_title, items

    def extract_page(self, url: str, html: str) -> ParsedPage:
        soup = BeautifulSoup(html, "lxml")
        h1 = soup.select_one("main h1, article h1, [role='main'] h1, h1")
        title = h1.get_text(" ", strip=True) if h1 else (soup.title.get_text(" ", strip=True) if soup.title else url)
        title = re.sub(r"\s*[¶#§]\s*$", "", title).strip()

        selectors = [
            "article.md-content__inner",
            ".theme-doc-markdown",
            "article.bd-article",
            "[role='main'] .document",
            "[role='main']",
            ".vp-doc",
            "article",
            "main",
        ]
        container: Tag | None = None
        for sel in selectors:
            found = soup.select_one(sel)
            if found and len(found.get_text(strip=True)) > 40:
                container = found
                break
        if container is None:
            container = soup.body

        blocks = parse_html_to_blocks(container, base_url=url) if container else []
        return ParsedPage(url=url, title=title, blocks=blocks)


class GenericAdapter(SiteAdapter):
    name = "generic"

    async def discover_catalog(
        self,
        root_url: str,
        use_playwright: bool = False,
        client: httpx.AsyncClient | None = None,
    ) -> tuple[str, list[CatalogItem]]:
        norm_root = normalize_url(root_url)
        resp = await (fetch_url_playwright(norm_root) if use_playwright else fetch_url_http(norm_root, client=client))
        soup = BeautifulSoup(resp.html, "lxml")
        site_title = (soup.title.get_text(" ", strip=True) if soup.title else urlparse(norm_root).netloc) or norm_root

        parsed_root = urlparse(norm_root)
        root_prefix = parsed_root.path.rstrip("/")
        if root_prefix.endswith(".html"):
            root_prefix = root_prefix.rsplit("/", 1)[0]

        items: list[CatalogItem] = []
        seen: set[str] = set()

        def _add(u: str, title: str) -> None:
            nu = normalize_url(u)
            pu = urlparse(nu)
            if pu.netloc != parsed_root.netloc:
                return
            if root_prefix and not pu.path.startswith(root_prefix):
                return
            if any(pu.path.lower().endswith(ext) for ext in (".png", ".jpg", ".jpeg", ".gif", ".svg", ".pdf", ".zip", ".css", ".js", ".xml", ".json")):
                return
            if nu in seen:
                return
            seen.add(nu)
            rel = url_to_rel_path(nu, norm_root)
            items.append(CatalogItem(path=rel, title=title.strip() or rel, url=nu, sort_order=len(items)))

        _add(norm_root, site_title)

        sitemap_urls = await _try_fetch_sitemap(norm_root, client=client)
        for su in sitemap_urls[:500]:
            _add(su, "")

        if len(items) < 3:
            for a in soup.select("nav a[href], aside a[href], main a[href]"):
                href = str(a.get("href") or "").strip()
                if not href or href.startswith(("#", "javascript:", "mailto:")):
                    continue
                _add(urljoin(resp.url, href), a.get_text(" ", strip=True))
                if len(items) >= 200:
                    break

        return site_title, items

    def extract_page(self, url: str, html: str) -> ParsedPage:
        title = url
        blocks: list[BlockDraft] = []
        try:
            from readability import Document

            doc = Document(html)
            title = doc.short_title() or title
            summary_html = doc.summary(html_partial=True)
            soup = BeautifulSoup(summary_html, "lxml")
            blocks = parse_html_to_blocks(soup, base_url=url)
        except Exception:
            pass

        if not blocks:
            soup = BeautifulSoup(html, "lxml")
            if soup.title:
                title = soup.title.get_text(" ", strip=True)
            container = soup.select_one("article") or soup.select_one("main") or soup.body
            if container:
                blocks = parse_html_to_blocks(container, base_url=url)

        return ParsedPage(url=url, title=title, blocks=blocks)


def get_adapter(adapter_type: str, root_url: str = "", html_hint: str = "") -> SiteAdapter:
    resolved = adapter_type
    if resolved == "auto" and root_url:
        resolved = detect_adapter_type(root_url, html_hint)
    if resolved == "sep":
        return SEPAdapter()
    if resolved in ("readthedocs", "mkdocs", "docusaurus"):
        return DocsSiteAdapter(name=resolved)
    return GenericAdapter()
