export interface User {
  id: string;
  username: string;
  role: 'admin' | 'user';
  created_at?: string;
}

export interface Shelf {
  id: string;
  scope: 'public' | 'personal';
  owner_id: string | null;
  parent_id: string | null;
  name: string;
  is_default: number;
  sort_order: number;
  source_count?: number;
}

export interface Source {
  id: string;
  scope: 'public' | 'personal';
  owner_id: string | null;
  shelf_id: string | null;
  shelf_name?: string | null;
  title: string;
  description: string;
  source_type: 'online' | 'offline';
  adapter_type: string;
  root_url: string | null;
  use_playwright: number;
  sync_mode: 'full' | 'on_demand';
  sync_interval_hours: number | null;
  ttl_hours: number;
  language_mode: 'auto' | 'en' | 'classical_zh' | 'modern_zh';
  translation_style: 'academic' | 'technical' | 'classical' | 'custom';
  custom_prompt: string;
  keep_original_terms: number;
  original_blob_sha256: string | null;
  last_synced_at: string | null;
  sync_status: string;
  sync_error: string | null;
  entry_count?: number;
  fetched_count?: number;
  is_bookmarked?: number | boolean;
  created_at: string;
  updated_at: string;
}

export interface TermItem {
  id: string;
  source_id: string;
  source_term: string;
  target_term: string;
  note: string;
}

export interface EntryListItem {
  id: string;
  source_id: string;
  slug: string;
  path: string;
  title: string;
  sort_order: number;
  source_url: string | null;
  status: 'indexed' | 'fetched' | 'archived_offline';
  detected_language: string | null;
  fetched_at: string | null;
  has_summary: number | boolean;
  has_pdf: number | boolean;
  read_status: 'unread' | 'reading' | 'done';
  is_bookmarked: number | boolean;
  block_count: number;
  translatable_block_count?: number;
  translated_block_count: number;
  is_translating?: boolean;
}

export interface TranslationStatus {
  status: 'idle' | 'running' | 'completed' | 'paused' | 'failed';
  is_running: boolean;
  total_translatable: number;
  translated_count: number;
  pending_count: number;
  stale_count: number;
  remaining_count: number;
  active_block_id: string | null;
  failed_block_ids: string[];
  last_error: string | null;
  force_mode: boolean;
  job_id: string | null;
  snapshot_at: string;
}

export interface BlockItem {
  id: string;
  entry_id: string;
  block_index: number;
  block_type: 'heading' | 'paragraph' | 'blockquote' | 'code' | 'math' | 'list' | 'table' | 'image' | 'hr';
  level: number;
  raw_text: string;
  meta: Record<string, any>;
  content_hash: string;
  detected_language: string;
  needs_translation: number;
  blob_sha256: string | null;
  shared_translation: string | null;
  personal_override: string | null;
  effective_translation: string | null;
  edited_by_admin: number | null;
  is_stale_translation: boolean;
}

export interface Tag {
  id: string;
  name: string;
  color: string;
  usage_count?: number;
}

export interface Annotation {
  id: string;
  user_id: string;
  entry_id: string;
  block_id: string | null;
  side: 'original' | 'translated';
  quote_text: string;
  prefix_context: string;
  suffix_context: string;
  start_offset: number;
  end_offset: number;
  color: 'yellow' | 'green' | 'blue' | 'pink';
  note_md: string;
  is_orphaned: number;
  created_at: string;
  updated_at: string;
  tags?: Tag[];
  entry_title?: string;
  source_title?: string;
}

export interface ReadingProgress {
  last_block_id: string | null;
  last_block_index: number;
  status: 'unread' | 'reading' | 'done';
}

export interface EntryDetailResponse {
  entry: {
    id: string;
    source_id: string;
    slug: string;
    path: string;
    title: string;
    source_url: string | null;
    status: 'indexed' | 'fetched' | 'archived_offline';
    detected_language: string | null;
    raw_blob_sha256: string | null;
    meta: Record<string, any>;
    summary_md: string | null;
    fetched_at: string | null;
  };
  source: Source;
  blocks: BlockItem[];
  progress: ReadingProgress;
  annotations: Annotation[];
  tags: Tag[];
  is_bookmarked: boolean;
  prev_entry: { id: string; title: string } | null;
  next_entry: { id: string; title: string } | null;
  sync_info: Record<string, any> | null;
  sync_error: string | null;
  translation_status?: TranslationStatus;
  can_manage_source?: boolean;
  web_search_enabled?: boolean;
}

export interface SearchHit {
  block_id: string | null;
  entry_id: string;
  source_id: string;
  entry_title: string;
  source_title: string;
  block_index: number;
  block_type: string;
  original_text: string;
  translated_text: string | null;
  score: number;
  match_source: 'hybrid' | 'vector' | 'fts' | 'title';
}

export interface Citation {
  index: number;
  block_id: string;
  entry_id: string;
  source_id: string;
  entry_title: string;
  source_title: string;
  block_index: number;
  excerpt: string;
  match_source?: string;
}

export interface WebSource {
  index: number;
  title: string;
  url: string;
  snippet: string;
  provider: string;
}

export interface SelectionAnchor {
  entry_id?: string;
  block_id: string | null;
  side: 'original' | 'translated';
  quote_text: string;
  prefix_context: string;
  suffix_context: string;
  start_offset: number;
  end_offset: number;
}

export interface QuickLookupMeta {
  resolved_mode: 'translate' | 'encyclopedia';
  detected_lang: 'en' | 'classical_zh' | 'modern_zh' | string;
  target_lang: 'zh' | 'en';
  matched_term: { source_term: string; target_term: string; note: string } | null;
  source_scope: 'public' | 'personal';
  can_manage_source: boolean;
  web_enabled: boolean;
  web_provider: string;
  web_triggered: boolean;
}

export interface RagSession {
  id: string;
  title: string;
  scope_type: 'entry' | 'source' | 'shelf' | 'all';
  scope_id: string | null;
  created_at: string;
  updated_at: string;
}

export interface RagMessage {
  id: string;
  role: 'user' | 'assistant';
  content_md: string;
  citations: Citation[];
  web_sources?: WebSource[];
  selection?: SelectionAnchor | null;
  meta?: Record<string, any>;
  created_at: string;
}

export interface JobItem {
  id: string;
  source_id: string | null;
  source_title?: string | null;
  job_type: string;
  status: 'queued' | 'running' | 'completed' | 'failed';
  progress_done: number;
  progress_total: number;
  message: string;
  error: string | null;
  created_at: string;
  updated_at: string;
}

export interface MaskedRoleConfig {
  base_url: string;
  api_key_masked: string;
  has_api_key: boolean;
  model: string;
}

export type WebSearchProvider = '' | 'builtin' | 'tavily' | 'brave' | 'serper' | 'searxng';

export interface MaskedWebSearchConfig {
  enabled: boolean | null;
  provider: WebSearchProvider;
  base_url: string;
  api_key_masked: string;
  has_api_key: boolean;
  max_results: number | null;
}

export interface EffectiveWebSearch {
  enabled: boolean;
  global_enabled: boolean;
  provider: string;
  configured: boolean;
  max_results: number;
}

export interface SettingsState {
  system_llm: Record<'translation' | 'chat' | 'embedding', MaskedRoleConfig> | null;
  user_llm_override: Record<'translation' | 'chat' | 'embedding', MaskedRoleConfig>;
  effective_llm: Record<'translation' | 'chat' | 'embedding', { model: string; configured: boolean }>;
  system_web_search: MaskedWebSearchConfig | null;
  user_web_search_override: MaskedWebSearchConfig;
  effective_web_search: EffectiveWebSearch;
  reader_prefs: Record<string, any>;
  allow_registration: boolean;
  vec_available: boolean;
  embedding_dim: number | null;
}

export interface GuideHeading {
  id: string;
  text: string;
  level: number;
}

export interface GuideChapter {
  slug: string;
  order: number;
  title: string;
  summary: string;
  headings: GuideHeading[];
  content_md: string;
}

export interface GuideResponse {
  title: string;
  subtitle: string;
  chapters: GuideChapter[];
}

export interface GuideSampleStatus {
  personal_source_id: string | null;
  public_source_id: string | null;
}
