import crypto from 'node:crypto';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  VALID_ARTICLE_STATUSES,
  normalizeArticleStatus,
  parseFrontmatter,
  serializeFrontmatter,
} from './public/frontmatter.js';
import {
  VALID_CODE_MODES,
  VALID_LINK_MODES,
  VALID_STYLE_MODES,
  VALID_TABLE_MODES,
} from './public/protocol-compiler.js';
import {
  buildCreatorPrompt,
  classifyAgentError,
  discoverLocalAgents,
  killProcessTree,
  launchAgentLoginTerminal,
  listAgentModels,
  spawnLocalAgent,
  stripAnsi,
} from './agent-runner.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.CDE_PORT || 8820);
const HOST = process.env.CDE_HOST || '127.0.0.1';
const PUBLIC_DIR = path.join(__dirname, 'public');
const PLUGINS_DIR = path.join(__dirname, 'plugins');
const PROTOCOLS_DIR = path.join(__dirname, 'protocols');
const FIXTURES_DIR = path.join(__dirname, 'fixtures');
const LOGO_PATH = path.join(__dirname, 'assets', 'logo.svg');
const APP_VERSION = process.env.CDE_VERSION || (() => {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, 'package.json'), 'utf8'));
    return typeof pkg?.version === 'string' && pkg.version.trim() ? pkg.version.trim() : '0.0.0';
  } catch {
    return '0.0.0';
  }
})();
const WORKSPACE_ROOT = process.env.CDE_WORKSPACE
  ? path.resolve(process.env.CDE_WORKSPACE)
  : path.resolve(__dirname, '..');

function resolveVaultRoot(workspaceRoot) {
  const legacyArticles = path.join(workspaceRoot, 'articles');
  if (fs.existsSync(legacyArticles)) return legacyArticles;
  try {
    if (fs.existsSync(workspaceRoot)) {
      const entries = fs.readdirSync(workspaceRoot, { withFileTypes: true });
      const looksLikeVault = entries.some(
        (e) => (e.isDirectory() && e.name === '.obsidian')
          || (e.isFile() && !e.name.startsWith('.') && e.name.toLowerCase().endsWith('.md')),
      );
      if (looksLikeVault) return workspaceRoot;
    }
  } catch { /* fall back to legacyArticles */ }
  return legacyArticles;
}

const ARTICLES_DIR = resolveVaultRoot(WORKSPACE_ROOT);

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
};

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > 5 * 1024 * 1024) {
        reject(new Error('Payload too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function encodeAssetSegment(seg) {
  return encodeURIComponent(String(seg || '')).replace(/\(/g, '%28').replace(/\)/g, '%29');
}

function readRawBody(req, maxBytes = 10 * 1024 * 1024) {
  const declaredLen = Number(req.headers['content-length']);
  if (Number.isFinite(declaredLen) && declaredLen > maxBytes) {
    const err = new Error('Payload too large');
    err.statusCode = 413;
    return Promise.reject(err);
  }
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    let settled = false;
    req.on('data', (chunk) => {
      if (settled) return;
      total += chunk.length;
      if (total > maxBytes) {
        settled = true;
        req.pause();
        const err = new Error('Payload too large');
        err.statusCode = 413;
        reject(err);
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (!settled) {
        settled = true;
        resolve(Buffer.concat(chunks));
      }
    });
    req.on('error', (err) => {
      if (!settled) {
        settled = true;
        reject(err);
      }
    });
  });
}

function detectRasterImageExt(buf, contentType = '') {
  if (!Buffer.isBuffer(buf) || buf.length < 12) return null;
  const ct = String(contentType || '').split(';')[0].trim().toLowerCase();
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47
    && buf[4] === 0x0d && buf[5] === 0x0a && buf[6] === 0x1a && buf[7] === 0x0a) {
    return (!ct || ct === 'image/png' || ct === 'application/octet-stream') ? '.png' : null;
  }
  // JPEG: FF D8 FF
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return (!ct || ct === 'image/jpeg' || ct === 'image/jpg' || ct === 'application/octet-stream') ? '.jpg' : null;
  }
  // GIF: GIF87a / GIF89a
  const gifSig = buf.subarray(0, 6).toString('ascii');
  if (gifSig === 'GIF87a' || gifSig === 'GIF89a') {
    return (!ct || ct === 'image/gif' || ct === 'application/octet-stream') ? '.gif' : null;
  }
  // WEBP: RIFF....WEBP
  if (buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP') {
    return (!ct || ct === 'image/webp' || ct === 'application/octet-stream') ? '.webp' : null;
  }
  return null;
}

function sanitizeUploadBaseName(rawName) {
  let decoded = String(rawName || '').trim();
  try { decoded = decodeURIComponent(decoded); } catch { /* keep raw */ }
  const base = path.basename(decoded, path.extname(decoded));
  const cleaned = base
    .replace(/[^a-zA-Z0-9\u4e00-\u9fa5_-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 36);
  return cleaned || 'img';
}

function safeJoin(base, ...targets) {
  const root = path.resolve(base);
  const resolved = path.resolve(root, ...targets);
  if (resolved !== root && !resolved.startsWith(root + path.sep)) {
    return null;
  }
  try {
    if (fs.existsSync(resolved) && fs.existsSync(root)) {
      const realRoot = fs.realpathSync(root);
      const realTarget = fs.realpathSync(resolved);
      if (realTarget !== realRoot && !realTarget.startsWith(realRoot + path.sep)) {
        return null;
      }
    }
  } catch {
    return null;
  }
  return resolved;
}

async function probeUrl(url, timeoutMs = 900) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const resp = await fetch(url, { method: 'GET', signal: controller.signal });
    return { online: resp.status < 500, status: resp.status };
  } catch {
    return { online: false, status: 0 };
  } finally {
    clearTimeout(timer);
  }
}

function probeBinary(cmd) {
  const checker = process.platform === 'win32' ? 'where' : 'which';
  return new Promise((resolve) => {
    execFile(checker, [cmd], { timeout: 1500 }, (err, stdout) => {
      resolve(!err && Boolean(stdout && stdout.trim()));
    });
  });
}

async function loadPlugins() {
  if (!fs.existsSync(PLUGINS_DIR)) return [];
  const files = fs.readdirSync(PLUGINS_DIR).filter((f) => f.endsWith('.json')).sort();
  const plugins = [];
  for (const file of files) {
    try {
      const raw = fs.readFileSync(path.join(PLUGINS_DIR, file), 'utf8');
      const plugin = JSON.parse(raw);
      let status = 'configured';
      let online = false;

      if (plugin.ui?.url) {
        const probe = await probeUrl(plugin.ui.url);
        online = probe.online;
        status = probe.online ? 'online' : 'offline';
      } else if (plugin.transport === 'local-cli' && plugin.cli?.command) {
        const found = await probeBinary(plugin.cli.command);
        online = found;
        status = found ? 'ready' : 'not-found';
      } else if (plugin.transport === 'filesystem' || (plugin.transport === 'local-http' && plugin.builtin)) {
        online = true;
        status = 'ready';
      } else if (plugin.transport === 'mcp' && plugin.mcp?.command) {
        const found = await probeBinary(plugin.mcp.command);
        online = found;
        status = found ? 'ready' : 'standby';
      }

      plugins.push({
        ...plugin,
        file,
        online,
        status,
      });
    } catch {
      // Skip malformed plugin manifest safely.
    }
  }
  return plugins;
}

function extractExcerpt(md) {
  const lines = String(md || '')
    .replace(/^\s*<p[^>]*>[\s\S]*?<\/p>\s*/i, '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !/^#{1,6}\s/.test(l) && !/^---+$/.test(l) && !/^【/.test(l) && !/^!\[/.test(l) && !/^参考资料/.test(l));
  const plain = (lines[0] || '').replace(/<[^>]+>/g, '').replace(/\*\*([^*]+)\*\*/g, '$1').replace(/[`>]/g, '');
  return plain.slice(0, 90);
}

function validateRelPath(raw, { allowEmpty = false } = {}) {
  const s = String(raw ?? '').trim();
  if (!s) return allowEmpty ? '' : null;
  if (s.includes('\\') || s.includes('\0') || s.startsWith('/') || s.endsWith('/')) return null;
  const segs = s.split('/');
  for (const seg of segs) {
    if (!seg || seg === '.' || seg === '..' || seg.startsWith('.') || /[<>:"|?*\x00-\x1f]/.test(seg)) {
      return null;
    }
  }
  return segs.join('/');
}

function isHiddenOrIgnoredName(name) {
  return !name || name.startsWith('.') || name === 'node_modules';
}

function countMarkdownImages(md) {
  const matches = String(md || '').match(/!\[[^\]]*\]\([^)]+\)/g);
  return matches ? matches.length : 0;
}

function extractTitleFromMarkdown(md, fallback) {
  const m = String(md || '').match(/^\s*#\s+(.+?)\s*$/m);
  return m && m[1] ? m[1].trim() : fallback;
}

function isBundleDir(dirPath) {
  if (fs.existsSync(path.join(dirPath, 'article.json'))) return true;
  let entries;
  try {
    entries = fs.readdirSync(dirPath, { withFileTypes: true });
  } catch {
    return false;
  }
  const hasEntryMd = entries.some((e) => e.isFile() && (e.name === 'article.md' || e.name === 'index.md'));
  if (!hasEntryMd) return false;
  const hasDocSubdir = entries.some((e) => e.isDirectory() && !isHiddenOrIgnoredName(e.name) && e.name !== 'assets' && e.name !== 'images');
  return !hasDocSubdir;
}

function resolveArticleLocation(slug) {
  const clean = validateRelPath(slug);
  if (!clean) return null;
  const full = safeJoin(ARTICLES_DIR, ...clean.split('/'));
  if (!full || !fs.existsSync(full)) return null;
  const stat = fs.statSync(full);

  if (stat.isFile() && full.toLowerCase().endsWith('.md')) {
    return {
      kind: 'file',
      slug: clean,
      dir: path.dirname(full),
      fullPath: full,
      mdPath: full,
      mdName: path.basename(full),
      manifestPath: null,
    };
  }

  if (stat.isDirectory()) {
    const manifestPath = path.join(full, 'article.json');
    let manifest = null;
    let mdName = null;
    if (fs.existsSync(manifestPath)) {
      try {
        manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
        if (typeof manifest.markdown === 'string' && manifest.markdown.trim()) {
          mdName = manifest.markdown.trim();
        }
      } catch {
        manifest = null;
      }
    }
    if (!mdName) {
      const mdFiles = fs.readdirSync(full).filter((f) => f.toLowerCase().endsWith('.md'));
      mdName = mdFiles.includes('article.md')
        ? 'article.md'
        : (mdFiles.includes('index.md') ? 'index.md' : mdFiles[0] || null);
    }
    if (!mdName) return null;
    const mdPath = safeJoin(full, mdName);
    if (!mdPath || !fs.existsSync(mdPath)) return null;
    return {
      kind: 'bundle',
      slug: clean,
      dir: full,
      fullPath: full,
      mdPath,
      mdName,
      manifestPath,
      manifest,
    };
  }

  return null;
}

function localTodayDate() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function scanVault() {
  if (!fs.existsSync(ARTICLES_DIR)) return { articles: [], folders: [] };
  const articles = [];
  const folders = [];

  const walk = (absDir, relDir) => {
    let entries;
    try {
      entries = fs.readdirSync(absDir, { withFileTypes: true });
    } catch {
      return;
    }

    for (const entry of entries) {
      if (isHiddenOrIgnoredName(entry.name)) continue;
      const full = path.join(absDir, entry.name);
      const rel = relDir ? `${relDir}/${entry.name}` : entry.name;

      if (entry.isDirectory()) {
        if (isBundleDir(full)) {
          const loc = resolveArticleLocation(rel);
          if (!loc) continue;
          const stat = fs.statSync(loc.mdPath);
          const raw = fs.readFileSync(loc.mdPath, 'utf8');
          const fm = parseFrontmatter(raw);
          const body = fm.body;
          const wordCount = body.replace(/<[^>]+>/g, '').replace(/\s+/g, '').length;
          const imgs = Array.isArray(loc.manifest?.images) ? loc.manifest.images : [];
          const firstImg = imgs.find((im) => im && typeof im.file === 'string' && fs.existsSync(safeJoin(loc.dir, im.file) || ''));
          const published = fm.meta.published || {};
          articles.push({
            slug: rel,
            folder: relDir,
            kind: 'bundle',
            title: fm.meta.title || loc.manifest?.title || extractTitleFromMarkdown(body, entry.name),
            markdownFile: loc.mdName,
            status: fm.hasFrontmatter ? fm.meta.status : normalizeArticleStatus(loc.manifest?.status || 'draft'),
            published,
            publishedCount: Object.keys(published).length,
            imagesCount: Math.max(imgs.length, countMarkdownImages(body)),
            cover: firstImg ? firstImg.file : null,
            wordCount,
            excerpt: extractExcerpt(body),
            updatedAt: stat.mtime.toISOString(),
          });
        } else {
          folders.push({ path: rel, name: entry.name, parent: relDir });
          walk(full, rel);
        }
      } else if (entry.isFile() && entry.name.toLowerCase().endsWith('.md')) {
        const stat = fs.statSync(full);
        const raw = fs.readFileSync(full, 'utf8');
        const fm = parseFrontmatter(raw);
        const body = fm.body;
        const wordCount = body.replace(/<[^>]+>/g, '').replace(/\s+/g, '').length;
        const baseName = entry.name.replace(/\.md$/i, '');
        const published = fm.meta.published || {};
        articles.push({
          slug: rel,
          folder: relDir,
          kind: 'file',
          title: fm.meta.title || extractTitleFromMarkdown(body, baseName),
          markdownFile: entry.name,
          status: fm.meta.status,
          published,
          publishedCount: Object.keys(published).length,
          imagesCount: countMarkdownImages(body),
          cover: null,
          wordCount,
          excerpt: extractExcerpt(body),
          updatedAt: stat.mtime.toISOString(),
        });
      }
    }
  };

  walk(ARTICLES_DIR, '');
  articles.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  folders.sort((a, b) => a.path.localeCompare(b.path, 'zh-CN'));
  return { articles, folders };
}

function listArticles() {
  return scanVault().articles;
}

function readArticle(slug) {
  const loc = resolveArticleLocation(slug);
  if (!loc) return null;
  const raw = fs.readFileSync(loc.mdPath, 'utf8');
  const fm = parseFrontmatter(raw);
  const folder = loc.slug.includes('/') ? loc.slug.slice(0, loc.slug.lastIndexOf('/')) : '';
  const fallbackName = path.basename(loc.slug).replace(/\.md$/i, '');
  const published = fm.meta.published || {};
  return {
    slug: loc.slug,
    folder,
    kind: loc.kind,
    title: fm.meta.title || loc.manifest?.title || extractTitleFromMarkdown(fm.body, fallbackName),
    markdownFile: loc.mdName,
    status: fm.hasFrontmatter ? fm.meta.status : normalizeArticleStatus(loc.manifest?.status || 'draft'),
    published,
    publishedCount: Object.keys(published).length,
    manifest: loc.manifest || null,
    content: fm.body,
  };
}

function saveArticle(slug, content, title, initialStatus = null) {
  const clean = validateRelPath(slug);
  if (!clean) return null;
  const existing = resolveArticleLocation(clean);

  if (existing && existing.kind === 'file') {
    const existingRaw = fs.existsSync(existing.mdPath) ? fs.readFileSync(existing.mdPath, 'utf8') : '';
    const nextTitle = (typeof title === 'string' && title.trim())
      ? title.trim()
      : extractTitleFromMarkdown(content, path.basename(clean, '.md'));
    const nextRaw = serializeFrontmatter(
      content,
      { title: nextTitle, ...(initialStatus ? { status: initialStatus } : {}) },
      existingRaw,
    );
    fs.writeFileSync(existing.mdPath, nextRaw, 'utf8');
    const fm = parseFrontmatter(nextRaw);
    const folder = clean.includes('/') ? clean.slice(0, clean.lastIndexOf('/')) : '';
    return {
      slug: clean,
      folder,
      kind: 'file',
      title: fm.meta.title || nextTitle,
      status: fm.meta.status,
      published: fm.meta.published,
      publishedCount: Object.keys(fm.meta.published).length,
      markdownFile: existing.mdName,
      updatedAt: new Date().toISOString(),
    };
  }

  const dir = safeJoin(ARTICLES_DIR, ...clean.split('/'));
  if (!dir) return null;
  fs.mkdirSync(dir, { recursive: true });

  const mdName = existing?.mdName || 'article.md';
  const mdPath = safeJoin(dir, mdName);
  if (!mdPath) return null;
  const existingRaw = fs.existsSync(mdPath) ? fs.readFileSync(mdPath, 'utf8') : '';
  const existingFm = parseFrontmatter(existingRaw);
  const seededStatus = initialStatus || (!existingFm.hasFrontmatter && existing?.manifest?.status ? normalizeArticleStatus(existing.manifest.status) : null);
  const nextTitle = (typeof title === 'string' && title.trim())
    ? title.trim()
    : extractTitleFromMarkdown(content, path.basename(clean));
  const nextRaw = serializeFrontmatter(
    content,
    { title: nextTitle, ...(seededStatus ? { status: seededStatus } : {}) },
    existingRaw,
  );
  fs.writeFileSync(mdPath, nextRaw, 'utf8');

  const fm = parseFrontmatter(nextRaw);
  const folder = clean.includes('/') ? clean.slice(0, clean.lastIndexOf('/')) : '';
  return {
    slug: clean,
    folder,
    kind: 'bundle',
    title: fm.meta.title || nextTitle,
    status: fm.meta.status,
    published: fm.meta.published,
    publishedCount: Object.keys(fm.meta.published).length,
    markdownFile: mdName,
    updatedAt: new Date().toISOString(),
  };
}

function updateArticleMeta(slug, updates = {}) {
  const loc = resolveArticleLocation(slug);
  if (!loc) return null;
  const existingRaw = fs.readFileSync(loc.mdPath, 'utf8');
  const existingFm = parseFrontmatter(existingRaw);
  const patch = {};
  if (updates.title !== undefined && typeof updates.title === 'string' && updates.title.trim()) {
    patch.title = updates.title.trim();
  }
  if (updates.status !== undefined) {
    const st = String(updates.status).trim().toLowerCase();
    if (!VALID_ARTICLE_STATUSES.has(st)) return { error: 'Invalid status' };
    patch.status = st;
  } else if (!existingFm.hasFrontmatter && loc.manifest?.status) {
    patch.status = normalizeArticleStatus(loc.manifest.status);
  }
  const pubPatch = {};
  if (Array.isArray(updates.publishedAdd)) {
    const today = localTodayDate();
    for (const pid of updates.publishedAdd) {
      const cleanPid = String(pid || '').trim().toLowerCase();
      if (/^[a-z0-9_-]{1,32}$/.test(cleanPid)) pubPatch[cleanPid] = today;
    }
  }
  if (Array.isArray(updates.publishedRemove)) {
    for (const pid of updates.publishedRemove) {
      const cleanPid = String(pid || '').trim().toLowerCase();
      if (/^[a-z0-9_-]{1,32}$/.test(cleanPid)) pubPatch[cleanPid] = '';
    }
  }
  if (Object.keys(pubPatch).length) {
    patch.published = pubPatch;
  }

  const nextRaw = serializeFrontmatter(existingRaw, patch);
  fs.writeFileSync(loc.mdPath, nextRaw, 'utf8');
  const fm = parseFrontmatter(nextRaw);
  const folder = loc.slug.includes('/') ? loc.slug.slice(0, loc.slug.lastIndexOf('/')) : '';
  return {
    slug: loc.slug,
    folder,
    kind: loc.kind,
    title: fm.meta.title || path.basename(loc.slug).replace(/\.md$/i, ''),
    status: fm.meta.status,
    published: fm.meta.published,
    publishedCount: Object.keys(fm.meta.published).length,
    updatedAt: new Date().toISOString(),
  };
}

const GROUP_ORDER = { media: 0, blog: 1, social: 2 };

function loadProtocols() {
  if (!fs.existsSync(PROTOCOLS_DIR)) return [];
  const files = fs.readdirSync(PROTOCOLS_DIR).filter((f) => f.endsWith('.json')).sort();
  const protocols = [];
  for (const file of files) {
    try {
      const manifest = JSON.parse(fs.readFileSync(path.join(PROTOCOLS_DIR, file), 'utf8'));
      if (typeof manifest.id === 'string' && typeof manifest.name === 'string') {
        protocols.push({ ...manifest, file });
      }
    } catch {
      // Skip malformed protocol manifest safely.
    }
  }
  protocols.sort((a, b) => {
    if (a.id === 'wechat') return -1;
    if (b.id === 'wechat') return 1;
    const ga = GROUP_ORDER[a.group] ?? 9;
    const gb = GROUP_ORDER[b.group] ?? 9;
    if (ga !== gb) return ga - gb;
    return a.id.localeCompare(b.id);
  });
  return protocols;
}

function readKitchenSinkFixture() {
  const mdPath = safeJoin(FIXTURES_DIR, 'kitchen-sink.md');
  const manifestPath = safeJoin(FIXTURES_DIR, 'article.json');
  if (!mdPath || !fs.existsSync(mdPath)) return null;
  let manifest = null;
  if (manifestPath && fs.existsSync(manifestPath)) {
    try {
      manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    } catch {
      manifest = null;
    }
  }
  const content = fs.readFileSync(mdPath, 'utf8');
  return {
    slug: 'kitchen-sink',
    title: manifest?.title || 'CDE 跨平台排版基准测试稿（Acid Test）',
    markdownFile: 'kitchen-sink.md',
    status: 'drafting',
    manifest,
    content,
    isFixture: true,
    assetBaseUrl: '/api/fixture/asset',
  };
}

function listStyleProfiles() {
  const profiles = [];
  const localGuide = path.join(WORKSPACE_ROOT, '文章接手文档.md');
  if (fs.existsSync(localGuide)) {
    profiles.push({
      id: 'editorial-guide',
      name: '默认专栏规范（文章接手文档.md）',
      path: '文章接手文档.md',
      preview: fs.readFileSync(localGuide, 'utf8').slice(0, 600),
    });
  }
  const profilesDir = path.join(WORKSPACE_ROOT, 'profiles');
  if (fs.existsSync(profilesDir)) {
    for (const file of fs.readdirSync(profilesDir).filter((f) => f.endsWith('.md'))) {
      const full = path.join(profilesDir, file);
      profiles.push({
        id: path.basename(file, '.md'),
        name: file,
        path: `profiles/${file}`,
        preview: fs.readFileSync(full, 'utf8').slice(0, 600),
      });
    }
  }
  return profiles;
}

async function fetchC7sSummary() {
  const probe = await probeUrl('http://127.0.0.1:8810/api/health', 900);
  if (!probe.online) {
    return { online: false, message: 'c7s 本地镜像未运行（默认 127.0.0.1:8810）' };
  }
  try {
    const resp = await fetch('http://127.0.0.1:8810/api/dashboard', { signal: AbortSignal.timeout(1500) });
    if (!resp.ok) return { online: true, message: `c7s 在线（HTTP ${resp.status}）` };
    const data = await resp.json();
    return { online: true, data };
  } catch {
    return { online: true, message: 'c7s 在线，暂未读取到摘要数据' };
  }
}

function sanitizeSlug(raw) {
  const cleaned = String(raw || '')
    .trim()
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '')
    .replace(/^\.+|\.+$/g, '')
    .slice(0, 80);
  return cleaned || `untitled-${Date.now()}`;
}

function hasBundleAncestor(relPath) {
  const segs = String(relPath || '').split('/').filter(Boolean);
  for (let i = 1; i <= segs.length; i++) {
    const dir = safeJoin(ARTICLES_DIR, ...segs.slice(0, i));
    if (dir && fs.existsSync(dir) && fs.statSync(dir).isDirectory() && isBundleDir(dir)) {
      return true;
    }
  }
  return false;
}

function moveReferencedSiblingAssets(mdPath, srcDir, destDir) {
  if (path.resolve(srcDir) === path.resolve(destDir)) return;
  let md = '';
  try { md = fs.readFileSync(mdPath, 'utf8'); } catch { return; }
  const re = /!\[[^\]]*\]\(\.?\/?([^)\s?#]+\.(?:png|jpe?g|webp|gif))\)/gi;
  let m;
  while ((m = re.exec(md)) !== null) {
    let rawFile = m[1];
    try { rawFile = decodeURIComponent(rawFile); } catch { /* keep raw */ }
    const cleanFile = validateRelPath(rawFile);
    if (!cleanFile || cleanFile.includes('/')) continue;
    const srcFile = safeJoin(srcDir, cleanFile);
    const dstFile = safeJoin(destDir, cleanFile);
    if (srcFile && dstFile && fs.existsSync(srcFile) && !fs.existsSync(dstFile)) {
      try { fs.copyFileSync(srcFile, dstFile); } catch { /* best-effort */ }
    }
  }
}

function resolveUniqueSlug(baseSlug, folder = '') {
  const prefix = folder ? `${folder}/` : '';
  const firstRel = `${prefix}${baseSlug}`;
  const firstDir = safeJoin(ARTICLES_DIR, ...firstRel.split('/'));
  if (firstDir && !fs.existsSync(firstDir)) return firstRel;
  for (let n = 2; n < 1000; n++) {
    const suffix = `-${n}`;
    const candidate = `${prefix}${baseSlug.slice(0, 80 - suffix.length)}${suffix}`;
    const dir = safeJoin(ARTICLES_DIR, ...candidate.split('/'));
    if (dir && !fs.existsSync(dir)) return candidate;
  }
  return `${prefix}${baseSlug.slice(0, 64)}-${Date.now()}`;
}

function serveStatic(reqPath, res) {
  const rel = reqPath === '/' ? 'index.html' : reqPath.replace(/^\/+/, '');
  const full = safeJoin(PUBLIC_DIR, rel);
  if (!full || !fs.existsSync(full) || fs.statSync(full).isDirectory()) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not Found');
    return;
  }
  const ext = path.extname(full).toLowerCase();
  res.writeHead(200, {
    'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
    'Cache-Control': 'no-store',
  });
  fs.createReadStream(full).pipe(res);
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || '/', `http://${req.headers.host || `${HOST}:${PORT}`}`);
  const pathname = url.pathname;

  try {
    if (req.method === 'GET' && pathname === '/api/health') {
      const indexReady = fs.existsSync(path.join(PUBLIC_DIR, 'index.html'));
      return sendJson(res, 200, { ok: true, name: 'CDE', version: APP_VERSION, indexReady, workspaceRoot: WORKSPACE_ROOT });
    }

    if (req.method === 'GET' && pathname === '/api/plugins') {
      const plugins = await loadPlugins();
      return sendJson(res, 200, { plugins });
    }

    if (req.method === 'GET' && pathname === '/api/articles') {
      const { articles, folders } = scanVault();
      return sendJson(res, 200, {
        articles,
        folders,
        root: ARTICLES_DIR,
        vaultName: path.basename(ARTICLES_DIR),
      });
    }

    if (req.method === 'POST' && pathname === '/api/articles') {
      const payload = JSON.parse((await readBody(req)) || '{}');
      const folder = validateRelPath(payload.folder || '', { allowEmpty: true });
      if (folder === null) return sendJson(res, 400, { error: 'Invalid folder path' });
      const slug = resolveUniqueSlug(sanitizeSlug(payload.title || payload.slug), folder);
      const title = String(payload.title || path.basename(slug)).trim();
      const initial = `# ${title}\n\n在这里开始写作，或点击右侧 **✦** 与 Gemini / Antigravity 讨论选题与结构。\n`;
      const saved = saveArticle(slug, initial, title, 'draft');
      if (!saved) return sendJson(res, 400, { error: 'Invalid article path' });
      return sendJson(res, 201, { article: saved, content: initial });
    }

    if (req.method === 'POST' && pathname === '/api/articles/move') {
      const payload = JSON.parse((await readBody(req)) || '{}');
      const srcSlug = validateRelPath(payload.slug);
      const targetFolder = validateRelPath(payload.targetFolder || '', { allowEmpty: true });
      if (!srcSlug || targetFolder === null) {
        return sendJson(res, 400, { error: 'Invalid slug or targetFolder' });
      }
      if (targetFolder && hasBundleAncestor(targetFolder)) {
        return sendJson(res, 400, { error: '不能将稿件移入另一篇稿件包内' });
      }
      const loc = resolveArticleLocation(srcSlug);
      if (!loc) return sendJson(res, 404, { error: 'Article not found' });
      const baseName = path.basename(loc.slug);
      const destSlug = targetFolder ? `${targetFolder}/${baseName}` : baseName;
      if (destSlug === loc.slug) {
        return sendJson(res, 200, { ok: true, oldSlug: loc.slug, newSlug: destSlug, folder: targetFolder });
      }
      if (loc.kind === 'bundle' && (targetFolder.toLowerCase() === loc.slug.toLowerCase() || targetFolder.toLowerCase().startsWith(`${loc.slug.toLowerCase()}/`))) {
        return sendJson(res, 400, { error: 'Cannot move article into itself' });
      }
      const destDir = targetFolder ? safeJoin(ARTICLES_DIR, ...targetFolder.split('/')) : ARTICLES_DIR;
      const destFull = safeJoin(ARTICLES_DIR, ...destSlug.split('/'));
      if (!destDir || !destFull) return sendJson(res, 400, { error: 'Invalid destination path' });
      if (fs.existsSync(destFull)) return sendJson(res, 409, { error: '目标目录已存在同名稿件' });
      fs.mkdirSync(destDir, { recursive: true });
      if (loc.kind === 'file') {
        moveReferencedSiblingAssets(loc.mdPath, loc.dir, destDir);
      }
      fs.renameSync(loc.fullPath, destFull);
      return sendJson(res, 200, { ok: true, oldSlug: loc.slug, newSlug: destSlug, folder: targetFolder });
    }

    if (req.method === 'POST' && pathname === '/api/folders') {
      const payload = JSON.parse((await readBody(req)) || '{}');
      const parent = validateRelPath(payload.parent || '', { allowEmpty: true });
      if (parent === null) return sendJson(res, 400, { error: 'Invalid parent folder' });
      const rawPath = payload.path
        ? String(payload.path)
        : (parent ? `${parent}/${String(payload.name || '').trim()}` : String(payload.name || '').trim());
      const cleanPath = validateRelPath(rawPath);
      if (!cleanPath) return sendJson(res, 400, { error: 'Invalid folder name' });
      if (hasBundleAncestor(cleanPath)) return sendJson(res, 400, { error: '不能在稿件包内新建子文件夹' });
      const full = safeJoin(ARTICLES_DIR, ...cleanPath.split('/'));
      if (!full) return sendJson(res, 400, { error: 'Invalid folder path' });
      if (fs.existsSync(full)) return sendJson(res, 409, { error: '文件夹已存在' });
      fs.mkdirSync(full, { recursive: true });
      const parentOut = cleanPath.includes('/') ? cleanPath.slice(0, cleanPath.lastIndexOf('/')) : '';
      return sendJson(res, 201, {
        folder: { path: cleanPath, name: path.basename(cleanPath), parent: parentOut },
      });
    }

    if (req.method === 'PATCH' && pathname === '/api/folders') {
      const payload = JSON.parse((await readBody(req)) || '{}');
      const from = validateRelPath(payload.from);
      const to = validateRelPath(payload.to);
      if (!from || !to) return sendJson(res, 400, { error: 'Invalid folder path' });
      if (from === to) return sendJson(res, 200, { ok: true, from, to });
      if (to.toLowerCase().startsWith(`${from.toLowerCase()}/`)) return sendJson(res, 400, { error: '不能将文件夹移动到自身子目录' });
      const srcFull = safeJoin(ARTICLES_DIR, ...from.split('/'));
      const dstFull = safeJoin(ARTICLES_DIR, ...to.split('/'));
      if (!srcFull || !dstFull || !fs.existsSync(srcFull) || !fs.statSync(srcFull).isDirectory()) {
        return sendJson(res, 404, { error: 'Folder not found' });
      }
      if (isBundleDir(srcFull)) return sendJson(res, 400, { error: '不能将稿件包当作文件夹重命名' });
      const isCaseOnlyRename = from.toLowerCase() === to.toLowerCase();
      if (!isCaseOnlyRename && fs.existsSync(dstFull)) return sendJson(res, 409, { error: '目标名称已存在' });
      fs.mkdirSync(path.dirname(dstFull), { recursive: true });
      fs.renameSync(srcFull, dstFull);
      return sendJson(res, 200, { ok: true, from, to });
    }

    if (req.method === 'DELETE' && pathname === '/api/folders') {
      const payload = JSON.parse((await readBody(req)) || '{}');
      const target = validateRelPath(payload.path);
      if (!target) return sendJson(res, 400, { error: 'Invalid folder path' });
      const full = safeJoin(ARTICLES_DIR, ...target.split('/'));
      if (!full || !fs.existsSync(full) || !fs.statSync(full).isDirectory()) {
        return sendJson(res, 404, { error: 'Folder not found' });
      }
      const allEntries = fs.readdirSync(full);
      if (allEntries.length > 0) {
        return sendJson(res, 409, { error: '文件夹非空，请先移出其中文件' });
      }
      fs.rmdirSync(full);
      return sendJson(res, 200, { ok: true, path: target });
    }

    if (pathname.startsWith('/api/articles/')) {
      const rest = pathname.slice('/api/articles/'.length);
      let parts;
      try {
        parts = rest.split('/').map((p) => decodeURIComponent(p));
      } catch {
        return sendJson(res, 400, { error: 'Invalid URL encoding' });
      }
      const slug = validateRelPath(parts[0]);
      if (!slug) {
        return sendJson(res, 400, { error: 'Invalid slug' });
      }
      // Update article YAML Frontmatter metadata: PATCH /api/articles/:slug/meta
      if (req.method === 'PATCH' && parts[1] === 'meta' && parts.length === 2) {
        const payload = JSON.parse((await readBody(req)) || '{}');
        const updated = updateArticleMeta(slug, payload);
        if (!updated) return sendJson(res, 404, { error: 'Article not found' });
        if (updated.error) return sendJson(res, 400, { error: updated.error });
        return sendJson(res, 200, { article: updated });
      }
      // Upload local raster image into article folder: POST /api/articles/:slug/asset
      if (req.method === 'POST' && parts[1] === 'asset' && parts.length === 2) {
        const loc = resolveArticleLocation(slug);
        if (!loc || !fs.existsSync(loc.dir) || !fs.statSync(loc.dir).isDirectory()) {
          return sendJson(res, 404, { error: 'Article not found' });
        }
        const dir = loc.dir;
        let buf;
        try {
          buf = await readRawBody(req, 10 * 1024 * 1024);
        } catch (err) {
          return sendJson(res, err?.statusCode === 413 ? 413 : 400, { error: err?.message || 'Upload failed' });
        }
        if (!buf.length) {
          return sendJson(res, 400, { error: 'Empty image payload' });
        }
        const ext = detectRasterImageExt(buf, req.headers['content-type']);
        if (!ext) {
          return sendJson(res, 415, { error: '仅支持 PNG / JPEG / WebP / GIF 图片文件' });
        }
        const baseName = sanitizeUploadBaseName(req.headers['x-filename']);
        const stamp = Date.now().toString(36);
        let finalName = `${baseName}-${stamp}-${crypto.randomBytes(3).toString('hex')}${ext}`;
        let targetPath = safeJoin(dir, finalName);
        let counter = 1;
        while (targetPath && fs.existsSync(targetPath) && counter < 20) {
          finalName = `${baseName}-${stamp}-${crypto.randomBytes(4).toString('hex')}-${counter++}${ext}`;
          targetPath = safeJoin(dir, finalName);
        }
        if (!targetPath || fs.existsSync(targetPath)) {
          return sendJson(res, 409, { error: 'Failed to allocate unique filename' });
        }
        fs.writeFileSync(targetPath, buf);
        return sendJson(res, 201, {
          file: finalName,
          relativeUrl: `./${encodeAssetSegment(finalName)}`,
          url: `/api/articles/${encodeAssetSegment(slug)}/asset/${encodeAssetSegment(finalName)}`,
          size: buf.length,
        });
      }
      // Serve safe local article images: GET /api/articles/:slug/asset/:file
      if (req.method === 'GET' && parts[1] === 'asset' && parts.length >= 3) {
        const cleanFile = validateRelPath(parts.slice(2).join('/'));
        const loc = cleanFile ? resolveArticleLocation(slug) : null;
        const filePath = loc ? safeJoin(loc.dir, ...cleanFile.split('/')) : null;
        if (!filePath || !fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
          res.writeHead(404);
          return res.end('Not Found');
        }
        const ext = path.extname(filePath).toLowerCase();
        if (!['.jpg', '.jpeg', '.png', '.webp', '.gif', '.svg'].includes(ext)) {
          res.writeHead(403);
          return res.end('Forbidden');
        }
        const headers = {
          'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
          'Cache-Control': 'max-age=300',
          'X-Content-Type-Options': 'nosniff',
        };
        if (ext === '.svg') {
          headers['Content-Security-Policy'] = "sandbox; default-src 'none'";
        }
        res.writeHead(200, headers);
        return fs.createReadStream(filePath).pipe(res);
      }
      if (req.method === 'GET') {
        const article = readArticle(slug);
        if (!article) return sendJson(res, 404, { error: 'Article not found' });
        return sendJson(res, 200, { article });
      }
      if (req.method === 'PUT') {
        const payload = JSON.parse((await readBody(req)) || '{}');
        if (typeof payload.content !== 'string') {
          return sendJson(res, 400, { error: 'content must be a string' });
        }
        const saved = saveArticle(slug, payload.content, payload.title);
        if (!saved) return sendJson(res, 400, { error: 'Save failed' });
        return sendJson(res, 200, { article: saved });
      }
    }

    if (req.method === 'GET' && pathname === '/api/protocols') {
      return sendJson(res, 200, { protocols: loadProtocols() });
    }

    const protoUpdateMatch = req.method === 'PUT' && pathname.match(/^\/api\/protocols\/([a-z0-9_-]{1,32})$/i);
    if (protoUpdateMatch) {
      const protoId = protoUpdateMatch[1].toLowerCase();
      const targetFile = safeJoin(PROTOCOLS_DIR, `${protoId}.json`);
      if (!targetFile || !fs.existsSync(targetFile)) {
        return sendJson(res, 404, { error: 'Protocol not found' });
      }
      let payload;
      try {
        payload = JSON.parse((await readBody(req)) || '{}');
      } catch {
        return sendJson(res, 400, { error: 'Invalid JSON payload' });
      }
      if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
        return sendJson(res, 400, { error: 'Payload must be a JSON object' });
      }
      let existing;
      try {
        existing = JSON.parse(fs.readFileSync(targetFile, 'utf8'));
      } catch {
        return sendJson(res, 500, { error: 'Failed to read protocol manifest' });
      }
      const nextCaps = { ...(existing.capabilities || {}) };
      if (payload.capabilities !== undefined) {
        if (!payload.capabilities || typeof payload.capabilities !== 'object' || Array.isArray(payload.capabilities)) {
          return sendJson(res, 400, { error: 'capabilities must be an object' });
        }
        const c = payload.capabilities;
        if (typeof c.dropLeadingH1 === 'boolean') nextCaps.dropLeadingH1 = c.dropLeadingH1;
        if (typeof c.allowSection === 'boolean') nextCaps.allowSection = c.allowSection;
        if (typeof c.allowFigure === 'boolean') nextCaps.allowFigure = c.allowFigure;
        if (typeof c.styleMode === 'string') {
          if (!VALID_STYLE_MODES.has(c.styleMode)) return sendJson(res, 400, { error: 'Invalid styleMode' });
          nextCaps.styleMode = c.styleMode;
        }
        if (typeof c.linkMode === 'string') {
          if (!VALID_LINK_MODES.has(c.linkMode)) return sendJson(res, 400, { error: 'Invalid linkMode' });
          nextCaps.linkMode = c.linkMode;
        }
        if (typeof c.tableMode === 'string') {
          if (!VALID_TABLE_MODES.has(c.tableMode)) return sendJson(res, 400, { error: 'Invalid tableMode' });
          nextCaps.tableMode = c.tableMode;
        }
        if (typeof c.codeMode === 'string') {
          if (!VALID_CODE_MODES.has(c.codeMode)) return sendJson(res, 400, { error: 'Invalid codeMode' });
          nextCaps.codeMode = c.codeMode;
        }
      }
      const nextQuirks = Array.isArray(payload.quirks)
        ? payload.quirks.map((q) => String(q || '').trim().slice(0, 200)).filter(Boolean).slice(0, 12)
        : existing.quirks;
      const updated = {
        ...existing,
        verified: typeof payload.verified === 'boolean' ? payload.verified : existing.verified,
        verifiedAt: typeof payload.verified === 'boolean' && payload.verified
          ? localTodayDate()
          : (existing.verifiedAt || localTodayDate()),
        capabilities: nextCaps,
        ...(Array.isArray(nextQuirks) ? { quirks: nextQuirks } : {}),
      };
      try {
        fs.writeFileSync(targetFile, JSON.stringify(updated, null, 2) + '\n', 'utf8');
      } catch {
        return sendJson(res, 500, { error: 'Failed to save protocol manifest' });
      }
      return sendJson(res, 200, { protocol: { ...updated, file: `${protoId}.json` } });
    }

    if (req.method === 'GET' && pathname === '/api/fixture/kitchen-sink') {
      const article = readKitchenSinkFixture();
      if (!article) return sendJson(res, 404, { error: 'Fixture not found' });
      return sendJson(res, 200, { article });
    }

    if (req.method === 'GET' && pathname.startsWith('/api/fixture/asset/')) {
      const rawName = pathname.slice('/api/fixture/asset/'.length);
      let fileName;
      try {
        fileName = decodeURIComponent(rawName);
      } catch {
        return sendJson(res, 400, { error: 'Invalid URL encoding' });
      }
      const filePath = safeJoin(FIXTURES_DIR, fileName);
      if (!filePath || !fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
        res.writeHead(404);
        return res.end('Not Found');
      }
      const ext = path.extname(filePath).toLowerCase();
      if (!['.jpg', '.jpeg', '.png', '.webp', '.gif', '.svg'].includes(ext)) {
        res.writeHead(403);
        return res.end('Forbidden');
      }
      const headers = {
        'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
        'Cache-Control': 'max-age=300',
        'X-Content-Type-Options': 'nosniff',
      };
      if (ext === '.svg') {
        headers['Content-Security-Policy'] = "sandbox; default-src 'none'";
      }
      res.writeHead(200, headers);
      return fs.createReadStream(filePath).pipe(res);
    }

    if (req.method === 'GET' && pathname === '/api/styles') {
      return sendJson(res, 200, { profiles: listStyleProfiles() });
    }

    if (req.method === 'GET' && pathname === '/api/agents') {
      const discovery = discoverLocalAgents();
      return sendJson(res, 200, discovery);
    }

    const agentModelsMatch = req.method === 'GET' && pathname.match(/^\/api\/agents\/([a-z0-9_-]+)\/models$/i);
    if (agentModelsMatch) {
      const refresh = url.searchParams.get('refresh') === '1' || url.searchParams.get('refresh') === 'true';
      const result = await listAgentModels(agentModelsMatch[1], { refresh });
      if (result.error) return sendJson(res, 404, { error: result.error });
      return sendJson(res, 200, result);
    }

    if (req.method === 'POST' && pathname === '/api/agent/login') {
      let payload;
      try {
        payload = JSON.parse((await readBody(req)) || '{}');
      } catch {
        return sendJson(res, 400, { error: 'Invalid JSON payload' });
      }
      const agentId = String(payload.agentId || '').trim();
      try {
        const resLogin = launchAgentLoginTerminal(agentId);
        return sendJson(res, 200, resLogin);
      } catch (err) {
        return sendJson(res, 400, { error: err instanceof Error ? err.message : '无法打开登录终端' });
      }
    }

    if (req.method === 'POST' && pathname === '/api/agent/chat') {
      let payload;
      try {
        payload = JSON.parse((await readBody(req)) || '{}');
      } catch {
        return sendJson(res, 400, { error: 'Invalid JSON payload' });
      }
      const prompt = String(payload.prompt || '').trim();
      if (!prompt) {
        return sendJson(res, 400, { error: '请输入指令' });
      }
      const discovery = discoverLocalAgents();
      const agentId = String(payload.agentId || discovery.defaultAgentId || '').trim();
      if (!agentId) {
        return sendJson(res, 503, { error: '未检测到本机 CLI Agent（支持 Antigravity / Claude Code / Codex / Gemini / OpenCode）' });
      }
      const requestedModel = typeof payload.model === 'string' ? payload.model.trim() : '';
      const requestedEffort = typeof payload.effort === 'string' ? payload.effort.trim() : '';
      const history = Array.isArray(payload.history) ? payload.history.slice(-10) : [];
      const articleSlug = typeof payload.slug === 'string' ? payload.slug.trim() : '';
      const articleLoc = articleSlug ? resolveArticleLocation(articleSlug) : null;
      const articleFilePath = articleLoc?.mdPath || '';
      const articleDirPath = articleLoc?.dir || (fs.existsSync(ARTICLES_DIR) ? ARTICLES_DIR : WORKSPACE_ROOT);
      let beforeRaw = null;
      if (articleFilePath && fs.existsSync(articleFilePath)) {
        try { beforeRaw = fs.readFileSync(articleFilePath, 'utf8'); } catch { beforeRaw = null; }
      }

      let stylePreview = '';
      if (payload.includeStyle !== false) {
        const profiles = listStyleProfiles();
        if (profiles.length) stylePreview = profiles[0].preview || '';
      }

      const fullPrompt = buildCreatorPrompt({
        prompt,
        articleTitle: payload.title || '',
        articleContent: payload.content || '',
        articlePath: articleFilePath,
        articleDir: articleDirPath,
        stylePreview,
        history,
      });

      let spawned;
      try {
        spawned = spawnLocalAgent({
          agentId,
          model: requestedModel,
          effort: requestedEffort,
          prompt: fullPrompt,
          cwd: articleDirPath,
        });
      } catch (err) {
        return sendJson(res, 503, { error: err instanceof Error ? err.message : 'Agent 启动失败' });
      }

      const { child, agent, model: resolvedModel } = spawned;
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
      });

      let closed = false;
      let stderrBuf = '';
      const sendEvent = (eventName, data) => {
        if (closed || res.writableEnded) return;
        res.write(`event: ${eventName}\ndata: ${JSON.stringify(data)}\n\n`);
      };

      const finish = () => {
        if (closed) return;
        closed = true;
        clearTimeout(timeoutTimer);
        if (!res.writableEnded) res.end();
      };

      const killChild = () => killProcessTree(child);

      const timeoutTimer = setTimeout(() => {
        sendEvent('error', { message: `${agent.name} 响应超时（120s）` });
        killChild();
        finish();
      }, 120_000);

      res.on('close', () => {
        if (!res.writableEnded && !closed) {
          killChild();
          finish();
        }
      });

      sendEvent('start', { agentId: agent.id, name: agent.name, model: resolvedModel || '' });

      child.stdout?.setEncoding('utf8');
      child.stdout?.on('data', (chunk) => {
        const text = stripAnsi(chunk);
        if (text) sendEvent('chunk', { text });
      });

      child.stderr?.setEncoding('utf8');
      child.stderr?.on('data', (chunk) => {
        stderrBuf = (stderrBuf + stripAnsi(chunk)).slice(-2000);
      });

      child.on('error', (err) => {
        sendEvent('error', { message: err?.message || 'Agent 执行异常' });
        finish();
      });

      child.on('close', (code) => {
        if (!closed && articleFilePath && beforeRaw !== null && fs.existsSync(articleFilePath)) {
          try {
            const afterRaw = fs.readFileSync(articleFilePath, 'utf8');
            if (afterRaw !== beforeRaw) {
              const updated = readArticle(articleSlug);
              const beforeParsed = parseFrontmatter(beforeRaw);
              if (updated) {
                sendEvent('article_updated', {
                  slug: articleSlug,
                  article: updated,
                  beforeContent: beforeParsed.body,
                });
              }
            }
          } catch { /* ignore disk read error */ }
        }
        if (code && code !== 0 && !closed) {
          const info = classifyAgentError(agent, stderrBuf, code);
          sendEvent('error', info);
        } else {
          sendEvent('done', { code: code ?? 0 });
        }
        finish();
      });
      return;
    }

    if (req.method === 'GET' && pathname === '/api/c7s/summary') {
      const summary = await fetchC7sSummary();
      return sendJson(res, 200, summary);
    }

    if (req.method === 'GET' && pathname === '/logo.svg' && fs.existsSync(LOGO_PATH)) {
      res.writeHead(200, {
        'Content-Type': 'image/svg+xml',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      });
      return fs.createReadStream(LOGO_PATH).pipe(res);
    }

    if (req.method === 'GET' && !pathname.startsWith('/api/')) {
      return serveStatic(pathname, res);
    }

    sendJson(res, 404, { error: 'Not Found' });
  } catch (err) {
    sendJson(res, 500, { error: err instanceof Error ? err.message : 'Internal Error' });
  }
});

server.listen(PORT, HOST, () => {
  console.log(`CDE v0.1 running at http://${HOST}:${PORT}`);
  console.log(`Workspace articles: ${ARTICLES_DIR}`);
});
