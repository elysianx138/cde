/* CDE Zero-Dependency YAML Frontmatter Parser & Serializer
 * Stores editorial workflow status (`draft` | `ready` | `archived`) and
 * multi-platform distribution ledger (`published: { wechat: '2026-12-30' }`)
 * directly inside standard Obsidian-compatible Markdown YAML Frontmatter.
 */

export const VALID_ARTICLE_STATUSES = new Set(['draft', 'ready', 'archived']);

export function normalizeArticleStatus(raw) {
  const s = String(raw || '').trim().toLowerCase();
  if (s === 'ready') return 'ready';
  if (s === 'archived' || s === 'published') return 'archived';
  return 'draft';
}

function unquoteYaml(raw) {
  const s = String(raw || '').trim();
  if (!s) return '';
  if (s.length >= 2 && ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'")))) {
    const inner = s.slice(1, -1);
    return s.startsWith('"')
      ? inner.replace(/\\"/g, '"').replace(/\\\\/g, '\\')
      : inner.replace(/''/g, "'");
  }
  return s;
}

function formatYamlScalar(val) {
  const s = String(val ?? '').replace(/\r?\n/g, ' ').trim();
  if (!s) return '""';
  if (/[:#\[\]{},&*?|>!%@`"'\\]/.test(s) || /^-/.test(s) || /^\s|\s$/.test(s) || /^(true|false|null|~|\d+(\.\d+)?)$/i.test(s)) {
    return `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
  }
  return s;
}

const FM_RE = /^---\r?\n(?:---(?:\r?\n|$)|([\s\S]*?)\r?\n---(?:\r?\n|$))/;

/**
 * Parse standard YAML Frontmatter from Markdown text.
 * Preserves unknown user properties (e.g. Obsidian tags/aliases/date) verbatim.
 */
export function parseFrontmatter(raw) {
  const text = String(raw ?? '');
  const match = text.match(FM_RE);
  if (!match) {
    return {
      hasFrontmatter: false,
      meta: { title: '', status: 'draft', published: {} },
      extraLines: [],
      body: text,
    };
  }

  const headerLines = match[1] ? match[1].split(/\r?\n/) : [];
  const body = text.slice(match[0].length).replace(/^\r?\n/, '');
  const meta = { title: '', status: 'draft', published: {} };
  const extraLines = [];

  let inPublished = false;
  for (let i = 0; i < headerLines.length; i += 1) {
    const line = headerLines[i];
    if (inPublished) {
      const sub = line.match(/^\s{2,}([a-zA-Z0-9_-]+)\s*:\s*(.*)$/);
      if (sub) {
        const pid = sub[1].trim().toLowerCase();
        const val = unquoteYaml(sub[2]);
        if (pid && val) meta.published[pid] = val;
        continue;
      }
      const listItem = line.match(/^\s{2,}-\s+(.*)$/);
      if (listItem) {
        const pid = unquoteYaml(listItem[1]).toLowerCase();
        if (pid && /^[a-z0-9_-]{1,32}$/.test(pid)) meta.published[pid] = 'true';
        continue;
      }
      if (/^\s*$/.test(line)) continue;
      inPublished = false;
    }

    const kv = line.match(/^([a-zA-Z0-9_-]+)\s*:\s*(.*)$/);
    if (!kv) {
      extraLines.push(line);
      continue;
    }
    const key = kv[1].trim();
    const val = kv[2].trim();

    if (key === 'title') {
      meta.title = unquoteYaml(val);
    } else if (key === 'status') {
      meta.status = normalizeArticleStatus(unquoteYaml(val));
    } else if (key === 'published') {
      if (!val || val === '{}') {
        inPublished = true;
      } else {
        // Inline fallback: published: [wechat, zhihu]
        const arr = val.match(/^\[(.*)\]$/);
        if (arr) {
          for (const item of arr[1].split(',')) {
            const pid = unquoteYaml(item).toLowerCase();
            if (pid) meta.published[pid] = 'true';
          }
        }
      }
    } else {
      extraLines.push(line);
    }
  }

  return {
    hasFrontmatter: true,
    meta,
    extraLines,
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
 * preserving any existing custom YAML properties (tags, aliases, etc.).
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
      if (!pid || !/^[a-z0-9_-]{1,32}$/.test(pid)) continue;
      if (v) nextPublished[pid] = String(v).trim();
      else delete nextPublished[pid];
    }
  }

  const lines = [];
  if (nextTitle) lines.push(`title: ${formatYamlScalar(nextTitle)}`);
  lines.push(`status: ${nextStatus}`);

  const pubEntries = Object.entries(nextPublished).sort(([a], [b]) => a.localeCompare(b));
  if (pubEntries.length) {
    lines.push('published:');
    for (const [pid, dateStr] of pubEntries) {
      lines.push(`  ${pid}: ${formatYamlScalar(dateStr)}`);
    }
  }

  for (const extra of parsedSource.extraLines) {
    if (extra !== undefined) lines.push(extra);
  }

  const cleanBody = body.replace(/^\r?\n/, '');
  return `---\n${lines.join('\n')}\n---\n\n${cleanBody}`;
}
