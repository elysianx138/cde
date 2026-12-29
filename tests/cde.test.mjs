import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  countLocalImages,
  parseMarkdownAst,
  renderWechatHtml,
  renderXThread,
  renderXhsCards,
  xWeightedLength,
} from '../public/publish.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const VALID_SLOTS = new Set(['radar', 'style', 'agent', 'publish', 'analytics']);
const VALID_TRANSPORTS = new Set(['mcp', 'local-cli', 'local-http', 'filesystem']);

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      srv.close(() => resolve(addr.port));
    });
  });
}

function rawRequest(port, method, rawPath, body = null) {
  return new Promise((resolve, reject) => {
    const payload = body === null ? null : JSON.stringify(body);
    const headers = payload === null ? {} : { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) };
    const req = http.request({ host: '127.0.0.1', port, path: rawPath, method, headers }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({
        status: res.statusCode,
        headers: res.headers,
        body: Buffer.concat(chunks).toString('utf8'),
      }));
    });
    req.on('error', reject);
    if (payload !== null) req.write(payload);
    req.end();
  });
}

function rawGet(port, rawPath) {
  return rawRequest(port, 'GET', rawPath);
}

async function waitForHealth(port, timeoutMs = 4000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await rawGet(port, '/api/health');
      if (res.status === 200) return res;
    } catch {
      // retry until listening
    }
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`server did not start on port ${port} within ${timeoutMs}ms`);
}

function assertWellFormedSvg(xml, rel) {
  const cleaned = xml
    .replace(/^\s*<\?xml[\s\S]*?\?>\s*/i, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .trim();
  assert.ok(cleaned.startsWith('<svg') && cleaned.endsWith('</svg>'), `${rel} must be a complete SVG element`);
  assert.ok(!/<script\b/i.test(cleaned), `${rel} must not contain script tags`);
  assert.ok(!/\son[a-z]+\s*=/i.test(cleaned), `${rel} must not contain inline event handlers`);

  const stack = [];
  let rootCount = 0;
  const tagRe = /<(\/)?([a-zA-Z][\w:.-]*)(?:\s[^<>]*?)?(\/)?>/g;
  let match;
  let lastIndex = 0;
  while ((match = tagRe.exec(cleaned)) !== null) {
    const between = cleaned.slice(lastIndex, match.index);
    assert.ok(!/[<>]/.test(between), `${rel} has malformed angle bracket near index ${lastIndex}`);
    lastIndex = tagRe.lastIndex;

    const [, isClose, name, isSelfClosing] = match;
    if (isClose) {
      const open = stack.pop();
      assert.equal(open, name, `${rel} mismatched closing tag </${name}> (expected </${open || 'EOF'}>)`);
    } else if (!isSelfClosing) {
      if (stack.length === 0) rootCount += 1;
      stack.push(name);
    } else if (stack.length === 0) {
      rootCount += 1;
    }
  }
  assert.ok(!/[<>]/.test(cleaned.slice(lastIndex)), `${rel} has trailing unclosed angle bracket`);
  assert.equal(stack.length, 0, `${rel} has unclosed tags: ${stack.join(', ')}`);
  assert.equal(rootCount, 1, `${rel} must have exactly one root SVG element`);
}

test('package.json maintains zero external dependencies', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.equal(pkg.type, 'module');
  assert.equal(pkg.license, 'MIT');
  assert.equal(pkg.dependencies, undefined, 'CDE kernel must stay zero-dependency');
  assert.equal(pkg.devDependencies, undefined, 'CDE kernel must stay zero-dependency');
  assert.ok(pkg.scripts?.test, 'package.json must define test script');
});

test('server.mjs, public/app.js, and public/publish.js pass syntax check', () => {
  execFileSync(process.execPath, ['--check', path.join(ROOT, 'server.mjs')]);
  execFileSync(process.execPath, ['--check', path.join(ROOT, 'public', 'app.js')]);
  execFileSync(process.execPath, ['--check', path.join(ROOT, 'public', 'publish.js')]);
});

test('plugins/*.json satisfy plugin contract', () => {
  const dir = path.join(ROOT, 'plugins');
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.json')).sort();
  assert.ok(files.length >= 5, 'expected at least 5 default plugin manifests');

  const ids = new Set();
  for (const file of files) {
    const manifest = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'));
    assert.equal(typeof manifest.id, 'string', `${file}: missing id`);
    assert.ok(!ids.has(manifest.id), `${file}: duplicate plugin id ${manifest.id}`);
    ids.add(manifest.id);
    assert.equal(typeof manifest.name, 'string', `${file}: missing name`);
    assert.ok(VALID_SLOTS.has(manifest.slot), `${file}: invalid slot ${manifest.slot}`);
    assert.ok(VALID_TRANSPORTS.has(manifest.transport), `${file}: invalid transport ${manifest.transport}`);
  }
});

test('server.mjs enforces path traversal guard, encoding validation, allowlist, and SVG sandbox over HTTP', async () => {
  const src = fs.readFileSync(path.join(ROOT, 'server.mjs'), 'utf8');
  assert.match(src, /function\s+safeJoin\s*\(/, 'server.mjs must define safeJoin');
  assert.match(src, /process\.env\.CDE_HOST\s*\|\|\s*'127\.0\.0\.1'/, 'default bind host must stay loopback');

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'cde-test-'));
  const articleDir = path.join(tmpRoot, 'articles', 'demo');
  fs.mkdirSync(articleDir, { recursive: true });
  fs.writeFileSync(path.join(articleDir, 'article.md'), '# Demo\n', 'utf8');
  fs.writeFileSync(path.join(articleDir, 'ok.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  fs.writeFileSync(path.join(articleDir, 'ok.svg'), '<svg xmlns="http://www.w3.org/2000/svg"></svg>', 'utf8');
  fs.writeFileSync(path.join(articleDir, 'note.txt'), 'secret-note', 'utf8');
  fs.writeFileSync(path.join(tmpRoot, 'outside.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]));

  const port = await getFreePort();
  const child = spawn(process.execPath, [path.join(ROOT, 'server.mjs')], {
    env: { ...process.env, CDE_PORT: String(port), CDE_HOST: '127.0.0.1', CDE_WORKSPACE: tmpRoot },
    stdio: 'ignore',
  });

  try {
    const health = await waitForHealth(port);
    assert.equal(health.status, 200);
    assert.equal(JSON.parse(health.body).ok, true);

    const logo = await rawGet(port, '/logo.svg');
    assert.equal(logo.status, 200);
    assert.equal(logo.headers['content-type'], 'image/svg+xml');
    assert.equal(logo.headers['x-content-type-options'], 'nosniff');
    assertWellFormedSvg(logo.body, '/logo.svg');

    const png = await rawGet(port, '/api/articles/demo/asset/ok.png');
    assert.equal(png.status, 200);
    assert.equal(png.headers['content-type'], 'image/png');
    assert.equal(png.headers['x-content-type-options'], 'nosniff');

    const svg = await rawGet(port, '/api/articles/demo/asset/ok.svg');
    assert.equal(svg.status, 200);
    assert.equal(svg.headers['content-type'], 'image/svg+xml');
    assert.equal(svg.headers['x-content-type-options'], 'nosniff');
    assert.equal(svg.headers['content-security-policy'], "sandbox; default-src 'none'");

    const txt = await rawGet(port, '/api/articles/demo/asset/note.txt');
    assert.equal(txt.status, 403);

    const traverseFile = await rawGet(port, '/api/articles/demo/asset/..%2F..%2Foutside.png');
    assert.equal(traverseFile.status, 404);

    // WHATWG URL normalizes pure %2e%2e segments before routing, still denied with 404
    const traverseSlugNormalized = await rawGet(port, '/api/articles/%2e%2e/asset/outside.png');
    assert.equal(traverseSlugNormalized.status, 404);

    // Encoded separator reaches /api/articles/ handler and is rejected with 400
    const traverseSlugEncodedSep = await rawGet(port, '/api/articles/..%5Coutside');
    assert.equal(traverseSlugEncodedSep.status, 400);
    assert.equal(JSON.parse(traverseSlugEncodedSep.body).error, 'Invalid slug');

    const dotSlug = await rawGet(port, '/api/articles/.');
    assert.equal(dotSlug.status, 400);

    const badEncoding = await rawGet(port, '/api/articles/%E0%A4%A');
    assert.equal(badEncoding.status, 400);
    assert.equal(JSON.parse(badEncoding.body).error, 'Invalid URL encoding');

    const created = await rawRequest(port, 'POST', '/api/articles', { title: '新草稿' });
    assert.equal(created.status, 201);
    const listed = await rawGet(port, '/api/articles');
    const hit = JSON.parse(listed.body).articles.find((a) => a.title === '新草稿');
    assert.ok(hit, 'created article must appear in list');
    assert.equal(hit.status, 'drafting', 'newly created articles must default to drafting status');
  } finally {
    child.kill();
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('publish.js parses semantic AST and normalizes output cleanly per platform', () => {
  const sample = [
    '# 主标题',
    '',
    '这是 **加粗**、*斜体*、~~删除~~、`code` 和 [安全链接](https://example.com) 与 [危险链接](javascript:alert(1))。',
    '',
    '## 小节标题',
    '',
    '> 一句引用文字 <script>alert(1)</script>',
    '',
    '- 列表一',
    '- 列表二',
    '',
    '1. 步骤一',
    '2. 步骤二',
    '',
    '| 列A | 列B |',
    '| --- | --- |',
    '| 值1 | 值2 |',
    '',
    '```js',
    'const x = 1;',
    '```',
    '',
    '【此处插入图片：图1】',
    '',
    '---',
    '',
    '收尾段落。'.repeat(40),
  ].join('\n');

  const ast = parseMarkdownAst(sample);
  const types = new Set(ast.map((b) => b.type));
  for (const expected of ['heading', 'paragraph', 'blockquote', 'list', 'table', 'code', 'image_placeholder', 'hr']) {
    assert.ok(types.has(expected), `AST missing block type ${expected}`);
  }

  const opts = {
    slug: 'demo',
    title: '主标题',
    manifest: { images: [{ placeholder: '【此处插入图片：图1】', file: 'cover.png', caption: '配图' }] },
  };
  assert.equal(countLocalImages(ast, opts), 1);

  // WeChat adapter: inline CSS, full layout, safe links & XSS escaping
  const wxPreview = renderWechatHtml(ast, { ...opts, forClipboard: false });
  assert.ok(wxPreview.includes('/api/articles/demo/asset/cover.png'), 'WeChat preview should resolve local image URL');
  assert.ok(!wxPreview.includes('<script>'), 'raw HTML must be escaped');
  assert.ok(!wxPreview.includes('javascript:'), 'javascript: URLs must be stripped');
  assert.ok(!/<style\b/i.test(wxPreview), 'WeChat HTML must not rely on <style> tags');
  assert.ok(!/\sclass=/i.test(wxPreview), 'WeChat HTML must use inline styles only');

  const wxClip = renderWechatHtml(ast, { ...opts, forClipboard: true });
  assert.ok(!wxClip.includes('/api/articles/demo/asset/'), 'clipboard HTML must not leak localhost asset URLs');
  assert.ok(wxClip.includes('cover.png'), 'clipboard HTML should remind user about local image file');

  // Xiaohongshu adapter
  const cards = renderXhsCards(ast, opts);
  assert.ok(cards.length >= 2, 'expected cover + body XHS cards');
  assert.equal(cards[0].type, 'cover');
  assert.equal(cards[0].coverImg?.file, 'cover.png');
  assert.equal(cards[cards.length - 1].index, cards.length);

  // X Thread adapter
  const thread = renderXThread(ast);
  assert.ok(thread.length >= 2, 'long article should split into multiple X posts');
  for (const post of thread) {
    assert.ok(post.weight <= 280, `X post ${post.index} exceeds 280 weighted chars: ${post.weight}`);
    assert.equal(post.weight, xWeightedLength(post.text));
  }
});

test('core documentation, license, and SVG assets exist and are well-formed', () => {
  for (const rel of ['README.md', 'README_ZH.md', 'ARCHITECTURE.md', 'AGENTS.md', 'LICENSE', 'assets/logo.svg', 'assets/banner.svg']) {
    const full = path.join(ROOT, rel);
    assert.ok(fs.existsSync(full), `missing required file: ${rel}`);
    assert.ok(fs.statSync(full).size > 0, `empty file: ${rel}`);
  }
  for (const rel of ['assets/logo.svg', 'assets/banner.svg']) {
    const svg = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    assertWellFormedSvg(svg, rel);
  }
});
