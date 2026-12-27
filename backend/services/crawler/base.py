from __future__ import annotations

from dataclasses import dataclass, field

from backend.services.parser import BlockDraft


@dataclass
class CatalogItem:
    path: str
    title: str
    url: str
    parent_path: str | None = None
    sort_order: int = 0


@dataclass
class FetchResponse:
    url: str
    status_code: int
    html: str = ""
    etag: str | None = None
    last_modified: str | None = None
    not_modified: bool = False
    not_found: bool = False


@dataclass
class ParsedPage:
    url: str
    title: str
    blocks: list[BlockDraft] = field(default_factory=list)
    etag: str | None = None
    last_modified: str | None = None
    not_modified: bool = False
    not_found: bool = False
