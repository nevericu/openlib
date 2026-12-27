from __future__ import annotations

import difflib
import sqlite3

from backend.db.connection import utc_now


def _find_best_match_in_text(
    text: str,
    quote: str,
    prefix: str = "",
    suffix: str = "",
) -> tuple[float, int, int]:
    """Return (score, start_offset, end_offset) for locating quote inside text."""
    if not text or not quote:
        return 0.0, 0, 0

    # 1. Exact match (disambiguated by prefix/suffix if multiple occurrences)
    positions: list[int] = []
    start = 0
    while True:
        idx = text.find(quote, start)
        if idx == -1:
            break
        positions.append(idx)
        start = idx + 1

    if positions:
        if len(positions) == 1 or (not prefix and not suffix):
            pos = positions[0]
            return 1.0, pos, pos + len(quote)
        best_pos = positions[0]
        best_ctx = -1.0
        for pos in positions:
            actual_pre = text[max(0, pos - len(prefix)) : pos]
            actual_suf = text[pos + len(quote) : pos + len(quote) + len(suffix)]
            pre_score = difflib.SequenceMatcher(None, prefix, actual_pre).ratio() if prefix else 1.0
            suf_score = difflib.SequenceMatcher(None, suffix, actual_suf).ratio() if suffix else 1.0
            ctx = (pre_score + suf_score) / 2.0
            if ctx > best_ctx:
                best_ctx = ctx
                best_pos = pos
        return 1.0, best_pos, best_pos + len(quote)

    # 2. Fuzzy sliding-window / SequenceMatcher match
    matcher = difflib.SequenceMatcher(None, quote, text, autojunk=False)
    blocks = matcher.get_matching_blocks()
    longest = max(blocks, key=lambda b: b.size, default=None)
    if not longest or longest.size == 0:
        return 0.0, 0, 0

    est_start = max(0, longest.b - longest.a)
    est_end = min(len(text), est_start + len(quote))
    window = text[est_start:est_end]
    ratio = difflib.SequenceMatcher(None, quote, window).ratio()
    return ratio, est_start, est_end


def reanchor_entry_annotations(
    conn: sqlite3.Connection,
    entry_id: str,
    side: str | None = None,
    only_block_ids: set[str] | None = None,
    threshold: float = 0.72,
) -> dict[str, int]:
    """Re-anchor annotations after entry sync or block re-translation. Marks unmatchable ones as orphaned."""
    sql = "SELECT * FROM annotations WHERE entry_id = ?"
    params: list[object] = [entry_id]
    if side:
        sql += " AND side = ?"
        params.append(side)

    ann_rows = conn.execute(sql, params).fetchall()
    if not ann_rows:
        return {"reanchored": 0, "orphaned": 0, "unchanged": 0}

    block_rows = conn.execute(
        """
        SELECT b.id, b.raw_text, bt.translated_text
        FROM blocks b
        LEFT JOIN block_translations bt ON bt.block_id = b.id
        WHERE b.entry_id = ?
        ORDER BY b.block_index ASC
        """,
        (entry_id,),
    ).fetchall()

    # Load personal translation overrides per (user_id, block_id)
    override_rows = conn.execute(
        """
        SELECT o.user_id, o.block_id, o.translated_text
        FROM user_translation_overrides o
        JOIN blocks b ON b.id = o.block_id
        WHERE b.entry_id = ?
        """,
        (entry_id,),
    ).fetchall()
    overrides = {(r["user_id"], r["block_id"]): r["translated_text"] for r in override_rows}

    block_map = {r["id"]: r for r in block_rows}
    stats = {"reanchored": 0, "orphaned": 0, "unchanged": 0}
    now = utc_now()

    for ann in ann_rows:
        if only_block_ids is not None and ann["block_id"] not in only_block_ids and not ann["is_orphaned"]:
            continue

        def _get_text(bid: str) -> str:
            b = block_map.get(bid)
            if not b:
                return ""
            if ann["side"] == "translated":
                return overrides.get((ann["user_id"], bid)) or b["translated_text"] or ""
            return b["raw_text"] or ""

        # Check current block first
        cur_bid = ann["block_id"]
        if cur_bid and cur_bid in block_map:
            cur_text = _get_text(cur_bid)
            score, st, ed = _find_best_match_in_text(
                cur_text, ann["quote_text"], ann["prefix_context"], ann["suffix_context"]
            )
            if score >= threshold:
                if (
                    ann["is_orphaned"] == 0
                    and ann["start_offset"] == st
                    and ann["end_offset"] == ed
                ):
                    stats["unchanged"] += 1
                else:
                    conn.execute(
                        """
                        UPDATE annotations
                        SET start_offset = ?, end_offset = ?, is_orphaned = 0, updated_at = ?
                        WHERE id = ?
                        """,
                        (st, ed, now, ann["id"]),
                    )
                    stats["reanchored"] += 1
                continue

        # Search across all blocks in entry
        best_bid: str | None = None
        best_score = 0.0
        best_st = 0
        best_ed = 0
        for b in block_rows:
            candidate_text = _get_text(b["id"])
            if not candidate_text:
                continue
            sc, st, ed = _find_best_match_in_text(
                candidate_text, ann["quote_text"], ann["prefix_context"], ann["suffix_context"]
            )
            if sc > best_score:
                best_score = sc
                best_bid = b["id"]
                best_st = st
                best_ed = ed

        if best_bid and best_score >= threshold:
            conn.execute(
                """
                UPDATE annotations
                SET block_id = ?, start_offset = ?, end_offset = ?, is_orphaned = 0, updated_at = ?
                WHERE id = ?
                """,
                (best_bid, best_st, best_ed, now, ann["id"]),
            )
            stats["reanchored"] += 1
        else:
            conn.execute(
                """
                UPDATE annotations
                SET block_id = NULL, is_orphaned = 1, updated_at = ?
                WHERE id = ?
                """,
                (now, ann["id"]),
            )
            stats["orphaned"] += 1

    return stats
