from __future__ import annotations

import json
import logging
import re
import sqlite3
import struct
from dataclasses import dataclass
from typing import Any, AsyncIterator

from backend.auth.deps import CurrentUser, get_visible_source_ids
from backend.db.connection import ensure_vec_table, get_db, is_vec_available, new_id, utc_now
from backend.services.llm import chat_complete, chat_stream, create_embeddings, resolve_model_config

logger = logging.getLogger(__name__)

_CJK_RUN_RE = re.compile(r"[\u4e00-\u9fff\u3400-\u4dbf]+")
_LATIN_WORD_RE = re.compile(r"[A-Za-z0-9_]+")


def normalize_for_fts(text: str) -> str:
    """Produce FTS5-friendly token string supporting both English words and CJK unigrams/bigrams."""
    if not text:
        return ""
    tokens: list[str] = []
    for w in _LATIN_WORD_RE.findall(text):
        tokens.append(w.lower())
    for run in _CJK_RUN_RE.findall(text):
        chars = list(run)
        tokens.extend(chars)
        for i in range(len(chars) - 1):
            tokens.append(chars[i] + chars[i + 1])
    return " ".join(tokens)


def build_fts_query(query: str, use_or: bool = False) -> str:
    terms: list[str] = []
    for w in _LATIN_WORD_RE.findall(query):
        terms.append(f'"{w.lower()}"')
    for run in _CJK_RUN_RE.findall(query):
        if len(run) == 1:
            terms.append(f'"{run}"')
        else:
            for i in range(len(run) - 1):
                terms.append(f'"{run[i : i + 2]}"')
    deduped = list(dict.fromkeys(terms))[:24]
    if not deduped:
        return ""
    joiner = " OR " if use_or else " AND "
    return joiner.join(deduped)


def pack_vector(vec: list[float]) -> bytes:
    return struct.pack(f"<{len(vec)}f", *vec)


def reindex_entry_fts(conn: sqlite3.Connection, entry_id: str) -> None:
    entry = conn.execute("SELECT id, source_id, title FROM entries WHERE id = ?", (entry_id,)).fetchone()
    if not entry:
        return
    conn.execute("DELETE FROM blocks_fts WHERE entry_id = ?", (entry_id,))

    # Index entry title so even unfetched indexed catalog entries are searchable by title
    norm_title = normalize_for_fts(entry["title"])
    if norm_title:
        conn.execute(
            "INSERT INTO blocks_fts(block_id, entry_id, source_id, content_kind, indexed_text) VALUES (?, ?, ?, 'title', ?)",
            ("", entry["id"], entry["source_id"], norm_title),
        )

    rows = conn.execute(
        """
        SELECT b.id, b.raw_text, bt.translated_text
        FROM blocks b
        LEFT JOIN block_translations bt ON bt.block_id = b.id
        WHERE b.entry_id = ?
        """,
        (entry_id,),
    ).fetchall()
    for r in rows:
        orig_norm = normalize_for_fts(r["raw_text"])
        if orig_norm:
            conn.execute(
                "INSERT INTO blocks_fts(block_id, entry_id, source_id, content_kind, indexed_text) VALUES (?, ?, ?, 'original', ?)",
                (r["id"], entry["id"], entry["source_id"], orig_norm),
            )
        if r["translated_text"]:
            tr_norm = normalize_for_fts(r["translated_text"])
            if tr_norm:
                conn.execute(
                    "INSERT INTO blocks_fts(block_id, entry_id, source_id, content_kind, indexed_text) VALUES (?, ?, ?, 'translated', ?)",
                    (r["id"], entry["id"], entry["source_id"], tr_norm),
                )


def upsert_block_translation_fts(conn: sqlite3.Connection, block_id: str, translated_text: str) -> None:
    row = conn.execute(
        """
        SELECT b.id, b.entry_id, e.source_id
        FROM blocks b JOIN entries e ON e.id = b.entry_id
        WHERE b.id = ?
        """,
        (block_id,),
    ).fetchone()
    if not row:
        return
    conn.execute(
        "DELETE FROM blocks_fts WHERE block_id = ? AND content_kind = 'translated'",
        (block_id,),
    )
    norm = normalize_for_fts(translated_text)
    if norm:
        conn.execute(
            "INSERT INTO blocks_fts(block_id, entry_id, source_id, content_kind, indexed_text) VALUES (?, ?, ?, 'translated', ?)",
            (row["id"], row["entry_id"], row["source_id"], norm),
        )


def delete_block_embeddings(conn: sqlite3.Connection, block_ids: list[str]) -> None:
    if not block_ids:
        return
    placeholders = ",".join("?" for _ in block_ids)
    emb_rows = conn.execute(
        f"SELECT id FROM block_embeddings WHERE block_id IN ({placeholders})",
        block_ids,
    ).fetchall()
    emb_ids = [r["id"] for r in emb_rows]
    if emb_ids and is_vec_available():
        vec_exists = conn.execute(
            "SELECT 1 FROM sqlite_master WHERE type='table' AND name='vec_blocks'"
        ).fetchone()
        if vec_exists:
            vp = ",".join("?" for _ in emb_ids)
            conn.execute(f"DELETE FROM vec_blocks WHERE embedding_id IN ({vp})", emb_ids)
    conn.execute(f"DELETE FROM block_embeddings WHERE block_id IN ({placeholders})", block_ids)


async def embed_blocks_for_entry(
    entry_id: str,
    user_id: str | None = None,
    content_kinds: tuple[str, ...] = ("original", "translated"),
) -> int:
    """Embed missing/stale original or translated blocks of an entry into SQLite sqlite-vec."""
    if not is_vec_available():
        return 0
    with get_db() as conn:
        cfg = resolve_model_config(conn, "embedding", user_id)
        if not cfg.is_configured:
            return 0
        entry = conn.execute("SELECT id, source_id FROM entries WHERE id = ?", (entry_id,)).fetchone()
        if not entry:
            return 0
        rows = conn.execute(
            """
            SELECT b.id, b.block_type, b.raw_text, b.content_hash, bt.translated_text
            FROM blocks b
            LEFT JOIN block_translations bt ON bt.block_id = b.id
            WHERE b.entry_id = ?
            ORDER BY b.block_index ASC
            """,
            (entry_id,),
        ).fetchall()
        existing = {
            (r["block_id"], r["content_kind"]): (r["id"], r["content_hash"], r["model_name"])
            for r in conn.execute(
                "SELECT id, block_id, content_kind, content_hash, model_name FROM block_embeddings WHERE entry_id = ?",
                (entry_id,),
            ).fetchall()
        }

    to_embed: list[tuple[str, str, str, str]] = []  # (block_id, content_kind, text, content_hash)
    for r in rows:
        if r["block_type"] in ("hr", "image"):
            continue
        if "original" in content_kinds and len((r["raw_text"] or "").strip()) >= 12:
            prev = existing.get((r["id"], "original"))
            if not prev or prev[1] != r["content_hash"] or prev[2] != cfg.model:
                to_embed.append((r["id"], "original", r["raw_text"][:2000], r["content_hash"]))
        if "translated" in content_kinds and r["translated_text"] and len(r["translated_text"].strip()) >= 8:
            tr_hash = f"tr:{r['content_hash']}:{len(r['translated_text'])}"
            prev = existing.get((r["id"], "translated"))
            if not prev or prev[1] != tr_hash or prev[2] != cfg.model:
                to_embed.append((r["id"], "translated", r["translated_text"][:2000], tr_hash))

    if not to_embed:
        return 0

    indexed = 0
    batch_size = 24
    for i in range(0, len(to_embed), batch_size):
        batch = to_embed[i : i + batch_size]
        try:
            vectors = await create_embeddings(cfg, [item[2] for item in batch])
        except Exception as exc:
            logger.warning("Embedding failed for entry %s: %s", entry_id, exc)
            return indexed
        if not vectors:
            continue
        dim = len(vectors[0])
        with get_db() as conn:
            if not ensure_vec_table(conn, dim):
                return indexed
            now = utc_now()
            for (bid, kind, _, chash), vec in zip(batch, vectors):
                prev = conn.execute(
                    "SELECT id FROM block_embeddings WHERE block_id = ? AND content_kind = ?",
                    (bid, kind),
                ).fetchone()
                if prev:
                    emb_id = prev["id"]
                    conn.execute(
                        "UPDATE block_embeddings SET content_hash = ?, model_name = ?, dim = ?, updated_at = ? WHERE id = ?",
                        (chash, cfg.model, dim, now, emb_id),
                    )
                    conn.execute("DELETE FROM vec_blocks WHERE embedding_id = ?", (emb_id,))
                else:
                    cur = conn.execute(
                        """
                        INSERT INTO block_embeddings(block_id, entry_id, source_id, content_kind, content_hash, model_name, dim, updated_at)
                        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                        """,
                        (bid, entry_id, entry["source_id"], kind, chash, cfg.model, dim, now),
                    )
                    emb_id = cur.lastrowid
                conn.execute(
                    "INSERT INTO vec_blocks(embedding_id, embedding) VALUES (?, ?)",
                    (emb_id, pack_vector(vec)),
                )
                indexed += 1
    return indexed


async def embed_single_block_translation(block_id: str, user_id: str | None = None) -> None:
    if not is_vec_available():
        return
    with get_db() as conn:
        row = conn.execute("SELECT entry_id FROM blocks WHERE id = ?", (block_id,)).fetchone()
    if row:
        await embed_blocks_for_entry(row["entry_id"], user_id=user_id, content_kinds=("translated",))


@dataclass
class SearchHit:
    block_id: str
    entry_id: str
    source_id: str
    entry_title: str
    source_title: str
    block_index: int
    block_type: str
    original_text: str
    translated_text: str | None
    score: float
    match_source: str  # 'fts' | 'vector' | 'hybrid' | 'title'


async def hybrid_search(
    user: CurrentUser,
    query: str,
    scope_type: str = "all",
    scope_id: str | None = None,
    tag_id: str | None = None,
    limit: int = 12,
    use_vector: bool = True,
) -> list[dict[str, Any]]:
    query = query.strip()
    if not query:
        return []

    with get_db() as conn:
        visible_source_ids = get_visible_source_ids(conn, user, scope_type=scope_type, scope_id=scope_id)
        if not visible_source_ids:
            return []

        tag_entry_filter: set[str] | None = None
        if tag_id:
            t_rows = conn.execute(
                """
                SELECT tl.target_type, tl.target_id
                FROM tag_links tl JOIN tags t ON t.id = tl.tag_id
                WHERE t.id = ? AND t.user_id = ?
                """,
                (tag_id, user.id),
            ).fetchall()
            tagged_sources = {r["target_id"] for r in t_rows if r["target_type"] == "source"}
            tagged_entries = {r["target_id"] for r in t_rows if r["target_type"] == "entry"}
            if tagged_sources:
                sp = ",".join("?" for _ in tagged_sources)
                for er in conn.execute(f"SELECT id FROM entries WHERE source_id IN ({sp})", list(tagged_sources)).fetchall():
                    tagged_entries.add(er["id"])
            tag_entry_filter = tagged_entries
            if not tag_entry_filter:
                return []

        src_placeholders = ",".join("?" for _ in visible_source_ids)

        # 1. FTS5 search
        fts_ranks: dict[tuple[str, str], tuple[int, str]] = {}  # (entry_id, block_id) -> (rank, kind)
        for use_or in (False, True):
            fts_q = build_fts_query(query, use_or=use_or)
            if not fts_q:
                break
            params: list[Any] = [fts_q, *visible_source_ids]
            entry_clause = ""
            if scope_type == "entry" and scope_id:
                entry_clause = " AND entry_id = ?"
                params.append(scope_id)
            params.append(limit * 4)
            try:
                rows = conn.execute(
                    f"""
                    SELECT block_id, entry_id, source_id, content_kind, bm25(blocks_fts) AS rank_score
                    FROM blocks_fts
                    WHERE blocks_fts MATCH ?
                      AND source_id IN ({src_placeholders})
                      {entry_clause}
                    ORDER BY rank_score ASC
                    LIMIT ?
                    """,
                    params,
                ).fetchall()
            except sqlite3.OperationalError:
                rows = []
            for idx, r in enumerate(rows):
                if tag_entry_filter is not None and r["entry_id"] not in tag_entry_filter:
                    continue
                key = (r["entry_id"], r["block_id"] or "")
                if key not in fts_ranks:
                    fts_ranks[key] = (idx + 1, r["content_kind"])
            if fts_ranks:
                break

        emb_cfg = resolve_model_config(conn, "embedding", user.id) if use_vector else None
        vec_ready = (
            use_vector
            and is_vec_available()
            and emb_cfg is not None
            and emb_cfg.is_configured
            and conn.execute(
                "SELECT 1 FROM sqlite_master WHERE type='table' AND name='vec_blocks'"
            ).fetchone()
            is not None
        )

    # 2. Vector similarity search via sqlite-vec
    vec_ranks: dict[tuple[str, str], int] = {}
    if vec_ready and emb_cfg:
        try:
            q_vecs = await create_embeddings(emb_cfg, [query])
            if q_vecs:
                q_blob = pack_vector(q_vecs[0])
                with get_db() as conn:
                    k_val = min(max(limit * 6, 30), 120)
                    v_rows = conn.execute(
                        """
                        SELECT v.embedding_id, v.distance, be.block_id, be.entry_id, be.source_id
                        FROM vec_blocks v
                        JOIN block_embeddings be ON be.id = v.embedding_id
                        WHERE v.embedding MATCH ? AND k = ?
                        ORDER BY v.distance ASC
                        """,
                        (q_blob, k_val),
                    ).fetchall()
                    vis_set = set(visible_source_ids)
                    rank = 0
                    for r in v_rows:
                        if r["source_id"] not in vis_set:
                            continue
                        if scope_type == "entry" and scope_id and r["entry_id"] != scope_id:
                            continue
                        if tag_entry_filter is not None and r["entry_id"] not in tag_entry_filter:
                            continue
                        key = (r["entry_id"], r["block_id"])
                        if key not in vec_ranks:
                            rank += 1
                            vec_ranks[key] = rank
        except Exception as exc:
            logger.warning("Vector search skipped due to error: %s", exc)

    # 3. Reciprocal Rank Fusion (RRF)
    rrf_k = 60.0
    combined: dict[tuple[str, str], tuple[float, str]] = {}
    all_keys = set(fts_ranks.keys()) | set(vec_ranks.keys())
    for key in all_keys:
        score = 0.0
        in_fts = key in fts_ranks
        in_vec = key in vec_ranks
        if in_fts:
            score += 1.0 / (rrf_k + fts_ranks[key][0])
        if in_vec:
            score += 1.2 / (rrf_k + vec_ranks[key])
        if in_fts and in_vec:
            msrc = "hybrid"
        elif in_vec:
            msrc = "vector"
        elif fts_ranks[key][1] == "title":
            msrc = "title"
        else:
            msrc = "fts"
        combined[key] = (score, msrc)

    top_keys = sorted(combined.items(), key=lambda kv: kv[1][0], reverse=True)[:limit]
    if not top_keys:
        return []

    results: list[dict[str, Any]] = []
    with get_db() as conn:
        for (entry_id, block_id), (score, msrc) in top_keys:
            if block_id:
                row = conn.execute(
                    """
                    SELECT b.id AS block_id, b.entry_id, b.block_index, b.block_type, b.raw_text,
                           COALESCE(uo.translated_text, bt.translated_text) AS translated_text,
                           e.title AS entry_title, e.source_id, s.title AS source_title
                    FROM blocks b
                    JOIN entries e ON e.id = b.entry_id
                    JOIN sources s ON s.id = e.source_id
                    LEFT JOIN block_translations bt ON bt.block_id = b.id
                    LEFT JOIN user_translation_overrides uo ON uo.block_id = b.id AND uo.user_id = ?
                    WHERE b.id = ?
                    """,
                    (user.id, block_id),
                ).fetchone()
                if row:
                    results.append(
                        {
                            "block_id": row["block_id"],
                            "entry_id": row["entry_id"],
                            "source_id": row["source_id"],
                            "entry_title": row["entry_title"],
                            "source_title": row["source_title"],
                            "block_index": row["block_index"],
                            "block_type": row["block_type"],
                            "original_text": row["raw_text"],
                            "translated_text": row["translated_text"],
                            "score": round(score, 5),
                            "match_source": msrc,
                        }
                    )
            else:
                erow = conn.execute(
                    """
                    SELECT e.id AS entry_id, e.title AS entry_title, e.source_id, e.status, s.title AS source_title
                    FROM entries e JOIN sources s ON s.id = e.source_id
                    WHERE e.id = ?
                    """,
                    (entry_id,),
                ).fetchone()
                if erow:
                    results.append(
                        {
                            "block_id": None,
                            "entry_id": erow["entry_id"],
                            "source_id": erow["source_id"],
                            "entry_title": erow["entry_title"],
                            "source_title": erow["source_title"],
                            "block_index": 0,
                            "block_type": "title",
                            "original_text": erow["entry_title"],
                            "translated_text": None,
                            "score": round(score, 5),
                            "match_source": "title",
                        }
                    )
    return results


async def rag_answer_stream(
    user: CurrentUser,
    session_id: str,
    question: str,
) -> AsyncIterator[dict[str, Any]]:
    with get_db() as conn:
        session = conn.execute(
            "SELECT * FROM rag_sessions WHERE id = ? AND user_id = ?",
            (session_id, user.id),
        ).fetchone()
        if not session:
            yield {"event": "error", "data": {"message": "对话会话不存在"}}
            return
        cfg = resolve_model_config(conn, "chat", user.id)
        if not cfg.is_configured:
            yield {"event": "error", "data": {"message": "尚未配置问答 Chat 模型，请先前往「设置」页配置 OpenAI 兼容接口。"}}
            return
        history_rows = conn.execute(
            "SELECT role, content_md FROM rag_messages WHERE session_id = ? ORDER BY created_at ASC",
            (session_id,),
        ).fetchall()
        # Persist user message immediately
        user_msg_id = new_id()
        now = utc_now()
        conn.execute(
            "INSERT INTO rag_messages(id, session_id, role, content_md, citations_json, created_at) VALUES (?, ?, 'user', ?, '[]', ?)",
            (user_msg_id, session_id, question, now),
        )
        conn.execute("UPDATE rag_sessions SET updated_at = ? WHERE id = ?", (now, session_id))

    hits = await hybrid_search(
        user=user,
        query=question,
        scope_type=session["scope_type"],
        scope_id=session["scope_id"],
        limit=8,
        use_vector=True,
    )

    citations: list[dict[str, Any]] = []
    context_parts: list[str] = []
    for idx, h in enumerate(hits, start=1):
        if not h.get("block_id"):
            continue
        snippet = (h.get("translated_text") or h.get("original_text") or "")[:300]
        citations.append(
            {
                "index": idx,
                "block_id": h["block_id"],
                "entry_id": h["entry_id"],
                "source_id": h["source_id"],
                "entry_title": h["entry_title"],
                "source_title": h["source_title"],
                "block_index": h["block_index"],
                "excerpt": snippet,
            }
        )
        block_ctx = f"[{idx}] 《{h['source_title']} / {h['entry_title']}》(块 #{h['block_index']})\n原文：{h['original_text'][:900]}"
        if h.get("translated_text"):
            block_ctx += f"\n译文：{h['translated_text'][:900]}"
        context_parts.append(block_ctx)

    yield {"event": "citations", "data": {"citations": citations}}

    system_prompt = (
        "你是 SmartLibrary 智能双语书库的学术与技术问答助手。请严格基于提供的检索片段回答用户问题，"
        "使用清晰流畅的现代汉语，并在引用具体论点或事实时用方括号标注对应出处编号（例如 [1]、[2]）。"
        "如果检索片段不足以回答问题，请诚实说明缺少哪些依据，切勿编造书库中不存在的内容。"
    )
    context_text = "\n\n---\n\n".join(context_parts) if context_parts else "（当前限定范围内未检索到匹配的已抓取内容块）"

    messages: list[dict[str, str]] = [{"role": "system", "content": system_prompt}]
    for hrow in history_rows[-6:]:
        messages.append({"role": hrow["role"], "content": hrow["content_md"]})
    messages.append(
        {
            "role": "user",
            "content": f"参考书库片段：\n{context_text}\n\n用户问题：{question}",
        }
    )

    acc: list[str] = []
    try:
        async for delta in chat_stream(cfg, messages, temperature=0.2):
            acc.append(delta)
            yield {"event": "delta", "data": {"content": delta}}
    except Exception as exc:
        yield {"event": "error", "data": {"message": f"模型回答失败：{exc}"}}
        return

    full_answer = "".join(acc).strip()
    asst_id = new_id()
    now = utc_now()
    with get_db() as conn:
        conn.execute(
            "INSERT INTO rag_messages(id, session_id, role, content_md, citations_json, created_at) VALUES (?, ?, 'assistant', ?, ?, ?)",
            (asst_id, session_id, full_answer, json.dumps(citations, ensure_ascii=False), now),
        )
        conn.execute("UPDATE rag_sessions SET updated_at = ? WHERE id = ?", (now, session_id))

    yield {"event": "done", "data": {"message_id": asst_id, "citations": citations}}


async def generate_entry_summary(entry_id: str, user_id: str | None = None, force: bool = False) -> str:
    with get_db() as conn:
        entry = conn.execute("SELECT * FROM entries WHERE id = ?", (entry_id,)).fetchone()
        if not entry:
            raise ValueError("条目不存在")
        if entry["summary_md"] and not force:
            return entry["summary_md"]
        cfg = resolve_model_config(conn, "chat", user_id)
        if not cfg.is_configured:
            raise RuntimeError("尚未配置问答/摘要模型，请前往「设置」页填写 OpenAI 兼容接口。")
        blocks = conn.execute(
            """
            SELECT b.block_type, b.raw_text, bt.translated_text
            FROM blocks b LEFT JOIN block_translations bt ON bt.block_id = b.id
            WHERE b.entry_id = ? ORDER BY b.block_index ASC
            """,
            (entry_id,),
        ).fetchall()

    if not blocks:
        raise ValueError("该条目暂无正文内容，请先抓取或导入正文后再生成摘要。")

    content_lines: list[str] = []
    total_chars = 0
    for b in blocks:
        if b["block_type"] in ("hr", "image"):
            continue
        piece = b["translated_text"] or b["raw_text"]
        if total_chars + len(piece) > 12000:
            break
        content_lines.append(piece)
        total_chars += len(piece)

    summary = await chat_complete(
        cfg,
        messages=[
            {
                "role": "system",
                "content": (
                    "你是一位严谨的学术与技术文献编辑。请用清晰简洁的现代汉语 Markdown 为以下文献生成结构化摘要，包含：\n"
                    "1. **一句话核心主旨**\n"
                    "2. **核心论点 / 要点拆解**（3-6 条）\n"
                    "3. **关键术语与概念**（如有英文或古文核心概念，附带原词）"
                ),
            },
            {
                "role": "user",
                "content": f"标题：{entry['title']}\n\n正文：\n" + "\n\n".join(content_lines),
            },
        ],
        temperature=0.2,
    )

    now = utc_now()
    with get_db() as conn:
        conn.execute(
            "UPDATE entries SET summary_md = ?, summary_updated_at = ?, updated_at = ? WHERE id = ?",
            (summary, now, now, entry_id),
        )
    return summary


async def rebuild_embeddings_for_sources(
    source_ids: list[str] | None = None,
    user_id: str | None = None,
    job_id: str | None = None,
) -> int:
    with get_db() as conn:
        if source_ids:
            ph = ",".join("?" for _ in source_ids)
            entries = conn.execute(
                f"SELECT id FROM entries WHERE source_id IN ({ph}) AND status != 'indexed'",
                source_ids,
            ).fetchall()
        else:
            entries = conn.execute("SELECT id FROM entries WHERE status != 'indexed'").fetchall()
        entry_ids = [r["id"] for r in entries]
        if job_id:
            conn.execute(
                "UPDATE background_jobs SET status = 'running', progress_total = ?, progress_done = 0, message = '正在重建向量索引...', updated_at = ? WHERE id = ?",
                (len(entry_ids), utc_now(), job_id),
            )

    total_embedded = 0
    for idx, eid in enumerate(entry_ids, start=1):
        total_embedded += await embed_blocks_for_entry(eid, user_id=user_id)
        if job_id:
            with get_db() as conn:
                conn.execute(
                    "UPDATE background_jobs SET progress_done = ?, message = ?, updated_at = ? WHERE id = ?",
                    (idx, f"已重建 {idx}/{len(entry_ids)} 篇条目的向量索引", utc_now(), job_id),
                )

    if job_id:
        with get_db() as conn:
            conn.execute(
                "UPDATE background_jobs SET status = 'completed', message = ?, updated_at = ? WHERE id = ?",
                (f"向量索引重建完成，共索引 {total_embedded} 个内容块", utc_now(), job_id),
            )
    return total_embedded
