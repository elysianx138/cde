/* CDE Declarative Protocol Compiler & Conformance Verifier (Zero-Dependency ESM)
 * Compiles canonical Markdown AST using declarative platform protocols (protocols/*.json)
 * so adding/tuning platforms requires data changes, not hardcoded renderers.
 */

import {
  DEFAULT_STYLE,
  assetUrl,
  astToPlainText,
  countLocalImages,
  esc,
  isLocalAssetUrl,
  parseInline,
  renderXThread,
  renderXThreadPreviewHtml,
  renderXThreadText,
  renderXhsCards,
  renderXhsPreviewHtml,
  renderXhsText,
  resolveImageUrl,
  sanitizeUrl,
  xWeightedLength,
} from './publish.js';

export const VALID_PROTOCOL_FORMATS = new Set(['html', 'markdown', 'cards', 'thread']);
export const VALID_STYLE_MODES = new Set(['inline-rich', 'minimal', 'none']);
export const VALID_LINK_MODES = new Set(['keep', 'footnote', 'plain']);
export const VALID_TABLE_MODES = new Set(['keep', 'flatten']);
export const VALID_CODE_MODES = new Set(['pre', 'fenced', 'plain']);

function inlineToPlain(nodes) {
  return (nodes || []).map((n) => {
    if (n.type === 'text' || n.type === 'code') return n.value;
    if (n.type === 'link') return n.text;
    if (n.type === 'image') return n.alt ? `[${n.alt}]` : '';
    if (n.children) return inlineToPlain(n.children);
    return '';
  }).join('');
}

function resolveAssetHref(file, opts = {}) {
  if (!file) return '';
  if (opts.assetBaseUrl) {
    return `${opts.assetBaseUrl.replace(/\/+$/, '')}/${encodeURIComponent(file)}`;
  }
  return opts.slug ? assetUrl(opts.slug, file) : '';
}

function resolveLocalPlaceholder(placeholder, opts = {}) {
  const images = Array.isArray(opts.manifest?.images) ? opts.manifest.images : [];
  const hit = images.find((im) => im && im.placeholder === placeholder && im.file);
  if (!hit) return null;
  return {
    file: hit.file,
    caption: hit.caption || '',
    url: resolveAssetHref(hit.file, opts),
  };
}

function localFileLabel(url) {
  const parts = String(url || '').split('/');
  const raw = parts[parts.length - 1] || url;
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

/* Lowering Pass 1: Drop leading H1 for platforms with a dedicated title field */
function applyLeadingH1Pass(ast, dropLeadingH1) {
  if (!dropLeadingH1) return ast;
  let dropped = false;
  return ast.filter((b) => {
    if (!dropped && b.type === 'heading' && b.level === 1) {
      dropped = true;
      return false;
    }
    return true;
  });
}

/* Flatten a table block into readable lines for editors that mangle <table> */
function flattenTableLines(block) {
  const headers = block.headers.map((c) => inlineToPlain(c));
  return block.rows.map((row) =>
    row
      .map((cell, idx) => {
        const val = inlineToPlain(cell);
        const key = headers[idx] || '';
        return key ? `${key}：${val}` : val;
      })
      .filter(Boolean)
      .join(' · '),
  ).filter(Boolean);
}

/* Inline HTML renderer driven by protocol capabilities (linkMode, styleMode, forClipboard) */
function renderInlineHtml(nodes, caps, footnotes, forClipboard, opts = {}) {
  const t = DEFAULT_STYLE;
  const rich = caps.styleMode === 'inline-rich';
  return (nodes || []).map((n) => {
    switch (n.type) {
      case 'text':
        return esc(n.value);
      case 'code':
        return rich
          ? `<code style="font-family:Menlo,Consolas,monospace;font-size:0.9em;padding:2px 5px;border-radius:4px;background:${t.codeBg};color:${t.accent};">${esc(n.value)}</code>`
          : `<code>${esc(n.value)}</code>`;
      case 'bold':
        return rich
          ? `<strong style="font-weight:700;color:${t.heading};">${renderInlineHtml(n.children, caps, footnotes, forClipboard, opts)}</strong>`
          : `<strong>${renderInlineHtml(n.children, caps, footnotes, forClipboard, opts)}</strong>`;
      case 'italic':
        return rich
          ? `<em style="font-style:italic;padding-right:0.14em;">${renderInlineHtml(n.children, caps, footnotes, forClipboard, opts)}</em>`
          : `<em>${renderInlineHtml(n.children, caps, footnotes, forClipboard, opts)}</em>`;
      case 'strike':
        return rich
          ? `<del style="text-decoration:line-through;color:${t.muted};">${renderInlineHtml(n.children, caps, footnotes, forClipboard, opts)}</del>`
          : `<del>${renderInlineHtml(n.children, caps, footnotes, forClipboard, opts)}</del>`;
      case 'link': {
        const href = sanitizeUrl(n.url);
        if (!href) return esc(n.text);
        if (caps.linkMode === 'keep') {
          return rich
            ? `<a href="${esc(href)}" style="color:${t.accent};text-decoration:none;border-bottom:1px solid ${t.accent};" target="_blank" rel="noopener noreferrer">${esc(n.text)}</a>`
            : `<a href="${esc(href)}" target="_blank" rel="noopener noreferrer">${esc(n.text)}</a>`;
        }
        if (caps.linkMode === 'footnote') {
          let idx = footnotes.findIndex((f) => f.href === href);
          if (idx === -1) {
            footnotes.push({ text: n.text, href });
            idx = footnotes.length - 1;
          }
          const supStyle = rich ? ` style="font-size:11px;color:${t.accent};"` : '';
          return `${esc(n.text)}<sup${supStyle}>[${idx + 1}]</sup>`;
        }
        return esc(n.text);
      }
      case 'image': {
        const src = resolveImageUrl(n.url, opts);
        if (!src) return esc(n.alt || '');
        if (forClipboard && isLocalAssetUrl(src)) {
          const label = localFileLabel(src);
          return `<span style="color:${t.muted};font-size:12px;">[本地图片：${esc(label)}${n.alt ? ` · ${esc(n.alt)}` : ''} — 请上传后替换]</span>`;
        }
        return `<img src="${esc(src)}" alt="${esc(n.alt)}" style="max-width:100%;height:auto;display:block;margin:14px auto;" />`;
      }
      default:
        return '';
    }
  }).join('');
}

/* Compile lowered AST into protocol-compliant HTML */
function compileHtml(blocks, protocol, opts = {}) {
  const caps = protocol.capabilities || {};
  const t = DEFAULT_STYLE;
  const safeFont = t.font.replaceAll('"', "'");
  const rich = caps.styleMode === 'inline-rich';
  const forClipboard = Boolean(opts.forClipboard);
  const footnotes = [];
  const parts = [];

  for (const b of blocks) {
    switch (b.type) {
      case 'heading': {
        const inner = renderInlineHtml(b.children, caps, footnotes, forClipboard, opts);
        if (rich) {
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
        } else {
          if (b.level <= 2) {
            parts.push(`<h2 style="font-size:18px;font-weight:700;line-height:1.5;margin:24px 0 12px;color:#222222;">${inner}</h2>`);
          } else if (b.level === 6) {
            parts.push(`<p style="font-size:13px;color:#888888;text-align:center;margin:0 0 16px;">${inner}</p>`);
          } else {
            parts.push(`<h3 style="font-size:16px;font-weight:700;line-height:1.5;margin:18px 0 10px;color:#222222;">${inner}</h3>`);
          }
        }
        break;
      }
      case 'paragraph': {
        const inner = renderInlineHtml(b.children, caps, footnotes, forClipboard, opts);
        parts.push(rich
          ? `<p style="font-size:${t.fontSize}px;line-height:${t.lineHeight};color:${t.text};margin:0 0 15px;letter-spacing:0.01em;word-break:break-word;">${inner}</p>`
          : `<p style="font-size:16px;line-height:1.8;margin:0 0 16px;color:#333333;">${inner}</p>`);
        break;
      }
      case 'blockquote': {
        const inner = renderInlineHtml(b.children, caps, footnotes, forClipboard, opts);
        parts.push(rich
          ? `<blockquote style="margin:16px 0;padding:12px 16px;border-left:3px solid ${t.accent};background:${t.accentSoft};color:${t.text};font-size:${t.fontSize - 0.5}px;line-height:1.75;border-radius:0 ${t.radius}px ${t.radius}px 0;">${inner}</blockquote>`
          : `<blockquote style="margin:16px 0;padding:10px 14px;color:#555555;background:#f7f7f7;"><p style="margin:0;line-height:1.75;">${inner}</p></blockquote>`);
        break;
      }
      case 'code': {
        if (caps.codeMode === 'plain') {
          parts.push(`<p style="font-family:Menlo,Consolas,monospace;font-size:13px;line-height:1.6;white-space:pre-wrap;margin:14px 0;">${esc(b.value)}</p>`);
        } else {
          parts.push(rich
            ? `<pre style="margin:16px 0;padding:14px 16px;background:${t.codeBg};color:${t.codeText};border-radius:${t.radius}px;font-family:Menlo,Consolas,'SFMono-Regular',monospace;font-size:12.5px;line-height:1.6;overflow-x:auto;white-space:pre-wrap;word-break:break-word;"><code>${esc(b.value)}</code></pre>`
            : `<pre style="margin:16px 0;padding:12px;background:#f5f5f5;color:#222222;font-size:13px;line-height:1.6;white-space:pre-wrap;"><code>${esc(b.value)}</code></pre>`);
        }
        break;
      }
      case 'list': {
        const tag = b.ordered ? 'ol' : 'ul';
        const itemsHtml = b.items
          .map((it) => `<li style="margin:0 0 6px;font-size:${rich ? t.fontSize : 16}px;line-height:${rich ? t.lineHeight : 1.8};color:${rich ? t.text : '#333333'};">${renderInlineHtml(it, caps, footnotes, forClipboard, opts)}</li>`)
          .join('');
        parts.push(`<${tag} style="margin:0 0 16px;padding-left:22px;">${itemsHtml}</${tag}>`);
        break;
      }
      case 'table': {
        if (caps.tableMode === 'flatten') {
          const lines = flattenTableLines(b);
          const items = lines.map((line) => `<li style="margin:0 0 6px;font-size:15px;line-height:1.75;color:#333333;">${esc(line)}</li>`).join('');
          parts.push(`<ul style="margin:0 0 16px;padding-left:20px;">${items}</ul>`);
        } else {
          const ths = b.headers
            .map((c) => `<th style="border:1px solid ${rich ? t.border : '#dddddd'};background:${rich ? t.accentSoft : '#f5f5f5'};color:${rich ? t.heading : '#222222'};padding:7px 10px;text-align:left;font-weight:600;font-size:13px;">${renderInlineHtml(c, caps, footnotes, forClipboard, opts)}</th>`)
            .join('');
          const trs = b.rows
            .map((r) => `<tr>${r.map((c) => `<td style="border:1px solid ${rich ? t.border : '#dddddd'};color:${rich ? t.text : '#333333'};padding:7px 10px;font-size:13px;line-height:1.55;">${renderInlineHtml(c, caps, footnotes, forClipboard, opts)}</td>`).join('')}</tr>`)
            .join('');
          parts.push(`<table style="width:100%;border-collapse:collapse;margin:16px 0;"><thead><tr>${ths}</tr></thead><tbody>${trs}</tbody></table>`);
        }
        break;
      }
      case 'hr':
        parts.push(`<hr style="border:none;border-top:1px solid ${rich ? t.border : '#e5e5e5'};margin:22px 0;" />`);
        break;
      case 'image': {
        const src = resolveImageUrl(b.url, opts);
        if (!src) break;
        if (forClipboard && isLocalAssetUrl(src)) {
          const label = localFileLabel(src);
          parts.push(`<p style="margin:14px 0;padding:12px;border:1px dashed ${t.border};border-radius:${t.radius}px;color:${t.muted};font-size:12px;text-align:center;">[本地图片：${esc(label)}${b.alt ? ` · ${esc(b.alt)}` : ''} — 请上传后替换]</p>`);
          break;
        }
        if (caps.allowFigure) {
          parts.push(`<figure style="margin:16px 0;text-align:center;"><img src="${esc(src)}" alt="${esc(b.alt)}" style="max-width:100%;border-radius:${t.radius}px;display:block;margin:0 auto;" />${b.alt ? `<figcaption style="font-size:12px;color:${t.muted};margin-top:6px;">${esc(b.alt)}</figcaption>` : ''}</figure>`);
        } else {
          parts.push(`<p style="text-align:center;margin:16px 0 6px;"><img src="${esc(src)}" alt="${esc(b.alt)}" style="max-width:100%;height:auto;" /></p>`);
          if (b.alt) {
            parts.push(`<p style="text-align:center;font-size:13px;color:#888888;margin:0 0 16px;">${esc(b.alt)}</p>`);
          }
        }
        break;
      }
      case 'image_placeholder': {
        const resolved = resolveLocalPlaceholder(b.placeholder, opts);
        if (resolved && !forClipboard && resolved.url) {
          if (caps.allowFigure) {
            parts.push(`<figure style="margin:16px 0;text-align:center;"><img src="${esc(resolved.url)}" alt="${esc(resolved.caption)}" style="max-width:100%;border-radius:${t.radius}px;display:block;margin:0 auto;" />${resolved.caption ? `<figcaption style="font-size:12px;color:${t.muted};margin-top:6px;">${esc(resolved.caption)}</figcaption>` : ''}</figure>`);
          } else {
            parts.push(`<p style="text-align:center;margin:16px 0 6px;"><img src="${esc(resolved.url)}" alt="${esc(resolved.caption)}" style="max-width:100%;height:auto;" /></p>`);
            if (resolved.caption) {
              parts.push(`<p style="text-align:center;font-size:13px;color:#888888;margin:0 0 16px;">${esc(resolved.caption)}</p>`);
            }
          }
        } else if (resolved && forClipboard) {
          parts.push(`<p style="margin:14px 0;padding:12px;border:1px dashed ${t.border};border-radius:${t.radius}px;color:${t.muted};font-size:12px;text-align:center;">[本地图片：${esc(resolved.file)}${resolved.caption ? ` · ${esc(resolved.caption)}` : ''} — 请在${esc(protocol.name)}后台上传后替换]</p>`);
        } else {
          parts.push(`<p style="margin:14px 0;padding:12px;border:1px dashed ${t.border};border-radius:${t.radius}px;color:${t.muted};font-size:12px;text-align:center;">${esc(b.placeholder)}</p>`);
        }
        break;
      }
      default:
        break;
    }
  }

  if (caps.linkMode === 'footnote' && footnotes.length) {
    const fnItems = footnotes
      .map((f, idx) => `<p style="font-size:12px;line-height:1.65;color:${t.muted};margin:0 0 4px;word-break:break-all;">[${idx + 1}] ${esc(f.text)}：${esc(f.href)}</p>`)
      .join('');
    parts.push(`<hr style="border:none;border-top:1px solid ${t.border};margin:20px 0 12px;" /><p style="font-size:12.5px;font-weight:600;color:${t.heading};margin:0 0 8px;">参考链接</p>${fnItems}`);
  }

  const joined = parts.join('\n');
  const html = caps.allowSection
    ? `<section style="font-family:${safeFont};background:${t.bg};color:${t.text};font-size:${t.fontSize}px;line-height:${t.lineHeight};padding:2px 0;">${joined}</section>`
    : joined;

  return { html, footnotes };
}

/* Compile lowered AST into clean target Markdown (for Juejin, CSDN, etc.) */
function renderInlineMarkdown(nodes, caps, footnotes, forClipboard = true, opts = {}) {
  return (nodes || []).map((n) => {
    switch (n.type) {
      case 'text': return n.value;
      case 'code': return `\`${n.value}\``;
      case 'bold': return `**${renderInlineMarkdown(n.children, caps, footnotes, forClipboard, opts)}**`;
      case 'italic': return `*${renderInlineMarkdown(n.children, caps, footnotes, forClipboard, opts)}*`;
      case 'strike': return `~~${renderInlineMarkdown(n.children, caps, footnotes, forClipboard, opts)}~~`;
      case 'link': {
        const href = sanitizeUrl(n.url);
        if (!href) return n.text;
        if (caps.linkMode === 'keep') return `[${n.text}](${href})`;
        if (caps.linkMode === 'footnote') {
          let idx = footnotes.findIndex((f) => f.href === href);
          if (idx === -1) {
            footnotes.push({ text: n.text, href });
            idx = footnotes.length - 1;
          }
          return `${n.text}[${idx + 1}]`;
        }
        return n.text;
      }
      case 'image': {
        const src = resolveImageUrl(n.url, opts);
        if (!src) return n.alt || '';
        if (forClipboard && isLocalAssetUrl(src)) {
          return `[本地图片：${localFileLabel(src)}${n.alt ? ` · ${n.alt}` : ''} — 请上传后替换]`;
        }
        return `![${n.alt}](${src})`;
      }
      default: return '';
    }
  }).join('');
}

function compileMarkdown(blocks, protocol, opts = {}) {
  const caps = protocol.capabilities || {};
  const forClipboard = Boolean(opts.forClipboard);
  const footnotes = [];
  const out = [];

  for (const b of blocks) {
    switch (b.type) {
      case 'heading':
        out.push(`${'#'.repeat(b.level)} ${renderInlineMarkdown(b.children, caps, footnotes, forClipboard, opts)}`);
        break;
      case 'paragraph':
        out.push(renderInlineMarkdown(b.children, caps, footnotes, forClipboard, opts));
        break;
      case 'blockquote':
        out.push(
          b.text
            .split('\n')
            .map((l) => `> ${renderInlineMarkdown(parseInline(l), caps, footnotes, forClipboard, opts)}`)
            .join('\n'),
        );
        break;
      case 'code':
        if (caps.codeMode === 'plain') {
          out.push(b.value);
        } else {
          out.push(`\`\`\`${b.lang || ''}\n${b.value}\n\`\`\``);
        }
        break;
      case 'list':
        out.push(b.items.map((it, idx) => `${b.ordered ? `${idx + 1}.` : '-'} ${renderInlineMarkdown(it, caps, footnotes, forClipboard, opts)}`).join('\n'));
        break;
      case 'table': {
        if (caps.tableMode === 'flatten') {
          out.push(flattenTableLines(b).map((l) => `- ${l}`).join('\n'));
        } else {
          const head = `| ${b.headers.map((c) => renderInlineMarkdown(c, caps, footnotes, forClipboard, opts)).join(' | ')} |`;
          const sep = `| ${b.headers.map(() => '---').join(' | ')} |`;
          const rows = b.rows.map((r) => `| ${r.map((c) => renderInlineMarkdown(c, caps, footnotes, forClipboard, opts)).join(' | ')} |`);
          out.push([head, sep, ...rows].join('\n'));
        }
        break;
      }
      case 'hr':
        out.push('---');
        break;
      case 'image': {
        const src = resolveImageUrl(b.url, opts);
        if (!src) break;
        if (forClipboard && isLocalAssetUrl(src)) {
          out.push(`[本地图片：${localFileLabel(src)}${b.alt ? ` · ${b.alt}` : ''} — 请上传后替换]`);
        } else {
          out.push(`![${b.alt}](${src})`);
        }
        break;
      }
      case 'image_placeholder': {
        const resolved = resolveLocalPlaceholder(b.placeholder, opts);
        if (resolved && !forClipboard && resolved.url) {
          out.push(`![${resolved.caption}](${resolved.url})`);
        } else if (resolved) {
          out.push(`[本地图片：${resolved.file}${resolved.caption ? ` · ${resolved.caption}` : ''} — 请上传后替换]`);
        } else {
          out.push(b.placeholder);
        }
        break;
      }
      default:
        break;
    }
  }

  if (caps.linkMode === 'footnote' && footnotes.length) {
    out.push('---\n\n**参考链接**\n\n' + footnotes.map((f, idx) => `[${idx + 1}] ${f.text}：${f.href}`).join('\n'));
  }

  return out.join('\n\n');
}

export function formatProtocolSummary(protocol) {
  if (!protocol) return '';
  const caps = protocol.capabilities || {};
  const tags = [protocol.verified ? '已实测' : '待实测'];
  if (caps.dropLeadingH1) tags.push('去重 H1');
  if (protocol.format === 'html') {
    if (!caps.allowSection) tags.push('无 section');
    if (!caps.allowFigure) tags.push('图注独立成段');
    if (caps.linkMode === 'footnote') tags.push('外链转脚注');
    else if (caps.linkMode === 'plain') tags.push('外链转纯文本');
    if (caps.tableMode === 'flatten') tags.push('表格降级列表');
  } else if (protocol.format === 'markdown') {
    tags.push('标准 Markdown');
  } else if (protocol.format === 'cards') {
    tags.push('3:4 分页卡片');
  } else if (protocol.format === 'thread') {
    tags.push(`${caps.maxWeightedChars || 280} 字自动切分`);
  }
  return `${protocol.name} · ${tags.join(' · ')}`;
}

function countAstLinks(blocks) {
  let count = 0;
  const walkInline = (nodes) => {
    for (const n of nodes || []) {
      if (n.type === 'link' && sanitizeUrl(n.url)) count += 1;
      else if (n.children) walkInline(n.children);
    }
  };
  for (const b of blocks || []) {
    if (b.children) walkInline(b.children);
    if (b.type === 'blockquote' && b.text) {
      for (const line of b.text.split('\n')) walkInline(parseInline(line));
    }
    if (b.type === 'list' && Array.isArray(b.items)) {
      for (const it of b.items) walkInline(it);
    }
    if (b.type === 'table') {
      for (const h of b.headers || []) walkInline(h);
      for (const row of b.rows || []) {
        for (const c of row || []) walkInline(c);
      }
    }
  }
  return count;
}

function countAstImages(blocks) {
  let count = 0;
  const walkInline = (nodes) => {
    for (const n of nodes || []) {
      if (n.type === 'image') count += 1;
      else if (n.children) walkInline(n.children);
    }
  };
  for (const b of blocks || []) {
    if (b.type === 'image' || b.type === 'image_placeholder') count += 1;
    else if (b.children) walkInline(b.children);
  }
  return count;
}

function collectAutoCorrections(ast, lowered, protocol, extra = {}) {
  const caps = protocol?.capabilities || {};
  const corrections = [];
  const droppedH1 = Boolean(caps.dropLeadingH1) && (ast?.length || 0) > (lowered?.length || 0);
  if (droppedH1) {
    corrections.push({
      rule: 'dropLeadingH1',
      label: '去重正文首行标题',
      count: 1,
      detail: '平台提供独立标题框，已移除正文首行 H1 避免标题重复',
    });
  }

  const linkCount = countAstLinks(lowered);
  const tableCount = (lowered || []).filter((b) => b.type === 'table').length;
  const codeCount = (lowered || []).filter((b) => b.type === 'code').length;
  const imageCount = countAstImages(lowered);
  const localImages = extra.localImages || 0;

  if (protocol?.format === 'html') {
    if (caps.styleMode === 'inline-rich') {
      corrections.push({
        rule: 'inlineStyle',
        label: '全内联样式固化',
        count: 1,
        detail: '已将字号、行高与色值写入每个标签内联 style，防止平台剥离 <style>',
      });
    }
    if (!caps.allowSection) {
      corrections.push({
        rule: 'stripSection',
        label: '扁平化外层容器',
        count: 1,
        detail: '已剥离 <section> 外壳，避免目标编辑器吞掉段落间距',
      });
    }
    if (!caps.allowFigure && imageCount > 0) {
      corrections.push({
        rule: 'flattenFigure',
        label: '图片与图注降级为独立段落',
        count: imageCount,
        detail: '已将 <figure>/<figcaption> 转为安全 <p><img> 与居中图注段落',
      });
    }
  }

  if (linkCount > 0) {
    if (caps.linkMode === 'footnote') {
      corrections.push({
        rule: 'linkFootnote',
        label: '外链自动转文末脚注',
        count: linkCount,
        detail: `已将 ${linkCount} 处外部链接编号并汇总到文末参考链接，防止平台直接清洗失效`,
      });
    } else if (caps.linkMode === 'plain') {
      corrections.push({
        rule: 'linkPlain',
        label: '外链净化为纯文本',
        count: linkCount,
        detail: `平台限制出站超链接，已将 ${linkCount} 处链接保留可读文本并移除 <a> 标签`,
      });
    }
  }

  if (tableCount > 0 && caps.tableMode === 'flatten') {
    corrections.push({
      rule: 'flattenTable',
      label: '表格展平为安全列表',
      count: tableCount,
      detail: `已将 ${tableCount} 个表格按「列头：内容」展平，防止富文本编辑器错位或丢失列`,
    });
  }

  if (codeCount > 0 && caps.codeMode === 'plain') {
    corrections.push({
      rule: 'plainCode',
      label: '代码块降级为纯文本段落',
      count: codeCount,
      detail: `已将 ${codeCount} 段代码转为保留换行的纯文本段落，防止 <pre> 被洗乱`,
    });
  }

  if (protocol?.format === 'cards' && Array.isArray(extra.cards)) {
    corrections.push({
      rule: 'splitCards',
      label: '3:4 图文卡片自动分页',
      count: extra.cards.length,
      detail: `已按单卡 ${caps.maxCardChars || 210} 字上限切分为 ${extra.cards.length} 张卡片`,
    });
  }

  if (protocol?.format === 'thread' && Array.isArray(extra.posts)) {
    corrections.push({
      rule: 'splitThread',
      label: 'Thread 加权字数自动切分',
      count: extra.posts.length,
      detail: `已按 ${caps.maxWeightedChars || 280} 加权字符上限切分为 ${extra.posts.length} 条串文`,
    });
  }

  if (localImages > 0) {
    corrections.push({
      rule: 'localImages',
      label: '本地配图防失效保护',
      count: localImages,
      detail: `含 ${localImages} 张本地图片：剪贴板复制已生成上传占位，桌面内置引擎将逐张自动上传`,
    });
  }

  return corrections;
}

/* Main entry: compile canonical AST for any declarative protocol */
export function compileForProtocol(ast, protocol, opts = {}) {
  const proto = protocol || { id: 'wechat', name: '微信公众号', format: 'html', capabilities: {} };
  const caps = proto.capabilities || {};
  const lowered = applyLeadingH1Pass(ast, Boolean(caps.dropLeadingH1));
  const localImages = countLocalImages(ast, opts);

  if (proto.format === 'cards') {
    const cards = renderXhsCards(ast, { ...opts, maxCardChars: caps.maxCardChars });
    return {
      format: 'cards',
      cards,
      previewHtml: renderXhsPreviewHtml(cards),
      copyHtml: null,
      copyText: renderXhsText(cards),
      localImages,
      corrections: collectAutoCorrections(ast, lowered, proto, { localImages, cards }),
      summary: formatProtocolSummary(proto),
    };
  }

  if (proto.format === 'thread') {
    const posts = renderXThread(lowered, { maxWeightedChars: caps.maxWeightedChars });
    return {
      format: 'thread',
      posts,
      previewHtml: renderXThreadPreviewHtml(posts, { maxWeightedChars: caps.maxWeightedChars }),
      copyHtml: null,
      copyText: renderXThreadText(posts),
      localImages,
      corrections: collectAutoCorrections(ast, lowered, proto, { localImages, posts }),
      summary: formatProtocolSummary(proto),
    };
  }

  if (proto.format === 'markdown') {
    const mdText = compileMarkdown(lowered, proto, { ...opts, forClipboard: true });
    const desktopMarkdown = compileMarkdown(lowered, proto, { ...opts, forClipboard: false });
    const previewRendered = compileHtml(lowered, { ...proto, capabilities: { ...caps, allowSection: false, styleMode: 'minimal' } }, { ...opts, forClipboard: false });
    return {
      format: 'markdown',
      markdown: mdText,
      desktopMarkdown,
      previewHtml: previewRendered.html,
      copyHtml: null,
      copyText: mdText,
      localImages,
      corrections: collectAutoCorrections(ast, lowered, proto, { localImages }),
      summary: formatProtocolSummary(proto),
    };
  }

  const previewRes = compileHtml(lowered, proto, { ...opts, forClipboard: false });
  const clipRes = compileHtml(lowered, proto, { ...opts, forClipboard: true });
  return {
    format: 'html',
    previewHtml: previewRes.html,
    copyHtml: clipRes.html,
    copyText: astToPlainText(lowered),
    footnotes: clipRes.footnotes,
    localImages,
    corrections: collectAutoCorrections(ast, lowered, proto, { localImages }),
    summary: formatProtocolSummary(proto),
  };
}

function countTagMatches(html, re) {
  const m = String(html || '').match(re);
  return m ? m.length : 0;
}

/**
 * Compare expected Acid Test HTML against HTML pasted back from a platform editor
 * after the platform's sanitizer ("洗稿") has run. Detects stripped/degraded tags
 * and styles, and derives concrete protocol capability updates.
 */
export function analyzeSanitizerDiff(expectedHtml, pastedHtml, currentProtocol = null) {
  const exp = String(expectedHtml || '');
  const got = String(pastedHtml || '');
  const caps = { ...(currentProtocol?.capabilities || {}) };

  const probes = [];
  const suggestedCapabilities = {};
  const suggestedQuirks = [];

  const addProbe = (key, label, expectedCount, actualCount, onStripped) => {
    if (expectedCount === 0) {
      probes.push({ key, label, expectedCount, actualCount, status: 'na', note: '基准稿未包含此元素' });
      return;
    }
    if (actualCount >= expectedCount) {
      probes.push({ key, label, expectedCount, actualCount, status: 'preserved', note: '平台完整保留' });
      return;
    }
    if (actualCount === 0) {
      const note = onStripped ? onStripped('stripped') : '已被平台剥离';
      probes.push({ key, label, expectedCount, actualCount, status: 'stripped', note });
      return;
    }
    const note = onStripped ? onStripped('degraded') : `部分保留（${actualCount}/${expectedCount}）`;
    probes.push({ key, label, expectedCount, actualCount, status: 'degraded', note });
  };

  // 1. <section>
  addProbe('section', '<section> 容器外壳', countTagMatches(exp, /<section\b/gi), countTagMatches(got, /<section\b/gi), () => {
    suggestedCapabilities.allowSection = false;
    suggestedQuirks.push('平台剥离 <section> 外壳，建议开启扁平化容器');
    return '平台剥离了 <section>，建议设 allowSection = false';
  });

  // 2. <figure> / <figcaption>
  addProbe('figure', '<figure> 图注容器', countTagMatches(exp, /<(?:figure|figcaption)\b/gi), countTagMatches(got, /<(?:figure|figcaption)\b/gi), () => {
    suggestedCapabilities.allowFigure = false;
    suggestedQuirks.push('平台不支持 <figure>/<figcaption>，图注需降级为独立居中段落');
    return '平台剥离了 <figure>/图注，建议设 allowFigure = false';
  });

  // 3. Inline style attributes
  const expStyles = countTagMatches(exp, /\bstyle\s*=\s*["'][^"']+["']/gi);
  const gotStyles = countTagMatches(got, /\bstyle\s*=\s*["'][^"']+["']/gi);
  if (expStyles > 0) {
    if (gotStyles === 0) {
      suggestedCapabilities.styleMode = 'none';
      suggestedQuirks.push('平台清洗了全部内联 style，仅保留语义标签');
      probes.push({ key: 'inlineStyle', label: '内联 style 样式', expectedCount: expStyles, actualCount: 0, status: 'stripped', note: '内联样式被全部清空，建议设 styleMode = none' });
    } else if (gotStyles < Math.ceil(expStyles * 0.45)) {
      suggestedCapabilities.styleMode = 'minimal';
      suggestedQuirks.push('平台仅保留少量基础内联样式，建议使用 minimal 模式');
      probes.push({ key: 'inlineStyle', label: '内联 style 样式', expectedCount: expStyles, actualCount: gotStyles, status: 'degraded', note: `内联样式大幅缩减（${gotStyles}/${expStyles}），建议设 styleMode = minimal` });
    } else {
      probes.push({ key: 'inlineStyle', label: '内联 style 样式', expectedCount: expStyles, actualCount: gotStyles, status: 'preserved', note: `保留度良好（${gotStyles}/${expStyles}）` });
    }
  }

  // 4. External <a> links
  const expLinks = countTagMatches(exp, /<a\b[^>]*\bhref\s*=\s*["']https?:\/\//gi);
  const gotLinks = countTagMatches(got, /<a\b[^>]*\bhref\s*=\s*["']https?:\/\//gi);
  addProbe('links', '外部 <a> 超链接', expLinks, gotLinks, (kind) => {
    const nextMode = caps.linkMode === 'plain' ? 'plain' : 'footnote';
    suggestedCapabilities.linkMode = nextMode;
    suggestedQuirks.push('平台剥离或限制外部超链接，建议外链转文末脚注或纯文本');
    return kind === 'stripped'
      ? `外链被完全移除，建议设 linkMode = ${nextMode}`
      : `部分外链被清洗，建议设 linkMode = ${nextMode}`;
  });

  // 5. <table>
  addProbe('table', '<table> 表格结构', countTagMatches(exp, /<table\b/gi), countTagMatches(got, /<table\b/gi), () => {
    suggestedCapabilities.tableMode = 'flatten';
    suggestedQuirks.push('平台不支持或破坏 <table>，建议自动展平为文本行');
    return '表格被平台破坏或移除，建议设 tableMode = flatten';
  });

  // 6. <pre> code blocks
  addProbe('code', '<pre> 代码块', countTagMatches(exp, /<pre\b/gi), countTagMatches(got, /<pre\b/gi), () => {
    suggestedCapabilities.codeMode = 'plain';
    suggestedQuirks.push('平台剥离 <pre> 代码块，建议降级为纯文本段落');
    return '代码块被剥离，建议设 codeMode = plain';
  });

  // 7. <h1> heading
  addProbe('heading1', '<h1> 一级标题', countTagMatches(exp, /<h1\b/gi), countTagMatches(got, /<h1\b/gi), () => {
    suggestedCapabilities.dropLeadingH1 = true;
    return '正文 <h1> 被降级或移除，建议开启 dropLeadingH1';
  });

  // 8. <blockquote>
  addProbe('blockquote', '<blockquote> 引用块', countTagMatches(exp, /<blockquote\b/gi), countTagMatches(got, /<blockquote\b/gi), () => {
    suggestedQuirks.push('平台剥离或改写了 <blockquote> 引用块');
    return '引用块被平台改写或移除';
  });

  const changedKeys = Object.keys(suggestedCapabilities).filter((k) => caps[k] !== suggestedCapabilities[k]);
  const summary = {
    preserved: probes.filter((p) => p.status === 'preserved').length,
    stripped: probes.filter((p) => p.status === 'stripped').length,
    degraded: probes.filter((p) => p.status === 'degraded').length,
  };

  return {
    probes,
    suggestedCapabilities,
    suggestedQuirks,
    changedKeys,
    summary,
  };
}

function stripMarkdownFences(md) {
  const lines = String(md || '').split('\n');
  const out = [];
  let fence = null;
  for (const line of lines) {
    const t = line.trim();
    if (fence) {
      if (new RegExp(`^${fence.char}{${fence.len},}\\s*$`).test(t)) fence = null;
      continue;
    }
    const m = t.match(/^(`{3,}|~{3,})([^\n]*)$/);
    if (m && !(m[1][0] === '`' && m[2].includes('`'))) {
      fence = { char: m[1][0], len: m[1].length };
      continue;
    }
    out.push(line);
  }
  return out.join('\n');
}

const LOCAL_LEAK_RE = /(\/api\/(articles|fixture)\/|https?:\/\/(127\.0\.0\.1|localhost|\[::1\]|0\.0\.0\.0)(:\d+)?\/api\/)/i;

/* Automated Conformance Checker — validates compiled output against protocol capability rules */
export function checkProtocolConformance(compiled, protocol) {
  const violations = [];
  const caps = protocol?.capabilities || {};

  if (compiled.format === 'html') {
    for (const [label, html] of [['previewHtml', compiled.previewHtml], ['copyHtml', compiled.copyHtml]]) {
      if (!html) {
        violations.push(`${label} is empty`);
        continue;
      }
      if (/<script\b/i.test(html)) violations.push(`${label} contains raw <script>`);
      if (/javascript:/i.test(html)) violations.push(`${label} contains javascript: URL`);
      if (/<style\b/i.test(html)) violations.push(`${label} contains forbidden <style> tag`);
      if (/style="[^"]*font-family:[^;"]*"[^;>]*;/.test(html)) violations.push(`${label} has truncated double-quote in style font-family`);
      if (caps.dropLeadingH1 && /<h1\b/i.test(html)) violations.push(`${label} violates dropLeadingH1 (found <h1>)`);
      if (!caps.allowSection && /<section\b/i.test(html)) violations.push(`${label} violates allowSection=false`);
      if (!caps.allowFigure && /<(figure|figcaption)\b/i.test(html)) violations.push(`${label} violates allowFigure=false`);
      if (caps.linkMode !== 'keep' && /<a\b/i.test(html)) violations.push(`${label} violates linkMode=${caps.linkMode} (found <a>)`);
      if (caps.tableMode === 'flatten' && /<table\b/i.test(html)) violations.push(`${label} violates tableMode=flatten (found <table>)`);
      if (caps.codeMode === 'plain' && /<pre\b/i.test(html)) violations.push(`${label} violates codeMode=plain (found <pre>)`);
    }
    if (LOCAL_LEAK_RE.test(compiled.copyHtml || '')) {
      violations.push('copyHtml leaked local asset URL');
    }
  } else if (compiled.format === 'markdown') {
    const md = compiled.copyText || '';
    const outsideFences = stripMarkdownFences(md);
    if (!md.trim()) violations.push('markdown output is empty');
    if (caps.dropLeadingH1 && /^#\s+/m.test(outsideFences)) violations.push('markdown violates dropLeadingH1');
    if (LOCAL_LEAK_RE.test(md)) violations.push('markdown copyText leaked local asset URL');
    if (/javascript:/i.test(outsideFences)) violations.push('markdown contains javascript: URL');
  } else if (compiled.format === 'cards') {
    if (!Array.isArray(compiled.cards) || compiled.cards.length < 2) violations.push('cards output expected cover + body cards');
    if (/<script\b/i.test(compiled.previewHtml || '')) violations.push('cards previewHtml contains raw <script>');
    if (LOCAL_LEAK_RE.test(compiled.copyText || '')) violations.push('cards copyText leaked local asset URL');
  } else if (compiled.format === 'thread') {
    const maxW = caps.maxWeightedChars || 280;
    if (!Array.isArray(compiled.posts) || !compiled.posts.length) violations.push('thread output is empty');
    if (/<script\b/i.test(compiled.previewHtml || '')) violations.push('thread previewHtml contains raw <script>');
    if (LOCAL_LEAK_RE.test(compiled.copyText || '')) violations.push('thread copyText leaked local asset URL');
    for (const p of compiled.posts || []) {
      const w = xWeightedLength(p.text);
      if (w > maxW) violations.push(`thread post ${p.index} exceeds ${maxW} weighted chars (${w})`);
    }
  }

  return { ok: violations.length === 0, violations };
}
