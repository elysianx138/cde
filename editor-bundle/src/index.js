// CDE Obsidian-Style Markdown Live Preview Editor powered by CodeMirror 6 (MIT).
// Bundled into a single static ESM file (`public/vendor/cm6-editor.js`) so the
// CDE kernel (`server.mjs` + root `package.json`) stays strictly zero-dependency.

import { Compartment, EditorSelection, EditorState, RangeSetBuilder, StateField } from '@codemirror/state';
import { Decoration, EditorView, ViewPlugin, WidgetType, drawSelection, dropCursor, keymap, placeholder } from '@codemirror/view';
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
import { HighlightStyle, syntaxHighlighting, syntaxTree } from '@codemirror/language';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { GFM } from '@lezer/markdown';
import { tags } from '@lezer/highlight';
import { highlightCode, renderSafeMarkdown } from './oss-kit.js';

const IMG_PLACEHOLDER_RE = /^【此处插入图片：([^】]+)】$/;
const MD_IMG_LINE_RE = /^!\[([^\]]*)\]\(([^)]+)\)$/;

function sanitizeImageUrl(raw, ctx = null) {
  const s = String(raw || '').trim();
  if (!s) return '';
  if (!s.startsWith('/') && !/^[a-z][a-z0-9+.-]*:/i.test(s) && !s.includes('\\') && !s.includes('\0')) {
    const cleaned = s.split(/[?#]/)[0].replace(/^\.\//, '');
    let decoded = cleaned;
    try { decoded = decodeURIComponent(cleaned); } catch { /* keep raw */ }
    const segs = decoded.split('/');
    const safeRel = cleaned
      && !segs.some((seg) => !seg || seg === '.' || seg === '..' || seg.startsWith('.'))
      && /\.(png|jpe?g|webp|gif|svg)$/i.test(decoded);
    if (safeRel && ctx) {
      const enc = (v) => encodeURIComponent(v).replace(/\(/g, '%28').replace(/\)/g, '%29');
      const encFile = segs.map(enc).join('/');
      if (ctx.assetBaseUrl) {
        return `${String(ctx.assetBaseUrl).replace(/\/+$/, '')}/${encFile}`;
      }
      if (ctx.slug) {
        return `/api/articles/${enc(ctx.slug)}/asset/${encFile}`;
      }
    }
    return '';
  }
  if (s.startsWith('/')) {
    try {
      const u = new URL(s, 'http://cde.local');
      if (u.origin !== 'http://cde.local') return '';
      if (u.pathname.startsWith('/api/articles/') || u.pathname.startsWith('/api/fixture/asset/')) {
        return `${u.pathname}${u.search}`;
      }
    } catch { /* ignore */ }
    return '';
  }
  try {
    const u = new URL(s);
    if (u.protocol === 'http:' || u.protocol === 'https:') return u.href;
  } catch { /* ignore */ }
  return '';
}

function resolveLocalPlaceholder(lineText, ctx) {
  const imgs = Array.isArray(ctx?.manifest?.images) ? ctx.manifest.images : [];
  if (!imgs.length) return null;
  const hit = imgs.find((im) => im && im.placeholder === lineText.trim());
  if (!hit || !hit.file) return null;
  const file = encodeURIComponent(hit.file);
  let candidate = '';
  if (ctx.assetBaseUrl) {
    candidate = `${String(ctx.assetBaseUrl).replace(/\/+$/, '')}/${file}`;
  } else if (ctx.slug) {
    candidate = `/api/articles/${encodeURIComponent(ctx.slug)}/asset/${file}`;
  }
  const safeUrl = sanitizeImageUrl(candidate);
  return safeUrl ? { url: safeUrl, caption: hit.caption || '' } : null;
}

/* Custom Widgets */
class ReviewWidget extends WidgetType {
  constructor(element) { super(); this.element = element; }
  toDOM() { return this.element; }
}
class HrWidget extends WidgetType {
  toDOM() {
    const hr = document.createElement('hr');
    hr.className = 'cm-lp-hr';
    return hr;
  }
  ignoreEvent() { return false; }
}

class ImagePreviewWidget extends WidgetType {
  constructor(url, caption) {
    super();
    this.url = url;
    this.caption = caption || '';
  }
  eq(other) {
    return other.url === this.url && other.caption === this.caption;
  }
  toDOM() {
    const fig = document.createElement('figure');
    fig.className = 'cm-lp-fig';
    const img = document.createElement('img');
    img.src = this.url;
    img.alt = this.caption;
    img.loading = 'lazy';
    fig.appendChild(img);
    if (this.caption) {
      const cap = document.createElement('figcaption');
      cap.textContent = this.caption;
      fig.appendChild(cap);
    }
    return fig;
  }
  ignoreEvent() { return true; }
}

class TableWidget extends WidgetType {
  constructor(html, from) {
    super();
    this.html = html;
    this.from = from;
  }
  eq(other) {
    return other.html === this.html && other.from === this.from;
  }
  toDOM(view) {
    const wrap = document.createElement('div');
    wrap.className = 'cm-lp-table-wrap';
    wrap.innerHTML = this.html;

    wrap.addEventListener('mousedown', (e) => {
      if (e.target.closest('a')) return;
      e.preventDefault();
      view.dispatch({ selection: { anchor: Math.min(view.state.doc.length, this.from) } });
      view.focus();
    });
    return wrap;
  }
  ignoreEvent(event) {
    return Boolean(event.target && event.target.closest && event.target.closest('a'));
  }
}

function parseFencedCode(rawText) {
  const lines = String(rawText || '').split(/\r?\n/);
  const openLine = lines[0] || '';
  const fenceMatch = openLine.match(/^\s*(`{3,}|~{3,})(.*)$/);
  const fenceChar = fenceMatch ? fenceMatch[1][0] : '`';
  const fenceLen = fenceMatch ? fenceMatch[1].length : 3;
  const info = fenceMatch ? fenceMatch[2].trim() : '';
  const firstToken = info.split(/\s+/)[0] || '';
  const lang = firstToken.includes('=') ? '' : firstToken;
  const titleMatch = info.match(/title="([^"]+)"|title='([^']+)'/);
  const title = titleMatch ? (titleMatch[1] || titleMatch[2] || '') : '';

  const closeRe = new RegExp(`^\\s*${fenceChar}{${fenceLen},}\\s*$`);
  const hasClose = lines.length > 1 && closeRe.test(lines[lines.length - 1]);
  const bodyLines = lines.slice(1, hasClose ? -1 : undefined);
  return {
    lang,
    title,
    code: bodyLines.join('\n'),
    firstLineLen: openLine.length,
  };
}

class CodeBlockWidget extends WidgetType {
  constructor(rawText, from) {
    super();
    this.rawText = rawText;
    this.from = from;
  }
  eq(other) {
    return other.rawText === this.rawText && other.from === this.from;
  }
  toDOM(view) {
    const { lang, title, code, firstLineLen } = parseFencedCode(this.rawText);
    const { html, language } = highlightCode(code, lang);

    const wrap = document.createElement('div');
    wrap.className = 'cm-lp-codewidget';

    const head = document.createElement('div');
    head.className = 'cm-lp-codehead';
    const label = document.createElement('span');
    label.className = 'cm-lp-codelabel';
    const displayLang = lang || language || 'code';
    label.textContent = title ? `${displayLang} · ${title}` : displayLang;
    head.appendChild(label);

    const copyBtn = document.createElement('button');
    copyBtn.type = 'button';
    copyBtn.className = 'cm-lp-codecopy';
    copyBtn.textContent = '复制';
    copyBtn.addEventListener('mousedown', (e) => {
      e.preventDefault();
      e.stopPropagation();
    });
    copyBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      navigator.clipboard?.writeText(code).then(() => {
        copyBtn.textContent = '已复制';
        setTimeout(() => { copyBtn.textContent = '复制'; }, 1400);
      }).catch(() => {});
    });
    head.appendChild(copyBtn);
    wrap.appendChild(head);

    const pre = document.createElement('pre');
    pre.className = 'cm-lp-codepre';
    const codeEl = document.createElement('code');
    codeEl.className = 'hljs';
    codeEl.innerHTML = html;
    pre.appendChild(codeEl);
    wrap.appendChild(pre);

    wrap.addEventListener('mousedown', (e) => {
      if (e.target.closest('.cm-lp-codecopy')) return;
      e.preventDefault();
      const editPos = Math.min(view.state.doc.length, this.from + this.rawText.length, this.from + firstLineLen + 1);
      view.dispatch({ selection: { anchor: editPos } });
      view.focus();
    });
    return wrap;
  }
  ignoreEvent(event) {
    return Boolean(event.target && event.target.closest && event.target.closest('.cm-lp-codecopy'));
  }
}

class TaskCheckboxWidget extends WidgetType {
  constructor(checked) {
    super();
    this.checked = checked;
  }
  eq(other) {
    return other.checked === this.checked;
  }
  toDOM(view) {
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.className = 'cm-lp-task';
    cb.checked = this.checked;
    cb.setAttribute('aria-label', this.checked ? '已完成' : '待办');
    cb.addEventListener('mousedown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      const pos = view.posAtDOM(cb);
      if (pos < 0 || pos + 3 > view.state.doc.length) return;
      const cur = view.state.doc.sliceString(pos, pos + 3);
      if (!/^\[[ xX]\]$/.test(cur)) return;
      const next = cur[1] === ' ' ? '[x]' : '[ ]';
      view.dispatch({
        changes: { from: pos, to: pos + 3, insert: next },
      });
    });
    return cb;
  }
  ignoreEvent() { return true; }
}

/* Asset context StateField + block-level Image Widget StateField */
const assetContextField = StateField.define({
  create() {
    return { slug: null, manifest: null, assetBaseUrl: null };
  },
  update(value) {
    return value;
  },
});

function buildImageDecorations(state, liveEnabled) {
  if (!liveEnabled) return Decoration.none;
  const ctx = state.field(assetContextField, false);
  const builder = new RangeSetBuilder();
  const doc = state.doc;

  for (let i = 1; i <= doc.lines; i++) {
    const line = doc.line(i);
    const trimmed = line.text.trim();
    if (!trimmed) continue;

    if (IMG_PLACEHOLDER_RE.test(trimmed)) {
      const resolved = resolveLocalPlaceholder(trimmed, ctx);
      if (resolved) {
        builder.add(
          line.to,
          line.to,
          Decoration.widget({
            widget: new ImagePreviewWidget(resolved.url, resolved.caption),
            side: 1,
            block: true,
          }),
        );
      }
      continue;
    }

    const mdMatch = trimmed.match(MD_IMG_LINE_RE);
    if (mdMatch) {
      const safeUrl = sanitizeImageUrl(mdMatch[2], ctx);
      if (safeUrl) {
        builder.add(
          line.to,
          line.to,
          Decoration.widget({
            widget: new ImagePreviewWidget(safeUrl, mdMatch[1]),
            side: 1,
            block: true,
          }),
        );
      }
    }
  }
  return builder.finish();
}

const imageWidgetField = StateField.define({
  create(state) {
    return buildImageDecorations(state, true);
  },
  update(decos, tr) {
    if (tr.docChanged) {
      return buildImageDecorations(tr.state, true);
    }
    return decos;
  },
  provide: (f) => EditorView.decorations.from(f),
});

/* Block-level WYSIWYG Widgets for GFM Tables & Fenced Code Blocks */
function buildBlockLiveDecos(state) {
  const builder = new RangeSetBuilder();
  const doc = state.doc;
  const items = [];

  syntaxTree(state).iterate({
    enter(node) {
      if (node.name === 'Table' || node.name === 'FencedCode') {
        if (node.from !== doc.lineAt(node.from).from || selectionTouchesRange(state, node.from, node.to)) {
          return false;
        }
        const rawText = doc.sliceString(node.from, node.to);
        if (node.name === 'Table') {
          const tableHtml = renderSafeMarkdown(rawText);
          if (tableHtml.includes('<table')) {
            items.push({
              from: node.from,
              to: node.to,
              deco: Decoration.replace({
                widget: new TableWidget(tableHtml, node.from),
                block: true,
              }),
            });
          }
        } else {
          items.push({
            from: node.from,
            to: node.to,
            deco: Decoration.replace({
              widget: new CodeBlockWidget(rawText, node.from),
              block: true,
            }),
          });
        }
        return false;
      }
      return undefined;
    },
  });

  items.sort((a, b) => a.from - b.from || a.to - b.to);
  let lastTo = -1;
  for (const it of items) {
    if (it.from < lastTo) continue;
    lastTo = it.to;
    try {
      builder.add(it.from, it.to, it.deco);
    } catch { /* skip conflicting range */ }
  }
  return builder.finish();
}

const blockLiveWidgetField = StateField.define({
  create(state) {
    return buildBlockLiveDecos(state);
  },
  update(decos, tr) {
    if (tr.docChanged || tr.selection || syntaxTree(tr.state) !== syntaxTree(tr.startState)) {
      return buildBlockLiveDecos(tr.state);
    }
    return decos;
  },
  provide: (f) => EditorView.decorations.from(f),
});

/* Selection overlap helpers */
function selectionTouchesRange(state, from, to) {
  for (const r of state.selection.ranges) {
    if (r.from <= to && r.to >= from) return true;
  }
  return false;
}

function selectionTouchesLine(state, line) {
  return selectionTouchesRange(state, line.from, line.to);
}

/* Character-level Obsidian Live Preview ViewPlugin */
const hideDeco = Decoration.replace({});
const boldDeco = Decoration.mark({ class: 'cm-lp-bold' });
const italicDeco = Decoration.mark({ class: 'cm-lp-italic' });
const strikeDeco = Decoration.mark({ class: 'cm-lp-strike' });
const inlineCodeDeco = Decoration.mark({ class: 'cm-lp-code' });
const linkDeco = Decoration.mark({ class: 'cm-lp-link' });
const quoteLineDeco = Decoration.line({ class: 'cm-lp-quote' });
const codeBlockLineDeco = Decoration.line({ class: 'cm-lp-codeblock' });
const codeFenceLineDeco = Decoration.line({ class: 'cm-lp-codefence' });
const imgLineDeco = Decoration.line({ class: 'cm-lp-imgline' });

const HEADING_LINE_DECOS = {
  ATXHeading1: Decoration.line({ class: 'cm-lp-h1' }),
  ATXHeading2: Decoration.line({ class: 'cm-lp-h2' }),
  ATXHeading3: Decoration.line({ class: 'cm-lp-h3' }),
  ATXHeading4: Decoration.line({ class: 'cm-lp-h4' }),
  ATXHeading5: Decoration.line({ class: 'cm-lp-h5' }),
  ATXHeading6: Decoration.line({ class: 'cm-lp-h6' }),
};

function buildLivePreviewDecos(view) {
  const { state } = view;
  const doc = state.doc;
  const raw = [];
  const decoratedLines = new Set();

  const pushDeco = (from, to, deco) => {
    if (from <= to && from >= 0 && to <= doc.length) {
      raw.push({ from, to, deco });
    }
  };

  for (const { from, to } of view.visibleRanges) {
    // Highlight CDE image placeholder lines cleanly
    const startLine = doc.lineAt(from).number;
    const endLine = doc.lineAt(to).number;
    for (let ln = startLine; ln <= endLine; ln++) {
      const line = doc.line(ln);
      const imgKey = `img:${line.from}`;
      if (!decoratedLines.has(imgKey) && IMG_PLACEHOLDER_RE.test(line.text.trim())) {
        decoratedLines.add(imgKey);
        pushDeco(line.from, line.from, imgLineDeco);
      }
    }

    syntaxTree(state).iterate({
      from,
      to,
      enter(node) {
        const name = node.name;

        // 1. ATX Headings (# .. ######)
        if (HEADING_LINE_DECOS[name]) {
          const line = doc.lineAt(node.from);
          const key = `h:${line.from}`;
          if (!decoratedLines.has(key)) {
            decoratedLines.add(key);
            pushDeco(line.from, line.from, HEADING_LINE_DECOS[name]);
          }
          if (!selectionTouchesLine(state, line)) {
            const mark = node.node.getChild('HeaderMark');
            if (mark) {
              const after = doc.sliceString(mark.to, Math.min(line.to, mark.to + 1));
              const hideTo = after === ' ' ? mark.to + 1 : mark.to;
              pushDeco(mark.from, hideTo, hideDeco);
            }
          }
          return;
        }

        // 2. StrongEmphasis (**bold**)
        if (name === 'StrongEmphasis') {
          pushDeco(node.from, node.to, boldDeco);
          if (!selectionTouchesRange(state, node.from, node.to)) {
            const marks = node.node.getChildren('EmphasisMark');
            for (const m of marks) pushDeco(m.from, m.to, hideDeco);
          }
          return;
        }

        // 3. Emphasis (*italic*)
        if (name === 'Emphasis') {
          pushDeco(node.from, node.to, italicDeco);
          if (!selectionTouchesRange(state, node.from, node.to)) {
            const marks = node.node.getChildren('EmphasisMark');
            for (const m of marks) pushDeco(m.from, m.to, hideDeco);
          }
          return;
        }

        // 4. Strikethrough (~~strike~~)
        if (name === 'Strikethrough') {
          pushDeco(node.from, node.to, strikeDeco);
          if (!selectionTouchesRange(state, node.from, node.to)) {
            const marks = node.node.getChildren('StrikethroughMark');
            for (const m of marks) pushDeco(m.from, m.to, hideDeco);
          }
          return;
        }

        // 5. InlineCode (`code`)
        if (name === 'InlineCode') {
          pushDeco(node.from, node.to, inlineCodeDeco);
          if (!selectionTouchesRange(state, node.from, node.to)) {
            const marks = node.node.getChildren('CodeMark');
            for (const m of marks) pushDeco(m.from, m.to, hideDeco);
          }
          return;
        }

        // 6. Links ([label](url))
        if (name === 'Link') {
          const urlNode = node.node.getChild('URL');
          const marks = node.node.getChildren('LinkMark');
          if (marks.length >= 2) {
            const labelFrom = marks[0].to;
            const labelTo = marks[1].from;
            if (labelFrom < labelTo) {
              pushDeco(labelFrom, labelTo, linkDeco);
            }
            if (!selectionTouchesRange(state, node.from, node.to)) {
              pushDeco(marks[0].from, marks[0].to, hideDeco);
              // Hide everything from closing `]` through end of link `)`
              pushDeco(marks[1].from, node.to, hideDeco);
            }
          } else if (urlNode) {
            pushDeco(node.from, node.to, linkDeco);
          }
          return;
        }

        // 7. Blockquote (> ...)
        if (name === 'Blockquote') {
          const first = doc.lineAt(node.from).number;
          const last = doc.lineAt(node.to).number;
          for (let ln = first; ln <= last; ln++) {
            const line = doc.line(ln);
            const key = `q:${line.from}`;
            if (!decoratedLines.has(key)) {
              decoratedLines.add(key);
              pushDeco(line.from, line.from, quoteLineDeco);
            }
          }
          return;
        }
        if (name === 'QuoteMark') {
          const line = doc.lineAt(node.from);
          if (!selectionTouchesLine(state, line)) {
            const after = doc.sliceString(node.to, Math.min(line.to, node.to + 1));
            const hideTo = after === ' ' ? node.to + 1 : node.to;
            pushDeco(node.from, hideTo, hideDeco);
          }
          return;
        }

        // 8. FencedCode (``` ... ```)
        if (name === 'FencedCode') {
          const first = doc.lineAt(node.from).number;
          const last = doc.lineAt(node.to).number;
          for (let ln = first; ln <= last; ln++) {
            const line = doc.line(ln);
            const key = `c:${line.from}`;
            if (!decoratedLines.has(key)) {
              decoratedLines.add(key);
              const isEdge = ln === first || ln === last;
              pushDeco(line.from, line.from, isEdge ? codeFenceLineDeco : codeBlockLineDeco);
            }
          }
          return;
        }

        // 9. HorizontalRule (---)
        if (name === 'HorizontalRule') {
          const line = doc.lineAt(node.from);
          if (!selectionTouchesLine(state, line)) {
            pushDeco(node.from, node.to, Decoration.replace({ widget: new HrWidget() }));
          }
          return;
        }

        // 10. TaskMarker (- [ ] / - [x])
        if (name === 'TaskMarker') {
          if (!selectionTouchesRange(state, node.from, node.to)) {
            const txt = doc.sliceString(node.from, node.to);
            const checked = /\[x\]/i.test(txt);
            pushDeco(node.from, node.to, Decoration.replace({
              widget: new TaskCheckboxWidget(checked),
            }));
          }
        }
      },
    });

    // 10. Cleanly render legacy <p style="...">Title</p> lines as headings when cursor is away
    const firstLn = doc.lineAt(from).number;
    const lastLn = doc.lineAt(to).number;
    for (let ln = firstLn; ln <= lastLn; ln++) {
      const line = doc.line(ln);
      const m = line.text.match(/^(\s*<p\b[^>]*>)([^<]+)(<\/p>\s*)$/i);
      if (!m) continue;
      const key = `h:${line.from}`;
      if (!decoratedLines.has(key)) {
        decoratedLines.add(key);
        pushDeco(line.from, line.from, HEADING_LINE_DECOS.ATXHeading1);
      }
      if (!selectionTouchesLine(state, line)) {
        const openEnd = line.from + m[1].length;
        const closeStart = line.to - m[3].length;
        if (openEnd > line.from) pushDeco(line.from, openEnd, hideDeco);
        if (line.to > closeStart) pushDeco(closeStart, line.to, hideDeco);
      }
    }
  }

  // RangeSetBuilder requires decorations sorted by (from, startSide, to)
  raw.sort((a, b) => {
    if (a.from !== b.from) return a.from - b.from;
    const sa = a.deco.startSide ?? 0;
    const sb = b.deco.startSide ?? 0;
    if (sa !== sb) return sa - sb;
    return a.to - b.to;
  });

  // Deduplicate overlapping replace decorations defensively
  const builder = new RangeSetBuilder();
  let lastReplaceTo = -1;
  for (const item of raw) {
    const isReplace = item.deco.spec?.widget !== undefined || (item.from < item.to && !item.deco.spec?.class);
    if (isReplace) {
      if (item.from < lastReplaceTo) continue;
      lastReplaceTo = item.to;
    }
    try {
      builder.add(item.from, item.to, item.deco);
    } catch { /* skip conflicting nested range safely */ }
  }
  return builder.finish();
}

const livePreviewPlugin = ViewPlugin.fromClass(
  class {
    constructor(view) {
      this.decorations = buildLivePreviewDecos(view);
    }
    update(update) {
      if (
        update.docChanged
        || update.selectionSet
        || update.viewportChanged
        || syntaxTree(update.state) !== syntaxTree(update.startState)
      ) {
        this.decorations = buildLivePreviewDecos(update.view);
      }
    }
  },
  { decorations: (v) => v.decorations },
);

/* Obsidian-style inline format toggle commands */
function countAdjacentChar(doc, pos, ch, dir) {
  let n = 0;
  let cursor = pos;
  while (n < 6) {
    const next = dir < 0 ? cursor - 1 : cursor;
    if (next < 0 || next >= doc.length) break;
    if (doc.sliceString(next, next + 1) !== ch) break;
    n += 1;
    cursor += dir;
  }
  return n;
}

function toggleWrap(marker) {
  return (view) => {
    const mLen = marker.length;
    const tr = view.state.changeByRange((range) => {
      const { from, to } = range;
      const before = view.state.sliceDoc(Math.max(0, from - mLen), from);
      const after = view.state.sliceDoc(to, Math.min(view.state.doc.length, to + mLen));
      let shouldUnwrap = before === marker && after === marker;
      if (shouldUnwrap && marker === '*') {
        // Inside **bold**, Ctrl+I should wrap to ***bold italic*** rather than stripping bold.
        const leftStars = countAdjacentChar(view.state.doc, from, '*', -1);
        const rightStars = countAdjacentChar(view.state.doc, to, '*', 1);
        if (leftStars % 2 === 0 || rightStars % 2 === 0) {
          shouldUnwrap = false;
        }
      }
      if (shouldUnwrap) {
        return {
          changes: [
            { from: from - mLen, to: from, insert: '' },
            { from: to, to: to + mLen, insert: '' },
          ],
          range: EditorSelection.range(from - mLen, to - mLen),
        };
      }
      const selected = view.state.sliceDoc(from, to);
      return {
        changes: { from, to, insert: `${marker}${selected}${marker}` },
        range: EditorSelection.range(from + mLen, to + mLen),
      };
    });
    view.dispatch(tr);
    return true;
  };
}

const markdownShortcuts = keymap.of([
  { key: 'Mod-b', run: toggleWrap('**') },
  { key: 'Mod-i', run: toggleWrap('*') },
  { key: 'Mod-Shift-x', run: toggleWrap('~~') },
  { key: 'Mod-`', run: toggleWrap('`') },
]);

/* Source-mode syntax highlighting */
const sourceHighlight = syntaxHighlighting(
  HighlightStyle.define([
    { tag: tags.heading, color: '#1d1d1f', fontWeight: '700' },
    { tag: tags.strong, color: '#1d1d1f', fontWeight: '700' },
    { tag: tags.emphasis, fontStyle: 'italic' },
    { tag: tags.strikethrough, textDecoration: 'line-through', color: '#86868b' },
    { tag: tags.link, color: '#0071e3' },
    { tag: tags.url, color: '#86868b' },
    { tag: tags.quote, color: '#515154' },
    { tag: tags.monospace, fontFamily: 'var(--mono)', color: '#0071e3' },
    { tag: tags.processingInstruction, color: '#b5b5ba' },
  ]),
);

/* Swiss Editorial Theme (matched to CDE tokens, zero bold/italic jitter) */
const cdeTheme = EditorView.theme({
  '&': {
    backgroundColor: 'transparent',
    color: '#2c2c2e',
    fontFamily: 'var(--font)',
    fontSize: '15.5px',
    lineHeight: '1.88',
  },
  '&.cm-focused': { outline: 'none' },
  '.cm-scroller': {
    fontFamily: 'inherit',
    lineHeight: 'inherit',
    overflow: 'visible',
  },
  '.cm-content': {
    padding: '0 0 180px 0',
    caretColor: '#0071e3',
    minHeight: '520px',
  },
  '.cm-line': {
    padding: '2px 0',
  },
  '.cm-selectionBackground, ::selection': {
    backgroundColor: 'rgba(0, 113, 227, 0.14) !important',
  },
  '.cm-cursor': {
    borderLeftColor: '#0071e3',
    borderLeftWidth: '1.8px',
  },
  '.cm-placeholder': {
    color: '#b5b5ba',
  },

  // Live Preview Typography
  '.cm-lp-h1': {
    fontSize: '26px',
    fontWeight: '700',
    lineHeight: '1.38',
    letterSpacing: '-0.02em',
    color: '#1d1d1f',
    padding: '8px 0 10px',
  },
  '.cm-lp-h2': {
    fontSize: '20px',
    fontWeight: '700',
    lineHeight: '1.4',
    letterSpacing: '-0.015em',
    color: '#1d1d1f',
    padding: '16px 0 6px',
  },
  '.cm-lp-h3': {
    fontSize: '17px',
    fontWeight: '700',
    lineHeight: '1.45',
    color: '#1d1d1f',
    padding: '12px 0 4px',
  },
  '.cm-lp-h4, .cm-lp-h5': {
    fontSize: '15.5px',
    fontWeight: '700',
    lineHeight: '1.5',
    color: '#1d1d1f',
    padding: '8px 0 2px',
  },
  '.cm-lp-h6': {
    fontSize: '12.5px',
    fontWeight: '400',
    color: '#86868b',
    padding: '2px 0 6px',
  },
  '.cm-lp-bold': {
    fontWeight: '700',
    color: '#1d1d1f',
  },
  '.cm-lp-italic': {
    fontStyle: 'italic',
    paddingRight: '0.14em',
  },
  '.cm-lp-strike': {
    textDecoration: 'line-through',
    color: '#86868b',
  },
  '.cm-lp-code': {
    fontFamily: 'var(--mono)',
    fontSize: '0.88em',
    padding: '1px 5px',
    borderRadius: '4px',
    backgroundColor: '#f5f5f7',
    color: '#0071e3',
  },
  '.cm-lp-link': {
    color: '#0071e3',
    borderBottom: '1px solid rgba(0, 113, 227, 0.35)',
  },
  '.cm-lp-quote': {
    borderLeft: '3px solid #0071e3',
    backgroundColor: '#fafafa',
    color: '#515154',
    padding: '3px 14px',
  },
  '.cm-lp-codeblock': {
    fontFamily: 'var(--mono)',
    fontSize: '13px',
    lineHeight: '1.65',
    backgroundColor: '#f5f5f7',
    color: '#1d1d1f',
    padding: '1px 14px',
  },
  '.cm-lp-codefence': {
    fontFamily: 'var(--mono)',
    fontSize: '12px',
    lineHeight: '1.5',
    backgroundColor: '#f5f5f7',
    color: '#86868b',
    padding: '2px 14px',
  },
  '.cm-lp-imgline': {
    fontFamily: 'var(--mono)',
    fontSize: '12.5px',
    color: '#0071e3',
    backgroundColor: 'rgba(0, 113, 227, 0.04)',
    borderRadius: '5px',
    padding: '4px 10px',
  },
  '.cm-lp-hr': {
    display: 'inline-block',
    width: '100%',
    border: 'none',
    borderTop: '1px solid rgba(0, 0, 0, 0.1)',
    margin: '10px 0',
    verticalAlign: 'middle',
  },
  '.cm-lp-fig': {
    margin: '10px 0 14px',
    textAlign: 'center',
  },
  '.cm-lp-fig img': {
    maxWidth: '100%',
    maxHeight: '420px',
    objectFit: 'contain',
    borderRadius: '8px',
    display: 'block',
    margin: '0 auto',
    border: '1px solid rgba(0, 0, 0, 0.06)',
  },
  '.cm-lp-fig figcaption': {
    marginTop: '6px',
    fontSize: '12px',
    color: '#86868b',
  },
  '.cm-lp-table-wrap': {
    margin: '10px 0 14px',
    overflowX: 'auto',
    borderRadius: '7px',
    border: '1px solid rgba(0, 0, 0, 0.09)',
    cursor: 'pointer',
  },
  '.cm-lp-table-wrap table': {
    width: '100%',
    borderCollapse: 'collapse',
    fontSize: '13.5px',
    lineHeight: '1.6',
  },
  '.cm-lp-table-wrap th': {
    backgroundColor: '#f8f8fa',
    fontWeight: '600',
    color: '#1d1d1f',
    padding: '8px 12px',
    borderBottom: '1px solid rgba(0, 0, 0, 0.09)',
    borderRight: '1px solid rgba(0, 0, 0, 0.06)',
  },
  '.cm-lp-table-wrap td': {
    padding: '7px 12px',
    color: '#2c2c2e',
    borderBottom: '1px solid rgba(0, 0, 0, 0.06)',
    borderRight: '1px solid rgba(0, 0, 0, 0.06)',
  },
  '.cm-lp-table-wrap tr:last-child td': {
    borderBottom: 'none',
  },
  '.cm-lp-table-wrap th:last-child, .cm-lp-table-wrap td:last-child': {
    borderRight: 'none',
  },
  '.cm-lp-table-wrap tbody tr:hover': {
    backgroundColor: 'rgba(0, 0, 0, 0.018)',
  },
  '.cm-lp-table-wrap code': {
    fontFamily: 'var(--mono)',
    fontSize: '0.88em',
    padding: '1px 5px',
    borderRadius: '4px',
    backgroundColor: '#f5f5f7',
    color: '#0071e3',
  },
  '.cm-lp-table-wrap a': {
    color: '#0071e3',
    borderBottom: '1px solid rgba(0, 113, 227, 0.35)',
  },
  '.cm-lp-codewidget': {
    margin: '10px 0 14px',
    borderRadius: '8px',
    border: '1px solid rgba(0, 0, 0, 0.07)',
    backgroundColor: '#f6f6f8',
    overflow: 'hidden',
    cursor: 'text',
  },
  '.cm-lp-codehead': {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    padding: '5px 12px',
    borderBottom: '1px solid rgba(0, 0, 0, 0.05)',
    backgroundColor: 'rgba(0, 0, 0, 0.02)',
  },
  '.cm-lp-codelabel': {
    fontFamily: 'var(--mono)',
    fontSize: '11px',
    color: '#86868b',
    userSelect: 'none',
  },
  '.cm-lp-codecopy': {
    border: 'none',
    borderRadius: '4px',
    backgroundColor: 'transparent',
    color: '#86868b',
    fontSize: '11px',
    padding: '1px 6px',
    cursor: 'pointer',
  },
  '.cm-lp-codecopy:hover': {
    backgroundColor: 'rgba(0, 0, 0, 0.06)',
    color: '#1d1d1f',
  },
  '.cm-lp-codepre': {
    margin: '0',
    padding: '12px 14px',
    overflowX: 'auto',
    fontFamily: 'var(--mono)',
    fontSize: '13px',
    lineHeight: '1.65',
    color: '#1d1d1f',
    whiteSpace: 'pre',
  },
  '.cm-lp-codepre code': {
    fontFamily: 'inherit',
    backgroundColor: 'transparent',
    padding: '0',
  },
  '.cm-lp-task': {
    width: '14px',
    height: '14px',
    margin: '0 6px 0 0',
    verticalAlign: '-2px',
    accentColor: '#0071e3',
    cursor: 'pointer',
  },
});

/**
 * Create an Obsidian-style CodeMirror 6 editor inside `container`.
 */
export function createCodeMirrorEditor(container, {
  onChange,
  onImageFiles,
  initialMode = 'live',
  placeholderText = '在这里开始写作…  Ctrl+K 命令面板 · Ctrl+J AI 对话',
} = {}) {
  const modeCompartment = new Compartment();
  let liveEnabled = initialMode !== 'source';
  let suppressChange = false;
  let originalState = null;
  let currentCtx = { slug: null, manifest: null, assetBaseUrl: null };

  const modeExtensions = (isLive) => (isLive ? [livePreviewPlugin, imageWidgetField, blockLiveWidgetField] : [sourceHighlight]);

  const imageDropPasteHandler = EditorView.domEventHandlers({
    paste(event, view) {
      if (typeof onImageFiles !== 'function') return false;
      const items = Array.from(event.clipboardData?.items || []);
      const files = items
        .filter((it) => it.kind === 'file' && String(it.type || '').startsWith('image/'))
        .map((it) => it.getAsFile())
        .filter(Boolean);
      if (!files.length) return false;
      event.preventDefault();
      onImageFiles(files, view.state.selection.main.head);
      return true;
    },
    dragover(event) {
      if (typeof onImageFiles !== 'function') return false;
      if (event.dataTransfer?.types && Array.from(event.dataTransfer.types).includes('Files')) {
        event.preventDefault();
        return true;
      }
      return false;
    },
    drop(event, view) {
      if (typeof onImageFiles !== 'function') return false;
      const files = Array.from(event.dataTransfer?.files || []).filter(
        (f) => String(f.type || '').startsWith('image/') || /\.(png|jpe?g|webp|gif)$/i.test(f.name || ''),
      );
      if (!files.length) return false;
      event.preventDefault();
      const pos = view.posAtCoords({ x: event.clientX, y: event.clientY });
      onImageFiles(files, pos ?? view.state.selection.main.head);
      return true;
    },
  });

  function makeState(docText, ctx) {
    return EditorState.create({
      doc: String(docText || ''),
      extensions: [
        history(),
        drawSelection(),
        dropCursor(),
        EditorView.lineWrapping,
        EditorView.contentAttributes.of({ spellcheck: 'false' }),
        placeholder(placeholderText),
        markdown({ base: markdownLanguage, extensions: GFM }),
        markdownShortcuts,
        imageDropPasteHandler,
        keymap.of([...defaultKeymap, ...historyKeymap, indentWithTab]),
        assetContextField.init(() => ctx),
        modeCompartment.of(modeExtensions(liveEnabled)),
        cdeTheme,
        EditorView.updateListener.of((update) => {
          if (update.docChanged && !suppressChange && typeof onChange === 'function') {
            onChange(update.state.doc.toString());
          }
        }),
      ],
    });
  }

  container.innerHTML = '';
  const view = new EditorView({
    state: makeState('', currentCtx),
    parent: container,
  });

  return {
    setValue(md, opts = {}) {
      originalState = null;
      currentCtx = {
        slug: opts.slug ?? null,
        manifest: opts.manifest ?? null,
        assetBaseUrl: opts.assetBaseUrl ?? null,
      };
      suppressChange = true;
      try {
        // Fresh EditorState resets undo history cleanly when switching articles.
        view.setState(makeState(md, currentCtx));
      } finally {
        suppressChange = false;
      }
    },
    // The review document has no autosave listener or undo history of its own.
    showReview(md, changes = []) {
      originalState ||= view.state;
      const doc = EditorState.create({ doc: md }).doc;
      const marks = [];
      for (const { from, lines, element } of changes) {
        marks.push(Decoration.widget({ widget: new ReviewWidget(element), block: true, side: -1 }).range(from));
        const first = doc.lineAt(from).number;
        for (let n = first; n < first + lines; n++) {
          marks.push(Decoration.line({ class: 'cm-proposed' }).range(doc.line(n).from));
        }
      }
      view.setState(EditorState.create({ doc, extensions: [
        EditorState.readOnly.of(true), EditorView.editable.of(false), EditorView.lineWrapping,
        EditorView.decorations.of(Decoration.set(marks, true)), cdeTheme,
      ] }));
    },
    revealReview(from) {
      view.dispatch({ effects: EditorView.scrollIntoView(from, { y: 'center' }) });
    },
    closeReview() {
      if (originalState) view.setState(originalState);
      originalState = null;
    },
    getValue() {
      return view.state.doc.toString();
    },
    setMode(mode) {
      liveEnabled = mode !== 'source';
      view.dispatch({
        effects: modeCompartment.reconfigure(modeExtensions(liveEnabled)),
      });
    },
    hasFocus() {
      return view.hasFocus;
    },
    focus() {
      view.focus();
    },
    focusFirst() {
      view.focus();
      view.dispatch({ selection: { anchor: 0 } });
    },
    focusEnd() {
      view.focus();
      const end = view.state.doc.length;
      view.dispatch({ selection: { anchor: end } });
    },
    insertText(text, pos = null) {
      if (originalState) return;
      const insert = String(text || '');
      const rawPos = typeof pos === 'number' ? pos : view.state.selection.main.head;
      const anchor = Math.max(0, Math.min(view.state.doc.length, rawPos));
      view.focus();
      view.dispatch({
        changes: { from: anchor, to: anchor, insert },
        selection: { anchor: anchor + insert.length },
      });
    },
    destroy() {
      view.destroy();
    },
  };
}
