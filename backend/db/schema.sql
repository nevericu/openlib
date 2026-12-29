PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    username TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    role TEXT NOT NULL CHECK (role IN ('admin', 'user')),
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS system_settings (
    key TEXT PRIMARY KEY,
    value_json TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS user_settings (
    user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    llm_override_json TEXT NOT NULL DEFAULT '{}',
    web_search_override_json TEXT NOT NULL DEFAULT '{}',
    reader_prefs_json TEXT NOT NULL DEFAULT '{}',
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS blobs (
    sha256 TEXT PRIMARY KEY,
    mime_type TEXT NOT NULL,
    size_bytes INTEGER NOT NULL,
    original_filename TEXT,
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS shelves (
    id TEXT PRIMARY KEY,
    scope TEXT NOT NULL CHECK (scope IN ('public', 'personal')),
    owner_id TEXT REFERENCES users(id) ON DELETE CASCADE,
    parent_id TEXT REFERENCES shelves(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    is_default INTEGER NOT NULL DEFAULT 0,
    sort_order INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_shelves_scope_owner ON shelves(scope, owner_id);
CREATE INDEX IF NOT EXISTS idx_shelves_parent ON shelves(parent_id);

CREATE TABLE IF NOT EXISTS sources (
    id TEXT PRIMARY KEY,
    scope TEXT NOT NULL CHECK (scope IN ('public', 'personal')),
    owner_id TEXT REFERENCES users(id) ON DELETE SET NULL,
    shelf_id TEXT REFERENCES shelves(id) ON DELETE SET NULL,
    title TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    source_type TEXT NOT NULL CHECK (source_type IN ('online', 'offline')),
    adapter_type TEXT NOT NULL DEFAULT 'auto',
    root_url TEXT,
    use_playwright INTEGER NOT NULL DEFAULT 0,
    sync_mode TEXT NOT NULL DEFAULT 'on_demand' CHECK (sync_mode IN ('full', 'on_demand')),
    sync_interval_hours INTEGER,
    ttl_hours INTEGER NOT NULL DEFAULT 168,
    language_mode TEXT NOT NULL DEFAULT 'auto' CHECK (language_mode IN ('auto', 'en', 'classical_zh', 'modern_zh')),
    translation_style TEXT NOT NULL DEFAULT 'academic' CHECK (translation_style IN ('academic', 'technical', 'classical', 'custom')),
    custom_prompt TEXT NOT NULL DEFAULT '',
    keep_original_terms INTEGER NOT NULL DEFAULT 1,
    original_blob_sha256 TEXT REFERENCES blobs(sha256) ON DELETE SET NULL,
    last_synced_at TEXT,
    sync_status TEXT NOT NULL DEFAULT 'idle',
    sync_error TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sources_scope_owner ON sources(scope, owner_id);
CREATE INDEX IF NOT EXISTS idx_sources_shelf ON sources(shelf_id);

CREATE TABLE IF NOT EXISTS source_terminology (
    id TEXT PRIMARY KEY,
    source_id TEXT NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
    source_term TEXT NOT NULL,
    target_term TEXT NOT NULL,
    note TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    UNIQUE (source_id, source_term)
);
CREATE INDEX IF NOT EXISTS idx_terminology_source ON source_terminology(source_id);

CREATE TABLE IF NOT EXISTS entries (
    id TEXT PRIMARY KEY,
    source_id TEXT NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
    slug TEXT NOT NULL,
    path TEXT NOT NULL,
    title TEXT NOT NULL,
    parent_entry_id TEXT REFERENCES entries(id) ON DELETE SET NULL,
    sort_order INTEGER NOT NULL DEFAULT 0,
    source_url TEXT,
    status TEXT NOT NULL DEFAULT 'indexed' CHECK (status IN ('indexed', 'fetched', 'archived_offline')),
    detected_language TEXT,
    etag TEXT,
    last_modified TEXT,
    content_hash TEXT,
    raw_blob_sha256 TEXT REFERENCES blobs(sha256) ON DELETE SET NULL,
    meta_json TEXT NOT NULL DEFAULT '{}',
    summary_md TEXT,
    summary_updated_at TEXT,
    fetched_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE (source_id, path)
);
CREATE INDEX IF NOT EXISTS idx_entries_source ON entries(source_id, sort_order);
CREATE INDEX IF NOT EXISTS idx_entries_url ON entries(source_id, source_url);

CREATE TABLE IF NOT EXISTS blocks (
    id TEXT PRIMARY KEY,
    entry_id TEXT NOT NULL REFERENCES entries(id) ON DELETE CASCADE,
    block_index INTEGER NOT NULL,
    block_type TEXT NOT NULL CHECK (block_type IN ('heading', 'paragraph', 'blockquote', 'code', 'math', 'list', 'table', 'image', 'hr')),
    level INTEGER NOT NULL DEFAULT 0,
    raw_text TEXT NOT NULL,
    meta_json TEXT NOT NULL DEFAULT '{}',
    content_hash TEXT NOT NULL,
    detected_language TEXT NOT NULL DEFAULT 'unknown',
    needs_translation INTEGER NOT NULL DEFAULT 0,
    blob_sha256 TEXT REFERENCES blobs(sha256) ON DELETE SET NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE (entry_id, block_index)
);
CREATE INDEX IF NOT EXISTS idx_blocks_entry ON blocks(entry_id, block_index);

CREATE TABLE IF NOT EXISTS block_translations (
    id TEXT PRIMARY KEY,
    block_id TEXT NOT NULL UNIQUE REFERENCES blocks(id) ON DELETE CASCADE,
    source_content_hash TEXT NOT NULL,
    translated_text TEXT NOT NULL,
    model_used TEXT NOT NULL DEFAULT '',
    style_used TEXT NOT NULL DEFAULT '',
    edited_by_admin INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_block_translations_block ON block_translations(block_id);

CREATE TABLE IF NOT EXISTS user_translation_overrides (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    block_id TEXT NOT NULL REFERENCES blocks(id) ON DELETE CASCADE,
    translated_text TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE (user_id, block_id)
);

CREATE TABLE IF NOT EXISTS reading_progress (
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    entry_id TEXT NOT NULL REFERENCES entries(id) ON DELETE CASCADE,
    last_block_id TEXT REFERENCES blocks(id) ON DELETE SET NULL,
    last_block_index INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'unread' CHECK (status IN ('unread', 'reading', 'done')),
    updated_at TEXT NOT NULL,
    PRIMARY KEY (user_id, entry_id)
);

CREATE TABLE IF NOT EXISTS annotations (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    entry_id TEXT NOT NULL REFERENCES entries(id) ON DELETE CASCADE,
    block_id TEXT REFERENCES blocks(id) ON DELETE SET NULL,
    side TEXT NOT NULL DEFAULT 'original' CHECK (side IN ('original', 'translated')),
    quote_text TEXT NOT NULL,
    prefix_context TEXT NOT NULL DEFAULT '',
    suffix_context TEXT NOT NULL DEFAULT '',
    start_offset INTEGER NOT NULL DEFAULT 0,
    end_offset INTEGER NOT NULL DEFAULT 0,
    color TEXT NOT NULL DEFAULT 'yellow' CHECK (color IN ('yellow', 'green', 'blue', 'pink')),
    note_md TEXT NOT NULL DEFAULT '',
    is_orphaned INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_annotations_user_entry ON annotations(user_id, entry_id);
CREATE INDEX IF NOT EXISTS idx_annotations_block ON annotations(block_id);

CREATE TABLE IF NOT EXISTS bookmarks (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    target_type TEXT NOT NULL CHECK (target_type IN ('source', 'entry')),
    target_id TEXT NOT NULL,
    created_at TEXT NOT NULL,
    UNIQUE (user_id, target_type, target_id)
);
CREATE INDEX IF NOT EXISTS idx_bookmarks_user ON bookmarks(user_id);

CREATE TABLE IF NOT EXISTS tags (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    color TEXT NOT NULL DEFAULT '#6366f1',
    created_at TEXT NOT NULL,
    UNIQUE (user_id, name)
);

CREATE TABLE IF NOT EXISTS tag_links (
    tag_id TEXT NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
    target_type TEXT NOT NULL CHECK (target_type IN ('source', 'entry', 'annotation')),
    target_id TEXT NOT NULL,
    created_at TEXT NOT NULL,
    PRIMARY KEY (tag_id, target_type, target_id)
);
CREATE INDEX IF NOT EXISTS idx_tag_links_target ON tag_links(target_type, target_id);

CREATE TABLE IF NOT EXISTS rag_sessions (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    scope_type TEXT NOT NULL CHECK (scope_type IN ('entry', 'source', 'shelf', 'all')),
    scope_id TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_rag_sessions_user ON rag_sessions(user_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS rag_messages (
    id TEXT PRIMARY KEY,
    session_id TEXT NOT NULL REFERENCES rag_sessions(id) ON DELETE CASCADE,
    role TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
    content_md TEXT NOT NULL,
    citations_json TEXT NOT NULL DEFAULT '[]',
    meta_json TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_rag_messages_session ON rag_messages(session_id, created_at);

CREATE VIRTUAL TABLE IF NOT EXISTS blocks_fts USING fts5(
    block_id UNINDEXED,
    entry_id UNINDEXED,
    source_id UNINDEXED,
    content_kind UNINDEXED,
    indexed_text,
    tokenize = 'unicode61'
);

CREATE TABLE IF NOT EXISTS block_embeddings (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    block_id TEXT NOT NULL REFERENCES blocks(id) ON DELETE CASCADE,
    entry_id TEXT NOT NULL REFERENCES entries(id) ON DELETE CASCADE,
    source_id TEXT NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
    content_kind TEXT NOT NULL CHECK (content_kind IN ('original', 'translated')),
    content_hash TEXT NOT NULL,
    model_name TEXT NOT NULL,
    dim INTEGER NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE (block_id, content_kind)
);
CREATE INDEX IF NOT EXISTS idx_block_embeddings_source ON block_embeddings(source_id);
CREATE INDEX IF NOT EXISTS idx_block_embeddings_entry ON block_embeddings(entry_id);

CREATE TABLE IF NOT EXISTS background_jobs (
    id TEXT PRIMARY KEY,
    user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
    source_id TEXT REFERENCES sources(id) ON DELETE CASCADE,
    job_type TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'completed', 'failed')),
    progress_done INTEGER NOT NULL DEFAULT 0,
    progress_total INTEGER NOT NULL DEFAULT 0,
    message TEXT NOT NULL DEFAULT '',
    error TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_jobs_created ON background_jobs(created_at DESC);
