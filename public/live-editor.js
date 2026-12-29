/* CDE Obsidian-style Live Preview Editor (Zero-Dependency ESM)
 * - Inactive blocks render true rich typography (hidden Markdown tokens, inline local images).
 * - Active block becomes a typography-matched native <textarea> with 100% native IME & Undo support.
 * - Pure block helpers (splitBlocks / joinBlocks / blockKind / renderLiveBlockHtml) are unit-testable in Node.
 */

import { assetUrl, esc, parseInline, parseMarkdownAst, sanitizeUrl } from './publish.js';

function matchOpenFence(trimmed) {
  const m = trimmed.match(/^(`{3,}|~{3,})([^\n]*)$/);
  if (!m) return null;
  const char = m[1][0];
  // CommonMark: backtick fence info string cannot contain backticks (prevents ```code``` inline line triggering fence)
  if (char === '`' && m[2].includes('`')) return null;
  return { char, len: m[1].length };
}

function isTableSeparator(line) {
  const t = String(line || '').trim();
  return /^\|?[\s:|-]+\|[\s:|-]+\|?$/.test(t) && t.includes('-');
}

/* Split a Markdown document into logical editable blocks, preserving fenced code blocks losslessly */
export function splitBlocks(rawMd) {
  const normalized = String(rawMd || '').replace(/\r\n/g, '\n');
  if (!normalized.trim()) return [''];

  const lines = normalized.split('\n');
  const blocks = [];
  let buf = [];
  let fence = null;

  const flush = () => {
    if (!buf.length) return;
    if (fence) {
      blocks.push(buf.join('\n'));
    } else {
      const text = buf.join('\n').replace(/^\n+|\n+$/g, '');
      if (text) blocks.push(text);
    }
    buf = [];
  };

  for (const line of lines) {
    const trimmed = line.trim();
    if (fence) {
      buf.push(line);
      const closeRe = new RegExp(`^${fence.char}{${fence.len},}\\s*$`);
      if (closeRe.test(trimmed)) {
        const closed = buf.join('\n');
        buf = [];
        fence = null;
        blocks.push(closed);
      }
      continue;
    }

    const open = matchOpenFence(trimmed);
    if (open) {
      flush();
      fence = open;
      buf.push(line);
      continue;
    }

    if (!trimmed) {
      flush();
      continue;
    }

    // Keep headings, HRs, and image placeholders as clean standalone blocks
    const isStandalone =
      /^#{1,6}\s+/.test(trimmed) ||
      /^(-{3,}|\*{3,}|_{3,})$/.test(trimmed) ||
      /^【此处插入图片/.test(trimmed);

    if (isStandalone) {
      flush();
      blocks.push(line);
      continue;
    }

    buf.push(line);
  }
  flush();

  return blocks.length ? blocks : [''];
}

/* Join blocks without mutating internal newlines inside fenced code blocks */
export function joinBlocks(blocks) {
  const arr = Array.isArray(blocks) ? blocks : [];
  const nonEmpty = arr.filter((b) => String(b || '').trim().length > 0);
  return nonEmpty.join('\n\n');
}

/* Classify a raw block so the active <textarea> matches its rendered typography */
export function blockKind(raw, { isFirst = false } = {}) {
  const t = String(raw || '').trim();
  if (/^#\s+/.test(t) || (isFirst && /^\s*<p[^>]*>[\s\S]*?<\/p>\s*$/i.test(t))) return 'h1';
  if (/^##\s+/.test(t)) return 'h2';
  if (/^###\s+/.test(t)) return 'h3';
  if (/^#{4,6}\s+/.test(t)) return 'h4';
  if (matchOpenFence(t.split('\n')[0] || '')) return 'code';
  if (/^>\s?/.test(t)) return 'quote';
  if (/^(-{3,}|\*{3,}|_{3,})$/.test(t)) return 'hr';
  if (/^【此处插入图片/.test(t)) return 'img';
  const lines = t.split('\n');
  if ((lines.length >= 2 && lines[0].includes('|') && isTableSeparator(lines[1])) || /^\|.+\|$/.test(lines[0] || '')) {
    return 'table';
  }
  return 'p';
}

const ATOMIC_KINDS = new Set(['code', 'hr', 'img', 'table']);

function renderInlineLive(nodes) {
  return nodes.map((n) => {
    switch (n.type) {
      case 'text':
        return esc(n.value);
      case 'code':
        return `<code class="lp-icode">${esc(n.value)}</code>`;
      case 'bold':
        return `<strong>${renderInlineLive(n.children)}</strong>`;
      case 'italic':
        return `<em>${renderInlineLive(n.children)}</em>`;
      case 'strike':
        return `<del>${renderInlineLive(n.children)}</del>`;
      case 'link': {
        const href = sanitizeUrl(n.url);
        if (!href) return esc(n.text);
        return `<a class="lp-link" href="${esc(href)}" target="_blank" rel="noopener noreferrer">${esc(n.text)}</a>`;
      }
      case 'image': {
        const src = sanitizeUrl(n.url);
        if (!src) return esc(n.alt || '');
        return `<img class="lp-inline-img" src="${esc(src)}" alt="${esc(n.alt)}" />`;
      }
      default:
        return '';
    }
  }).join('');
}

function resolveLocalAsset(placeholder, opts = {}) {
  const images = Array.isArray(opts.manifest?.images) ? opts.manifest.images : [];
  const hit = images.find((im) => im && im.placeholder === placeholder && im.file);
  if (!hit) return null;
  const url = opts.assetBaseUrl
    ? `${opts.assetBaseUrl.replace(/\/+$/, '')}/${encodeURIComponent(hit.file)}`
    : (opts.slug ? assetUrl(opts.slug, hit.file) : '');
  if (!url) return null;
  return {
    file: hit.file,
    caption: hit.caption || '',
    url,
  };
}

/* Render a single inactive block as Obsidian-style Live Preview HTML */
export function renderLiveBlockHtml(rawBlock, opts = {}) {
  const text = String(rawBlock || '');
  if (!text.trim()) {
    if (opts.showPlaceholder) {
      return '<div class="lp-placeholder">开始写作… 点击此处输入，支持 # 标题、**加粗**、&gt; 引用，Ctrl+E 切源码</div>';
    }
    return '<div class="lp-empty" aria-hidden="true"></div>';
  }

  // Only allow legacy leading <p>...</p> title normalization on the very first block (index 0)
  const isFirst = opts.isFirst === true;
  if (!isFirst && /^\s*<p[^>]*>[\s\S]*?<\/p>/i.test(text)) {
    return `<p class="lp-p">${esc(text)}</p>`;
  }

  const ast = parseMarkdownAst(text);
  if (!ast.length) {
    return `<p class="lp-p">${esc(text)}</p>`;
  }
  return ast.map((b) => {
    switch (b.type) {
      case 'heading':
        return `<h${b.level} class="lp-h lp-h${b.level}">${renderInlineLive(b.children)}</h${b.level}>`;
      case 'paragraph':
        return `<p class="lp-p">${renderInlineLive(b.children)}</p>`;
      case 'blockquote':
        return `<blockquote class="lp-quote">${renderInlineLive(b.children)}</blockquote>`;
      case 'code':
        return `<div class="lp-code-wrap">${b.lang ? `<span class="lp-code-lang">${esc(b.lang)}</span>` : ''}<pre class="lp-code"><code>${esc(b.value)}</code></pre></div>`;
      case 'list': {
        const tag = b.ordered ? 'ol' : 'ul';
        const items = b.items.map((it) => `<li>${renderInlineLive(it)}</li>`).join('');
        return `<${tag} class="lp-list">${items}</${tag}>`;
      }
      case 'table': {
        const ths = b.headers.map((c) => `<th>${renderInlineLive(c)}</th>`).join('');
        const trs = b.rows.map((r) => `<tr>${r.map((c) => `<td>${renderInlineLive(c)}</td>`).join('')}</tr>`).join('');
        return `<table class="lp-table"><thead><tr>${ths}</tr></thead><tbody>${trs}</tbody></table>`;
      }
      case 'hr':
        return '<hr class="lp-hr" />';
      case 'image': {
        const src = sanitizeUrl(b.url);
        if (!src) return `<p class="lp-p">${esc(b.alt || '')}</p>`;
        return `<figure class="lp-fig"><img src="${esc(src)}" alt="${esc(b.alt)}" />${b.alt ? `<figcaption>${esc(b.alt)}</figcaption>` : ''}</figure>`;
      }
      case 'image_placeholder': {
        const resolved = resolveLocalAsset(b.placeholder, opts);
        if (resolved) {
          return `<figure class="lp-fig"><img src="${esc(resolved.url)}" alt="${esc(resolved.caption)}" />${resolved.caption ? `<figcaption>${esc(resolved.caption)}</figcaption>` : ''}</figure>`;
        }
        return `<div class="lp-img-ph">${esc(b.placeholder)}</div>`;
      }
      default:
        return `<p class="lp-p">${renderInlineLive(parseInline(text))}</p>`;
    }
  }).join('');
}

function autoResizeTextarea(ta) {
  if (!ta) return;
  ta.style.height = 'auto';
  ta.style.height = `${Math.max(ta.scrollHeight, 28)}px`;
}

/* Preserve native browser undo stack when inserting text into <textarea> */
function insertTextPreservingUndo(ta, start, end, replacement, selStart, selEnd) {
  ta.focus();
  ta.setSelectionRange(start, end);
  let usedExec = false;
  try {
    usedExec = document.execCommand('insertText', false, replacement);
  } catch {
    usedExec = false;
  }
  if (!usedExec) {
    ta.setRangeText(replacement, start, end, 'end');
  }
  if (typeof selStart === 'number') {
    ta.setSelectionRange(selStart, typeof selEnd === 'number' ? selEnd : selStart);
  }
}

/* Interactive Obsidian-style Live Preview Controller */
export function createLiveEditor(container, { onChange } = {}) {
  let blocks = [''];
  let activeIdx = -1;
  let switchingBlock = false;
  let context = { slug: null, manifest: null };

  // Re-measure active textarea height whenever container width changes (e.g. Ctrl+P / Ctrl+B / window resize)
  if (typeof ResizeObserver !== 'undefined') {
    const ro = new ResizeObserver(() => {
      const ta = container.querySelector('.lp-ta');
      if (ta) autoResizeTextarea(ta);
    });
    ro.observe(container);
  }

  function emitChange() {
    if (typeof onChange === 'function') {
      onChange(joinBlocks(blocks));
    }
  }

  function pruneTrailingEmptyOnBlur() {
    while (blocks.length > 1 && !blocks[blocks.length - 1].trim()) {
      blocks.pop();
    }
  }

  function buildBlockElement(idx) {
    const raw = blocks[idx];
    const kind = blockKind(raw, { isFirst: idx === 0 });
    const wrapper = document.createElement('div');
    wrapper.className = `lp-block lp-kind-${kind}${idx === activeIdx ? ' is-active' : ''}`;
    wrapper.dataset.idx = String(idx);

    if (idx === activeIdx) {
      let curKind = kind;
      const ta = document.createElement('textarea');
      ta.className = `lp-ta lp-ta-${curKind}`;
      ta.value = raw;
      ta.rows = 1;
      ta.spellcheck = false;
      if (blocks.length === 1 && !raw) {
        ta.placeholder = '开始写作…  输入 # 标题、**加粗**、> 引用，Ctrl+E 切源码，Ctrl+K 命令面板';
      }
      ta.addEventListener('input', () => {
        blocks[idx] = ta.value;
        const nextKind = blockKind(ta.value, { isFirst: idx === 0 });
        if (nextKind !== curKind) {
          curKind = nextKind;
          ta.className = `lp-ta lp-ta-${curKind}`;
          wrapper.className = `lp-block lp-kind-${curKind} is-active`;
        }
        autoResizeTextarea(ta);
        emitChange();
      });
      ta.addEventListener('keydown', (e) => handleActiveKeydown(e, ta));
      ta.addEventListener('paste', (e) => handlePaste(e, ta));
      ta.addEventListener('blur', () => {
        if (switchingBlock) return;
        requestAnimationFrame(() => {
          if (switchingBlock || container.contains(document.activeElement) || activeIdx !== idx) return;
          const prevActive = activeIdx;
          activeIdx = -1;
          const hadTrailingEmpty = blocks.length > 1 && !blocks[blocks.length - 1].trim();
          pruneTrailingEmptyOnBlur();
          if (hadTrailingEmpty) {
            renderAll();
          } else {
            replaceBlockDom(prevActive);
          }
        });
      });
      wrapper.appendChild(ta);
    } else {
      const rendered = document.createElement('div');
      rendered.className = 'lp-rendered';
      rendered.innerHTML = renderLiveBlockHtml(raw, {
        ...context,
        isFirst: idx === 0,
        showPlaceholder: blocks.length === 1 && !raw.trim(),
      });
      // Activate on mousedown (before previous textarea's blur runs) to eliminate two-click & layout-shift races
      rendered.addEventListener('mousedown', (e) => {
        if (e.button !== 0) return;
        const link = e.target.closest('a.lp-link');
        if (link && (e.ctrlKey || e.metaKey)) return; // Ctrl/Cmd+Click opens link like Obsidian
        e.preventDefault();
        focusBlock(idx, 'end');
      });
      rendered.addEventListener('click', (e) => {
        const link = e.target.closest('a.lp-link');
        if (link && !(e.ctrlKey || e.metaKey)) e.preventDefault();
      });
      wrapper.appendChild(rendered);
    }

    return wrapper;
  }

  function replaceBlockDom(idx) {
    if (idx < 0 || idx >= blocks.length) return;
    const existing = container.children[idx];
    if (!existing) {
      renderAll();
      return;
    }
    const nextEl = buildBlockElement(idx);
    container.replaceChild(nextEl, existing);
    const ta = nextEl.querySelector('.lp-ta');
    if (ta) autoResizeTextarea(ta);
  }

  function renderAll() {
    container.innerHTML = '';
    const frag = document.createDocumentFragment();
    for (let i = 0; i < blocks.length; i++) {
      frag.appendChild(buildBlockElement(i));
    }
    container.appendChild(frag);
    const ta = container.querySelector('.lp-ta');
    if (ta) autoResizeTextarea(ta);
  }

  function focusBlock(idx, caretPos = 'end', { fullRender = false } = {}) {
    if (!blocks.length) blocks = [''];
    const clamped = Math.max(0, Math.min(blocks.length - 1, idx));
    const prevIdx = activeIdx;
    switchingBlock = true;
    activeIdx = clamped;
    try {
      if (fullRender || container.children.length !== blocks.length) {
        renderAll();
      } else {
        if (prevIdx !== -1 && prevIdx !== clamped && prevIdx < blocks.length) {
          replaceBlockDom(prevIdx);
        }
        replaceBlockDom(clamped);
      }
      const ta = container.querySelector('.lp-ta');
      if (!ta) return;
      ta.focus();
      const len = ta.value.length;
      if (caretPos === 'start') {
        ta.setSelectionRange(0, 0);
      } else if (typeof caretPos === 'number') {
        const pos = Math.max(0, Math.min(len, caretPos));
        ta.setSelectionRange(pos, pos);
      } else {
        ta.setSelectionRange(len, len);
      }
      autoResizeTextarea(ta);
    } finally {
      switchingBlock = false;
    }
  }

  function wrapSelection(ta, marker) {
    const start = ta.selectionStart;
    const end = ta.selectionEnd;
    const sel = ta.value.slice(start, end);
    const wrapped = `${marker}${sel}${marker}`;
    insertTextPreservingUndo(ta, start, end, wrapped, start + marker.length, end + marker.length);
    blocks[activeIdx] = ta.value;
    autoResizeTextarea(ta);
    emitChange();
  }

  function handleActiveKeydown(e, ta) {
    if (e.isComposing || e.keyCode === 229) return;
    const val = ta.value;
    const start = ta.selectionStart;
    const end = ta.selectionEnd;
    const collapsed = start === end;
    const mod = e.ctrlKey || e.metaKey;

    // Inline formatting helpers (stopPropagation prevents bubbling into global palette/sidebar listeners)
    if (mod && !e.shiftKey && e.key.toLowerCase() === 'i') {
      e.preventDefault();
      e.stopPropagation();
      wrapSelection(ta, '*');
      return;
    }
    if (mod && e.shiftKey && e.key.toLowerCase() === 'b') {
      e.preventDefault();
      e.stopPropagation();
      wrapSelection(ta, '**');
      return;
    }
    if (mod && e.shiftKey && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      e.stopPropagation();
      wrapSelection(ta, '`');
      return;
    }

    // Tab indentation inside code/list blocks
    if (e.key === 'Tab') {
      e.preventDefault();
      insertTextPreservingUndo(ta, start, end, '  ', start + 2, start + 2);
      blocks[activeIdx] = ta.value;
      autoResizeTextarea(ta);
      emitChange();
      return;
    }

    // Enter handling for smooth Obsidian paragraph, table, code & list flow
    if (e.key === 'Enter' && !e.shiftKey && !mod) {
      const kind = blockKind(val, { isFirst: activeIdx === 0 });

      // Inside fenced code block: always insert plain newline
      if (kind === 'code') return;

      // Inside Markdown table: insert newline for next row; pressing Enter on an empty trailing line exits table
      if (kind === 'table') {
        const lineStart = val.lastIndexOf('\n', start - 1) + 1;
        const curLine = val.slice(lineStart, start);
        if (!curLine.trim() && start === val.length) {
          e.preventDefault();
          blocks[activeIdx] = val.slice(0, lineStart).replace(/\n+$/, '');
          blocks.splice(activeIdx + 1, 0, '');
          emitChange();
          focusBlock(activeIdx + 1, 'start', { fullRender: true });
        }
        return;
      }

      // Heading / HR / Image placeholder: Enter immediately starts a fresh block below
      if (kind === 'h1' || kind === 'h2' || kind === 'h3' || kind === 'h4' || kind === 'hr' || kind === 'img') {
        e.preventDefault();
        const before = val.slice(0, start);
        const after = val.slice(end).trimStart();
        blocks[activeIdx] = before;
        blocks.splice(activeIdx + 1, 0, after);
        emitChange();
        focusBlock(activeIdx + 1, 'start', { fullRender: true });
        return;
      }

      // List auto-continuation & clean exit on empty item (works both at end AND mid-list!)
      const lineStart = val.lastIndexOf('\n', start - 1) + 1;
      const lineEndIdx = val.indexOf('\n', end);
      const curLineFull = lineEndIdx === -1 ? val.slice(lineStart) : val.slice(lineStart, lineEndIdx);
      const curLineBefore = val.slice(lineStart, start);
      const ulMatch = curLineBefore.match(/^(\s*[-*·]\s+)(.*)$/);
      const olMatch = curLineBefore.match(/^(\s*)(\d+)([.)]\s+)(.*)$/);
      if (ulMatch || olMatch) {
        e.preventDefault();
        const fullPrefixLen = ulMatch ? ulMatch[1].length : (olMatch[1].length + olMatch[2].length + olMatch[3].length);
        const restOfLine = curLineFull.slice(fullPrefixLen);
        if (!restOfLine.trim()) {
          // Empty bullet: exit list cleanly (preserving any remaining items below as a separate list block)
          const above = val.slice(0, lineStart).replace(/\n+$/, '');
          const below = lineEndIdx === -1 ? '' : val.slice(lineEndIdx + 1).replace(/^\n+/, '');
          const replacement = [];
          if (above) replacement.push(above);
          const focusOffset = replacement.length;
          replacement.push('');
          if (below) replacement.push(below);
          blocks.splice(activeIdx, 1, ...replacement);
          emitChange();
          focusBlock(activeIdx + focusOffset, 'start', { fullRender: true });
          return;
        }
        const nextPrefix = ulMatch
          ? ulMatch[1]
          : `${olMatch[1]}${Number(olMatch[2]) + 1}${olMatch[3]}`;
        const insertion = `\n${nextPrefix}`;
        insertTextPreservingUndo(ta, start, end, insertion, start + insertion.length, start + insertion.length);
        blocks[activeIdx] = ta.value;
        autoResizeTextarea(ta);
        emitChange();
        return;
      }

      // Paragraph / Quote: plain Enter splits cleanly into next paragraph block
      e.preventDefault();
      const before = val.slice(0, start).replace(/\n+$/, '');
      const after = val.slice(end).replace(/^\n+/, '');
      blocks[activeIdx] = before;
      blocks.splice(activeIdx + 1, 0, after);
      emitChange();
      focusBlock(activeIdx + 1, 'start', { fullRender: true });
      return;
    }

    // Backspace at position 0: delete empty block or safely merge/navigate without corrupting atomic blocks
    if (e.key === 'Backspace' && collapsed && start === 0 && activeIdx > 0) {
      e.preventDefault();
      const prev = blocks[activeIdx - 1];
      const cur = blocks[activeIdx];
      const prevKind = blockKind(prev, { isFirst: activeIdx - 1 === 0 });
      const curKind = blockKind(cur, { isFirst: false });

      if (!cur.trim()) {
        blocks.splice(activeIdx, 1);
        emitChange();
        focusBlock(activeIdx - 1, 'end', { fullRender: true });
        return;
      }
      if (ATOMIC_KINDS.has(prevKind) || ATOMIC_KINDS.has(curKind)) {
        focusBlock(activeIdx - 1, 'end');
        return;
      }
      const mergePos = prev.length;
      blocks[activeIdx - 1] = `${prev}${cur}`;
      blocks.splice(activeIdx, 1);
      emitChange();
      focusBlock(activeIdx - 1, mergePos, { fullRender: true });
      return;
    }

    // Delete at very end: remove empty next block or safely merge/navigate without corrupting atomic blocks
    if (e.key === 'Delete' && collapsed && end === val.length && activeIdx < blocks.length - 1) {
      e.preventDefault();
      const cur = blocks[activeIdx];
      const next = blocks[activeIdx + 1];
      const curKind = blockKind(cur, { isFirst: activeIdx === 0 });
      const nextKind = blockKind(next, { isFirst: false });

      if (!next.trim()) {
        blocks.splice(activeIdx + 1, 1);
        emitChange();
        focusBlock(activeIdx, cur.length, { fullRender: true });
        return;
      }
      if (ATOMIC_KINDS.has(curKind) || ATOMIC_KINDS.has(nextKind)) {
        focusBlock(activeIdx + 1, 'start');
        return;
      }
      const mergePos = cur.length;
      blocks[activeIdx] = `${cur}${next}`;
      blocks.splice(activeIdx + 1, 1);
      emitChange();
      focusBlock(activeIdx, mergePos, { fullRender: true });
      return;
    }

    // ArrowUp: only cross to previous block at index 0 (never hijack wrapped visual lines)
    if (e.key === 'ArrowUp' && collapsed && start === 0 && activeIdx > 0) {
      e.preventDefault();
      focusBlock(activeIdx - 1, 'end');
      return;
    }

    // ArrowDown: only cross to next block at end of text (never hijack wrapped visual lines)
    if (e.key === 'ArrowDown' && collapsed && end === val.length && activeIdx < blocks.length - 1) {
      e.preventDefault();
      focusBlock(activeIdx + 1, 'start');
      return;
    }
  }

  function handlePaste(e, ta) {
    const text = e.clipboardData?.getData('text/plain');
    if (!text || !/\r?\n\s*\r?\n/.test(text)) return;
    e.preventDefault();
    const start = ta.selectionStart;
    const end = ta.selectionEnd;
    const val = ta.value;
    const before = val.slice(0, start);
    const after = val.slice(end);
    const merged = `${before}${text}${after}`;
    const newBlocks = splitBlocks(merged);
    const pastedEndBlocks = splitBlocks(`${before}${text}`);
    const targetOffset = Math.min(pastedEndBlocks.length - 1, newBlocks.length - 1);
    const caretInBlock = (pastedEndBlocks[targetOffset] || '').length;

    blocks.splice(activeIdx, 1, ...newBlocks);
    emitChange();
    focusBlock(activeIdx + targetOffset, caretInBlock, { fullRender: true });
  }

  return {
    setValue(rawMd, nextContext = {}) {
      context = { ...context, ...nextContext };
      blocks = splitBlocks(rawMd);
      activeIdx = -1;
      renderAll();
    },
    getValue() {
      return joinBlocks(blocks);
    },
    focusEnd() {
      if (!blocks.length) blocks = [''];
      const last = blocks.length - 1;
      if (blocks[last].trim()) {
        // Append scratch empty block WITHOUT emitting change until the user actually types
        blocks.push('');
        focusBlock(blocks.length - 1, 'start', { fullRender: true });
      } else {
        focusBlock(last, 'end');
      }
    },
    focusFirst() {
      focusBlock(0, 'end');
    },
    refreshLayout() {
      const ta = container.querySelector('.lp-ta');
      if (ta) autoResizeTextarea(ta);
    },
    refreshContext(nextContext = {}) {
      context = { ...context, ...nextContext };
      renderAll();
    },
  };
}
