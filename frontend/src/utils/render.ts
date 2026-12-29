import DOMPurify from 'dompurify';
import katex from 'katex';
import { marked } from 'marked';
import type { Annotation, Citation, GuideHeading, WebSource } from '../types';

marked.setOptions({
  breaks: true,
  gfm: true,
});

export function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function renderLatexToHtml(tex: string, displayMode: boolean): string {
  try {
    return katex.renderToString(tex, {
      displayMode,
      throwOnError: false,
      strict: false,
    });
  } catch {
    return `<code>${escapeHtml(tex)}</code>`;
  }
}

function applyHighlightsToHtml(html: string, annotations: Annotation[]): string {
  if (!annotations || annotations.length === 0) return html;

  // Deduplicate identical quote_text on the same block so highlights never nest <mark> tags.
  // Keep the latest annotation for duplicate quotes (preserving visual color & drawer click target).
  const uniqueByQuote = new Map<string, Annotation>();
  for (const ann of annotations) {
    if (ann.is_orphaned || !ann.quote_text) continue;
    uniqueByQuote.set(ann.quote_text, ann);
  }

  // Highlight longer quotes first to minimize partial-substring collisions
  const sorted = Array.from(uniqueByQuote.values()).sort(
    (a, b) => b.quote_text.length - a.quote_text.length
  );

  let result = html;
  for (const ann of sorted) {
    const escapedQuote = escapeHtml(ann.quote_text);
    if (!escapedQuote) continue;
    const cls = `hl-${ann.color || 'yellow'}`;
    const parts = result.split(/(<[^>]+>)/g);
    let insideMarkDepth = 0;
    let replaced = false;

    for (let i = 0; i < parts.length; i++) {
      const part = parts[i];
      if (part.startsWith('<')) {
        if (/^<mark[\s>]/i.test(part)) insideMarkDepth += 1;
        else if (/^<\/mark>/i.test(part)) insideMarkDepth = Math.max(0, insideMarkDepth - 1);
        continue;
      }
      if (insideMarkDepth > 0) continue;
      const idx = part.indexOf(escapedQuote);
      if (idx !== -1 && !replaced) {
        parts[i] =
          part.slice(0, idx) +
          `<mark class="${cls} cursor-pointer" data-ann-id="${ann.id}">${escapedQuote}</mark>` +
          part.slice(idx + escapedQuote.length);
        replaced = true;
        break;
      }
    }
    result = parts.join('');
  }
  return result;
}

export function renderCodeWithHighlights(code: string, annotations: Annotation[] = []): string {
  const escaped = escapeHtml(code || '');
  return applyHighlightsToHtml(escaped, annotations);
}

export function renderMarkdownRich(md: string, annotations: Annotation[] = []): string {
  if (!md) return '';

  // Protect display & inline LaTeX before Markdown parsing
  const mathTokens: string[] = [];
  let text = md.replace(/\$\$([\s\S]+?)\$\$/g, (_, tex) => {
    const idx = mathTokens.length;
    mathTokens.push(renderLatexToHtml(tex.trim(), true));
    return `@@SLMATH${idx}@@`;
  });
  text = text.replace(/\$([^$\n]+?)\$/g, (_, tex) => {
    const idx = mathTokens.length;
    mathTokens.push(renderLatexToHtml(tex.trim(), false));
    return `@@SLMATH${idx}@@`;
  });

  // Convert internal smartlibrary://entry/{id} links into real SPA entry URLs with data attribute marker
  text = text.replace(
    /\[([^\]]+)\]\(smartlibrary:\/\/entry\/([a-zA-Z0-9-]+)\)/g,
    (_, label, eid) => `<a href="/entries/${encodeURIComponent(eid)}" data-internal-entry="${eid}">${escapeHtml(label)}</a>`
  );

  let html = marked.parse(text, { async: false }) as string;

  // Restore rendered math
  html = html.replace(/@@SLMATH(\d+)@@/g, (_, idx) => mathTokens[Number(idx)] || '');

  // Open external http(s) links safely in a new tab
  html = html.replace(
    /<a\s+href="(https?:\/\/[^"]+)"/gi,
    '<a href="$1" target="_blank" rel="noopener noreferrer"'
  );

  // Sanitize HTML
  html = DOMPurify.sanitize(html, {
    ADD_ATTR: ['data-internal-entry', 'data-ann-id', 'target', 'rel'],
    ADD_TAGS: ['mark'],
  });

  return applyHighlightsToHtml(html, annotations);
}

export function renderGuideMarkdown(md: string, headings: GuideHeading[] = []): string {
  if (!md) return '';

  let html = marked.parse(md, { async: false }) as string;

  // Assign deterministic heading IDs matching backend TOC headings
  let headingIdx = 0;
  html = html.replace(/<h([23])>([\s\S]*?)<\/h\1>/gi, (_, lvl, inner) => {
    const matched = headings[headingIdx];
    headingIdx += 1;
    const idAttr = matched?.id ? ` id="${escapeHtml(matched.id)}"` : '';
    return `<h${lvl}${idAttr}>${inner}</h${lvl}>`;
  });

  // Convert standalone screenshot paragraphs into styled figure blocks with proper fetchpriority / lazy loading
  let imgIdx = 0;
  html = html.replace(/<p>\s*<img\s+([^>]+?)\s*\/?>\s*<\/p>/gi, (_, attrs: string) => {
    const srcMatch = attrs.match(/src="([^"]+)"/i);
    const altMatch = attrs.match(/alt="([^"]*)"/i);
    if (!srcMatch) return `<p><img ${attrs}></p>`;
    const src = srcMatch[1];
    const alt = altMatch ? altMatch[1] : '';
    const isFirst = imgIdx === 0;
    imgIdx += 1;
    const loadingAttrs = isFirst
      ? 'fetchpriority="high" decoding="async"'
      : 'loading="lazy" decoding="async"';
    const caption = alt ? `<figcaption>${alt}</figcaption>` : '';
    return `<figure class="guide-figure"><img src="${src}" alt="${alt}" ${loadingAttrs} data-guide-zoom="1" />${caption}</figure>`;
  });

  // Tag internal /guide/... links for SPA client navigation
  html = html.replace(
    /<a\s+href="(\/guide\/([a-zA-Z0-9_-]+)(?:#([^"]+))?)"/gi,
    (_, href: string, chapter: string, hash: string | undefined) => {
      const hashAttr = hash ? ` data-guide-hash="${escapeHtml(hash)}"` : '';
      return `<a href="${href}" data-guide-chapter="${escapeHtml(chapter)}"${hashAttr}`;
    }
  );

  // Open external http(s) links safely in a new tab
  html = html.replace(
    /<a\s+href="(https?:\/\/[^"]+)"/gi,
    '<a href="$1" target="_blank" rel="noopener noreferrer"'
  );

  return DOMPurify.sanitize(html, {
    ADD_ATTR: [
      'id',
      'data-guide-chapter',
      'data-guide-hash',
      'data-guide-zoom',
      'loading',
      'fetchpriority',
      'decoding',
      'target',
      'rel',
    ],
    ADD_TAGS: ['figure', 'figcaption'],
  });
}

export function formatAiResultAsNoteMd(params: {
  contentMd: string;
  label?: string;
  citations?: Citation[];
  webSources?: WebSource[];
}): string {
  const lines: string[] = [];
  if (params.label) {
    lines.push(`> ${params.label}`);
    lines.push('');
  }
  lines.push(params.contentMd.trim());

  const cites = params.citations || [];
  const webs = params.webSources || [];
  if (cites.length > 0 || webs.length > 0) {
    lines.push('');
    lines.push('---');
    if (cites.length > 0) {
      const refs = cites
        .slice(0, 5)
        .map((c) => `[${c.index}] [${c.source_title} / ${c.entry_title}](smartlibrary://entry/${c.entry_id})`);
      lines.push(`**书库参考**：${refs.join(' · ')}`);
    }
    if (webs.length > 0) {
      const wrefs = webs.slice(0, 5).map((w) => `[W${w.index}] [${w.title}](${w.url})`);
      lines.push(`**联网出处**：${wrefs.join(' · ')}`);
    }
  }
  return lines.join('\n').trim();
}
