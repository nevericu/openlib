import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { api } from '../api/client';

export type ThemeMode = 'light' | 'sepia' | 'dark';
export type FontSizeKey = 'sm' | 'md' | 'lg' | 'xl';
export type LineHeightKey = 'normal' | 'relaxed' | 'loose';
export type FontFamilyKey = 'serif' | 'sans';
export type ContentWidthKey = 'narrow' | 'standard' | 'wide';
export type ReaderModeKey = 'sentence' | 'paragraph' | 'original' | 'translated';
export type BilingualLayoutKey = 'side-by-side' | 'interleaved' | 'split-vertical';

export interface ReaderPreferences {
  theme: ThemeMode;
  fontSize: FontSizeKey;
  lineHeight: LineHeightKey;
  fontFamily: FontFamilyKey;
  contentWidth: ContentWidthKey;
  readerMode: ReaderModeKey;
  desktopLayout: 'side-by-side' | 'interleaved';
  mobileLayout: BilingualLayoutKey;
  sidebarCollapsed: boolean;
}

const DEFAULT_PREFS: ReaderPreferences = {
  theme: 'light',
  fontSize: 'md',
  lineHeight: 'relaxed',
  fontFamily: 'serif',
  contentWidth: 'standard',
  readerMode: 'sentence',
  desktopLayout: 'side-by-side',
  mobileLayout: 'interleaved',
  sidebarCollapsed: false,
};

const STORAGE_KEY = 'smartlibrary_prefs_v1';

export const FONT_SIZE_MAP: Record<FontSizeKey, { px: string; label: string }> = {
  sm: { px: '15.5px', label: '紧凑' },
  md: { px: '17px', label: '舒适' },
  lg: { px: '19px', label: '较大' },
  xl: { px: '21px', label: '超大' },
};

export const LINE_HEIGHT_MAP: Record<LineHeightKey, { value: string; label: string }> = {
  normal: { value: '1.72', label: '适中' },
  relaxed: { value: '1.9', label: '舒展' },
  loose: { value: '2.12', label: '宽松' },
};

export const CONTENT_WIDTH_MAP: Record<ContentWidthKey, { single: string; dual: string; label: string }> = {
  narrow: { single: 'max-w-[66ch]', dual: 'max-w-5xl', label: '专注' },
  standard: { single: 'max-w-3xl', dual: 'max-w-6xl', label: '标准' },
  wide: { single: 'max-w-4xl', dual: 'max-w-7xl', label: '宽阔' },
};

const THEME_CHROME: Record<
  ThemeMode,
  { themeColor: string; canvasBg: string; colorScheme: 'light' | 'dark' }
> = {
  light: { themeColor: '#FFFFFF', canvasBg: '#F7F7F5', colorScheme: 'light' },
  sepia: { themeColor: '#FAF6ED', canvasBg: '#F2EBE0', colorScheme: 'light' },
  dark: { themeColor: '#161922', canvasBg: '#0E1015', colorScheme: 'dark' },
};

function getSystemDefaultTheme(): ThemeMode {
  if (typeof window !== 'undefined' && window.matchMedia?.('(prefers-color-scheme: dark)').matches) {
    return 'dark';
  }
  return 'light';
}

function loadLocalPrefs(): ReaderPreferences {
  const fallbackTheme = getSystemDefaultTheme();
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return { ...DEFAULT_PREFS, theme: fallbackTheme };
    const parsed = JSON.parse(raw);
    return {
      theme: ['light', 'sepia', 'dark'].includes(parsed.theme) ? parsed.theme : fallbackTheme,
      fontSize: ['sm', 'md', 'lg', 'xl'].includes(parsed.fontSize) ? parsed.fontSize : DEFAULT_PREFS.fontSize,
      lineHeight: ['normal', 'relaxed', 'loose'].includes(parsed.lineHeight) ? parsed.lineHeight : DEFAULT_PREFS.lineHeight,
      fontFamily: ['serif', 'sans'].includes(parsed.fontFamily) ? parsed.fontFamily : DEFAULT_PREFS.fontFamily,
      contentWidth: ['narrow', 'standard', 'wide'].includes(parsed.contentWidth) ? parsed.contentWidth : DEFAULT_PREFS.contentWidth,
      readerMode: ['sentence', 'paragraph', 'original', 'translated'].includes(parsed.readerMode)
        ? parsed.readerMode
        : DEFAULT_PREFS.readerMode,
      desktopLayout: ['side-by-side', 'interleaved'].includes(parsed.desktopLayout)
        ? parsed.desktopLayout
        : DEFAULT_PREFS.desktopLayout,
      mobileLayout: ['side-by-side', 'interleaved', 'split-vertical'].includes(parsed.mobileLayout)
        ? parsed.mobileLayout
        : DEFAULT_PREFS.mobileLayout,
      sidebarCollapsed: Boolean(parsed.sidebarCollapsed),
    };
  } catch {
    return { ...DEFAULT_PREFS, theme: fallbackTheme };
  }
}

function syncHeadMeta(name: string, content: string, forceReplace: boolean) {
  const existing = Array.from(document.querySelectorAll<HTMLMetaElement>(`meta[name="${name}"]`));
  if (
    !forceReplace &&
    existing.length === 1 &&
    !existing[0].hasAttribute('media') &&
    existing[0].getAttribute('content') === content
  ) {
    return;
  }
  const hadNodes = existing.length > 0;
  for (const el of existing) {
    el.remove();
  }
  if (hadNodes) {
    // Force a synchronous layout flush between removing and re-inserting so
    // Mobile WebKit (iOS Safari / standalone PWA) reliably dispatches themeColorChanged.
    void document.documentElement.offsetHeight;
  }
  const meta = document.createElement('meta');
  meta.setAttribute('name', name);
  meta.setAttribute('content', content);
  document.head.appendChild(meta);
}

function applyThemeToDocument(theme: ThemeMode, forceMetaReplace = false) {
  const cfg = THEME_CHROME[theme];
  const root = document.documentElement;

  root.setAttribute('data-theme', theme);
  root.style.colorScheme = cfg.colorScheme;
  root.style.backgroundColor = cfg.canvasBg;
  if (document.body) {
    document.body.style.backgroundColor = cfg.canvasBg;
  }

  syncHeadMeta('color-scheme', cfg.colorScheme, false);
  syncHeadMeta('theme-color', cfg.themeColor, forceMetaReplace);
}

interface PreferencesContextValue {
  prefs: ReaderPreferences;
  updatePrefs: (patch: Partial<ReaderPreferences>) => void;
  cycleTheme: () => void;
  hydrateFromServer: (serverPrefs: Record<string, any> | null | undefined) => void;
  setSyncEnabled: (enabled: boolean) => void;
}

const PreferencesContext = createContext<PreferencesContextValue | null>(null);

export const PreferencesProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [prefs, setPrefs] = useState<ReaderPreferences>(() => loadLocalPrefs());
  const syncEnabledRef = useRef(false);
  const syncTimerRef = useRef<number | null>(null);
  const hasSyncedThemeRef = useRef(false);
  const latestThemeRef = useRef<ThemeMode>(prefs.theme);
  latestThemeRef.current = prefs.theme;

  useEffect(() => {
    applyThemeToDocument(prefs.theme, hasSyncedThemeRef.current);
    hasSyncedThemeRef.current = true;
  }, [prefs.theme]);

  useEffect(() => {
    const handlePageShow = (event: PageTransitionEvent) => {
      if (event.persisted) {
        applyThemeToDocument(latestThemeRef.current, true);
      }
    };
    window.addEventListener('pageshow', handlePageShow);
    return () => window.removeEventListener('pageshow', handlePageShow);
  }, []);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(prefs));
    } catch {
      // ignore storage quota errors
    }
  }, [prefs]);

  const scheduleServerSync = useCallback((next: ReaderPreferences) => {
    if (!syncEnabledRef.current) return;
    if (syncTimerRef.current) window.clearTimeout(syncTimerRef.current);
    syncTimerRef.current = window.setTimeout(() => {
      api.put('/api/settings/reader-prefs', { reader_prefs: next }).catch(() => {});
    }, 600);
  }, []);

  const updatePrefs = useCallback(
    (patch: Partial<ReaderPreferences>) => {
      setPrefs((prev) => {
        const next = { ...prev, ...patch };
        scheduleServerSync(next);
        return next;
      });
    },
    [scheduleServerSync]
  );

  const cycleTheme = useCallback(() => {
    const order: ThemeMode[] = ['light', 'sepia', 'dark'];
    setPrefs((prev) => {
      const nextTheme = order[(order.indexOf(prev.theme) + 1) % order.length];
      const next = { ...prev, theme: nextTheme };
      scheduleServerSync(next);
      return next;
    });
  }, [scheduleServerSync]);

  const hydrateFromServer = useCallback((serverPrefs: Record<string, any> | null | undefined) => {
    if (!serverPrefs || typeof serverPrefs !== 'object' || Object.keys(serverPrefs).length === 0) return;
    setPrefs((prev) => ({
      theme: ['light', 'sepia', 'dark'].includes(serverPrefs.theme) ? serverPrefs.theme : prev.theme,
      fontSize: ['sm', 'md', 'lg', 'xl'].includes(serverPrefs.fontSize) ? serverPrefs.fontSize : prev.fontSize,
      lineHeight: ['normal', 'relaxed', 'loose'].includes(serverPrefs.lineHeight) ? serverPrefs.lineHeight : prev.lineHeight,
      fontFamily: ['serif', 'sans'].includes(serverPrefs.fontFamily) ? serverPrefs.fontFamily : prev.fontFamily,
      contentWidth: ['narrow', 'standard', 'wide'].includes(serverPrefs.contentWidth) ? serverPrefs.contentWidth : prev.contentWidth,
      readerMode: ['sentence', 'paragraph', 'original', 'translated'].includes(serverPrefs.readerMode)
        ? serverPrefs.readerMode
        : prev.readerMode,
      desktopLayout: ['side-by-side', 'interleaved'].includes(serverPrefs.desktopLayout)
        ? serverPrefs.desktopLayout
        : prev.desktopLayout,
      mobileLayout: ['side-by-side', 'interleaved', 'split-vertical'].includes(serverPrefs.mobileLayout)
        ? serverPrefs.mobileLayout
        : prev.mobileLayout,
      sidebarCollapsed: typeof serverPrefs.sidebarCollapsed === 'boolean' ? serverPrefs.sidebarCollapsed : prev.sidebarCollapsed,
    }));
  }, []);

  const setSyncEnabled = useCallback((enabled: boolean) => {
    syncEnabledRef.current = enabled;
  }, []);

  return (
    <PreferencesContext.Provider value={{ prefs, updatePrefs, cycleTheme, hydrateFromServer, setSyncEnabled }}>
      {children}
    </PreferencesContext.Provider>
  );
};

export function usePreferences(): PreferencesContextValue {
  const ctx = useContext(PreferencesContext);
  if (!ctx) throw new Error('usePreferences must be used within PreferencesProvider');
  return ctx;
}
