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
  blockKind,
  joinBlocks,
  renderLiveBlockHtml,
  splitBlocks,
} from '../public/live-editor.js';
import {
  astToPlainText,
  countLocalImages,
  parseMarkdownAst,
  renderWechatHtml,
  renderXThread,
  renderXThreadPreviewHtml,
  renderXhsCards,
  renderXhsPreviewHtml,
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

test('server.mjs, public/app.js, public/publish.js, and public/live-editor.js pass syntax check', () => {
  execFileSync(process.execPath, ['--check', path.join(ROOT, 'server.mjs')]);
  execFileSync(process.execPath, ['--check', path.join(ROOT, 'public', 'app.js')]);
  execFileSync(process.execPath, ['--check', path.join(ROOT, 'public', 'publish.js')]);
  execFileSync(process.execPath, ['--check', path.join(ROOT, 'public', 'live-editor.js')]);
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
    const createdSlug = JSON.parse(created.body).article.slug;

    // Issue #9: duplicate title must allocate a unique slug instead of overwriting existing article
    const dup = await rawRequest(port, 'POST', '/api/articles', { title: '新草稿' });
    assert.equal(dup.status, 201);
    const dupSlug = JSON.parse(dup.body).article.slug;
    assert.notEqual(dupSlug, createdSlug, 'duplicate POST /api/articles must not overwrite existing slug');

    const listed = await rawGet(port, '/api/articles');
    const hit = JSON.parse(listed.body).articles.find((a) => a.slug === createdSlug);
    assert.ok(hit, 'created article must appear in list');
    assert.equal(hit.status, 'drafting', 'newly created articles must default to drafting status');

    // Issue #9: PUT on a manifest-less draft must keep status as drafting (not flip to ready)
    const putDemo = await rawRequest(port, 'PUT', '/api/articles/demo', { title: 'Demo Edited', content: '# Demo Edited\n' });
    assert.equal(putDemo.status, 200);
    const afterPut = await rawGet(port, '/api/articles');
    const demoItem = JSON.parse(afterPut.body).articles.find((a) => a.slug === 'demo');
    assert.equal(demoItem.status, 'drafting', 'saving manifest-less draft must stay drafting');
  } finally {
    child.kill();
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('publish.js parses semantic AST and normalizes output cleanly per platform', () => {
  const sample = [
    '# 主标题',
    '',
    '这是 **2 * 3 = 6**、*斜体*、~~删除~~、`code`、[维基链接](https://en.wikipedia.org/wiki/Flow_(psychology)) 与 [危险链接](javascript:alert(1))。',
    '',
    '## 一级小节',
    '### 二级小节',
    '#### 四级标题',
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
    '```js title="demo.js"',
    'const x = 1;',
    '```',
    '',
    '围栏之后的正常段落。',
    '',
    '【此处插入图片：图1】',
    '',
    '![本地图](/api/articles/demo/asset/inline.png)',
    '',
    '---',
    '',
    'Sentence one. Sentence two. Sentence three. '.repeat(12),
    '',
    '收尾段落。'.repeat(55),
  ].join('\n');

  const ast = parseMarkdownAst(sample);
  const types = new Set(ast.map((b) => b.type));
  for (const expected of ['heading', 'paragraph', 'blockquote', 'list', 'table', 'code', 'image_placeholder', 'image', 'hr']) {
    assert.ok(types.has(expected), `AST missing block type ${expected}`);
  }
  // Issue #10: info-string fence must close cleanly so subsequent text stays paragraph (not inverted code)
  assert.ok(ast.some((b) => b.type === 'code' && b.lang === 'js' && b.value === 'const x = 1;'));
  assert.ok(ast.some((b) => b.type === 'paragraph' && astToPlainText([b]).includes('围栏之后的正常段落')));

  const opts = {
    slug: 'demo',
    title: '主标题',
    manifest: { images: [{ placeholder: '【此处插入图片：图1】', file: 'cover.png', caption: '配图' }] },
  };
  // Issue #11: counts both placeholder local images and Markdown /api/articles/ local images
  assert.equal(countLocalImages(ast, opts), 2);

  // Issue #8 & #10: valid uncorrupted style attribute, balanced-paren URL, bold with inner *
  const wxPreview = renderWechatHtml(ast, { ...opts, forClipboard: false });
  assert.match(wxPreview, /^<section style="font-family:[^"]*PingFang SC[^"]*;background:#ffffff;color:#2c2c2e;font-size:15px;/, 'root <section> style attribute must not be truncated by double quotes');
  assert.ok(wxPreview.includes('https://en.wikipedia.org/wiki/Flow_(psychology)'), 'URL with balanced parens must stay intact');
  assert.ok(wxPreview.includes('>2 * 3 = 6</strong>'), 'bold containing single * must parse cleanly');
  assert.ok(wxPreview.includes('/api/articles/demo/asset/cover.png'), 'WeChat preview should resolve local image URL');
  assert.ok(!wxPreview.includes('<script>'), 'raw HTML must be escaped');
  assert.ok(!wxPreview.includes('javascript:'), 'javascript: URLs must be stripped');
  assert.ok(!/<style\b/i.test(wxPreview), 'WeChat HTML must not rely on <style> tags');
  assert.ok(!/\sclass=/i.test(wxPreview), 'WeChat HTML must use inline styles only');

  const wxClip = renderWechatHtml(ast, { ...opts, forClipboard: true });
  assert.ok(!wxClip.includes('/api/articles/demo/asset/'), 'clipboard HTML must not leak localhost asset URLs (placeholder or Markdown)');
  assert.ok(wxClip.includes('cover.png') && wxClip.includes('inline.png'), 'clipboard HTML should remind user about all local images');

  // Issue #8 & #10: XHS keeps consecutive headings, h4, table, splits long paragraphs, valid style attrs
  const cards = renderXhsCards(ast, opts);
  assert.ok(cards.length >= 3, 'expected cover + multiple paginated body XHS cards');
  assert.equal(cards[0].type, 'cover');
  assert.equal(cards[0].coverImg?.file, 'cover.png');
  assert.equal(cards[cards.length - 1].index, cards.length);
  const xhsHtml = renderXhsPreviewHtml(cards);
  assert.ok(!/style="[^"]*""/.test(xhsHtml), 'XHS style attribute must not break on font quotes');
  assert.ok(xhsHtml.includes('一级小节') && xhsHtml.includes('二级小节') && xhsHtml.includes('四级标题'), 'XHS must retain consecutive headings and h4');
  assert.ok(xhsHtml.includes('值1'), 'XHS must retain table content');
  assert.ok(astToPlainText(ast).includes('值1'), 'plain text fallback must retain table content');

  // Issue #8 & #10: X Thread preserves English spaces, keeps table/code, valid style attrs, <= 280 weight
  const thread = renderXThread(ast);
  assert.ok(thread.length >= 2, 'long article should split into multiple X posts');
  const joinedThread = thread.map((p) => p.text).join('\n');
  assert.ok(joinedThread.includes('Sentence one. Sentence two.'), 'X Thread must preserve English sentence spaces');
  assert.ok(joinedThread.includes('值1') && joinedThread.includes('const x = 1;'), 'X Thread must retain table and code content');
  for (const post of thread) {
    assert.ok(post.weight <= 280, `X post ${post.index} exceeds 280 weighted chars: ${post.weight}`);
    assert.equal(post.weight, xWeightedLength(post.text));
  }
  const xHtml = renderXThreadPreviewHtml(thread);
  assert.ok(xHtml.includes("font-family:-apple-system") && !/font-family:[^"]*"PingFang/.test(xHtml), 'X preview style attribute must not break on font quotes');
});

test('live-editor.js splits blocks cleanly, preserves fenced code (~~~ / nested / multi-blank), and renders safe Live Preview HTML', () => {
  const doc = [
    '# 标题一',
    '',
    '第一段包含 **加粗**、`code` 与 [链接](https://example.com) 和 [危险](javascript:alert(1))。',
    '',
    '````md',
    '```js',
    'const a = 1;',
    '',
    '',
    'const b = 2;',
    '```',
    '````',
    '',
    '~~~py',
    'x = 1',
    '',
    'y = 2',
    '~~~',
    '',
    '| 列A | 列B |',
    '| --- | --- |',
    '| 值1 | 值2 |',
    '',
    '> 引用 <script>x</script>',
    '',
    '【此处插入图片：图1】',
  ].join('\n');

  const blocks = splitBlocks(doc);
  assert.equal(blocks.length, 7);
  assert.equal(blockKind(blocks[0], { isFirst: true }), 'h1');
  assert.equal(blockKind(blocks[1]), 'p');
  assert.equal(blockKind(blocks[2]), 'code');
  assert.ok(blocks[2].includes('\n\n\n'), 'consecutive blank lines inside 4-backtick nested code block must stay intact');
  assert.equal(blockKind(blocks[3]), 'code');
  assert.ok(blocks[3].includes('\n\n'), 'blank line inside ~~~ code block must stay intact');
  assert.equal(blockKind(blocks[4]), 'table');
  assert.equal(blockKind(blocks[5]), 'quote');
  assert.equal(blockKind(blocks[6]), 'img');
  assert.equal(joinBlocks(blocks), doc, 'round-trip joinBlocks(splitBlocks(doc)) must preserve consecutive blank lines inside fences');

  const h1Html = renderLiveBlockHtml(blocks[0], { isFirst: true });
  assert.ok(h1Html.includes('lp-h1') && !h1Html.includes('# '), 'inactive heading hides # marker');

  // Mid-document raw <p> must NOT be promoted to <h1>
  const midP = renderLiveBlockHtml('<p>中间标签</p>', { isFirst: false });
  assert.ok(!midP.includes('lp-h1') && midP.includes('&lt;p&gt;'), 'non-first raw <p> must not turn into h1');

  const pHtml = renderLiveBlockHtml(blocks[1]);
  assert.ok(pHtml.includes('<strong>加粗</strong>') && !pHtml.includes('**'), 'inactive bold hides ** markers');
  assert.ok(!pHtml.includes('javascript:'), 'Live Preview must strip javascript: URLs');

  const qHtml = renderLiveBlockHtml(blocks[5]);
  assert.ok(!qHtml.includes('<script>'), 'Live Preview must escape raw HTML');

  const emptyPlaceholder = renderLiveBlockHtml('', { showPlaceholder: true });
  assert.ok(emptyPlaceholder.includes('lp-placeholder'), 'empty document should show quiet placeholder');

  const imgHtml = renderLiveBlockHtml(blocks[6], {
    slug: 'demo',
    manifest: { images: [{ placeholder: '【此处插入图片：图1】', file: 'pic.png', caption: '说明' }] },
  });
  assert.ok(imgHtml.includes('/api/articles/demo/asset/pic.png'), 'Live Preview renders real local image inline');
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
