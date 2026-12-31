/* CDE Curated Open-Source Core Kit (bundled into public/vendor/oss-kit.js)
 * Replaces hand-written YAML, Markdown, syntax highlighting, and diff code with
 * battle-tested open-source libraries:
 *   - js-yaml      (MIT)  — full YAML 1.2 parser/serializer for Obsidian Frontmatter
 *   - marked       (MIT)  — GFM Markdown parser for AI chat rich rendering
 *   - highlight.js (BSD3) — syntax highlighting for code blocks (curated core languages)
 *   - diff         (BSD3) — line-level diff for AI direct-edit review cards
 */

import { load as yamlLoad, dump as yamlDump, JSON_SCHEMA } from 'js-yaml';
import { Marked } from 'marked';
import hljs from 'highlight.js/lib/core';
import { diffLines } from 'diff';
export { diffLines };

import javascript from 'highlight.js/lib/languages/javascript';
import typescript from 'highlight.js/lib/languages/typescript';
import python from 'highlight.js/lib/languages/python';
import bash from 'highlight.js/lib/languages/bash';
import json from 'highlight.js/lib/languages/json';
import css from 'highlight.js/lib/languages/css';
import xml from 'highlight.js/lib/languages/xml';
import markdown from 'highlight.js/lib/languages/markdown';
import yamlLang from 'highlight.js/lib/languages/yaml';
import sql from 'highlight.js/lib/languages/sql';
import rust from 'highlight.js/lib/languages/rust';
import go from 'highlight.js/lib/languages/go';
import java from 'highlight.js/lib/languages/java';
import cpp from 'highlight.js/lib/languages/cpp';

hljs.registerLanguage('javascript', javascript);
hljs.registerLanguage('js', javascript);
hljs.registerLanguage('typescript', typescript);
hljs.registerLanguage('ts', typescript);
hljs.registerLanguage('python', python);
hljs.registerLanguage('py', python);
hljs.registerLanguage('bash', bash);
hljs.registerLanguage('sh', bash);
hljs.registerLanguage('shell', bash);
hljs.registerLanguage('json', json);
hljs.registerLanguage('css', css);
hljs.registerLanguage('html', xml);
hljs.registerLanguage('xml', xml);
hljs.registerLanguage('markdown', markdown);
hljs.registerLanguage('md', markdown);
hljs.registerLanguage('yaml', yamlLang);
hljs.registerLanguage('yml', yamlLang);
hljs.registerLanguage('sql', sql);
hljs.registerLanguage('rust', rust);
hljs.registerLanguage('rs', rust);
hljs.registerLanguage('go', go);
hljs.registerLanguage('java', java);
hljs.registerLanguage('cpp', cpp);
hljs.registerLanguage('c++', cpp);

function escHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function safeHref(raw) {
  const s = String(raw || '').trim();
  if (!s) return '';
  if (/^https?:\/\//i.test(s) || /^mailto:/i.test(s)) return s;
  return '';
}

function safeImageSrc(raw) {
  const s = String(raw || '').trim();
  return /^https?:\/\//i.test(s) ? s : '';
}

export function loadYaml(text) {
  return yamlLoad(String(text ?? ''), { schema: JSON_SCHEMA });
}

export function dumpYaml(obj) {
  return yamlDump(obj, {
    schema: JSON_SCHEMA,
    lineWidth: -1,
    noRefs: true,
    quotingType: '"',
    forceQuotes: false,
  });
}

export function highlightCode(code, lang = '') {
  const source = String(code ?? '');
  const firstToken = String(lang || '').trim().split(/\s+/)[0] || '';
  const cleanLang = firstToken.toLowerCase().replace(/[^a-z0-9_+-]/g, '');
  try {
    if (cleanLang && hljs.getLanguage(cleanLang)) {
      const res = hljs.highlight(source, { language: cleanLang, ignoreIllegals: true });
      return { html: res.value, language: cleanLang };
    }
    const auto = hljs.highlightAuto(source);
    if (auto.relevance >= 5) {
      return { html: auto.value, language: auto.language || '' };
    }
  } catch { /* fallback to escaped plain text */ }
  return { html: escHtml(source), language: cleanLang };
}

const aiMarked = new Marked({
  gfm: true,
  breaks: true,
  renderer: {
    html(token) {
      return escHtml(typeof token === 'string' ? token : (token?.text || token?.raw || ''));
    },
    link(token) {
      const href = safeHref(token?.href);
      const label = this.parser.parseInline(token?.tokens || []);
      if (!href) return label;
      const titleAttr = token?.title ? ` title="${escHtml(token.title)}"` : '';
      return `<a href="${escHtml(href)}" target="_blank" rel="noopener noreferrer"${titleAttr}>${label}</a>`;
    },
    image(token) {
      const alt = escHtml(token?.text || '');
      const src = safeImageSrc(token?.href);
      if (!src) return alt;
      return `<img src="${escHtml(src)}" alt="${alt}" loading="lazy" />`;
    },
    code(token) {
      const raw = typeof token === 'string' ? token : (token?.text || '');
      const lang = typeof token === 'string' ? '' : (token?.lang || '');
      const { html, language } = highlightCode(raw, lang);
      const badge = language ? `<span class="ai-code-lang">${escHtml(language)}</span>` : '';
      return `<div class="ai-code-block">${badge}<pre><code class="hljs${language ? ` language-${escHtml(language)}` : ''}">${html}</code></pre></div>`;
    },
  },
});

export function renderSafeMarkdown(md) {
  const src = String(md ?? '');
  if (!src.trim()) return '';
  return String(aiMarked.parse(src));
}

export function computeLineDiff(beforeText, afterText, { maxLines = 120 } = {}) {
  const parts = diffLines(String(beforeText ?? ''), String(afterText ?? ''));
  let added = 0;
  let removed = 0;
  let truncated = false;
  const lines = [];

  for (const part of parts) {
    const rawLines = part.value.replace(/\r\n/g, '\n').split('\n');
    if (rawLines.length && rawLines[rawLines.length - 1] === '') rawLines.pop();
    if (part.added) {
      added += rawLines.length;
      for (const t of rawLines) {
        if (lines.length < maxLines) lines.push({ type: 'add', text: t });
        else truncated = true;
      }
    } else if (part.removed) {
      removed += rawLines.length;
      for (const t of rawLines) {
        if (lines.length < maxLines) lines.push({ type: 'del', text: t });
        else truncated = true;
      }
    } else if (rawLines.length) {
      // Keep at most 1 context line on each boundary for compactness
      if (lines.length && lines.length < maxLines) {
        lines.push({ type: 'ctx', text: rawLines[0] });
      }
    }
  }

  return {
    added,
    removed,
    truncated,
    lines,
  };
}
