/**
 * Client-side bilingual sentence & list-item alignment utility.
 * Uses protected-span masking + Gale-Church relative-length & anchor Dynamic Programming
 * to align long paragraphs into 1:1 / 1:2 / 2:1 sentence pairs without LLM calls.
 */

export interface AlignedPair {
  original: string;
  translated: string;
}

const EN_ABBREVS = new Set([
  'e.g.',
  'i.e.',
  'cf.',
  'etc.',
  'vs.',
  'p.',
  'pp.',
  'ch.',
  'sec.',
  'vol.',
  'no.',
  'fig.',
  'ed.',
  'eds.',
  'trans.',
  'al.',
  'dr.',
  'mr.',
  'mrs.',
  'ms.',
  'prof.',
  'st.',
  'jr.',
  'sr.',
  'rev.',
  'jan.',
  'feb.',
  'mar.',
  'apr.',
  'aug.',
  'sept.',
  'oct.',
  'nov.',
  'dec.',
  'fn.',
  'n.',
  'par.',
  'art.',
]);

const PROTECTED_RE = /\$\$[\s\S]+?\$\$|\$[^$\n]+?\$|`[^`]+`|\[[^\]]+\]\([^)]+\)|https?:\/\/\S+/g;

function maskProtected(text: string): { masked: string; tokens: string[] } {
  const tokens: string[] = [];
  const masked = text.replace(PROTECTED_RE, (m) => {
    const idx = tokens.length;
    tokens.push(m);
    return `@@SLP${idx}@@`;
  });
  return { masked, tokens };
}

function unmaskProtected(text: string, tokens: string[]): string {
  return text.replace(/@@SLP(\d+)@@/g, (_, idx) => tokens[Number(idx)] ?? '');
}

function isPredominantlyCJK(text: string): boolean {
  const cjk = (text.match(/[\u4e00-\u9fff]/g) || []).length;
  const latin = (text.match(/[A-Za-z]/g) || []).length;
  return cjk > latin * 0.4;
}

export function splitSentences(text: string): string[] {
  const trimmed = text?.trim();
  if (!trimmed) return [];

  const { masked, tokens } = maskProtected(trimmed);
  const cjkMode = isPredominantlyCJK(masked);
  const sents: string[] = [];

  for (const rawPara of masked.split(/\n+/)) {
    const para = rawPara.trim();
    if (!para) continue;

    if (cjkMode) {
      // Split after CJK sentence-ending punctuation plus optional closing quotes/brackets
      const n = para.length;
      let start = 0;
      let i = 0;
      while (i < n) {
        const ch = para[i];
        if (ch === '。' || ch === '！' || ch === '？') {
          let end = i + 1;
          while (end < n && `”’"'）)》】]」』`.includes(para[end])) {
            end++;
          }
          const seg = para.slice(start, end).trim();
          if (seg) sents.push(seg);
          start = end;
          i = end;
          continue;
        }
        i++;
      }
      if (start < n) {
        const rem = para.slice(start).trim();
        if (rem) sents.push(rem);
      }
    } else {
      const n = para.length;
      let start = 0;
      let i = 0;
      while (i < n) {
        const ch = para[i];
        if (ch === '.' || ch === '!' || ch === '?') {
          // Skip ellipsis "..."
          if (ch === '.' && i + 1 < n && para[i + 1] === '.') {
            while (i < n && para[i] === '.') i++;
            continue;
          }
          // Skip decimal/section numbers like 2.1 or 3.14
          if (ch === '.' && i > 0 && i + 1 < n && /\d/.test(para[i - 1]) && /\d/.test(para[i + 1])) {
            i++;
            continue;
          }

          let isAbbrev = false;
          if (ch === '.') {
            let j = i - 1;
            while (j >= 0 && /[A-Za-z.]/.test(para[j])) j--;
            const word = para.slice(j + 1, i + 1).toLowerCase();
            if (EN_ABBREVS.has(word) || (word.length === 2 && /[a-z]/.test(word[0]) && word[1] === '.')) {
              isAbbrev = true;
            }
          }

          if (!isAbbrev) {
            let end = i + 1;
            while (end < n && `"'”’)]`.includes(para[end])) {
              end++;
            }
            // Handle parenthetical sentence ending like "(Compare Pryor 2000)."
            if (end < n && para[end] === '.') {
              end++;
            }
            if (end >= n) {
              const seg = para.slice(start, end).trim();
              if (seg) sents.push(seg);
              start = end;
              i = end;
              continue;
            }
            if (/\s/.test(para[end])) {
              let k = end;
              while (k < n && /\s/.test(para[k])) k++;
              if (k < n && /[A-Z0-9("'“‘*_\[（\u4e00-\u9fff]/.test(para[k])) {
                const seg = para.slice(start, end).trim();
                if (seg) sents.push(seg);
                start = k;
                i = k;
                continue;
              }
            }
          }
        }
        i++;
      }
      if (start < n) {
        const rem = para.slice(start).trim();
        if (rem) sents.push(rem);
      }
    }
  }

  const restored = sents.map((s) => unmaskProtected(s, tokens).trim()).filter(Boolean);
  const merged: string[] = [];
  for (const s of restored) {
    if (merged.length > 0 && s.length < 6) {
      merged[merged.length - 1] = cjkMode ? `${merged[merged.length - 1]}${s}` : `${merged[merged.length - 1]} ${s}`;
    } else {
      merged.push(s);
    }
  }
  return merged;
}

function splitMarkdownListItems(text: string): string[] {
  const lines = text.trim().split('\n');
  const items: string[] = [];
  let cur: string[] = [];
  const itemStartRe = /^\s*(?:[-*+]|\d+[.)])\s+/;

  for (const line of lines) {
    if (itemStartRe.test(line)) {
      if (cur.length > 0) items.push(cur.join('\n').trim());
      cur = [line];
    } else if (cur.length > 0) {
      cur.push(line);
    } else if (line.trim()) {
      cur.push(line);
    }
  }
  if (cur.length > 0) items.push(cur.join('\n').trim());
  return items.filter(Boolean);
}

function extractAnchors(s: string): Set<string> {
  const anchors = new Set<string>();
  const nums = s.match(/\b\d{2,4}\b/g);
  if (nums) {
    for (const num of nums) anchors.add(`N:${num}`);
  }
  const words = s.match(/\b[A-Za-z]{4,}\b/g);
  if (words) {
    for (const w of words) anchors.add(`W:${w.toLowerCase()}`);
  }
  if (s.includes('?') || s.includes('？')) {
    anchors.add('Q');
  }
  return anchors;
}

function normalizedInfoLength(s: string, isTargetCJK: boolean): number {
  let clean = s.replace(/\[([^\]]+)\]\([^)]+\)/g, '$1').replace(/[*_`#]/g, '');
  if (isTargetCJK) {
    // Strip parenthetical English glosses like （compositional account） so they don't skew CJK weight
    clean = clean.replace(/[（(][A-Za-z0-9\s,.'-]{3,}[）)]/g, '');
    const cjk = (clean.match(/[\u4e00-\u9fff]/g) || []).length;
    const other = clean.trim().length - cjk;
    return Math.max(1, cjk * 3.0 + other * 0.8);
  }
  const cjk = (clean.match(/[\u4e00-\u9fff]/g) || []).length;
  const other = clean.trim().length - cjk;
  return Math.max(1, cjk * 3.0 + other);
}

function alignUnits(src: string[], tgt: string[], joinSrc: string, joinTgt: string): AlignedPair[] {
  const n = src.length;
  const m = tgt.length;
  if (n <= 1 || m <= 1) {
    return [{ original: src.join(joinSrc), translated: tgt.join(joinTgt) }];
  }
  if (n === m) {
    return src.map((s, idx) => ({ original: s, translated: tgt[idx] }));
  }

  // Guard against extreme pathological mismatch
  const ratio = Math.max(n, m) / Math.min(n, m);
  if (ratio > 3.2) {
    return [{ original: src.join(joinSrc), translated: tgt.join(joinTgt) }];
  }

  const tgtIsCJK = isPredominantlyCJK(tgt.join(''));
  const srcLens = src.map((s) => normalizedInfoLength(s, false));
  const tgtLens = tgt.map((t) => normalizedInfoLength(t, tgtIsCJK));
  const totS = srcLens.reduce((a, b) => a + b, 0) || 1;
  const totT = tgtLens.reduce((a, b) => a + b, 0) || 1;
  const srcP = srcLens.map((l) => l / totS);
  const tgtP = tgtLens.map((l) => l / totT);
  const srcA = src.map(extractAnchors);
  const tgtA = tgt.map(extractAnchors);

  const INF = 1e9;
  const dp: number[][] = Array.from({ length: n + 1 }, () => Array(m + 1).fill(INF));
  const back: ([number, number] | null)[][] = Array.from({ length: n + 1 }, () => Array(m + 1).fill(null));
  dp[0][0] = 0;

  const beads: [number, number, number][] = [
    [1, 1, 0.0],
    [1, 2, 0.04],
    [2, 1, 0.04],
    [1, 3, 0.12],
    [3, 1, 0.12],
  ];

  for (let i = 0; i <= n; i++) {
    for (let j = 0; j <= m; j++) {
      if (dp[i][j] >= INF) continue;
      for (const [di, dj, pen] of beads) {
        const ni = i + di;
        const nj = j + dj;
        if (ni > n || nj > m) continue;

        let sp = 0;
        for (let a = i; a < ni; a++) sp += srcP[a];
        let tp = 0;
        for (let b = j; b < nj; b++) tp += tgtP[b];
        const diff = Math.abs(sp - tp);

        const sa = new Set<string>();
        for (let a = i; a < ni; a++) srcA[a].forEach((x) => sa.add(x));
        let shared = 0;
        const seen = new Set<string>();
        for (let b = j; b < nj; b++) {
          tgtA[b].forEach((x) => {
            if (sa.has(x) && !seen.has(x)) {
              seen.add(x);
              shared++;
            }
          });
        }

        const bonus = Math.min(0.24, shared * 0.07);
        const cost = dp[i][j] + pen + diff * 2.2 + diff * diff * 6.0 - bonus;
        if (cost < dp[ni][nj]) {
          dp[ni][nj] = cost;
          back[ni][nj] = [i, j];
        }
      }
    }
  }

  if (dp[n][m] >= INF) {
    return [{ original: src.join(joinSrc), translated: tgt.join(joinTgt) }];
  }

  const pairs: AlignedPair[] = [];
  let ci = n;
  let cj = m;
  while (ci > 0 || cj > 0) {
    const prev = back[ci][cj];
    if (!prev) break;
    const [pi, pj] = prev;
    pairs.push({
      original: src.slice(pi, ci).join(joinSrc),
      translated: tgt.slice(pj, cj).join(joinTgt),
    });
    ci = pi;
    cj = pj;
  }
  pairs.reverse();
  return pairs;
}

/**
 * Aligns a bilingual block into fine-grained sentence pairs (for paragraphs/blockquotes)
 * or item pairs (for markdown lists). Returns null when block should render as a single unit.
 */
export function alignBilingualBlock(
  rawText: string,
  translatedText: string,
  blockType: string
): AlignedPair[] | null {
  if (!rawText?.trim() || !translatedText?.trim()) return null;

  if (blockType === 'list') {
    const srcItems = splitMarkdownListItems(rawText);
    const tgtItems = splitMarkdownListItems(translatedText);
    if (srcItems.length >= 2 && tgtItems.length >= 2) {
      const pairs = alignUnits(srcItems, tgtItems, '\n', '\n');
      return pairs.length > 1 ? pairs : null;
    }
    return null;
  }

  if (blockType !== 'paragraph' && blockType !== 'blockquote') {
    return null;
  }

  // Short single-thought paragraphs don't need splitting
  if (rawText.length < 140 && translatedText.length < 80) {
    return null;
  }

  const srcSents = splitSentences(rawText);
  const tgtSents = splitSentences(translatedText);
  if (srcSents.length <= 1 || tgtSents.length <= 1) {
    return null;
  }

  const joinSrc = isPredominantlyCJK(rawText) ? '' : ' ';
  const joinTgt = isPredominantlyCJK(translatedText) ? '' : ' ';
  const pairs = alignUnits(srcSents, tgtSents, joinSrc, joinTgt);
  return pairs.length > 1 ? pairs : null;
}
