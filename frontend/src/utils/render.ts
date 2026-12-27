import DOMPurify from 'dompurify';
import katex from 'katex';
import { marked } from 'marked';
import type { Annotation } from '../types';

marked.setOptions({
  breaks: true,
  gfm: true,
});

function escapeHtml(s: string): string {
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

  // Convert internal smartlibrary://entry/{id} links into marked links with data attribute marker
  text = text.replace(
    /\[([^\]]+)\]\(smartlibrary:\/\/entry\/([a-zA-Z0-9-]+)\)/g,
    (_, label, eid) => `<a href="#entry-${eid}" data-internal-entry="${eid}">${escapeHtml(label)}</a>`
  );

  let html = marked.parse(text, { async: false }) as string;

  // Restore rendered math
  html = html.replace(/@@SLMATH(\d+)@@/g, (_, idx) => mathTokens[Number(idx)] || '');

  // Sanitize HTML
  html = DOMPurify.sanitize(html, {
    ADD_ATTR: ['data-internal-entry', 'data-ann-id', 'target', 'rel'],
    ADD_TAGS: ['mark'],
  });

  // Apply non-orphaned text highlights gently on rendered HTML text segments
  for (const ann of annotations) {
    if (ann.is_orphaned || !ann.quote_text) continue;
    const escapedQuote = escapeHtml(ann.quote_text);
    if (!escapedQuote) continue;
    const cls = `hl-${ann.color || 'yellow'}`;
    // Only replace outside HTML tags by splitting on tags
    const parts = html.split(/(<[^>]+>)/g);
    let replaced = false;
    for (let i = 0; i < parts.length; i++) {
      if (parts[i].startsWith('<')) continue;
      const idx = parts[i].indexOf(escapedQuote);
      if (idx !== -1 && !replaced) {
        parts[i] =
          parts[i].slice(0, idx) +
          `<mark class="${cls} cursor-pointer" data-ann-id="${ann.id}">${escapedQuote}</mark>` +
          parts[i].slice(idx + escapedQuote.length);
        replaced = true;
        break;
      }
    }
    html = parts.join('');
  }

  return html;
}
