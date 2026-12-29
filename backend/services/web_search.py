from __future__ import annotations

import asyncio
import json
import logging
import re
import sqlite3
from dataclasses import asdict, dataclass
from typing import Any
from urllib.parse import parse_qs, unquote, urlparse

import httpx
from bs4 import BeautifulSoup

from backend.db.connection import get_system_setting
from backend.services.llm import mask_api_key

logger = logging.getLogger(__name__)

SUPPORTED_PROVIDERS = ("builtin", "tavily", "brave", "serper", "searxng")

_CJK_RE = re.compile(r"[\u4e00-\u9fff\u3400-\u4dbf]")
_LATIN_WORD_RE = re.compile(r"[A-Za-z][A-Za-z0-9'-]*")
_SENTENCE_PUNCT_RE = re.compile(r"[。！？；.!?\n]")
_CLASSICAL_HINT_RE = re.compile(r"[之乎者也矣焉哉曰吾汝予弗毋罔岂乃遂苟盖夫]")
_MODERN_HINT_RE = re.compile(r"(的|了|吗|呢|吧|着|们|把|被|这|那|个|很|因为|所以|但是|如果|可以|没有|已经|正在)")

_USER_AGENT = "SmartLibrary/0.1 (+https://github.com/smartlibrary; bilingual-reader-grounding)"

_WEB_QUESTION_HINTS = (
    "联网",
    "网上",
    "查一下",
    "搜一下",
    "最新",
    "现在",
    "背景",
    "历史",
    "是谁",
    "哪一年",
    "什么时候",
    "典故",
    "出处",
    "来历",
    "百科",
    "生平",
    "who is",
    "who was",
    "history of",
    "origin of",
    "background",
    "latest",
    "in what year",
)

_PURE_TRANSLATE_HINTS = (
    "翻译",
    "怎么译",
    "语法",
    "句法",
    "拆解长难句",
    "直译",
    "意译",
    "translate",
    "grammar",
)


@dataclass
class ResolvedWebSearchConfig:
    enabled: bool
    global_enabled: bool
    provider: str  # builtin | tavily | brave | serper | searxng
    api_key: str
    base_url: str
    max_results: int

    @property
    def is_configured(self) -> bool:
        if not self.enabled or not self.global_enabled:
            return False
        if self.provider == "builtin":
            return True
        if self.provider == "searxng":
            return bool(self.base_url)
        if self.provider in ("tavily", "brave", "serper"):
            return bool(self.api_key)
        return False


@dataclass
class WebSearchResult:
    title: str
    url: str
    snippet: str
    provider: str

    def to_dict(self, index: int) -> dict[str, Any]:
        return {
            "index": index,
            "title": self.title,
            "url": self.url,
            "snippet": self.snippet,
            "provider": self.provider,
        }


def _normalize_web_dict(raw: dict[str, Any] | None, *, is_override: bool = False) -> dict[str, Any]:
    raw = raw or {}
    provider = str(raw.get("provider") or "").strip().lower()
    if provider and provider not in SUPPORTED_PROVIDERS:
        provider = ""
    enabled_raw = raw.get("enabled")
    if enabled_raw is None:
        enabled: bool | None = None if is_override else True
    else:
        enabled = bool(enabled_raw)
    max_res_raw = raw.get("max_results")
    max_results: int | None
    if max_res_raw is None or max_res_raw == "":
        max_results = None if is_override else 4
    else:
        try:
            max_results = max(1, min(8, int(max_res_raw)))
        except (TypeError, ValueError):
            max_results = None if is_override else 4
    return {
        "enabled": enabled,
        "provider": provider or ("" if is_override else "builtin"),
        "api_key": str(raw.get("api_key") or "").strip(),
        "base_url": str(raw.get("base_url") or "").strip(),
        "max_results": max_results,
    }


def resolve_web_search_config(conn: sqlite3.Connection, user_id: str | None = None) -> ResolvedWebSearchConfig:
    sys_raw = get_system_setting(conn, "web_search_config", {}) or {}
    sys_cfg = _normalize_web_dict(sys_raw, is_override=False)
    global_enabled = bool(sys_cfg["enabled"])

    user_raw: dict[str, Any] = {}
    if user_id:
        row = conn.execute(
            "SELECT web_search_override_json FROM user_settings WHERE user_id = ?",
            (user_id,),
        ).fetchone()
        if row and row["web_search_override_json"]:
            try:
                user_raw = json.loads(row["web_search_override_json"]) or {}
            except json.JSONDecodeError:
                user_raw = {}
    ov = _normalize_web_dict(user_raw, is_override=True)

    user_enabled = True if ov["enabled"] is None else bool(ov["enabled"])
    provider = ov["provider"] or sys_cfg["provider"] or "builtin"
    api_key = ov["api_key"] or sys_cfg["api_key"]
    base_url = ov["base_url"] or sys_cfg["base_url"]
    max_results = ov["max_results"] if ov["max_results"] is not None else int(sys_cfg["max_results"] or 4)

    return ResolvedWebSearchConfig(
        enabled=global_enabled and user_enabled,
        global_enabled=global_enabled,
        provider=provider,
        api_key=api_key,
        base_url=base_url,
        max_results=max_results,
    )


def mask_web_search_config(raw: dict[str, Any] | None, *, is_override: bool = False) -> dict[str, Any]:
    cfg = _normalize_web_dict(raw, is_override=is_override)
    return {
        "enabled": cfg["enabled"],
        "provider": cfg["provider"],
        "base_url": cfg["base_url"],
        "api_key_masked": mask_api_key(cfg["api_key"]),
        "has_api_key": bool(cfg["api_key"]),
        "max_results": cfg["max_results"],
    }


def merge_web_search_config_update(
    existing: dict[str, Any] | None,
    incoming: dict[str, Any] | None,
    *,
    is_override: bool = False,
) -> dict[str, Any]:
    prev = _normalize_web_dict(existing, is_override=is_override)
    upd = incoming or {}

    if "enabled" in upd:
        enabled = None if (is_override and upd["enabled"] is None) else bool(upd["enabled"])
    else:
        enabled = prev["enabled"]

    if "provider" in upd:
        p = str(upd.get("provider") or "").strip().lower()
        provider = p if p in SUPPORTED_PROVIDERS else ("" if is_override else "builtin")
    else:
        provider = prev["provider"]

    if "base_url" in upd:
        base_url = str(upd.get("base_url") or "").strip()
    else:
        base_url = prev["base_url"]

    if upd.get("clear_api_key"):
        api_key = ""
    elif "api_key" in upd and str(upd.get("api_key") or "").strip():
        api_key = str(upd.get("api_key")).strip()
    else:
        api_key = prev["api_key"]

    if "max_results" in upd:
        if is_override and (upd["max_results"] is None or upd["max_results"] == ""):
            max_results = None
        else:
            try:
                max_results = max(1, min(8, int(upd["max_results"])))
            except (TypeError, ValueError):
                max_results = prev["max_results"]
    else:
        max_results = prev["max_results"]

    return {
        "enabled": enabled,
        "provider": provider,
        "base_url": base_url,
        "api_key": api_key,
        "max_results": max_results,
    }


def classify_quick_lookup(
    quote: str,
    *,
    side: str,
    block_lang: str,
    source_lang_mode: str,
    source_terms: list[dict[str, Any]] | None = None,
) -> dict[str, Any]:
    """
    Fast heuristic router for Quick Lookup (划词速查):
    - Detects quote language ('en' | 'classical_zh' | 'modern_zh')
    - Decides default target translation language ('zh' | 'en')
    - Routes between 'translate' (fast contextual translation, no auto-web) and
      'encyclopedia' (proper noun / historical event / concept lookup, eligible for auto-web)
    """
    text = quote.strip()
    cjk_chars = _CJK_RE.findall(text)
    latin_words = _LATIN_WORD_RE.findall(text)
    cjk_cnt = len(cjk_chars)
    latin_cnt = sum(len(w) for w in latin_words)

    # 1. Detect quote language
    if side == "translated" and cjk_cnt > 0 and cjk_cnt >= latin_cnt * 0.4:
        detected_lang = "modern_zh"
    elif latin_cnt > 0 and (cjk_cnt == 0 or latin_cnt >= cjk_cnt * 1.5):
        detected_lang = "en"
    elif cjk_cnt > 0:
        if block_lang == "classical_zh" or source_lang_mode == "classical_zh":
            detected_lang = "classical_zh"
        elif block_lang == "modern_zh" or source_lang_mode == "modern_zh":
            detected_lang = "modern_zh"
        elif _CLASSICAL_HINT_RE.search(text) and not _MODERN_HINT_RE.search(text):
            detected_lang = "classical_zh"
        else:
            detected_lang = "modern_zh"
    else:
        detected_lang = block_lang if block_lang in ("en", "classical_zh", "modern_zh") else "en"

    default_target_lang = "en" if detected_lang == "modern_zh" else "zh"

    # 2. Match against source terminology
    matched_term: dict[str, Any] | None = None
    low_text = text.lower()
    for t in source_terms or []:
        st = str(t.get("source_term") or "").strip()
        tt = str(t.get("target_term") or "").strip()
        if st and (st.lower() == low_text or (tt and tt.lower() == low_text)):
            matched_term = {"source_term": st, "target_term": tt, "note": str(t.get("note") or "")}
            break

    # 3. Heuristic mode classification: 'encyclopedia' vs 'translate'
    has_sentence_punct = bool(_SENTENCE_PUNCT_RE.search(text))
    is_long_clause = len(text) > 48 or len(latin_words) > 6 or cjk_cnt > 14

    if has_sentence_punct or is_long_clause:
        inferred_mode = "translate"
    elif matched_term is not None:
        inferred_mode = "encyclopedia"
    elif detected_lang == "en":
        # Capitalized proper noun / acronym / title-case phrase (e.g. "Treaty of Westphalia", "Kant", "TCP")
        cap_words = [w for w in latin_words if w[0].isupper() or (len(w) >= 2 and w.isupper())]
        if len(latin_words) == 1 and (latin_words[0].isupper() and len(latin_words[0]) >= 2):
            inferred_mode = "encyclopedia"
        elif len(latin_words) >= 2 and len(cap_words) >= 2:
            inferred_mode = "encyclopedia"
        elif len(latin_words) == 1 and len(cap_words) == 1 and len(latin_words[0]) >= 3:
            inferred_mode = "encyclopedia"
        else:
            inferred_mode = "translate"
    elif detected_lang == "modern_zh":
        # Modern Chinese 2-12 char noun/entity phrases without modern sentence fillers -> encyclopedia
        if 2 <= cjk_cnt <= 12 and not _MODERN_HINT_RE.search(text):
            inferred_mode = "encyclopedia"
        elif 2 <= cjk_cnt <= 8 and ("事件" in text or "条约" in text or "之乱" in text or "变法" in text or "主义" in text or "定理" in text or "原理" in text or "战争" in text or "革命" in text or "学派" in text):
            inferred_mode = "encyclopedia"
        else:
            inferred_mode = "translate"
    else:
        # Classical Chinese: single char or general classical phrase defaults to contextual translation;
        # multi-char proper/historical terms with event/era markers route to encyclopedia
        if 2 <= cjk_cnt <= 8 and any(k in text for k in ("之战", "之乱", "变法", "朝", "帝", "王", "公", "子", "氏", "书", "经", "礼", "传", "赋")):
            inferred_mode = "encyclopedia"
        else:
            inferred_mode = "translate"

    return {
        "detected_lang": detected_lang,
        "default_target_lang": default_target_lang,
        "inferred_mode": inferred_mode,
        "matched_term": matched_term,
    }


def should_trigger_web_for_question(question: str, quote: str | None, library_hits: list[dict[str, Any]]) -> bool:
    """Decide whether 'auto' web grounding should fire for a Q&A turn."""
    q_low = (question or "").strip().lower()
    if not q_low:
        return False
    if any(h in q_low for h in _PURE_TRANSLATE_HINTS):
        return False
    if any(h in q_low for h in _WEB_QUESTION_HINTS):
        return True
    if not library_hits:
        return True
    # If quote itself looks like a proper noun / entity and library returned very weak coverage
    if quote and len(library_hits) <= 1:
        cjk = len(_CJK_RE.findall(quote))
        words = _LATIN_WORD_RE.findall(quote)
        if (2 <= cjk <= 10) or (1 <= len(words) <= 5 and any(w[0].isupper() for w in words)):
            return True
    return False


def _strip_html(raw_html: str) -> str:
    if not raw_html:
        return ""
    text = re.sub(r"<[^>]+>", "", raw_html)
    text = re.sub(r"\s+", " ", text)
    return text.strip()


async def _search_wikipedia_lang(
    client: httpx.AsyncClient,
    lang: str,
    query: str,
    limit: int,
) -> list[WebSearchResult]:
    url = f"https://{lang}.wikipedia.org/w/api.php"
    params = {
        "action": "query",
        "list": "search",
        "srsearch": query,
        "srlimit": str(limit),
        "utf8": "1",
        "format": "json",
    }
    resp = await client.get(url, params=params)
    resp.raise_for_status()
    data = resp.json()
    items = (data.get("query") or {}).get("search") or []
    results: list[WebSearchResult] = []
    for item in items[:limit]:
        title = str(item.get("title") or "").strip()
        if not title:
            continue
        snippet = _strip_html(str(item.get("snippet") or ""))
        page_url = f"https://{lang}.wikipedia.org/wiki/{title.replace(' ', '_')}"
        results.append(
            WebSearchResult(
                title=f"{title} - Wikipedia ({lang})",
                url=page_url,
                snippet=snippet[:360],
                provider="wikipedia",
            )
        )
    return results


async def _search_wikipedia(client: httpx.AsyncClient, query: str, max_results: int) -> list[WebSearchResult]:
    has_cjk = bool(_CJK_RE.search(query))
    langs = ("zh", "en") if has_cjk else ("en", "zh")
    primary_limit = max(2, max_results)
    tasks = [
        _search_wikipedia_lang(client, langs[0], query, primary_limit),
        _search_wikipedia_lang(client, langs[1], query, max(1, max_results // 2)),
    ]
    outs = await asyncio.gather(*tasks, return_exceptions=True)
    merged: list[WebSearchResult] = []
    for out in outs:
        if isinstance(out, list):
            merged.extend(out)
    return merged[:max_results]


def _unwrap_ddg_url(href: str) -> str:
    if not href:
        return ""
    if href.startswith("//"):
        href = "https:" + href
    parsed = urlparse(href)
    if "duckduckgo.com" in parsed.netloc and parsed.path.startswith("/l/"):
        qs = parse_qs(parsed.query)
        uddg = qs.get("uddg")
        if uddg:
            return unquote(uddg[0])
    return href


async def _search_duckduckgo(client: httpx.AsyncClient, query: str, max_results: int) -> list[WebSearchResult]:
    resp = await client.get(
        "https://html.duckduckgo.com/html/",
        params={"q": query},
        headers={"Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8"},
    )
    resp.raise_for_status()
    soup = BeautifulSoup(resp.text, "lxml")
    results: list[WebSearchResult] = []
    for node in soup.select(".result"):
        a = node.select_one("a.result__a")
        if not a:
            continue
        title = a.get_text(" ", strip=True)
        href = _unwrap_ddg_url(str(a.get("href") or ""))
        if not href or not href.startswith("http"):
            continue
        snip_el = node.select_one(".result__snippet")
        snippet = snip_el.get_text(" ", strip=True) if snip_el else ""
        results.append(
            WebSearchResult(
                title=title[:180],
                url=href,
                snippet=snippet[:360],
                provider="duckduckgo",
            )
        )
        if len(results) >= max_results:
            break
    return results


async def _search_tavily(
    client: httpx.AsyncClient,
    cfg: ResolvedWebSearchConfig,
    query: str,
) -> list[WebSearchResult]:
    endpoint = (cfg.base_url.rstrip("/") if cfg.base_url else "https://api.tavily.com") + "/search"
    if cfg.base_url.rstrip("/").endswith("/search"):
        endpoint = cfg.base_url.rstrip("/")
    resp = await client.post(
        endpoint,
        json={
            "api_key": cfg.api_key,
            "query": query,
            "max_results": cfg.max_results,
            "search_depth": "basic",
        },
    )
    resp.raise_for_status()
    data = resp.json()
    results: list[WebSearchResult] = []
    for item in (data.get("results") or [])[: cfg.max_results]:
        url = str(item.get("url") or "").strip()
        if not url:
            continue
        results.append(
            WebSearchResult(
                title=str(item.get("title") or url)[:180],
                url=url,
                snippet=str(item.get("content") or item.get("snippet") or "")[:360],
                provider="tavily",
            )
        )
    return results


async def _search_brave(
    client: httpx.AsyncClient,
    cfg: ResolvedWebSearchConfig,
    query: str,
) -> list[WebSearchResult]:
    endpoint = cfg.base_url.rstrip("/") if cfg.base_url else "https://api.search.brave.com/res/v1/web/search"
    resp = await client.get(
        endpoint,
        params={"q": query, "count": cfg.max_results},
        headers={"X-Subscription-Token": cfg.api_key, "Accept": "application/json"},
    )
    resp.raise_for_status()
    data = resp.json()
    items = ((data.get("web") or {}).get("results") or [])[: cfg.max_results]
    results: list[WebSearchResult] = []
    for item in items:
        url = str(item.get("url") or "").strip()
        if not url:
            continue
        results.append(
            WebSearchResult(
                title=str(item.get("title") or url)[:180],
                url=url,
                snippet=_strip_html(str(item.get("description") or ""))[:360],
                provider="brave",
            )
        )
    return results


async def _search_serper(
    client: httpx.AsyncClient,
    cfg: ResolvedWebSearchConfig,
    query: str,
) -> list[WebSearchResult]:
    endpoint = cfg.base_url.rstrip("/") if cfg.base_url else "https://google.serper.dev/search"
    resp = await client.post(
        endpoint,
        json={"q": query, "num": cfg.max_results},
        headers={"X-API-KEY": cfg.api_key, "Content-Type": "application/json"},
    )
    resp.raise_for_status()
    data = resp.json()
    items = (data.get("organic") or [])[: cfg.max_results]
    results: list[WebSearchResult] = []
    for item in items:
        url = str(item.get("link") or "").strip()
        if not url:
            continue
        results.append(
            WebSearchResult(
                title=str(item.get("title") or url)[:180],
                url=url,
                snippet=str(item.get("snippet") or "")[:360],
                provider="serper",
            )
        )
    return results


async def _search_searxng(
    client: httpx.AsyncClient,
    cfg: ResolvedWebSearchConfig,
    query: str,
) -> list[WebSearchResult]:
    base = cfg.base_url.rstrip("/")
    endpoint = base if base.endswith("/search") else f"{base}/search"
    headers: dict[str, str] = {"Accept": "application/json"}
    if cfg.api_key:
        headers["Authorization"] = f"Bearer {cfg.api_key}"
    resp = await client.get(
        endpoint,
        params={"q": query, "format": "json"},
        headers=headers,
    )
    resp.raise_for_status()
    data = resp.json()
    items = (data.get("results") or [])[: cfg.max_results]
    results: list[WebSearchResult] = []
    for item in items:
        url = str(item.get("url") or "").strip()
        if not url:
            continue
        results.append(
            WebSearchResult(
                title=str(item.get("title") or url)[:180],
                url=url,
                snippet=_strip_html(str(item.get("content") or item.get("snippet") or ""))[:360],
                provider="searxng",
            )
        )
    return results


async def perform_web_search(
    cfg: ResolvedWebSearchConfig,
    query: str,
    *,
    prefer_wiki: bool = True,
    timeout: float = 8.0,
) -> tuple[list[dict[str, Any]], str | None]:
    """
    Execute model-agnostic web grounding search with strict timeout and graceful fallback.
    Returns (formatted_results, warning_message_or_none).
    Never raises network exceptions to callers.
    """
    clean_q = (query or "").strip()
    if not clean_q:
        return [], None
    if not cfg.global_enabled:
        return [], "管理员已关闭全站联网查证"
    if not cfg.enabled:
        return [], "当前账号已关闭联网查证"
    if not cfg.is_configured:
        return [], f"联网搜索源（{cfg.provider}）尚未配置凭据或地址，已降级为书库与模型通用知识"

    raw_results: list[WebSearchResult] = []
    warning: str | None = None

    try:
        async with httpx.AsyncClient(
            timeout=httpx.Timeout(timeout, connect=4.5),
            follow_redirects=True,
            headers={"User-Agent": _USER_AGENT},
        ) as client:
            if cfg.provider == "builtin":
                wiki_task = _search_wikipedia(client, clean_q, max(2, cfg.max_results))
                ddg_task = _search_duckduckgo(client, clean_q, cfg.max_results)
                wiki_out, ddg_out = await asyncio.gather(wiki_task, ddg_task, return_exceptions=True)
                wiki_list = wiki_out if isinstance(wiki_out, list) else []
                ddg_list = ddg_out if isinstance(ddg_out, list) else []

                if prefer_wiki:
                    ordered = wiki_list + ddg_list
                else:
                    ordered = ddg_list + wiki_list

                seen_urls: set[str] = set()
                for item in ordered:
                    norm_u = item.url.rstrip("/").lower()
                    if norm_u in seen_urls:
                        continue
                    seen_urls.add(norm_u)
                    raw_results.append(item)
                    if len(raw_results) >= cfg.max_results:
                        break

                if not raw_results and (isinstance(wiki_out, Exception) or isinstance(ddg_out, Exception)):
                    warning = "内置联网源暂不可达（可能处于离线或受限网络），已自动降级为书库与通用知识"
            elif cfg.provider == "tavily":
                raw_results = await _search_tavily(client, cfg, clean_q)
            elif cfg.provider == "brave":
                raw_results = await _search_brave(client, cfg, clean_q)
            elif cfg.provider == "serper":
                raw_results = await _search_serper(client, cfg, clean_q)
            elif cfg.provider == "searxng":
                raw_results = await _search_searxng(client, cfg, clean_q)
    except Exception as exc:
        logger.warning("Web search (%s) failed for %r: %s", cfg.provider, clean_q[:60], exc)
        warning = f"联网查证超时或网络不可用（{cfg.provider}），已降级为书库与模型通用知识"

    formatted = [r.to_dict(idx) for idx, r in enumerate(raw_results[: cfg.max_results], start=1)]
    return formatted, warning
