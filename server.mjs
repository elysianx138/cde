import crypto from 'node:crypto';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';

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
const ARTICLES_DIR = path.join(WORKSPACE_ROOT, 'articles');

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

function safeJoin(base, target) {
  const resolved = path.resolve(base, target);
  if (resolved !== base && !resolved.startsWith(base + path.sep)) {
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
      } else if (plugin.transport === 'filesystem') {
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

function listArticles() {
  if (!fs.existsSync(ARTICLES_DIR)) return [];
  const entries = fs.readdirSync(ARTICLES_DIR, { withFileTypes: true });
  const articles = [];

  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const dir = path.join(ARTICLES_DIR, entry.name);
    const manifestPath = path.join(dir, 'article.json');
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
      const mdFiles = fs.readdirSync(dir).filter((f) => f.endsWith('.md'));
      mdName = mdFiles.includes('article.md') ? 'article.md' : mdFiles[0] || null;
    }

    if (!mdName) continue;
    const mdPath = safeJoin(dir, mdName);
    if (!mdPath || !fs.existsSync(mdPath)) continue;

    const stat = fs.statSync(mdPath);
    const raw = fs.readFileSync(mdPath, 'utf8');
    const wordCount = raw.replace(/<[^>]+>/g, '').replace(/\s+/g, '').length;
    const imgs = Array.isArray(manifest?.images) ? manifest.images : [];
    const firstImg = imgs.find((im) => im && typeof im.file === 'string' && fs.existsSync(safeJoin(dir, im.file) || ''));

    articles.push({
      slug: entry.name,
      title: manifest?.title || entry.name,
      markdownFile: mdName,
      status: manifest?.status || (manifest ? 'ready' : 'drafting'),
      imagesCount: imgs.length,
      cover: firstImg ? firstImg.file : null,
      wordCount,
      excerpt: extractExcerpt(raw),
      hasManifest: Boolean(manifest),
      updatedAt: stat.mtime.toISOString(),
    });
  }

  articles.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  return articles;
}

function readArticle(slug) {
  const dir = safeJoin(ARTICLES_DIR, slug);
  if (!dir || !fs.existsSync(dir)) return null;

  const manifestPath = path.join(dir, 'article.json');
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
    const mdFiles = fs.readdirSync(dir).filter((f) => f.endsWith('.md'));
    mdName = mdFiles.includes('article.md') ? 'article.md' : mdFiles[0] || null;
  }
  if (!mdName) return null;

  const mdPath = safeJoin(dir, mdName);
  if (!mdPath || !fs.existsSync(mdPath)) return null;

  const content = fs.readFileSync(mdPath, 'utf8');
  return {
    slug,
    title: manifest?.title || slug,
    markdownFile: mdName,
    status: manifest?.status || (manifest ? 'ready' : 'drafting'),
    manifest,
    content,
  };
}

function saveArticle(slug, content, title, initialStatus = null) {
  const dir = safeJoin(ARTICLES_DIR, slug);
  if (!dir) return null;
  fs.mkdirSync(dir, { recursive: true });

  const manifestPath = path.join(dir, 'article.json');
  let manifest = null;
  let mdName = 'article.md';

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

  const mdPath = safeJoin(dir, mdName);
  if (!mdPath) return null;
  fs.writeFileSync(mdPath, content, 'utf8');

  if (title && typeof title === 'string' && title.trim()) {
    const nextManifest = manifest && typeof manifest === 'object' ? { ...manifest } : { markdown: mdName, images: [] };
    nextManifest.title = title.trim();
    if (!manifest) {
      nextManifest.status = initialStatus || 'drafting';
    }
    fs.writeFileSync(manifestPath, JSON.stringify(nextManifest, null, 2) + '\n', 'utf8');
    manifest = nextManifest;
  }

  return {
    slug,
    title: manifest?.title || slug,
    markdownFile: mdName,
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
    .replace(/\.+$/g, '')
    .slice(0, 80);
  return cleaned || `untitled-${Date.now()}`;
}

function resolveUniqueSlug(baseSlug) {
  const firstDir = safeJoin(ARTICLES_DIR, baseSlug);
  if (firstDir && !fs.existsSync(firstDir)) return baseSlug;
  for (let n = 2; n < 1000; n++) {
    const suffix = `-${n}`;
    const candidate = `${baseSlug.slice(0, 80 - suffix.length)}${suffix}`;
    const dir = safeJoin(ARTICLES_DIR, candidate);
    if (dir && !fs.existsSync(dir)) return candidate;
  }
  return `${baseSlug.slice(0, 64)}-${Date.now()}`;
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
      const articles = listArticles();
      return sendJson(res, 200, { articles, root: ARTICLES_DIR });
    }

    if (req.method === 'POST' && pathname === '/api/articles') {
      const payload = JSON.parse((await readBody(req)) || '{}');
      const slug = resolveUniqueSlug(sanitizeSlug(payload.title || payload.slug));
      const title = String(payload.title || slug).trim();
      const initial = `# ${title}\n\n在这里开始写作，或点击右侧 **✦** 与 Gemini / Antigravity 讨论选题与结构。\n`;
      const saved = saveArticle(slug, initial, title, 'drafting');
      if (!saved) return sendJson(res, 400, { error: 'Invalid article path' });
      return sendJson(res, 201, { article: saved, content: initial });
    }

    if (pathname.startsWith('/api/articles/')) {
      const rest = pathname.slice('/api/articles/'.length);
      let parts;
      try {
        parts = rest.split('/').map((p) => decodeURIComponent(p));
      } catch {
        return sendJson(res, 400, { error: 'Invalid URL encoding' });
      }
      const slug = parts[0];
      if (!slug || slug === '.' || slug.includes('..') || slug.includes('/') || slug.includes('\\')) {
        return sendJson(res, 400, { error: 'Invalid slug' });
      }
      // Upload local raster image into article folder: POST /api/articles/:slug/asset
      if (req.method === 'POST' && parts[1] === 'asset' && parts.length === 2) {
        const dir = safeJoin(ARTICLES_DIR, slug);
        if (!dir || !fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) {
          return sendJson(res, 404, { error: 'Article not found' });
        }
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
          url: `/api/articles/${encodeAssetSegment(slug)}/asset/${encodeAssetSegment(finalName)}`,
          size: buf.length,
        });
      }
      // Serve safe local article images: GET /api/articles/:slug/asset/:file
      if (req.method === 'GET' && parts[1] === 'asset' && parts.length >= 3) {
        const fileName = parts.slice(2).join('/');
        const dir = safeJoin(ARTICLES_DIR, slug);
        const filePath = dir ? safeJoin(dir, fileName) : null;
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
