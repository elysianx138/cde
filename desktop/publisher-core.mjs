// Pure, zero-dependency core helpers for CDE Desktop's built-in multi-platform
// publisher. Kept Electron-free so `npm test` can thoroughly verify protocol
// validation, login detection, token redirects, and DOM filler script generation.

import fs from 'node:fs';
import path from 'node:path';

export const DESKTOP_PARTITION = 'persist:cde-platforms';
export const VALID_PASTE_MODES = new Set(['html', 'markdown']);
export const ALLOWED_IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif']);

function isSafePathSegment(seg) {
  if (!seg || seg === '.' || seg === '..' || seg.startsWith('.')) return false;
  if (seg.includes('/') || seg.includes('\\') || seg.includes('\0')) return false;
  return true;
}

function splitSafeRelSegments(relPath) {
  const raw = String(relPath || '').trim();
  if (!raw || raw.includes('\\') || raw.includes('\0') || raw.startsWith('/') || raw.endsWith('/')) return null;
  const segs = raw.split('/');
  if (!segs.every(isSafePathSegment)) return null;
  return segs;
}

function safeResolveUnder(rootDir, ...segments) {
  if (!rootDir) return null;
  const root = path.resolve(rootDir);
  const target = path.resolve(root, ...segments);
  const prefix = root.endsWith(path.sep) ? root : root + path.sep;
  if (target !== root && !target.startsWith(prefix)) return null;
  return target;
}

function unescapeHtmlAttr(raw) {
  return String(raw || '')
    .replaceAll('&amp;', '&')
    .replaceAll('&quot;', '"')
    .replaceAll('&#39;', "'")
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>');
}

/**
 * Safely resolve a CDE local asset URL (`/api/articles/:slug/asset/:file` or
 * `/api/fixture/asset/:file`) to an absolute raster image path inside
 * `articlesDir` or `fixturesDir`. Supports nested Vault folders and loose `.md`
 * files while blocking path traversal and non-raster files.
 */
export function resolveLocalAssetFilePath(localUrl, { articlesDir = '', fixturesDir = '' } = {}) {
  let raw = String(localUrl || '').trim();
  if (!raw) return null;
  raw = raw.split(/[?#]/)[0];

  const artMatch = raw.match(/^\/api\/articles\/([^/]+)\/asset\/(.+)$/);
  if (artMatch) {
    let slug;
    let file;
    try {
      slug = decodeURIComponent(artMatch[1]);
      file = decodeURIComponent(artMatch[2]);
    } catch {
      return null;
    }
    const slugSegs = splitSafeRelSegments(slug);
    const fileSegs = splitSafeRelSegments(file);
    if (!slugSegs || !fileSegs) return null;
    if (!ALLOWED_IMAGE_EXTS.has(path.extname(fileSegs[fileSegs.length - 1]).toLowerCase())) return null;
    const baseSegs = slugSegs[slugSegs.length - 1].toLowerCase().endsWith('.md')
      ? slugSegs.slice(0, -1)
      : slugSegs;
    return safeResolveUnder(articlesDir, ...baseSegs, ...fileSegs);
  }

  const fixMatch = raw.match(/^\/api\/fixture\/asset\/([^/]+)$/);
  if (fixMatch) {
    let file;
    try {
      file = decodeURIComponent(fixMatch[1]);
    } catch {
      return null;
    }
    if (!isSafePathSegment(file)) return null;
    if (!ALLOWED_IMAGE_EXTS.has(path.extname(file).toLowerCase())) return null;
    return safeResolveUnder(fixturesDir, file);
  }

  return null;
}

const LOCAL_HTML_IMG_RE = new RegExp(
  [
    '<figure\\b[^>]*>\\s*<img\\b[^>]*\\bsrc="(\\/api\\/(?:articles\\/[^"\'\\s]+\\/asset\\/[^"\'\\s]+|fixture\\/asset\\/[^"\'\\s]+))"[^>]*>\\s*(?:<figcaption\\b[^>]*>([\\s\\S]*?)<\\/figcaption>)?\\s*<\\/figure>',
    '<p\\b[^>]*>\\s*<img\\b[^>]*\\bsrc="(\\/api\\/(?:articles\\/[^"\'\\s]+\\/asset\\/[^"\'\\s]+|fixture\\/asset\\/[^"\'\\s]+))"[^>]*>\\s*<\\/p>',
    '<img\\b[^>]*\\bsrc="(\\/api\\/(?:articles\\/[^"\'\\s]+\\/asset\\/[^"\'\\s]+|fixture\\/asset\\/[^"\'\\s]+))"[^>]*>',
  ].join('|'),
  'gi',
);

/**
 * Split protocol-compiled HTML into alternating HTML & local-image segments
 * so Desktop Publisher can paste prose and natively paste each local image
 * (`clipboard.writeImage`) in order. Preserves outer `<section ...>` wrapper
 * on each HTML chunk and leaves public `https://` images untouched.
 */
export function splitHtmlIntoSegments(html) {
  const source = String(html || '');
  if (!source.trim()) return [];

  let openTag = '';
  let closeTag = '';
  let inner = source;
  const trimmed = source.trim();
  const secMatch = trimmed.match(/^(<section\b[^>]*>)([\s\S]*)(<\/section>)$/i);
  if (secMatch) {
    openTag = secMatch[1];
    inner = secMatch[2];
    closeTag = secMatch[3];
  }

  const wrap = (chunk) => (openTag ? `${openTag}${chunk}${closeTag}` : chunk);

  // Normalize inline local <img> inside <p ...>...</p> into separate balanced <p> blocks
  // so splitting never leaves unclosed <p> or orphan </p> tags.
  inner = inner.replace(
    /(<p\b[^>]*>)([\s\S]*?)(<\/p>)/gi,
    (full, pOpen, pBody, pClose) => {
      if (!/\/api\/(?:articles\/|fixture\/asset\/)/i.test(pBody)) return full;
      const parts = pBody.split(/(<img\b[^>]*\bsrc="\/api\/(?:articles\/[^"'\s]+\/asset\/[^"'\s]+|fixture\/asset\/[^"'\s]+)"[^>]*>)/gi);
      if (parts.length <= 1) return full;
      return parts
        .map((part) => {
          const trimmedPart = part.trim();
          if (!trimmedPart) return '';
          return `${pOpen}${trimmedPart}${pClose}`;
        })
        .filter(Boolean)
        .join('\n');
    },
  );

  LOCAL_HTML_IMG_RE.lastIndex = 0;
  const segments = [];
  let cursor = 0;
  let foundLocal = false;
  let match;

  while ((match = LOCAL_HTML_IMG_RE.exec(inner)) !== null) {
    foundLocal = true;
    const before = inner.slice(cursor, match.index).trim();
    if (before) {
      segments.push({ type: 'html', html: wrap(before) });
    }
    const rawUrl = match[1] || match[3] || match[4] || '';
    const captionHtml = match[2] ? match[2].trim() : '';
    const url = unescapeHtmlAttr(rawUrl);
    segments.push({ type: 'image', url });
    if (captionHtml) {
      segments.push({
        type: 'html',
        html: wrap(`<p style="text-align:center;font-size:12px;color:#888888;margin:4px 0 16px;">${captionHtml}</p>`),
      });
    }
    cursor = match.index + match[0].length;
  }

  if (!foundLocal) {
    return [{ type: 'html', html: source }];
  }

  const after = inner.slice(cursor).trim();
  if (after) {
    segments.push({ type: 'html', html: wrap(after) });
  }
  return segments;
}

const LOCAL_MD_IMG_RE = /!\[([^\]]*)\]\((\/api\/(?:articles\/[^)\s]+\/asset\/[^)\s]+|fixture\/asset\/[^)\s]+))\)/g;

/**
 * Split protocol-compiled Markdown into alternating Markdown & local-image
 * segments for Markdown platforms (Juejin, CSDN). Public `https://` images
 * and fenced code blocks remain untouched inside Markdown segments.
 */
export function splitMarkdownIntoSegments(markdown) {
  const source = String(markdown || '');
  if (!source.trim()) return [];

  const lines = source.split('\n');
  const segments = [];
  let buf = [];
  let fence = null;
  let foundLocal = false;

  const flushBuf = () => {
    const text = buf.join('\n').trim();
    buf = [];
    if (text) segments.push({ type: 'markdown', text });
  };

  for (const line of lines) {
    const t = line.trim();
    if (fence) {
      buf.push(line);
      if (new RegExp(`^${fence.char}{${fence.len},}\\s*$`).test(t)) fence = null;
      continue;
    }
    const fm = t.match(/^(`{3,}|~{3,})([^\n]*)$/);
    if (fm && !(fm[1][0] === '`' && fm[2].includes('`'))) {
      fence = { char: fm[1][0], len: fm[1].length };
      buf.push(line);
      continue;
    }

    LOCAL_MD_IMG_RE.lastIndex = 0;
    if (!LOCAL_MD_IMG_RE.test(line)) {
      buf.push(line);
      continue;
    }

    LOCAL_MD_IMG_RE.lastIndex = 0;
    let cursor = 0;
    let match;
    while ((match = LOCAL_MD_IMG_RE.exec(line)) !== null) {
      foundLocal = true;
      const before = line.slice(cursor, match.index);
      if (before.trim()) buf.push(before.trimEnd());
      flushBuf();
      segments.push({ type: 'image', url: match[2], alt: match[1] || '' });
      cursor = match.index + match[0].length;
    }
    const after = line.slice(cursor);
    if (after.trim()) buf.push(after.trimStart());
  }

  if (!foundLocal) {
    return [{ type: 'markdown', text: source }];
  }

  flushBuf();
  return segments;
}

export function isLoopbackHostname(hostname) {
  const h = String(hostname || '').trim().toLowerCase().replace(/^\[|\]$/g, '').replace(/\.+$/, '');
  if (!h) return false;
  if (h === 'localhost' || h.endsWith('.localhost')) return true;
  if (h === '::1' || h === '::' || h === '0.0.0.0' || h === '0:0:0:0:0:0:0:1' || h === '0:0:0:0:0:0:0:0') return true;
  if (/^127(?:\.\d{1,3}){3}$/.test(h)) return true;
  if (/^::ffff:(?:7f[0-9a-f]{2}:[0-9a-f]{1,4}|0:0|127\.\d{1,3}\.\d{1,3}\.\d{1,3}|0\.0\.0\.0)$/.test(h)) return true;
  return false;
}

export function isSafeHttpsUrl(rawUrl) {
  const s = String(rawUrl || '').trim();
  if (!s) return false;
  try {
    const u = new URL(s);
    return u.protocol === 'https:' && !isLoopbackHostname(u.hostname);
  } catch {
    return false;
  }
}

export function isSafePlatformNavUrl(rawUrl) {
  const s = String(rawUrl || '').trim();
  if (!s) return false;
  try {
    const u = new URL(s);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
    return !isLoopbackHostname(u.hostname);
  } catch {
    return false;
  }
}

export function validateDesktopConfig(cfg) {
  const errors = [];
  if (!cfg || typeof cfg !== 'object') {
    return { ok: false, errors: ['desktop config must be an object'] };
  }
  if (!isSafeHttpsUrl(cfg.loginUrl)) errors.push('desktop.loginUrl must be a valid public https:// URL');
  if (!isSafeHttpsUrl(cfg.publishUrl)) errors.push('desktop.publishUrl must be a valid public https:// URL');
  if (!VALID_PASTE_MODES.has(cfg.pasteMode)) errors.push(`invalid desktop.pasteMode: ${cfg.pasteMode}`);
  if (!Array.isArray(cfg.titleSelectors) || !cfg.titleSelectors.length || !cfg.titleSelectors.every((s) => typeof s === 'string' && s.trim())) {
    errors.push('desktop.titleSelectors must be a non-empty array of CSS selectors');
  }
  if (!Array.isArray(cfg.bodySelectors) || !cfg.bodySelectors.length || !cfg.bodySelectors.every((s) => typeof s === 'string' && s.trim())) {
    errors.push('desktop.bodySelectors must be a non-empty array of CSS selectors');
  }
  if (cfg.cookieDomains !== undefined) {
    if (!Array.isArray(cfg.cookieDomains) || !cfg.cookieDomains.every((d) => typeof d === 'string' && d.trim())) {
      errors.push('desktop.cookieDomains must be an array of domain strings');
    }
  }
  if (cfg.authCookies !== undefined) {
    if (!Array.isArray(cfg.authCookies) || !cfg.authCookies.every((n) => typeof n === 'string' && n.trim())) {
      errors.push('desktop.authCookies must be an array of cookie name strings');
    }
  }
  if (cfg.loginUrlHints !== undefined) {
    if (!Array.isArray(cfg.loginUrlHints) || !cfg.loginUrlHints.every((h) => typeof h === 'string' && h.trim())) {
      errors.push('desktop.loginUrlHints must be an array of strings');
    }
  }
  if (cfg.tokenRedirectTemplate !== undefined) {
    const tpl = String(cfg.tokenRedirectTemplate || '');
    if (!tpl.includes('{token}') || !isSafeHttpsUrl(tpl.replace('{token}', 'test'))) {
      errors.push('desktop.tokenRedirectTemplate must be a valid public https:// template containing {token}');
    }
  }
  return { ok: errors.length === 0, errors };
}

export function loadDesktopProtocols(protocolsDir) {
  const map = new Map();
  if (!protocolsDir || !fs.existsSync(protocolsDir)) return map;
  const files = fs.readdirSync(protocolsDir).filter((f) => f.endsWith('.json')).sort();
  for (const file of files) {
    try {
      const proto = JSON.parse(fs.readFileSync(path.join(protocolsDir, file), 'utf8'));
      if (!proto || typeof proto.id !== 'string' || !proto.desktop) continue;
      if (Array.isArray(proto.delivery) && !proto.delivery.includes('desktop')) continue;
      const check = validateDesktopConfig(proto.desktop);
      if (!check.ok) continue;
      map.set(proto.id, {
        id: proto.id,
        name: proto.name || proto.id,
        format: proto.format || 'html',
        desktop: proto.desktop,
      });
    } catch {
      // Skip unreadable protocol JSON safely.
    }
  }
  return map;
}

export function resolveWechatTokenRedirect(currentUrl, template) {
  if (!template || !currentUrl) return null;
  try {
    const u = new URL(currentUrl);
    const tplUrl = new URL(template.replace('{token}', 'test'));
    if (u.protocol !== 'https:' || u.hostname.toLowerCase() !== tplUrl.hostname.toLowerCase()) {
      return null;
    }
    // Already inside the WeChat article editor
    if (u.pathname.includes('/cgi-bin/appmsg') && u.searchParams.get('action') === 'edit') {
      return null;
    }
    const token = u.searchParams.get('token');
    if (!token || !/^[A-Za-z0-9_-]{4,64}$/.test(token)) return null;
    return template.replace('{token}', encodeURIComponent(token));
  } catch {
    return null;
  }
}

export function isLoginUrl(currentUrl, desktopCfg) {
  const raw = String(currentUrl || '').trim();
  if (!raw || raw === 'about:blank') return false;
  const lower = raw.toLowerCase();

  // Token-based portals (e.g. WeChat MP) without a valid token are on their login landing page.
  if (desktopCfg?.tokenRedirectTemplate) {
    try {
      const u = new URL(raw);
      const token = u.searchParams.get('token');
      if (!token || !/^[A-Za-z0-9_-]{4,64}$/.test(token)) return true;
    } catch {
      return true;
    }
  }

  const hints = Array.isArray(desktopCfg?.loginUrlHints) ? desktopCfg.loginUrlHints : [];
  for (const hint of hints) {
    if (hint && lower.includes(String(hint).toLowerCase())) {
      return true;
    }
  }
  return false;
}

/**
 * Check for known authenticated session cookies (not generic anonymous visitor
 * tracking cookies like BAIDUID/d_c0/ttwid). Returns false unless an auth
 * cookie declared in `desktop.authCookies` is present for the platform's domains.
 */
export function hasSessionCookie(cookies, desktopCfg) {
  if (!Array.isArray(cookies) || !cookies.length) return false;
  const authNames = Array.isArray(desktopCfg?.authCookies)
    ? new Set(desktopCfg.authCookies.map((n) => String(n).trim().toLowerCase()).filter(Boolean))
    : null;
  if (!authNames || authNames.size === 0) return false;

  const domains = (Array.isArray(desktopCfg?.cookieDomains) && desktopCfg.cookieDomains.length
    ? desktopCfg.cookieDomains
    : (() => {
        try {
          return [new URL(desktopCfg.publishUrl).hostname];
        } catch {
          return [];
        }
      })()
  ).map((d) => String(d).toLowerCase().replace(/^\./, ''));

  if (!domains.length) return false;

  return cookies.some((c) => {
    if (!c || !c.name || !c.value) return false;
    if (!authNames.has(String(c.name).trim().toLowerCase())) return false;
    const host = String(c.domain || '').toLowerCase().replace(/^\./, '');
    if (!host) return false;
    return domains.some((d) => host === d || host.endsWith(`.${d}`) || d.endsWith(`.${host}`));
  });
}

export function sanitizeChromeUserAgent(ua) {
  return String(ua || '')
    .replace(/\s+Electron\/[\d.]+/gi, '')
    .replace(/\s+@elysianx\/cde-desktop\/[\d.\w-]+/gi, '')
    .replace(/\s+CDE\/[\d.\w-]+/gi, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

/**
 * Generate a safe page-world script checking whether title or body editors are mounted.
 */
export function buildEditorCheckScript(titleSelectors, bodySelectors) {
  const tSels = JSON.stringify(Array.isArray(titleSelectors) ? titleSelectors : []);
  const bSels = JSON.stringify(Array.isArray(bodySelectors) ? bodySelectors : []);
  return `(() => {
    const isVis = (el) => {
      if (!el) return false;
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    };
    const findFirst = (sels) => {
      for (const s of sels) {
        try {
          const list = document.querySelectorAll(s);
          for (const el of list) {
            if (isVis(el)) return el;
          }
        } catch {}
      }
      return null;
    };
    const titleEl = findFirst(${tSels});
    let bodyEl = null;
    for (const s of ${bSels}) {
      try {
        const list = Array.from(document.querySelectorAll(s)).filter((el) => {
          if (!isVis(el)) return false;
          if (titleEl && (el === titleEl || el.contains(titleEl) || titleEl.contains(el))) return false;
          return true;
        });
        if (list.length) {
          bodyEl = list[list.length - 1];
          break;
        }
      } catch {}
    }
    return { hasTitle: Boolean(titleEl), hasBody: Boolean(bodyEl) };
  })()`;
}

/**
 * Generate a safe page-world script to fill the article title into input/textarea/contenteditable.
 */
export function buildFillTitleScript(title, titleSelectors) {
  const safeTitle = JSON.stringify(String(title || ''));
  const tSels = JSON.stringify(Array.isArray(titleSelectors) ? titleSelectors : []);
  return `(() => {
    const value = ${safeTitle};
    const isVis = (el) => {
      if (!el) return false;
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    };
    let target = null;
    for (const s of ${tSels}) {
      try {
        for (const el of document.querySelectorAll(s)) {
          if (isVis(el)) { target = el; break; }
        }
        if (target) break;
      } catch {}
    }
    if (!target) return { ok: false, reason: 'title-not-found' };
    target.focus();
    const tag = target.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA') {
      const proto = tag === 'INPUT' ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
      if (setter) setter.call(target, value);
      else target.value = value;
      target.dispatchEvent(new Event('input', { bubbles: true }));
      target.dispatchEvent(new Event('change', { bubbles: true }));
      return { ok: true, tag };
    }
    if (target.isContentEditable) {
      target.textContent = value;
      target.dispatchEvent(new Event('input', { bubbles: true }));
      return { ok: true, tag: 'CONTENTEDITABLE' };
    }
    return { ok: false, reason: 'unsupported-title-tag' };
  })()`;
}

/**
 * Generate a safe page-world script to focus the body editor (avoiding any title editor!)
 * or populate CodeMirror directly when `directMarkdown` is provided.
 */
export function buildFocusBodyScript(bodySelectors, titleSelectors, { directMarkdown = '' } = {}) {
  const bSels = JSON.stringify(Array.isArray(bodySelectors) ? bodySelectors : []);
  const tSels = JSON.stringify(Array.isArray(titleSelectors) ? titleSelectors : []);
  const md = JSON.stringify(String(directMarkdown || ''));
  return `(() => {
    const directMd = ${md};
    const isVis = (el) => {
      if (!el) return false;
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    };
    let titleEl = null;
    for (const s of ${tSels}) {
      try {
        for (const el of document.querySelectorAll(s)) {
          if (isVis(el)) { titleEl = el; break; }
        }
        if (titleEl) break;
      } catch {}
    }

    let bodyEl = null;
    for (const s of ${bSels}) {
      try {
        const candidates = Array.from(document.querySelectorAll(s)).filter((el) => {
          if (!isVis(el)) return false;
          if (titleEl && (el === titleEl || el.contains(titleEl) || titleEl.contains(el))) return false;
          return true;
        });
        if (!candidates.length) continue;
        // Prefer body-like candidate when multiple ProseMirror/contenteditable nodes exist
        const byHint = candidates.find((el) => {
          const ph = (el.getAttribute('data-placeholder') || el.getAttribute('placeholder') || el.textContent || '').trim();
          return ph.includes('正文') || ph.includes('从这里开始') || ph.includes('内容');
        });
        bodyEl = byHint || candidates[candidates.length - 1];
        break;
      } catch {}
    }

    if (!bodyEl) return { ok: false, reason: 'body-not-found' };

    if (directMd && bodyEl.CodeMirror && typeof bodyEl.CodeMirror.setValue === 'function') {
      bodyEl.CodeMirror.setValue(directMd);
      bodyEl.CodeMirror.focus?.();
      return { ok: true, mode: 'codemirror' };
    }

    if (bodyEl.tagName === 'IFRAME') {
      try {
        const doc = bodyEl.contentDocument;
        const win = bodyEl.contentWindow;
        if (doc && doc.body) {
          win?.focus();
          doc.body.focus();
          const range = doc.createRange();
          range.selectNodeContents(doc.body);
          range.collapse(false);
          const sel = win?.getSelection();
          if (sel) { sel.removeAllRanges(); sel.addRange(range); }
          return { ok: true, mode: 'iframe-paste' };
        }
      } catch {
        return { ok: false, reason: 'iframe-access-denied' };
      }
    }

    if (bodyEl.tagName === 'TEXTAREA' || bodyEl.tagName === 'INPUT') {
      bodyEl.focus();
      if (typeof bodyEl.select === 'function') bodyEl.select();
      return { ok: true, mode: 'paste' };
    }

    bodyEl.click?.();
    bodyEl.focus();
    try {
      const range = document.createRange();
      range.selectNodeContents(bodyEl);
      range.collapse(false);
      const sel = window.getSelection();
      if (sel) { sel.removeAllRanges(); sel.addRange(range); }
    } catch {}
    return { ok: true, mode: 'paste' };
  })()`;
}
