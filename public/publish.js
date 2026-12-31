/* CDE Publishing Pipeline — Single-Source Markdown AST & Multi-Platform Emitters
 * Pure zero-dependency ESM shared between the browser workbench and node:test unit tests.
 */

import { stripFrontmatter } from './frontmatter.js';

export const PLATFORMS = [
  { id: 'wechat', label: '公众号', copyLabel: '复制排版' },
  { id: 'xhs', label: '小红书', copyLabel: '复制卡片文案' },
  { id: 'x', label: '𝕏', copyLabel: '复制 Thread' },
];

export const DEFAULT_STYLE = {
  accent: '#0071e3',
  accentSoft: 'rgba(0, 113, 227, 0.07)',
  bg: '#ffffff',
  text: '#2c2c2e',
  heading: '#1d1d1f',
  muted: '#86868b',
  border: 'rgba(0, 0, 0, 0.1)',
  codeBg: '#f5f5f7',
  codeText: '#1d1d1f',
  font: "-apple-system, BlinkMacSystemFont, 'Segoe UI', 'Microsoft YaHei UI', 'Microsoft YaHei', 'Hiragino Sans GB', 'PingFang SC', sans-serif",
  fontSize: 15,
  lineHeight: 1.82,
  radius: 8,
};

export function esc(s) {
  return String(s ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

export function sanitizeUrl(raw) {
  const s = String(raw || '').trim();
  if (!s) return '';
  if (s.startsWith('/api/articles/') || s.startsWith('/api/fixture/asset/')) return s;
  try {
    const parsed = new URL(s);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.href;
    }
  } catch {
    return '';
  }
  return '';
}

const SAFE_REL_IMG_EXT_RE = /\.(png|jpe?g|webp|gif|svg)$/i;

export function isRelativeAssetPath(raw) {
  const s = String(raw || '').trim().split(/[?#]/)[0];
  if (!s || s.startsWith('/') || /^[a-z][a-z0-9+.-]*:/i.test(s)) return false;
  if (s.includes('\\') || s.includes('\0')) return false;
  const cleaned = s.replace(/^\.\//, '');
  if (!cleaned) return false;
  const segs = cleaned.split('/');
  if (segs.some((seg) => !seg || seg === '.' || seg === '..' || seg.startsWith('.'))) return false;
  return SAFE_REL_IMG_EXT_RE.test(cleaned);
}

export function resolveImageUrl(raw, opts = {}) {
  const s = String(raw || '').trim();
  if (!s) return '';
  if (isRelativeAssetPath(s)) {
    const cleaned = s.split(/[?#]/)[0].replace(/^\.\//, '');
    let decoded = cleaned;
    try { decoded = decodeURIComponent(cleaned); } catch { /* keep raw */ }
    if (!isRelativeAssetPath(decoded)) return '';
    if (opts.assetBaseUrl) {
      const encoded = decoded.split('/').map((p) => encodeURIComponent(p).replace(/\(/g, '%28').replace(/\)/g, '%29')).join('/');
      return `${String(opts.assetBaseUrl).replace(/\/+$/, '')}/${encoded}`;
    }
    return opts.slug ? assetUrl(opts.slug, decoded) : '';
  }
  return sanitizeUrl(s);
}

export function isLocalAssetUrl(url) {
  const s = String(url || '').trim();
  if (isRelativeAssetPath(s)) return true;
  const lower = s.toLowerCase();
  if (lower.startsWith('/api/articles/') || lower.startsWith('/api/fixture/asset/')) return true;
  try {
    const parsed = new URL(s);
    const host = parsed.hostname.toLowerCase();
    const isLoopback = host === '127.0.0.1' || host === 'localhost' || host === '[::1]' || host === '::1' || host === '0.0.0.0';
    const p = parsed.pathname.toLowerCase();
    return isLoopback && (p.startsWith('/api/articles/') || p.startsWith('/api/fixture/asset/'));
  } catch {
    return false;
  }
}

export function assetUrl(slug, file) {
  const enc = (v) => encodeURIComponent(String(v || '')).replace(/\(/g, '%28').replace(/\)/g, '%29');
  const encodedFile = String(file || '').split('/').map(enc).join('/');
  return `/api/articles/${enc(slug)}/asset/${encodedFile}`;
}

/* Parse inline Markdown into typed AST nodes (supports balanced parens in URLs & inner * in **bold**) */
export function parseInline(raw) {
  const text = String(raw || '');
  const nodes = [];
  const re = /!\[([^\]]*)\]\(([^()\s]*(?:\([^()\s]*\)[^()\s]*)*)\)|\[([^\]]+)\]\(([^()\s]*(?:\([^()\s]*\)[^()\s]*)*)\)|`([^`]+)`|\*\*((?:[^*]|\*(?!\*))+)\*\*|~~([^~]+)~~|\*([^*\s][^*]*?)\*/g;
  let last = 0;
  let m;
  while ((m = re.exec(text)) !== null) {
    if (m.index > last) {
      nodes.push({ type: 'text', value: text.slice(last, m.index) });
    }
    if (m[1] !== undefined || m[2] !== undefined) {
      nodes.push({ type: 'image', alt: m[1] || '', url: m[2] || '' });
    } else if (m[3] !== undefined && m[4] !== undefined) {
      nodes.push({ type: 'link', text: m[3], url: m[4] });
    } else if (m[5] !== undefined) {
      nodes.push({ type: 'code', value: m[5] });
    } else if (m[6] !== undefined) {
      nodes.push({ type: 'bold', children: parseInline(m[6]) });
    } else if (m[7] !== undefined) {
      nodes.push({ type: 'strike', children: parseInline(m[7]) });
    } else if (m[8] !== undefined) {
      nodes.push({ type: 'italic', children: parseInline(m[8]) });
    }
    last = re.lastIndex;
  }
  if (last < text.length) {
    nodes.push({ type: 'text', value: text.slice(last) });
  }
  return nodes;
}

function inlineToPlain(nodes) {
  return nodes.map((n) => {
    if (n.type === 'text' || n.type === 'code') return n.value;
    if (n.type === 'link') return n.text;
    if (n.type === 'image') return n.alt ? `[${n.alt}]` : '';
    if (n.children) return inlineToPlain(n.children);
    return '';
  }).join('');
}

function tableToPlain(block) {
  const head = block.headers.map((c) => inlineToPlain(c)).join(' | ');
  const rows = block.rows.map((r) => r.map((c) => inlineToPlain(c)).join(' | '));
  return [head, ...rows].filter(Boolean).join('\n');
}

function splitTableRow(line) {
  return line
    .trim()
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|')
    .map((c) => c.trim());
}

function isTableSeparator(line) {
  const t = line.trim();
  return /^\|?[\s:|-]+\|[\s:|-]+\|?$/.test(t) && t.includes('-');
}

/* Parse Markdown document into semantic block AST */
export function parseMarkdownAst(rawMd) {
  const normalized = stripFrontmatter(String(rawMd || ''))
    .replace(/^\s*<p[^>]*>([\s\S]*?)<\/p>\s*/i, '# $1\n\n')
    .replace(/\r\n/g, '\n');
  const lines = normalized.split('\n');
  const blocks = [];
  let i = 0;

  while (i < lines.length) {
    const t = lines[i].trim();

    if (!t) {
      i += 1;
      continue;
    }

    // Fenced code block (CommonMark: backtick info-string cannot contain backticks)
    const fence = t.match(/^(`{3,}|~{3,})([^\n]*)$/);
    if (fence && !(fence[1][0] === '`' && fence[2].includes('`'))) {
      const marker = fence[1];
      const fenceChar = marker[0];
      const fenceLen = marker.length;
      const closeRe = new RegExp(`^${fenceChar}{${fenceLen},}\\s*$`);
      const lang = (fence[2] || '').trim().split(/\s+/)[0] || '';
      const codeLines = [];
      i += 1;
      while (i < lines.length && !closeRe.test(lines[i].trim())) {
        codeLines.push(lines[i]);
        i += 1;
      }
      if (i < lines.length) i += 1;
      blocks.push({ type: 'code', lang, value: codeLines.join('\n') });
      continue;
    }

    // Horizontal rule
    if (/^(-{3,}|\*{3,}|_{3,})$/.test(t)) {
      blocks.push({ type: 'hr' });
      i += 1;
      continue;
    }

    // Local image placeholder marker
    if (/^【此处插入图片/.test(t)) {
      blocks.push({ type: 'image_placeholder', placeholder: t });
      i += 1;
      continue;
    }

    // Standalone image line (supports balanced 1-level parens in URL)
    const soloImg = t.match(/^!\[([^\]]*)\]\(([^()\s]*(?:\([^()\s]*\)[^()\s]*)*)\)$/);
    if (soloImg) {
      blocks.push({ type: 'image', alt: soloImg[1], url: soloImg[2] });
      i += 1;
      continue;
    }

    // Heading
    const heading = t.match(/^(#{1,6})\s+(.+)$/);
    if (heading) {
      blocks.push({ type: 'heading', level: heading[1].length, children: parseInline(heading[2]) });
      i += 1;
      continue;
    }

    // Blockquote (grouped consecutive lines)
    if (/^>\s?/.test(t)) {
      const qLines = [];
      while (i < lines.length && /^>\s?/.test(lines[i].trim())) {
        qLines.push(lines[i].trim().replace(/^>\s?/, ''));
        i += 1;
      }
      blocks.push({ type: 'blockquote', text: qLines.join('\n'), children: parseInline(qLines.join(' ')) });
      continue;
    }

    // Markdown table
    if (t.includes('|') && i + 1 < lines.length && isTableSeparator(lines[i + 1])) {
      const headers = splitTableRow(t).map((c) => parseInline(c));
      i += 2;
      const rows = [];
      while (i < lines.length && lines[i].trim() && lines[i].trim().includes('|')) {
        rows.push(splitTableRow(lines[i]).map((c) => parseInline(c)));
        i += 1;
      }
      blocks.push({ type: 'table', headers, rows });
      continue;
    }

    // Unordered / Ordered list
    const isUl = /^[-*·]\s+/.test(t);
    const isOl = /^\d+[.)]\s+/.test(t);
    if (isUl || isOl) {
      const ordered = isOl;
      const items = [];
      const itemRe = ordered ? /^\d+[.)]\s+/ : /^[-*·]\s+/;
      while (i < lines.length && itemRe.test(lines[i].trim())) {
        items.push(parseInline(lines[i].trim().replace(itemRe, '')));
        i += 1;
      }
      blocks.push({ type: 'list', ordered, items });
      continue;
    }

    // Paragraph (join contiguous plain lines)
    const pLines = [];
    while (i < lines.length) {
      const cur = lines[i].trim();
      if (!cur) break;
      if (
        pLines.length > 0 && (
          /^(`{3,}|~{3,})/.test(cur) ||
          /^#{1,6}\s+/.test(cur) ||
          /^>\s?/.test(cur) ||
          /^(-{3,}|\*{3,}|_{3,})$/.test(cur) ||
          /^[-*·]\s+/.test(cur) ||
          /^\d+[.)]\s+/.test(cur) ||
          /^【此处插入图片/.test(cur)
        )
      ) break;
      pLines.push(cur.replace(/<span[^>]*>■<\/span>/g, ' ■'));
      i += 1;
    }
    blocks.push({ type: 'paragraph', children: parseInline(pLines.join(' ')) });
  }

  return blocks;
}

function resolveLocalImage(placeholder, opts = {}) {
  const images = Array.isArray(opts.manifest?.images) ? opts.manifest.images : [];
  const hit = images.find((im) => im && im.placeholder === placeholder && im.file);
  if (!hit) return null;
  const url = opts.assetBaseUrl
    ? `${opts.assetBaseUrl.replace(/\/+$/, '')}/${encodeURIComponent(hit.file)}`
    : (opts.slug ? assetUrl(opts.slug, hit.file) : '');
  return {
    file: hit.file,
    caption: hit.caption || '',
    url,
  };
}

function isLocalOrRelativeImage(url) {
  return isRelativeAssetPath(url) || isLocalAssetUrl(sanitizeUrl(url));
}

function countInlineLocalImages(nodes) {
  let n = 0;
  for (const node of nodes || []) {
    if (node.type === 'image' && isLocalOrRelativeImage(node.url)) n += 1;
    else if (node.children) n += countInlineLocalImages(node.children);
  }
  return n;
}

export function countLocalImages(ast, opts = {}) {
  let n = 0;
  for (const b of ast) {
    if (b.type === 'image_placeholder' && resolveLocalImage(b.placeholder, opts)) {
      n += 1;
    } else if (b.type === 'image' && isLocalOrRelativeImage(b.url)) {
      n += 1;
    } else if (b.children) {
      n += countInlineLocalImages(b.children);
    } else if (b.type === 'list') {
      for (const it of b.items) n += countInlineLocalImages(it);
    } else if (b.type === 'table') {
      for (const c of b.headers) n += countInlineLocalImages(c);
      for (const r of b.rows) for (const c of r) n += countInlineLocalImages(c);
    }
  }
  return n;
}

function localImageFileLabel(url) {
  const parts = String(url || '').split('/');
  const raw = parts[parts.length - 1] || url;
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

/* Render inline AST nodes with inline CSS */
function renderInlineWechat(nodes, t, forClipboard = false) {
  return nodes.map((n) => {
    switch (n.type) {
      case 'text':
        return esc(n.value);
      case 'code':
        return `<code style="font-family:Menlo,Consolas,monospace;font-size:0.9em;padding:2px 5px;border-radius:4px;background:${t.codeBg};color:${t.accent};">${esc(n.value)}</code>`;
      case 'bold':
        return `<strong style="font-weight:700;color:${t.heading};">${renderInlineWechat(n.children, t, forClipboard)}</strong>`;
      case 'italic':
        return `<em style="font-style:italic;padding-right:0.14em;">${renderInlineWechat(n.children, t, forClipboard)}</em>`;
      case 'strike':
        return `<del style="text-decoration:line-through;color:${t.muted};">${renderInlineWechat(n.children, t, forClipboard)}</del>`;
      case 'link': {
        const href = sanitizeUrl(n.url);
        if (!href) return esc(n.text);
        return `<a href="${esc(href)}" style="color:${t.accent};text-decoration:none;border-bottom:1px solid ${t.accent};" target="_blank" rel="noopener noreferrer">${esc(n.text)}</a>`;
      }
      case 'image': {
        const src = sanitizeUrl(n.url);
        if (!src) return esc(n.alt || '');
        if (forClipboard && isLocalAssetUrl(src)) {
          const label = localImageFileLabel(src);
          return `<span style="display:inline-block;padding:2px 8px;border:1px dashed ${t.border};border-radius:4px;background:${t.accentSoft};color:${t.muted};font-size:12px;">[本地图片：${esc(label)}${n.alt ? ` · ${esc(n.alt)}` : ''} — 请上传后替换]</span>`;
        }
        return `<img src="${esc(src)}" alt="${esc(n.alt)}" style="max-width:100%;border-radius:${t.radius}px;display:block;margin:14px auto;" />`;
      }
      default:
        return '';
    }
  }).join('');
}

/* 1. WeChat Official Account Emitter — 100% inline CSS, copy-paste safe */
export function renderWechatHtml(ast, opts = {}) {
  const t = DEFAULT_STYLE;
  const safeFont = t.font.replaceAll('"', "'");
  const forClipboard = Boolean(opts.forClipboard);
  const parts = [];

  for (const b of ast) {
    switch (b.type) {
      case 'heading': {
        const inner = renderInlineWechat(b.children, t, forClipboard);
        if (b.level === 1) {
          parts.push(`<h1 style="font-size:20px;font-weight:700;line-height:1.45;text-align:center;color:${t.heading};margin:4px 0 18px;letter-spacing:-0.01em;">${inner}</h1>`);
        } else if (b.level === 2) {
          parts.push(`<h2 style="font-size:17px;font-weight:700;line-height:1.45;color:${t.heading};margin:26px 0 12px;padding-left:10px;border-left:3px solid ${t.accent};">${inner}</h2>`);
        } else if (b.level === 3) {
          parts.push(`<h3 style="font-size:15.5px;font-weight:600;line-height:1.5;color:${t.heading};margin:20px 0 10px;">${inner}</h3>`);
        } else if (b.level === 6) {
          parts.push(`<h6 style="font-size:12px;font-weight:400;line-height:1.5;text-align:center;color:${t.muted};margin:0 0 16px;">${inner}</h6>`);
        } else {
          parts.push(`<h${b.level} style="font-size:14.5px;font-weight:600;color:${t.heading};margin:16px 0 8px;">${inner}</h${b.level}>`);
        }
        break;
      }
      case 'paragraph':
        parts.push(`<p style="font-size:${t.fontSize}px;line-height:${t.lineHeight};color:${t.text};margin:0 0 15px;letter-spacing:0.01em;word-break:break-word;">${renderInlineWechat(b.children, t, forClipboard)}</p>`);
        break;
      case 'blockquote':
        parts.push(`<blockquote style="margin:16px 0;padding:12px 16px;border-left:3px solid ${t.accent};background:${t.accentSoft};color:${t.text};font-size:${t.fontSize - 0.5}px;line-height:1.75;border-radius:0 ${t.radius}px ${t.radius}px 0;">${renderInlineWechat(b.children, t, forClipboard)}</blockquote>`);
        break;
      case 'code':
        parts.push(`<pre style="margin:16px 0;padding:14px 16px;background:${t.codeBg};color:${t.codeText};border-radius:${t.radius}px;font-family:Menlo,Consolas,'SFMono-Regular',monospace;font-size:12.5px;line-height:1.6;overflow-x:auto;white-space:pre-wrap;word-break:break-word;"><code>${esc(b.value)}</code></pre>`);
        break;
      case 'list': {
        const tag = b.ordered ? 'ol' : 'ul';
        const itemsHtml = b.items
          .map((it) => `<li style="margin:0 0 6px;font-size:${t.fontSize}px;line-height:${t.lineHeight};color:${t.text};">${renderInlineWechat(it, t, forClipboard)}</li>`)
          .join('');
        parts.push(`<${tag} style="margin:0 0 16px;padding-left:22px;color:${t.text};">${itemsHtml}</${tag}>`);
        break;
      }
      case 'table': {
        const ths = b.headers
          .map((c) => `<th style="border:1px solid ${t.border};background:${t.accentSoft};color:${t.heading};padding:7px 10px;text-align:left;font-weight:600;font-size:13px;">${renderInlineWechat(c, t, forClipboard)}</th>`)
          .join('');
        const trs = b.rows
          .map((r) => `<tr>${r.map((c) => `<td style="border:1px solid ${t.border};color:${t.text};padding:7px 10px;font-size:13px;line-height:1.55;">${renderInlineWechat(c, t, forClipboard)}</td>`).join('')}</tr>`)
          .join('');
        parts.push(`<table style="width:100%;border-collapse:collapse;margin:16px 0;"><thead><tr>${ths}</tr></thead><tbody>${trs}</tbody></table>`);
        break;
      }
      case 'hr':
        parts.push(`<hr style="border:none;border-top:1px solid ${t.border};margin:22px 0;" />`);
        break;
      case 'image': {
        const src = sanitizeUrl(b.url);
        if (!src) break;
        if (forClipboard && isLocalAssetUrl(src)) {
          const label = localImageFileLabel(src);
          parts.push(`<p style="margin:14px 0;padding:12px;border:1px dashed ${t.border};border-radius:${t.radius}px;background:${t.accentSoft};color:${t.muted};font-size:12px;text-align:center;">[本地图片：${esc(label)}${b.alt ? ` · ${esc(b.alt)}` : ''} — 请上传后替换]</p>`);
          break;
        }
        parts.push(`<figure style="margin:16px 0;text-align:center;"><img src="${esc(src)}" alt="${esc(b.alt)}" style="max-width:100%;border-radius:${t.radius}px;display:block;margin:0 auto;" />${b.alt ? `<figcaption style="font-size:12px;color:${t.muted};margin-top:6px;">${esc(b.alt)}</figcaption>` : ''}</figure>`);
        break;
      }
      case 'image_placeholder': {
        const resolved = resolveLocalImage(b.placeholder, opts);
        if (resolved && !forClipboard && resolved.url) {
          parts.push(`<figure style="margin:16px 0;text-align:center;"><img src="${esc(resolved.url)}" alt="${esc(resolved.caption)}" style="max-width:100%;border-radius:${t.radius}px;display:block;margin:0 auto;" />${resolved.caption ? `<figcaption style="font-size:12px;color:${t.muted};margin-top:6px;">${esc(resolved.caption)}</figcaption>` : ''}</figure>`);
        } else if (resolved && forClipboard) {
          parts.push(`<p style="margin:14px 0;padding:12px;border:1px dashed ${t.border};border-radius:${t.radius}px;background:${t.accentSoft};color:${t.muted};font-size:12px;text-align:center;">[本地图片：${esc(resolved.file)}${resolved.caption ? ` · ${esc(resolved.caption)}` : ''} — 请上传后替换]</p>`);
        } else {
          parts.push(`<p style="margin:14px 0;padding:12px;border:1px dashed ${t.border};border-radius:${t.radius}px;color:${t.muted};font-size:12px;text-align:center;">${esc(b.placeholder)}</p>`);
        }
        break;
      }
      default:
        break;
    }
  }

  return `<section style="font-family:${safeFont};background:${t.bg};color:${t.text};font-size:${t.fontSize}px;line-height:${t.lineHeight};padding:2px 0;">${parts.join('')}</section>`;
}

export function astToPlainText(ast) {
  return ast.map((b) => {
    if (b.type === 'heading' || b.type === 'paragraph' || b.type === 'blockquote') return inlineToPlain(b.children);
    if (b.type === 'list') return b.items.map((it, idx) => `${b.ordered ? `${idx + 1}.` : '·'} ${inlineToPlain(it)}`).join('\n');
    if (b.type === 'table') return tableToPlain(b);
    if (b.type === 'code') return b.value;
    if (b.type === 'hr') return '---';
    if (b.type === 'image_placeholder') return b.placeholder;
    return '';
  }).filter(Boolean).join('\n\n');
}

function splitLongTextByChars(text, maxChars) {
  if (text.length <= maxChars) return [text];
  const sentences = text.split(/(?<=[。！？；\n])|(?<=[.!?])\s+/);
  const out = [];
  let buf = '';
  const joinPieces = (a, b) => {
    if (!a) return b;
    const needsSpace = /[A-Za-z0-9.!?]$/.test(a) && /^[A-Za-z0-9]/.test(b);
    return needsSpace ? `${a} ${b}` : `${a}${b}`;
  };
  for (const s of sentences) {
    if (!s) continue;
    const candidate = joinPieces(buf, s);
    if (candidate.length <= maxChars) {
      buf = candidate;
      continue;
    }
    if (buf) out.push(buf.trim());
    if (s.length <= maxChars) {
      buf = s;
    } else {
      let idx = 0;
      while (idx < s.length) {
        out.push(s.slice(idx, idx + maxChars).trim());
        idx += maxChars;
      }
      buf = '';
    }
  }
  if (buf.trim()) out.push(buf.trim());
  return out;
}

/* 2. Xiaohongshu 3:4 Card Emitter */
export function renderXhsCards(ast, opts = {}) {
  const MAX_CARD_CHARS = Number(opts.maxCardChars) > 40 ? Number(opts.maxCardChars) : 210;
  const cards = [];
  let coverTitle = opts.title || '未命名笔记';
  const bodyBlocks = [];

  let consumedTitle = false;
  for (const b of ast) {
    if (!consumedTitle && b.type === 'heading' && b.level === 1) {
      coverTitle = inlineToPlain(b.children);
      consumedTitle = true;
      continue;
    }
    bodyBlocks.push(b);
  }

  const firstPara = bodyBlocks.find((b) => b.type === 'paragraph');
  const coverSub = firstPara ? inlineToPlain(firstPara.children).slice(0, 72) : '';
  const coverPlaceholderBlock = bodyBlocks.find((b) => b.type === 'image_placeholder' && resolveLocalImage(b.placeholder, opts));
  let coverImg = coverPlaceholderBlock ? resolveLocalImage(coverPlaceholderBlock.placeholder, opts) : null;
  if (!coverImg) {
    const coverMdImg = bodyBlocks.find((b) => b.type === 'image' && resolveImageUrl(b.url, opts));
    if (coverMdImg) {
      coverImg = {
        url: resolveImageUrl(coverMdImg.url, opts),
        caption: coverMdImg.alt || '',
      };
    }
  }

  cards.push({ type: 'cover', title: coverTitle, subtitle: coverSub, coverImg });

  let current = { type: 'body', heading: '', items: [], weight: 0 };
  const flush = () => {
    if (current.heading || current.items.length) {
      cards.push(current);
      current = { type: 'body', heading: '', items: [], weight: 0 };
    }
  };

  for (const b of bodyBlocks) {
    if (b.type === 'hr') {
      flush();
      continue;
    }
    if (b.type === 'heading') {
      const headingText = inlineToPlain(b.children);
      if (b.level <= 3) {
        if (current.items.length) {
          flush();
          current.heading = headingText;
          current.weight += 24;
        } else if (current.heading) {
          // Consecutive headings (e.g. ## followed by ###): keep parent heading as card title, demote subheading to item
          current.items.push({ type: 'subheading', text: headingText });
          current.weight += headingText.length + 12;
        } else {
          current.heading = headingText;
          current.weight += 24;
        }
      } else {
        if (current.weight + headingText.length > MAX_CARD_CHARS && current.items.length) flush();
        current.items.push({ type: 'subheading', text: headingText });
        current.weight += headingText.length + 10;
      }
      continue;
    }
    let text = '';
    if (b.type === 'paragraph' || b.type === 'blockquote') {
      text = inlineToPlain(b.children);
    } else if (b.type === 'list') {
      text = b.items.map((it) => `• ${inlineToPlain(it)}`).join('\n');
    } else if (b.type === 'table') {
      text = tableToPlain(b);
    } else if (b.type === 'code') {
      text = b.value;
    } else {
      continue;
    }
    if (!text) continue;

    const pieces = splitLongTextByChars(text, MAX_CARD_CHARS);
    for (const piece of pieces) {
      if (current.weight + piece.length > MAX_CARD_CHARS && current.items.length) {
        flush();
      }
      current.items.push({ type: b.type, text: piece });
      current.weight += piece.length;
    }
  }
  flush();

  return cards.map((c, idx) => ({ ...c, index: idx + 1, total: cards.length }));
}

export function renderXhsPreviewHtml(cards) {
  const t = DEFAULT_STYLE;
  const safeFont = t.font.replaceAll('"', "'");
  return cards.map((c) => {
    const pager = `<span class="xhs-pager" style="color:${t.muted};">${c.index} / ${c.total}</span>`;
    if (c.type === 'cover') {
      return `
        <article class="xhs-card xhs-cover" style="background:${t.bg};border-color:${t.border};font-family:${safeFont};">
          <div class="xhs-cover-bar" style="background:${t.accent};"></div>
          ${c.coverImg?.url ? `<div class="xhs-cover-img"><img src="${esc(c.coverImg.url)}" alt="" /></div>` : ''}
          <div class="xhs-cover-body">
            <h3 style="color:${t.heading};">${esc(c.title)}</h3>
            ${c.subtitle ? `<p style="color:${t.muted};">${esc(c.subtitle)}</p>` : ''}
          </div>
          <div class="xhs-foot">${pager}</div>
        </article>`;
    }
    const itemsHtml = c.items.map((it) => {
      if (it.type === 'subheading') {
        return `<p style="color:${t.heading};font-weight:600;">${esc(it.text)}</p>`;
      }
      if (it.type === 'blockquote') {
        return `<blockquote style="border-left:3px solid ${t.accent};background:${t.accentSoft};color:${t.text};">${esc(it.text)}</blockquote>`;
      }
      if (it.type === 'code') {
        return `<pre style="background:${t.codeBg};color:${t.codeText};">${esc(it.text)}</pre>`;
      }
      return `<p style="color:${t.text};white-space:pre-line;">${esc(it.text)}</p>`;
    }).join('');
    return `
      <article class="xhs-card" style="background:${t.bg};border-color:${t.border};font-family:${safeFont};">
        ${c.heading ? `<h4 style="color:${t.heading};border-left:3px solid ${t.accent};padding-left:8px;">${esc(c.heading)}</h4>` : ''}
        <div class="xhs-body">${itemsHtml}</div>
        <div class="xhs-foot">${pager}</div>
      </article>`;
  }).join('');
}

export function renderXhsText(cards) {
  return cards.map((c) => {
    if (c.type === 'cover') {
      return `--- 第 ${c.index}/${c.total} 张（封面）---\n${c.title}${c.subtitle ? `\n${c.subtitle}` : ''}`;
    }
    const body = c.items.map((it) => it.text).join('\n\n');
    return `--- 第 ${c.index}/${c.total} 张 ---\n${c.heading ? `${c.heading}\n\n` : ''}${body}`;
  }).join('\n\n');
}

/* 3. X Thread Emitter — 280 weighted character limit (CJK = 2, ASCII = 1) */
export function xWeightedLength(text) {
  let len = 0;
  for (const ch of String(text || '')) {
    len += ch.codePointAt(0) > 0xff ? 2 : 1;
  }
  return len;
}

function joinSentencePieces(a, b) {
  if (!a) return b;
  const needsSpace = /[A-Za-z0-9.!?;:,]$/.test(a) && /^[A-Za-z0-9"'(]/.test(b);
  return needsSpace ? `${a} ${b}` : `${a}${b}`;
}

function splitLongTextForX(text, maxWeight) {
  const parts = [];
  const sentences = text.split(/(?<=[。！？；\n])|(?<=[.!?])\s+/);
  let buf = '';
  for (const s of sentences) {
    if (!s) continue;
    const candidate = joinSentencePieces(buf, s);
    if (xWeightedLength(candidate) <= maxWeight) {
      buf = candidate;
      continue;
    }
    if (buf) parts.push(buf.trim());
    if (xWeightedLength(s) <= maxWeight) {
      buf = s;
    } else {
      let chunk = '';
      for (const ch of s) {
        if (xWeightedLength(chunk + ch) > maxWeight) {
          parts.push(chunk.trim());
          chunk = ch;
        } else {
          chunk += ch;
        }
      }
      buf = chunk;
    }
  }
  if (buf.trim()) parts.push(buf.trim());
  return parts;
}

export function renderXThread(ast, opts = {}) {
  const maxWeighted = Number(opts.maxWeightedChars) >= 60 ? Number(opts.maxWeightedChars) : 280;
  const maxBody = Math.max(40, maxWeighted - 14);
  const chunks = [];

  for (const b of ast) {
    if (b.type === 'heading' || b.type === 'paragraph' || b.type === 'blockquote') {
      const txt = inlineToPlain(b.children).trim();
      if (txt) chunks.push(txt);
    } else if (b.type === 'list') {
      const txt = b.items.map((it, idx) => `${b.ordered ? `${idx + 1}.` : '·'} ${inlineToPlain(it)}`).join('\n');
      if (txt) chunks.push(txt);
    } else if (b.type === 'table') {
      const txt = tableToPlain(b).trim();
      if (txt) chunks.push(txt);
    } else if (b.type === 'code') {
      const txt = String(b.value || '').trim();
      if (txt) chunks.push(txt);
    }
  }

  const posts = [];
  let current = '';
  const flush = () => {
    if (current.trim()) {
      posts.push(current.trim());
      current = '';
    }
  };

  for (const chunk of chunks) {
    const pieces = xWeightedLength(chunk) > maxBody ? splitLongTextForX(chunk, maxBody) : [chunk];
    for (const p of pieces) {
      const candidate = current ? `${current}\n\n${p}` : p;
      if (xWeightedLength(candidate) <= maxBody) {
        current = candidate;
      } else {
        flush();
        current = p;
      }
    }
  }
  flush();

  const total = posts.length;
  return posts.map((text, idx) => {
    const suffix = total > 1 ? `\n\n${idx + 1}/${total}` : '';
    const fullText = `${text}${suffix}`;
    return { index: idx + 1, total, text: fullText, weight: xWeightedLength(fullText) };
  });
}

export function renderXThreadPreviewHtml(posts, opts = {}) {
  const t = DEFAULT_STYLE;
  const safeFont = t.font.replaceAll('"', "'");
  const maxWeighted = Number(opts.maxWeightedChars) >= 60 ? Number(opts.maxWeightedChars) : 280;
  if (!posts.length) {
    return '<div class="empty-line" style="padding:24px;text-align:center;">输入正文后自动切分为 𝕏 Thread。</div>';
  }
  return posts.map((p, i) => `
    <article class="x-post" style="background:${t.bg};border-color:${t.border};font-family:${safeFont};">
      ${i > 0 ? `<span class="x-line" style="background:${t.border};" aria-hidden="true"></span>` : ''}
      <div class="x-post-head">
        <span class="x-post-idx" style="color:${t.accent};">${p.index} / ${p.total}</span>
        <span class="x-post-len ${p.weight > maxWeighted ? 'over' : ''}">${p.weight} / ${maxWeighted}</span>
      </div>
      <div class="x-post-body" style="color:${t.text};">${esc(p.text)}</div>
    </article>`).join('');
}

export function renderXThreadText(posts) {
  return posts.map((p) => p.text).join('\n\n---\n\n');
}
