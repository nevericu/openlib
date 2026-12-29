from __future__ import annotations

import re
import sqlite3
from dataclasses import dataclass

from backend.services.llm import chat_complete, resolve_model_config

NON_TRANSLATABLE_TYPES = {"code", "math", "image", "hr"}

_CJK_RE = re.compile(r"[\u4e00-\u9fff\u3400-\u4dbf]")
_LATIN_RE = re.compile(r"[A-Za-z]")

_MODERN_MARKERS = re.compile(
    r"(的|了|吗|呢|吧|着|们|把|被|这|那|个|里|很|非常|我们|他们|你们|它们|因为|所以|但是|如果|可以|没有|已经|正在|进行|通过|使用|需要|问题|实现|系统)"
)
_CLASSICAL_MARKERS = re.compile(
    r"(之|乎|者|也|矣|焉|哉|曰|吾|汝|予|弗|毋|罔|岂|乃|遂|苟|盖|夫|是以|故曰|谓之|何如|不可不|然则|若夫|呜呼|嗟夫|诚|固|殆|庶几|莫不|未尝|既而)"
)


@dataclass
class LangDecision:
    language: str  # 'en' | 'classical_zh' | 'modern_zh' | 'unknown'
    needs_translation: bool
    confidence: float


def strip_markdown_noise(text: str) -> str:
    text = re.sub(r"`[^`]+`", " ", text)
    text = re.sub(r"\$\$[\s\S]*?\$\$|\$[^$\n]+\$", " ", text)
    text = re.sub(r"https?://\S+", " ", text)
    text = re.sub(r"\[([^\]]+)\]\([^)]+\)", r"\1", text)
    return text.strip()


def detect_block_language_heuristic(raw_text: str, block_type: str, source_language_mode: str = "auto") -> LangDecision:
    if block_type in NON_TRANSLATABLE_TYPES:
        return LangDecision("unknown", False, 1.0)

    cleaned = strip_markdown_noise(raw_text)
    if not cleaned or len(cleaned) < 2:
        return LangDecision("unknown", False, 1.0)

    cjk_count = len(_CJK_RE.findall(cleaned))
    latin_count = len(_LATIN_RE.findall(cleaned))
    total_alpha = cjk_count + latin_count
    if total_alpha == 0:
        return LangDecision("unknown", False, 1.0)

    if source_language_mode == "modern_zh":
        return LangDecision("modern_zh", False, 1.0)
    if source_language_mode == "en":
        return LangDecision("en", latin_count >= 3, 1.0)
    if source_language_mode == "classical_zh":
        if cjk_count >= 2:
            return LangDecision("classical_zh", True, 1.0)
        if latin_count >= 4:
            return LangDecision("en", True, 0.9)
        return LangDecision("unknown", False, 0.8)

    # Auto mode
    latin_ratio = latin_count / max(total_alpha, 1)
    cjk_ratio = cjk_count / max(total_alpha, 1)

    if latin_count >= 6 and (cjk_count == 0 or latin_ratio >= 0.55):
        return LangDecision("en", True, 0.95)

    if cjk_count >= 4 and cjk_ratio >= 0.45:
        modern_hits = len(_MODERN_MARKERS.findall(cleaned))
        classical_hits = len(_CLASSICAL_MARKERS.findall(cleaned))

        # Strong modern Chinese signals
        if modern_hits >= 2 and modern_hits >= classical_hits * 1.5:
            return LangDecision("modern_zh", False, 0.9)
        # Strong classical Chinese signals
        if classical_hits >= 2 and modern_hits == 0:
            return LangDecision("classical_zh", True, 0.9)
        if classical_hits >= 3 and classical_hits > modern_hits * 2:
            return LangDecision("classical_zh", True, 0.85)
        # Short classical quotes (e.g. "子曰：学而时习之")
        if "曰" in cleaned and modern_hits == 0:
            return LangDecision("classical_zh", True, 0.9)
        # Ambiguous CJK text: low confidence so LLM sampling can decide if configured
        if classical_hits > modern_hits:
            return LangDecision("classical_zh", True, 0.55)
        return LangDecision("modern_zh", False, 0.55)

    if latin_count >= 3 and cjk_count == 0:
        return LangDecision("en", True, 0.8)

    return LangDecision("unknown", False, 0.5)


async def classify_chinese_samples_with_llm(
    conn: sqlite3.Connection,
    samples: list[str],
    user_id: str | None = None,
) -> str | None:
    """Ask LLM to judge whether sampled Chinese text is classical_zh or modern_zh."""
    cfg = resolve_model_config(conn, "translation", user_id)
    if not cfg.is_configured or not samples:
        return None
    joined = "\n---\n".join(s[:300] for s in samples[:4])
    try:
        ans = await chat_complete(
            cfg,
            messages=[
                {
                    "role": "system",
                    "content": (
                        "You are a Chinese linguistics classifier. "
                        "Reply with ONLY one token: `classical_zh` if the text is Classical/Literary Chinese (文言文/古文), "
                        "or `modern_zh` if it is Modern Vernacular Chinese (现代白话文)."
                    ),
                },
                {"role": "user", "content": joined},
            ],
            temperature=0.0,
            max_tokens=16,
        )
        lower = ans.lower()
        if "classical" in lower or "文言" in ans:
            return "classical_zh"
        if "modern" in lower or "白话" in ans:
            return "modern_zh"
    except Exception:
        return None
    return None


async def refine_entry_block_languages(
    conn: sqlite3.Connection,
    entry_id: str,
    source_language_mode: str,
    user_id: str | None = None,
    only_block_ids: set[str] | None = None,
) -> str:
    """Compute block-level languages with heuristic + optional LLM sampling for ambiguous CJK blocks."""
    rows = conn.execute(
        "SELECT id, block_type, raw_text, detected_language, needs_translation FROM blocks WHERE entry_id = ? ORDER BY block_index ASC",
        (entry_id,),
    ).fetchall()
    if not rows:
        return "unknown"

    decisions: list[tuple[str, LangDecision]] = []
    ambiguous_cjk_samples: list[tuple[str, str]] = []
    preserved_langs: dict[str, str] = {}

    for r in rows:
        bid = r["id"]
        if only_block_ids is not None and bid not in only_block_ids:
            preserved_langs[bid] = r["detected_language"] or "unknown"
            continue
        dec = detect_block_language_heuristic(r["raw_text"], r["block_type"], source_language_mode)
        decisions.append((bid, dec))
        if source_language_mode == "auto" and dec.language in ("modern_zh", "classical_zh") and dec.confidence < 0.75:
            ambiguous_cjk_samples.append((bid, r["raw_text"]))

    if source_language_mode == "auto" and ambiguous_cjk_samples:
        llm_verdict = await classify_chinese_samples_with_llm(
            conn, [txt for _, txt in ambiguous_cjk_samples[:4]], user_id=user_id
        )
        if llm_verdict in ("classical_zh", "modern_zh"):
            ambiguous_ids = {bid for bid, _ in ambiguous_cjk_samples}
            updated: list[tuple[str, LangDecision]] = []
            for bid, dec in decisions:
                if bid in ambiguous_ids:
                    updated.append((bid, LangDecision(llm_verdict, llm_verdict == "classical_zh", 0.9)))
                else:
                    updated.append((bid, dec))
            decisions = updated

    lang_counts: dict[str, int] = {}
    for lang in preserved_langs.values():
        if lang != "unknown":
            lang_counts[lang] = lang_counts.get(lang, 0) + 1

    for bid, dec in decisions:
        conn.execute(
            "UPDATE blocks SET detected_language = ?, needs_translation = ? WHERE id = ?",
            (dec.language, 1 if dec.needs_translation else 0, bid),
        )
        if dec.language != "unknown":
            lang_counts[dec.language] = lang_counts.get(dec.language, 0) + 1

    if not lang_counts:
        entry_lang = "unknown"
    elif len(lang_counts) == 1:
        entry_lang = next(iter(lang_counts))
    else:
        top_lang, top_cnt = max(lang_counts.items(), key=lambda kv: kv[1])
        total = sum(lang_counts.values())
        entry_lang = top_lang if top_cnt / total >= 0.75 else "mixed"

    conn.execute("UPDATE entries SET detected_language = ? WHERE id = ?", (entry_lang, entry_id))
    return entry_lang
