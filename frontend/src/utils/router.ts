import type React from 'react';

export type SourceTab = 'entries' | 'terminology' | 'settings';

export interface RagInitialScope {
  scope_type: 'all' | 'shelf' | 'source' | 'entry';
  scope_id?: string | null;
  title?: string;
}

export type ActiveRoute =
  | { view: 'library'; shelfId?: string | null; scope?: 'public' | 'personal' | null }
  | { view: 'bookmarks' }
  | { view: 'source'; sourceId: string; tab?: SourceTab }
  | { view: 'reader'; entryId: string; blockId?: string | null }
  | { view: 'search'; query?: string; tagId?: string; sourceId?: string }
  | { view: 'rag'; sessionId?: string | null; initialScope?: RagInitialScope | null }
  | { view: 'transfer' }
  | { view: 'settings' }
  | { view: 'guide'; chapter?: string | null; hash?: string | null };

function safeDecode(segment: string): string | null {
  try {
    const decoded = decodeURIComponent(segment);
    return decoded.trim() ? decoded : null;
  } catch {
    return null;
  }
}

export function routeToUrl(route: ActiveRoute): string {
  switch (route.view) {
    case 'library': {
      if (route.shelfId) {
        return `/shelves/${encodeURIComponent(route.shelfId)}`;
      }
      if (route.scope) {
        const params = new URLSearchParams();
        params.set('scope', route.scope);
        return `/?${params.toString()}`;
      }
      return '/';
    }
    case 'bookmarks':
      return '/bookmarks';
    case 'source': {
      const base = `/sources/${encodeURIComponent(route.sourceId)}`;
      if (route.tab && route.tab !== 'entries') {
        const params = new URLSearchParams();
        params.set('tab', route.tab);
        return `${base}?${params.toString()}`;
      }
      return base;
    }
    case 'reader': {
      const base = `/entries/${encodeURIComponent(route.entryId)}`;
      if (route.blockId) {
        const params = new URLSearchParams();
        params.set('block', route.blockId);
        return `${base}?${params.toString()}`;
      }
      return base;
    }
    case 'search': {
      const params = new URLSearchParams();
      if (route.query?.trim()) params.set('q', route.query.trim());
      if (route.tagId) params.set('tag', route.tagId);
      if (route.sourceId) params.set('source', route.sourceId);
      const qs = params.toString();
      return qs ? `/search?${qs}` : '/search';
    }
    case 'rag': {
      if (route.sessionId) {
        return `/rag/${encodeURIComponent(route.sessionId)}`;
      }
      return '/rag';
    }
    case 'transfer':
      return '/transfer';
    case 'settings':
      return '/settings';
    case 'guide': {
      const base = route.chapter ? `/guide/${encodeURIComponent(route.chapter)}` : '/guide';
      return route.hash ? `${base}#${encodeURIComponent(route.hash)}` : base;
    }
  }
}

export function parseRouteFromLocation(
  loc: Pick<Location, 'pathname' | 'search'> & { hash?: string }
): { route: ActiveRoute; recognized: boolean } {
  const normalizedPath = loc.pathname.replace(/\/+$/, '') || '/';
  const segments = normalizedPath === '/' ? [] : normalizedPath.slice(1).split('/');
  const params = new URLSearchParams(loc.search);

  if (segments.length === 0) {
    const rawScope = params.get('scope');
    const scope = rawScope === 'public' || rawScope === 'personal' ? rawScope : null;
    return {
      route: scope ? { view: 'library', scope } : { view: 'library' },
      recognized: true,
    };
  }

  if (segments.length === 2 && segments[0] === 'shelves') {
    const shelfId = safeDecode(segments[1]);
    if (shelfId) {
      return { route: { view: 'library', shelfId }, recognized: true };
    }
  }

  if (segments.length === 1 && segments[0] === 'bookmarks') {
    return { route: { view: 'bookmarks' }, recognized: true };
  }

  if (segments.length === 2 && segments[0] === 'sources') {
    const sourceId = safeDecode(segments[1]);
    if (sourceId) {
      const rawTab = params.get('tab');
      const tab: SourceTab =
        rawTab === 'terminology' || rawTab === 'settings' ? rawTab : 'entries';
      return { route: { view: 'source', sourceId, tab }, recognized: true };
    }
  }

  if (segments.length === 2 && segments[0] === 'entries') {
    const entryId = safeDecode(segments[1]);
    if (entryId) {
      const blockId = params.get('block') || null;
      return { route: { view: 'reader', entryId, blockId }, recognized: true };
    }
  }

  if (segments.length === 1 && segments[0] === 'search') {
    const query = params.get('q') || undefined;
    const tagId = params.get('tag') || undefined;
    const sourceId = params.get('source') || undefined;
    return { route: { view: 'search', query, tagId, sourceId }, recognized: true };
  }

  if (segments.length === 1 && segments[0] === 'rag') {
    return { route: { view: 'rag' }, recognized: true };
  }

  if (segments.length === 2 && segments[0] === 'rag') {
    const sessionId = safeDecode(segments[1]);
    if (sessionId) {
      return { route: { view: 'rag', sessionId }, recognized: true };
    }
  }

  if (segments.length === 1 && segments[0] === 'transfer') {
    return { route: { view: 'transfer' }, recognized: true };
  }

  if (segments.length === 1 && segments[0] === 'settings') {
    return { route: { view: 'settings' }, recognized: true };
  }

  if (segments.length === 1 && segments[0] === 'guide') {
    const rawHash = (loc.hash || '').replace(/^#/, '');
    const hash = rawHash ? safeDecode(rawHash) : null;
    return { route: { view: 'guide', hash }, recognized: true };
  }

  if (segments.length === 2 && segments[0] === 'guide') {
    const chapter = safeDecode(segments[1]);
    if (chapter) {
      const rawHash = (loc.hash || '').replace(/^#/, '');
      const hash = rawHash ? safeDecode(rawHash) : null;
      return { route: { view: 'guide', chapter, hash }, recognized: true };
    }
  }

  return { route: { view: 'library' }, recognized: false };
}

export function isModifiedMouseEvent(e: React.MouseEvent | MouseEvent): boolean {
  return e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0;
}

export function handleClientLinkClick(
  e: React.MouseEvent,
  onNavigate: () => void
): void {
  if (e.defaultPrevented || isModifiedMouseEvent(e)) {
    return;
  }
  e.preventDefault();
  onNavigate();
}
