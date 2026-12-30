/* CDE YAML Frontmatter Parser & Serializer (powered by js-yaml via vendor/oss-kit.js)
 * Stores editorial workflow status (`draft` | `ready` | `archived`) and
 * multi-platform distribution ledger (`published: { wechat: '2026-12-30' }`)
 * directly inside standard Obsidian-compatible Markdown YAML Frontmatter.
 */

import { dumpYaml, loadYaml } from './vendor/oss-kit.js';

export const VALID_ARTICLE_STATUSES = new Set(['draft', 'ready', 'archived']);

export function normalizeArticleStatus(raw) {
  const s = String(raw || '').trim().toLowerCase();
  if (s === 'ready') return 'ready';
  if (s === 'archived' || s === 'published') return 'archived';
  return 'draft';
}

const FM_RE = /^---\r?\n(?:---(?:\r?\n|$)|([\s\S]*?)\r?\n---(?:\r?\n|$))/;
const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function normalizePublishedMap(raw) {
  const out = {};
  if (!raw) return out;
  if (Array.isArray(raw)) {
    for (const item of raw) {
      const pid = String(item || '').trim().toLowerCase();
      if (pid && !UNSAFE_KEYS.has(pid) && /^[a-z0-9_-]{1,32}$/.test(pid)) out[pid] = 'true';
    }
    return out;
  }
  if (typeof raw === 'object') {
    for (const [k, v] of Object.entries(raw)) {
      const pid = String(k || '').trim().toLowerCase();
      if (!pid || UNSAFE_KEYS.has(pid) || !/^[a-z0-9_-]{1,32}$/.test(pid)) continue;
      if (v !== null && v !== undefined && v !== false && String(v).trim() !== '') {
        out[pid] = String(v).trim();
      }
    }
  }
  return out;
}

/**
 * Parse standard YAML Frontmatter from Markdown text using js-yaml.
 * Preserves unknown user properties (e.g. Obsidian tags/aliases/nested objects).
 */
export function parseFrontmatter(raw) {
  const text = String(raw ?? '');
  const match = text.match(FM_RE);
  if (!match) {
    return {
      hasFrontmatter: false,
      meta: { title: '', status: 'draft', published: {} },
      extra: {},
      body: text,
    };
  }

  const body = text.slice(match[0].length).replace(/^\r?\n/, '');
  let doc = {};
  if (match[1] && match[1].trim()) {
    try {
      const parsed = loadYaml(match[1]);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        doc = parsed;
      }
    } catch {
      doc = {};
    }
  }

  const meta = {
    title: doc.title !== undefined && doc.title !== null ? String(doc.title).trim() : '',
    status: normalizeArticleStatus(doc.status),
    published: normalizePublishedMap(doc.published),
  };

  const extra = {};
  for (const [k, v] of Object.entries(doc)) {
    if (k === 'title' || k === 'status' || k === 'published' || UNSAFE_KEYS.has(k)) continue;
    extra[k] = v;
  }

  return {
    hasFrontmatter: true,
    meta,
    extra,
    body,
  };
}

/**
 * Strip YAML Frontmatter block and return clean Markdown prose body.
 */
export function stripFrontmatter(raw) {
  return parseFrontmatter(raw).body;
}

/**
 * Update managed Frontmatter fields (`title`, `status`, `published`) while
 * preserving any existing custom YAML properties (tags, aliases, nested maps).
 */
export function serializeFrontmatter(rawOrBody, updates = {}, existingSource = null) {
  const parsedSource = existingSource !== null ? parseFrontmatter(existingSource) : parseFrontmatter(rawOrBody);
  const body = existingSource !== null ? stripFrontmatter(rawOrBody) : parsedSource.body;

  const nextTitle = updates.title !== undefined ? String(updates.title || '').trim() : parsedSource.meta.title;
  const nextStatus = updates.status !== undefined
    ? normalizeArticleStatus(updates.status)
    : parsedSource.meta.status;

  const nextPublished = { ...(parsedSource.meta.published || {}) };
  if (updates.published && typeof updates.published === 'object') {
    for (const [k, v] of Object.entries(updates.published)) {
      const pid = String(k || '').trim().toLowerCase();
      if (!pid || UNSAFE_KEYS.has(pid) || !/^[a-z0-9_-]{1,32}$/.test(pid)) continue;
      if (v) nextPublished[pid] = String(v).trim();
      else delete nextPublished[pid];
    }
  }

  const outObj = {};
  if (nextTitle) outObj.title = nextTitle;
  outObj.status = nextStatus;

  const pubEntries = Object.entries(nextPublished).sort(([a], [b]) => a.localeCompare(b));
  if (pubEntries.length) {
    const sortedPub = {};
    for (const [pid, dateStr] of pubEntries) sortedPub[pid] = dateStr;
    outObj.published = sortedPub;
  }

  for (const [k, v] of Object.entries(parsedSource.extra || {})) {
    if (k === 'title' || k === 'status' || k === 'published' || UNSAFE_KEYS.has(k)) continue;
    outObj[k] = v;
  }

  const header = dumpYaml(outObj).trimEnd();
  const cleanBody = body.replace(/^\r?\n/, '');
  return cleanBody ? `---\n${header}\n---\n\n${cleanBody}` : `---\n${header}\n---\n`;
}
