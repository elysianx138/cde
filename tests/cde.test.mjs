import test from 'node:test';
import { createRuntime } from '../public/plugin-runtime.js';
import { createPluginHost, validatePackage } from '../plugin-host.mjs';
import { catalog, shortcuts } from '../public/plugin-catalog.js';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  MAX_BROWSER_TABS,
  buildLaunchpadEntries,
  normalizeBrowserInput,
  sanitizeBrowserBounds,
} from '../desktop/browser-core.mjs';
import {
  buildErrorRecoveryDataUrl,
  buildErrorRecoveryHtml,
  buildSplashDataUrl,
  buildSplashHtml,
  isLoopbackRetryUrl,
  loadMascotDataUri,
} from '../desktop/splash.mjs';
import {
  compareSemver,
  evaluateRelease,
  isAllowedDownloadUrl,
  isSafeReleasePageUrl,
  parseSemver,
  parseSha256Digest,
  sanitizeInstallerFilename,
  selectReleaseAsset,
} from '../desktop/updater-core.mjs';
import {
  DESKTOP_PARTITION,
  buildEditorCheckScript,
  buildFillTitleScript,
  buildFocusBodyScript,
  hasSessionCookie,
  isLoginUrl,
  isSafePlatformNavUrl,
  loadDesktopProtocols,
  resolveLocalAssetFilePath,
  resolveWechatTokenRedirect,
  sanitizeChromeUserAgent,
  splitHtmlIntoSegments,
  splitMarkdownIntoSegments,
  validateDesktopConfig,
} from '../desktop/publisher-core.mjs';
import {
  buildCosePayload,
  createCoseBridge,
  extractPlainDesc,
  safeExternalUrl,
  safePublicThumb,
} from '../public/cose-bridge.js';
import {
  AGENT_CATALOG,
  buildAgentSpawnArgs,
  buildCreatorPrompt,
  classifyAgentError,
  createAgentStreamParser,
  discoverLocalAgents,
  findExecutable,
  listAgentModels,
  parseAgentModelsOutput,
  quoteWinCmdArg,
  readLocalConfiguredModels,
  sanitizeModelId,
  sanitizeSessionId,
  spawnLocalAgent,
  stripAnsi,
} from '../agent-runner.mjs';
import {
  normalizeArticleStatus,
  parseFrontmatter,
  serializeFrontmatter,
  stripFrontmatter,
} from '../public/frontmatter.js';
import {
  VALID_CODE_MODES,
  VALID_LINK_MODES,
  VALID_PROTOCOL_FORMATS,
  VALID_STYLE_MODES,
  VALID_TABLE_MODES,
  analyzeSanitizerDiff,
  checkProtocolConformance,
  compileForProtocol,
} from '../public/protocol-compiler.js';
import {
  blockKind,
  joinBlocks,
  renderLiveBlockHtml,
  splitBlocks,
} from '../public/live-editor.js';
import {
  astToPlainText,
  countLocalImages,
  isLocalAssetUrl,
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
    const req = http.request({ host: '127.0.0.1', port, path: rawPath, method, headers, agent: false }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('error', (err) => {
        err.message = `RES ${method} ${rawPath}: ${err.message}`;
        reject(err);
      });
      res.on('end', () => resolve({
        status: res.statusCode,
        headers: res.headers,
        body: Buffer.concat(chunks).toString('utf8'),
      }));
    });
    req.on('error', (err) => {
      err.message = `${method} ${rawPath}: ${err.message}`;
      reject(err);
    });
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

test('server.mjs, public/*, and desktop/* modules pass syntax check', () => {
  execFileSync(process.execPath, ['--check', path.join(ROOT, 'server.mjs')]);
  execFileSync(process.execPath, ['--check', path.join(ROOT, 'agent-runner.mjs')]);
  execFileSync(process.execPath, ['--check', path.join(ROOT, 'public', 'app.js')]);
  execFileSync(process.execPath, ['--check', path.join(ROOT, 'public', 'frontmatter.js')]);
  execFileSync(process.execPath, ['--check', path.join(ROOT, 'public', 'publish.js')]);
  execFileSync(process.execPath, ['--check', path.join(ROOT, 'public', 'protocol-compiler.js')]);
  execFileSync(process.execPath, ['--check', path.join(ROOT, 'public', 'cose-bridge.js')]);
  execFileSync(process.execPath, ['--check', path.join(ROOT, 'public', 'live-editor.js')]);
  execFileSync(process.execPath, ['--check', path.join(ROOT, 'public', 'vendor', 'cm6-editor.js')]);
  execFileSync(process.execPath, ['--check', path.join(ROOT, 'editor-bundle', 'src', 'index.js')]);
  execFileSync(process.execPath, ['--check', path.join(ROOT, 'desktop', 'browser-core.mjs')]);
  execFileSync(process.execPath, ['--check', path.join(ROOT, 'desktop', 'browser.mjs')]);
  execFileSync(process.execPath, ['--check', path.join(ROOT, 'desktop', 'publisher-core.mjs')]);
  execFileSync(process.execPath, ['--check', path.join(ROOT, 'desktop', 'publisher.mjs')]);
  execFileSync(process.execPath, ['--check', path.join(ROOT, 'desktop', 'splash.mjs')]);
  execFileSync(process.execPath, ['--check', path.join(ROOT, 'desktop', 'updater-core.mjs')]);
  execFileSync(process.execPath, ['--check', path.join(ROOT, 'desktop', 'updater.mjs')]);
  execFileSync(process.execPath, ['--check', path.join(ROOT, 'desktop', 'preload.cjs')]);
  execFileSync(process.execPath, ['--check', path.join(ROOT, 'desktop', 'main.mjs')]);
});

test('official plugin discovery has unique entries, creator guidance and bundled previews', async () => {
  const { createCenter } = await import('../public/plugin-center.js');
  assert.equal(typeof createCenter, 'function');
  assert.equal(new Set(catalog.map(item=>item.id)).size, catalog.length);
  assert.ok(catalog.some(item=>item.featured));
  for (const item of catalog) {
    assert.ok(!item.id.startsWith('local.'));
    for (const field of ['name','category','description','guide','access']) {
      assert.ok(item[field]?.trim(), item.id + ' needs ' + field);
    }
    assert.ok(item.features.length > 0);
    if (item.featured) assert.ok(item.preview);
    if (!item.preview) continue;
    assert.match(item.preview,/^[a-z-]+$/);
    const png = fs.readFileSync(path.join(ROOT,'public','assets','plugins',item.preview+'.png'));
    assert.equal(png.subarray(1,4).toString(), 'PNG');
    assert.ok(png.readUInt32BE(16) >= 720 && png.readUInt32BE(20) >= 200);
  }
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
  const vaultRoot = path.join(tmpRoot, 'vault');
  const assetsDir = path.join(vaultRoot, 'assets');
  fs.mkdirSync(assetsDir, { recursive: true });
  fs.writeFileSync(path.join(vaultRoot, 'demo.md'), '# Demo\n', 'utf8');
  fs.writeFileSync(path.join(assetsDir, 'ok.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  fs.writeFileSync(path.join(assetsDir, 'ok.svg'), '<svg xmlns="http://www.w3.org/2000/svg"></svg>', 'utf8');
  fs.writeFileSync(path.join(assetsDir, 'note.txt'), 'secret-note', 'utf8');
  fs.writeFileSync(path.join(tmpRoot, 'outside.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]));

  const port = await getFreePort();
  const child = spawn(process.execPath, [path.join(ROOT, 'server.mjs')], {
    env: { ...process.env, USERPROFILE: tmpRoot, HOME: tmpRoot, CDE_PORT: String(port), CDE_HOST: '127.0.0.1', CDE_WORKSPACE: vaultRoot },
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  let childStderr = '';
  child.stderr.on('data', (chunk) => { childStderr += chunk.toString('utf8'); });

  try {
    const health = await waitForHealth(port);
    assert.equal(health.status, 200);
    const healthJson = JSON.parse(health.body);
    const rootPkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
    assert.equal(healthJson.ok, true);
    assert.equal(healthJson.version, rootPkg.version, '/api/health must report package.json version');
    assert.equal(healthJson.indexReady, true, '/api/health must report indexReady: true');

    const url = 'http://127.0.0.1:' + port + '/api/extensions';
    const setPlugin = (id, enabled, origin = 'http://127.0.0.1:' + port) => fetch(url, {
      method:'PUT', headers:{'X-CDE-Workspace':'1', origin}, body:JSON.stringify({id,action:'toggle',enabled}),
    });
    assert.equal((await rawGet(port, '/api/extensions')).status,403);
    assert.equal((await setPlugin('ai',false,'https://example.org')).status,403);
    for (const id of ['ai','publish','style','radar']) assert.equal((await setPlugin(id,false)).status,200);
    for (const route of ['agents','chats','protocols']) assert.equal((await rawGet(port,'/api/'+route)).status,403);
    assert.deepEqual(JSON.parse((await rawGet(port,'/api/styles')).body).profiles,[]);
    const manifestList = JSON.parse((await rawGet(port,'/api/plugins')).body).plugins;
    assert.equal(manifestList.some(p=>['agent','publish','radar','style'].includes(p.slot)),false);
    for (const id of ['ai','publish','style','radar']) assert.equal((await setPlugin(id,true)).status,200);

    const logo = await rawGet(port, '/logo.svg');
    assert.equal(logo.status, 200);
    assert.equal(logo.headers['content-type'], 'image/svg+xml');
    assert.equal(logo.headers['x-content-type-options'], 'nosniff');
    assertWellFormedSvg(logo.body, '/logo.svg');

    const png = await rawGet(port, '/api/articles/demo.md/asset/assets/ok.png');
    assert.equal(png.status, 200);
    assert.equal(png.headers['content-type'], 'image/png');
    assert.equal(png.headers['x-content-type-options'], 'nosniff');

    const svg = await rawGet(port, '/api/articles/demo.md/asset/assets/ok.svg');
    assert.equal(svg.status, 200);
    assert.equal(svg.headers['content-type'], 'image/svg+xml');
    assert.equal(svg.headers['x-content-type-options'], 'nosniff');
    assert.equal(svg.headers['content-security-policy'], "sandbox; default-src 'none'");

    const txt = await rawGet(port, '/api/articles/demo.md/asset/assets/note.txt');
    assert.equal(txt.status, 403);

    const traverseFile = await rawGet(port, '/api/articles/demo.md/asset/..%2Foutside.png');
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
    assert.equal(createdSlug, '新草稿.md', 'new article must be a flat .md file directly in Vault root');
    assert.equal(hit.status, 'draft', 'newly created articles must default to draft status in YAML Frontmatter');
    assert.equal(fs.existsSync(path.join(vaultRoot, '新草稿.md')), true, 'flat .md file must exist directly in Vault root');
    assert.equal(fs.existsSync(path.join(vaultRoot, 'articles')), false, 'must NOT inject an extra articles/ folder into Vault');

    // PUT preserves draft status in Frontmatter without flipping to ready
    const putDemo = await rawRequest(port, 'PUT', '/api/articles/demo.md', { title: 'Demo Edited', content: '# Demo Edited\n' });
    assert.equal(putDemo.status, 200);
    const afterPut = await rawGet(port, '/api/articles');
    const demoItem = JSON.parse(afterPut.body).articles.find((a) => a.slug === 'demo.md');
    assert.equal(demoItem.status, 'draft', 'saving draft must stay draft');

    // PATCH /api/articles/:slug/meta updates status & multi-platform distribution ledger in Frontmatter
    const patchReady = await rawRequest(port, 'PATCH', '/api/articles/demo.md/meta', {
      status: 'ready',
      publishedAdd: ['wechat', 'zhihu'],
    });
    assert.equal(patchReady.status, 200);
    const patchedArt = JSON.parse(patchReady.body).article;
    assert.equal(patchedArt.status, 'ready');
    assert.equal(patchedArt.publishedCount, 2);
    assert.ok(patchedArt.published.wechat && patchedArt.published.zhihu);

    // Invalid status rejected with 400
    assert.equal((await rawRequest(port, 'PATCH', '/api/articles/demo.md/meta', { status: 'invalid' })).status, 400);

    // Archive and verify Frontmatter persists across reads while content body stays clean
    const patchArch = await rawRequest(port, 'PATCH', '/api/articles/demo.md/meta', { status: 'archived' });
    assert.equal(patchArch.status, 200);
    const readDemo = JSON.parse((await rawGet(port, '/api/articles/demo.md')).body).article;
    assert.equal(readDemo.status, 'archived');
    assert.equal(readDemo.publishedCount, 2);
    assert.ok(!readDemo.content.startsWith('---'), 'GET article content must return clean prose body without raw YAML header');

    const stale = await rawRequest(port, 'PUT', '/api/articles/demo.md', { baseContent: 'earlier', content: 'proposal' });
    assert.equal(stale.status, 409);
    assert.equal(JSON.parse((await rawGet(port, '/api/articles/demo.md')).body).article.content, readDemo.content);
    assert.equal((await rawRequest(port, 'PUT', '/api/articles/missing.md', { baseContent: '', content: 'proposal' })).status, 409);
    assert.equal(fs.existsSync(path.join(vaultRoot, 'missing.md')), false);

    const chatId = 'ab123456-1234-4567-8901-000000000000';
    const chat = { id: chatId, turns: [{ ask: '讨论选题', reply: '继续' }] };
    assert.equal((await rawRequest(port, 'PUT', '/api/chats/' + chatId, chat)).status, 200);
    assert.deepEqual(JSON.parse((await rawGet(port, '/api/chats')).body)[chatId], chat);
    assert.equal(fs.existsSync(path.join(vaultRoot, '.cde')), false);
    assert.equal((await rawRequest(port, 'DELETE', '/api/chats/' + chatId)).status, 200);
    assert.equal(JSON.parse((await rawGet(port, '/api/chats')).body)[chatId], undefined);
    assert.equal((await rawGet(port, '/mascot/idle.png')).headers['content-type'], 'image/png');
    const prefs = { enabled: false, text: '少用破折号' };
    assert.equal((await rawRequest(port, 'PUT', '/api/chats/memory', prefs)).status, 200);
    assert.deepEqual(JSON.parse((await rawGet(port, '/api/chats')).body).memory, prefs);
    const upload = name => fetch(`http://127.0.0.1:${port}/api/chat-files?name=${name}`, {
      method: 'POST', headers: { 'X-CDE-Attachment': '1' }, body: 'reference only',
    });
    assert.equal((await upload('fake.png')).status, 415);
    assert.equal((await upload('script.html')).status, 415);
    const { id } = await (await upload('notes.md')).json();
    assert.equal((await rawGet(port, '/api/chat-files/' + id)).body, 'reference only');
    assert.equal((await rawGet(port, '/api/chat-files/memory.json')).status, 404);
    assert.equal((await rawRequest(port, 'POST', '/api/agent/chat', { prompt: 'x', agentId: 'codex', files: ['../demo.md'] })).status, 404);
    assert.equal((await rawRequest(port, 'POST', '/api/agent/steer', { threadId: 'missing', text: 'x' })).status, 409);

    // Local CLI agent discovery endpoint
    const agentsResp = await rawGet(port, '/api/agents');
    assert.equal(agentsResp.status, 200);
    const agentsJson = JSON.parse(agentsResp.body);
    assert.ok(Array.isArray(agentsJson.agents) && agentsJson.agents.length >= 4);

    // Empty prompt rejected with 400
    assert.equal((await rawRequest(port, 'POST', '/api/agent/chat', { prompt: '   ' })).status, 400);

    // Declarative protocol registry & built-in Acid Test fixture endpoints
    const protos = await rawGet(port, '/api/protocols');
    assert.equal(protos.status, 200);
    const protoList = JSON.parse(protos.body).protocols;
    assert.ok(protoList.length >= 10, 'expected at least 10 platform protocols');
    assert.equal(protoList[0].id, 'wechat', 'wechat should be first default protocol');

    const fixResp = await rawGet(port, '/api/fixture/kitchen-sink');
    assert.equal(fixResp.status, 200);
    const fixArticle = JSON.parse(fixResp.body).article;
    assert.equal(fixArticle.isFixture, true);
    assert.ok(fixArticle.content.includes('Acid Test'));

    const fixSvg = await rawGet(port, '/api/fixture/asset/sample-cover.svg');
    assert.equal(fixSvg.status, 200);
    assert.equal(fixSvg.headers['content-type'], 'image/svg+xml');
    assert.equal(fixSvg.headers['x-content-type-options'], 'nosniff');
    assert.equal(fixSvg.headers['content-security-policy'], "sandbox; default-src 'none'");

    // Local image upload endpoint: POST /api/articles/:slug/asset
    const postRaw = (urlPath, buf, headers = {}) => new Promise((resolve, reject) => {
      const req = http.request({
        host: '127.0.0.1',
        port,
        path: urlPath,
        method: 'POST',
        headers: { 'Content-Length': buf.length, ...headers },
        agent: false,
      }, (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('error', (err) => {
          err.message = `POST_RES ${urlPath}: ${err.message}`;
          reject(err);
        });
        res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }));
      });
      req.on('error', (err) => {
        err.message = `POST ${urlPath}: ${err.message}`;
        reject(err);
      });
      req.end(buf);
    });

    const validPng = Buffer.from([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
      0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
    ]);
    const up1 = await postRaw('/api/articles/demo.md/asset', validPng, {
      'Content-Type': 'image/png',
      'X-Filename': encodeURIComponent('配图 01.png'),
    });
    assert.equal(up1.status, 201, `expected 201 for valid PNG upload, got ${up1.status}: ${up1.body}`);
    const up1Json = JSON.parse(up1.body);
    assert.match(up1Json.url, /^\/api\/articles\/demo\.md\/asset\/assets\/.+\.png$/);
    const fetchedUp1 = await rawGet(port, up1Json.url);
    assert.equal(fetchedUp1.status, 200);
    assert.equal(fetchedUp1.headers['content-type'], 'image/png');

    // Duplicate upload produces unique filename
    const up2 = await postRaw('/api/articles/demo.md/asset', validPng, {
      'Content-Type': 'image/png',
      'X-Filename': encodeURIComponent('配图 01.png'),
    });
    assert.equal(up2.status, 201);
    assert.notEqual(JSON.parse(up2.body).file, up1Json.file, 'duplicate upload must generate unique filename');

    // Disguised SVG or text file with image/png header must be rejected with 415
    const fakePng = await postRaw('/api/articles/demo.md/asset', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>'), {
      'Content-Type': 'image/png',
      'X-Filename': 'evil.png',
    });
    assert.equal(fakePng.status, 415, 'magic-byte check must reject SVG disguised as PNG');

    // Empty body rejected with 400
    const emptyUp = await postRaw('/api/articles/demo.md/asset', Buffer.alloc(0), { 'Content-Type': 'image/png' });
    assert.equal(emptyUp.status, 400);

    // Non-existent article slug rejected with 404
    const missingSlugUp = await postRaw('/api/articles/no-such-slug.md/asset', validPng, { 'Content-Type': 'image/png' });
    assert.equal(missingSlugUp.status, 404);

    // Slug with parentheses encodes ( and ) as %28 / %29 so Markdown image links never break
    fs.writeFileSync(path.join(vaultRoot, 'ai-(2026).md'), '# AI (2026)\n', 'utf8');
    const upParen = await postRaw('/api/articles/ai-(2026).md/asset', validPng, {
      'Content-Type': 'image/png',
      'X-Filename': 'shot.png',
    });
    assert.equal(upParen.status, 201);
    const upParenUrl = JSON.parse(upParen.body).url;
    assert.ok(upParenUrl.includes('%28') && upParenUrl.includes('%29'), 'returned asset URL must percent-encode parentheses');
    assert.equal((await rawGet(port, upParenUrl)).status, 200);

    // Traversal slug rejected with 400
    const travSlugUp = await postRaw('/api/articles/..%5Coutside/asset', validPng, { 'Content-Type': 'image/png' });
    assert.equal(travSlugUp.status, 400);

    // Vault folder CRUD + nested flat .md article creation + move + relative ./assets/ roundtrip
    const mkFolder = await rawRequest(port, 'POST', '/api/folders', { name: 'AI专栏' });
    assert.equal(mkFolder.status, 201);
    assert.equal(JSON.parse(mkFolder.body).folder.path, 'AI专栏');

    const mkSub = await rawRequest(port, 'POST', '/api/folders', { path: 'AI专栏/工具篇' });
    assert.equal(mkSub.status, 201);

    const nestedArt = await rawRequest(port, 'POST', '/api/articles', { title: '第一篇', folder: 'AI专栏/工具篇' });
    assert.equal(nestedArt.status, 201);
    const nestedSlug = JSON.parse(nestedArt.body).article.slug;
    assert.equal(nestedSlug, 'AI专栏/工具篇/第一篇.md');
    assert.equal(fs.existsSync(path.join(vaultRoot, 'AI专栏', '工具篇', '第一篇.md')), true);

    // Upload image into nested article -> saves to ./assets/ and returns portable relativeUrl
    const upNested = await postRaw(`/api/articles/${encodeURIComponent(nestedSlug)}/asset`, validPng, {
      'Content-Type': 'image/png',
      'X-Filename': 'cover.png',
    });
    assert.equal(upNested.status, 201);
    const upNestedJson = JSON.parse(upNested.body);
    assert.match(upNestedJson.relativeUrl, /^\.\/assets\/cover-.+\.png$/);
    assert.equal((await rawGet(port, upNestedJson.url)).status, 200);

    // Embed the relative image in the article before moving so sibling-asset mover carries it along
    await rawRequest(port, 'PUT', `/api/articles/${encodeURIComponent(nestedSlug)}`, {
      title: '第一篇',
      content: `# 第一篇\n\n![cover](${upNestedJson.relativeUrl})\n`,
    });

    // Move nested article to parent folder -> asset still resolves under new slug
    const moved = await rawRequest(port, 'POST', '/api/articles/move', { slug: nestedSlug, targetFolder: 'AI专栏' });
    assert.equal(moved.status, 200);
    const newSlug = JSON.parse(moved.body).newSlug;
    assert.equal(newSlug, 'AI专栏/第一篇.md');
    const movedAssetUrl = `/api/articles/${encodeURIComponent(newSlug)}/asset/${upNestedJson.file.split('/').map(encodeURIComponent).join('/')}`;
    assert.equal((await rawGet(port, movedAssetUrl)).status, 200, 'asset must remain accessible after moving article');

    // Empty subfolder deletion succeeds even when a leftover assets/ dir remains; non-empty parent returns 409
    const delEmpty = await rawRequest(port, 'DELETE', '/api/folders', { path: 'AI专栏/工具篇' });
    assert.equal(delEmpty.status, 200);
    const delNonEmpty = await rawRequest(port, 'DELETE', '/api/folders', { path: 'AI专栏' });
    assert.equal(delNonEmpty.status, 409, 'non-empty folder deletion must be refused');

    // Rename folder updates nested paths cleanly
    const renamed = await rawRequest(port, 'PATCH', '/api/folders', { from: 'AI专栏', to: '深度专栏' });
    assert.equal(renamed.status, 200);
    const afterRename = JSON.parse((await rawGet(port, '/api/articles')).body);
    assert.ok(afterRename.articles.some((a) => a.slug === '深度专栏/第一篇.md'), 'moved article should appear under renamed folder');
    assert.ok(afterRename.folders.some((f) => f.path === '深度专栏'), 'renamed folder should appear in folders list');

    // External .md file created directly in folder (e.g. by Obsidian) is discovered & readable
    fs.writeFileSync(path.join(vaultRoot, '深度专栏', '随笔.md'), '# 随笔标题\n\n内容\n', 'utf8');
    const withLoose = JSON.parse((await rawGet(port, '/api/articles')).body);
    const looseItem = withLoose.articles.find((a) => a.slug === '深度专栏/随笔.md');
    assert.ok(looseItem && looseItem.kind === 'file' && looseItem.title === '随笔标题');
    const readLoose = await rawGet(port, `/api/articles/${encodeURIComponent('深度专栏/随笔.md')}`);
    assert.equal(readLoose.status, 200);

    // Block moving folder into itself, hidden/traversal/reserved names, and hidden asset reads
    assert.equal((await rawRequest(port, 'PATCH', '/api/folders', { from: '深度专栏', to: '深度专栏/子目录' })).status, 400);
    assert.equal((await rawRequest(port, 'PATCH', '/api/folders', { from: '深度专栏', to: 'assets' })).status, 400);
    assert.equal((await rawRequest(port, 'POST', '/api/folders', { path: 'assets' })).status, 400);
    assert.equal((await rawRequest(port, 'POST', '/api/articles', { title: '非法', folder: '深度专栏/assets' })).status, 400);
    assert.equal((await rawRequest(port, 'POST', '/api/folders', { path: '.git' })).status, 400);
    assert.equal((await rawRequest(port, 'POST', '/api/folders', { path: '../escape' })).status, 400);
    fs.mkdirSync(path.join(vaultRoot, '深度专栏', '.hidden'), { recursive: true });
    fs.writeFileSync(path.join(vaultRoot, '深度专栏', '.hidden', 'secret.png'), validPng);
    assert.equal((await rawGet(port, `/api/articles/${encodeURIComponent('深度专栏/随笔.md')}/asset/.hidden/secret.png`)).status, 404);

    const fixMdForbidden = await rawGet(port, '/api/fixture/asset/kitchen-sink.md');
    assert.equal(fixMdForbidden.status, 403);

    const fixTraverse = await rawGet(port, '/api/fixture/asset/..%2Fserver.mjs');
    assert.equal(fixTraverse.status, 404);
  } catch (err) {
    if (childStderr) err.message = `${err.message}\n[server stderr]\n${childStderr}`;
    throw err;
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

test('protocols/*.json satisfy schema and pass Acid Test conformance suite across all platforms', () => {
  const dir = path.join(ROOT, 'protocols');
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.json')).sort();
  assert.ok(files.length >= 10, 'expected at least 10 declarative platform protocols');

  const md = fs.readFileSync(path.join(ROOT, 'fixtures', 'kitchen-sink.md'), 'utf8');
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'fixtures', 'article.json'), 'utf8'));
  const ast = parseMarkdownAst(md);
  // Match real browser fixture state: slug is null, assetBaseUrl serves /api/fixture/asset
  const opts = {
    slug: null,
    title: manifest.title,
    manifest,
    assetBaseUrl: '/api/fixture/asset',
  };

  const ids = new Set();
  for (const file of files) {
    const proto = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'));
    assert.equal(typeof proto.id, 'string', `${file}: missing id`);
    assert.ok(!ids.has(proto.id), `${file}: duplicate protocol id ${proto.id}`);
    ids.add(proto.id);
    assert.equal(typeof proto.name, 'string', `${file}: missing name`);
    assert.ok(VALID_PROTOCOL_FORMATS.has(proto.format), `${file}: invalid format ${proto.format}`);
    assert.ok(Array.isArray(proto.delivery) && proto.delivery.length > 0, `${file}: missing delivery`);
    assert.equal(typeof proto.verified, 'boolean', `${file}: verified must be boolean`);
    assert.match(String(proto.verifiedAt || ''), /^\d{4}-\d{2}-\d{2}$/, `${file}: invalid verifiedAt`);
    const caps = proto.capabilities || {};
    assert.ok(VALID_STYLE_MODES.has(caps.styleMode), `${file}: invalid styleMode ${caps.styleMode}`);
    assert.ok(VALID_LINK_MODES.has(caps.linkMode), `${file}: invalid linkMode ${caps.linkMode}`);
    assert.ok(VALID_TABLE_MODES.has(caps.tableMode), `${file}: invalid tableMode ${caps.tableMode}`);
    assert.ok(VALID_CODE_MODES.has(caps.codeMode), `${file}: invalid codeMode ${caps.codeMode}`);

    const compiled = compileForProtocol(ast, proto, opts);
    const check = checkProtocolConformance(compiled, proto);
    assert.equal(check.ok, true, `${file} failed conformance: ${check.violations.join('; ')}`);
    assert.ok(compiled.localImages >= 1, `${file}: expected local fixture image detection`);
    if (proto.id === 'xiaohongshu') {
      assert.equal(compiled.cards[0].coverImg?.url, '/api/fixture/asset/sample-cover.svg', 'XHS fixture cover must resolve via assetBaseUrl');
    }
  }

  // Regression tests for compileMarkdown security, custom capabilities, loopback IPv6/case, and fenced # comments
  assert.equal(isLocalAssetUrl('http://[::1]:8820/api/articles/a/asset/b.png'), true);
  assert.equal(isLocalAssetUrl('/API/articles/a/asset/b.png'), true);

  const hostileAst = parseMarkdownAst([
    '# 标题',
    '',
    '> 引用中的 [坏链接](javascript:alert(1)) 与 ![坏图](javascript:alert(2)) 与 ![本地](http://[::1]:8820/api/articles/a/asset/p.png)',
    '',
    '正文里的 [外链](https://example.com) 与 ![xss](javascript:alert(3))。',
    '',
    '```python',
    '# python comment inside fence should not fail dropLeadingH1',
    'print(1)',
    '```',
  ].join('\n'));

  const mdFootnoteProto = {
    id: 'test-md',
    name: 'Test MD',
    format: 'markdown',
    capabilities: { dropLeadingH1: true, linkMode: 'footnote', tableMode: 'keep', codeMode: 'fenced' },
  };
  const compiledMd = compileForProtocol(hostileAst, mdFootnoteProto, {});
  const mdCheck = checkProtocolConformance(compiledMd, mdFootnoteProto);
  assert.equal(mdCheck.ok, true, `markdown conformance failed: ${mdCheck.violations.join('; ')}`);
  assert.ok(compiledMd.copyText.includes('参考链接') && compiledMd.copyText.includes('https://example.com'), 'markdown footnote mode must emit reference list');
  assert.ok(!compiledMd.copyText.includes('javascript:'), 'markdown must not leak javascript: from blockquote or inline image');

  const shortThreadProto = {
    id: 'test-short-thread',
    name: 'Short Thread',
    format: 'thread',
    capabilities: { dropLeadingH1: true, maxWeightedChars: 120 },
  };
  const compiledThread = compileForProtocol(ast, shortThreadProto, opts);
  const threadCheck = checkProtocolConformance(compiledThread, shortThreadProto);
  assert.equal(threadCheck.ok, true, `custom thread maxWeightedChars failed: ${threadCheck.violations.join('; ')}`);
  assert.ok(!compiledThread.posts[0].text.includes('CDE 跨平台排版基准测试稿'), 'thread must honor dropLeadingH1');
});

test('cose-bridge.js builds protocol-compiled payloads and speaks COSE window.postMessage bridge safely', async () => {
  // 1. URL & thumb sanitization
  assert.equal(safeExternalUrl('https://mp.weixin.qq.com/cgi-bin/appmsg'), 'https://mp.weixin.qq.com/cgi-bin/appmsg');
  assert.equal(safeExternalUrl('javascript:alert(1)'), '');
  assert.equal(safePublicThumb('http://127.0.0.1:8820/api/articles/a/asset/cover.png'), '');
  assert.equal(safePublicThumb('http://127.0.0.1:8820/cover.png'), '');
  assert.equal(safePublicThumb('http://localhost:8080/x.png'), '');
  assert.equal(safePublicThumb('http://[::1]:8820/x.png'), '');
  assert.equal(safePublicThumb('http://0.0.0.0/x.png'), '');
  assert.equal(safePublicThumb('https://cdn.example.com/cover.png'), 'https://cdn.example.com/cover.png');
  assert.ok(!extractPlainDesc('# 标题\n\n**加粗** [链接](https://example.com)').includes('**'));

  // 2. Protocol-compiled COSE payloads across all 10 protocols
  const md = fs.readFileSync(path.join(ROOT, 'fixtures', 'kitchen-sink.md'), 'utf8');
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'fixtures', 'article.json'), 'utf8'));
  const ast = parseMarkdownAst(md);
  const opts = { slug: null, title: manifest.title, manifest, assetBaseUrl: '/api/fixture/asset' };

  for (const file of fs.readdirSync(path.join(ROOT, 'protocols')).filter((f) => f.endsWith('.json')).sort()) {
    const proto = JSON.parse(fs.readFileSync(path.join(ROOT, 'protocols', file), 'utf8'));
    const compiled = compileForProtocol(ast, proto, opts);
    const safeMarkdown = proto.format === 'html'
      ? compileForProtocol(ast, { ...proto, format: 'markdown' }, opts).copyText
      : '';
    const payload = buildCosePayload(proto, compiled, {
      title: manifest.title,
      safeMarkdown,
      thumb: 'http://127.0.0.1:8820/api/fixture/asset/sample-cover.svg',
    });
    assert.equal(payload.platformId, proto.coseId || proto.id);
    for (const key of ['title', 'body', 'markdown', 'wechatHtml', 'desc', 'thumb']) {
      assert.equal(typeof payload.content[key], 'string', `${file}: content.${key} must be string`);
    }
    assert.equal(payload.content.thumb, '', `${file}: local loopback thumb must be stripped`);
    assert.ok(!payload.content.markdown.includes('/api/fixture/asset/'), `${file}: content.markdown must not leak local fixture URLs`);
    if (proto.id === 'wechat') {
      assert.ok(payload.content.wechatHtml.includes('<section'), 'wechat payload must carry rich wechatHtml');
    }
    if (proto.id === 'sohu') {
      assert.equal(payload.content.wechatHtml, '', 'sohu should not populate wechatHtml');
      assert.ok(!/<section\b/i.test(payload.content.body), 'sohu body must be flattened');
    }
    if (proto.id === 'baijiahao') {
      assert.ok(payload.content.wechatHtml.length > 0 && !/<section\b/i.test(payload.content.wechatHtml), 'baijiahao wechatHtml must carry flattened HTML');
    }
    if (proto.id === 'juejin') {
      assert.ok(!payload.content.markdown.startsWith('# '), 'juejin markdown must drop leading H1');
    }
    if (proto.id === 'x') {
      assert.equal(payload.platformId, 'twitter', 'x protocol must map to COSE platformId twitter');
      assert.ok(payload.content.markdown.includes('1/'), 'twitter payload must contain thread text');
    }
  }

  // 3. Bridge postMessage lifecycle with mock window
  function createMockWindow(origin = 'http://127.0.0.1:8820') {
    const listeners = new Map();
    const sent = [];
    let responder = null;
    const win = {
      location: { origin },
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, new Set());
        listeners.get(type).add(fn);
      },
      removeEventListener(type, fn) {
        listeners.get(type)?.delete(fn);
      },
      dispatch(type, event) {
        for (const fn of listeners.get(type) || []) fn(event);
      },
      postMessage(msg, targetOrigin) {
        sent.push({ msg, targetOrigin });
        if (responder) responder(msg, targetOrigin);
      },
      setResponder(fn) { responder = fn; },
      sent,
    };
    return win;
  }

  // 3a. Offline probe times out cleanly
  const offlineWin = createMockWindow();
  const offlineBridge = createCoseBridge(offlineWin);
  const offProbe = await offlineBridge.probe({ timeoutMs: 40 });
  assert.equal(offProbe.connected, false);
  offlineBridge.destroy();

  // 3b. Connected probe, origin guard, status check, sequential syncMany, XSS draftLink guard, and abort
  const win = createMockWindow();
  const bridge = createCoseBridge(win);
  const stateChanges = [];
  bridge.onStateChange((v) => stateChanges.push(v));

  win.setResponder((msg) => {
    if (msg.source !== 'cose-page') return;
    // Inject a spoofed cross-origin response first — bridge MUST ignore it
    win.dispatch('message', {
      source: win,
      origin: 'https://evil.example',
      data: { source: 'cose-extension', requestId: msg.requestId, result: { platforms: [{ id: 'evil' }] } },
    });

    if (msg.type === 'GET_PLATFORMS') {
      queueMicrotask(() => win.dispatch('message', {
        source: win,
        origin: win.location.origin,
        data: { source: 'cose-extension', requestId: msg.requestId, result: { platforms: [{ id: 'wechat' }, { id: 'zhihu' }] } },
      }));
    } else if (msg.type === 'CHECK_PLATFORM_STATUS') {
      queueMicrotask(() => win.dispatch('message', {
        source: win,
        origin: win.location.origin,
        data: {
          source: 'cose-extension',
          requestId: msg.requestId,
          result: { status: { wechat: { loggedIn: true, username: '测试号' }, zhihu: { loggedIn: false } } },
        },
      }));
    } else if (msg.type === 'START_SYNC_BATCH') {
      queueMicrotask(() => win.dispatch('message', {
        source: win,
        origin: win.location.origin,
        data: { source: 'cose-extension', requestId: msg.requestId, result: { success: true } },
      }));
    } else if (msg.type === 'SYNC_TO_PLATFORM') {
      const pid = msg.payload.platformId;
      queueMicrotask(() => win.dispatch('message', {
        source: win,
        origin: win.location.origin,
        data: {
          source: 'cose-extension',
          requestId: msg.requestId,
          result: pid === 'wechat'
            ? { success: true, draftLink: 'https://mp.weixin.qq.com/cgi-bin/appmsg?id=1' }
            : pid === 'sohu'
              ? { success: true, draftLink: 'javascript:alert(1)' }
              : { success: false, message: '未登录知乎' },
        },
      }));
    }
  });

  const probed = await bridge.probe({ timeoutMs: 200 });
  assert.equal(probed.connected, true);
  assert.equal(probed.platforms.length, 2);

  const statuses = await bridge.checkStatuses(['wechat', 'zhihu']);
  assert.equal(statuses.ok, true);
  assert.equal(statuses.status.wechat.username, '测试号');

  const events = [];
  const syncRes = await bridge.syncMany([
    { id: 'wechat', platformId: 'wechat', content: { title: 't', body: '<p>a</p>', markdown: 'a', wechatHtml: '<p>a</p>', desc: '', thumb: '' } },
    { id: 'sohu', platformId: 'sohu', content: { title: 't', body: '<p>a</p>', markdown: 'a', wechatHtml: '', desc: '', thumb: '' } },
    { id: 'zhihu', platformId: 'zhihu', content: { title: 't', body: '<p>a</p>', markdown: 'a', wechatHtml: '', desc: '', thumb: '' } },
  ], { onProgress: (e) => events.push(`${e.id}:${e.status}`) });

  assert.equal(syncRes.length, 3);
  assert.equal(syncRes[0].status, 'done');
  assert.equal(syncRes[0].draftLink, 'https://mp.weixin.qq.com/cgi-bin/appmsg?id=1');
  assert.equal(syncRes[1].status, 'done');
  assert.equal(syncRes[1].draftLink, '', 'javascript: draftLink must be stripped');
  assert.equal(syncRes[2].status, 'failed');
  assert.equal(syncRes[2].message, '未登录知乎');
  assert.deepEqual(events, [
    'wechat:syncing', 'wechat:done',
    'sohu:syncing', 'sohu:done',
    'zhihu:syncing', 'zhihu:failed',
  ]);
  assert.equal(win.sent.filter((s) => s.msg.type === 'START_SYNC_BATCH').length, 1, 'START_SYNC_BATCH must fire once per batch');

  // 3c. Revocation flips connected state to false immediately
  win.dispatch('cose-access-revoked', {});
  assert.equal(bridge.isAvailable(), false);
  assert.equal(stateChanges.at(-1), false);

  // 3d. In-flight AbortSignal rejects immediately without waiting for perPlatformTimeoutMs
  win.dispatch('cose-ready', {});
  win.setResponder((msg) => {
    if (msg.type === 'START_SYNC_BATCH') {
      queueMicrotask(() => win.dispatch('message', {
        source: win,
        origin: win.location.origin,
        data: { source: 'cose-extension', requestId: msg.requestId, result: { success: true } },
      }));
    }
    // Intentionally never reply to SYNC_TO_PLATFORM to simulate hung extension tab
  });
  const inflightAc = new AbortController();
  const t0 = Date.now();
  setTimeout(() => inflightAc.abort(), 25);
  const inflightRes = await bridge.syncMany([
    { id: 'wechat', platformId: 'wechat', content: { title: 't', body: '', markdown: '', wechatHtml: '', desc: '', thumb: '' } },
    { id: 'sohu', platformId: 'sohu', content: { title: 't', body: '', markdown: '', wechatHtml: '', desc: '', thumb: '' } },
  ], { signal: inflightAc.signal, perPlatformTimeoutMs: 30000 });
  assert.ok(Date.now() - t0 < 2000, 'in-flight syncMany must abort immediately');
  assert.deepEqual(inflightRes.map((r) => r.status), ['cancelled', 'cancelled']);

  // 3e. Mid-sync cose-access-revoked short-circuits remaining platforms without posting them
  win.sent.length = 0;
  win.setResponder((msg) => {
    if (msg.type === 'START_SYNC_BATCH') {
      queueMicrotask(() => win.dispatch('message', {
        source: win,
        origin: win.location.origin,
        data: { source: 'cose-extension', requestId: msg.requestId, result: { success: true } },
      }));
    } else if (msg.type === 'SYNC_TO_PLATFORM') {
      queueMicrotask(() => win.dispatch('cose-access-revoked', {}));
    }
  });
  const tRev = Date.now();
  const revokedRes = await bridge.syncMany([
    { id: 'wechat', platformId: 'wechat', content: { title: 't', body: '', markdown: '', wechatHtml: '', desc: '', thumb: '' } },
    { id: 'zhihu', platformId: 'zhihu', content: { title: 't', body: '', markdown: '', wechatHtml: '', desc: '', thumb: '' } },
  ], { perPlatformTimeoutMs: 30000 });
  assert.ok(Date.now() - tRev < 2000, 'revocation mid-sync must short-circuit remaining platforms immediately');
  assert.deepEqual(revokedRes.map((r) => r.status), ['failed', 'failed']);
  assert.equal(win.sent.filter((s) => s.msg.type === 'SYNC_TO_PLATFORM').length, 1, 'must not dispatch second platform after revocation');

  bridge.destroy();
});

test('desktop/publisher-core.mjs validates all 9 domestic protocols and generates safe filler scripts', () => {
  assert.equal(DESKTOP_PARTITION, 'persist:cde-platforms');
  const map = loadDesktopProtocols(path.join(ROOT, 'protocols'));
  const expectedIds = ['baijiahao', 'csdn', 'juejin', 'sohu', 'toutiao', 'wangyihao', 'wechat', 'xiaohongshu', 'zhihu'];
  assert.deepEqual(Array.from(map.keys()).sort(), expectedIds, 'expected all 9 domestic platforms configured for desktop');

  for (const [id, entry] of map.entries()) {
    const check = validateDesktopConfig(entry.desktop);
    assert.equal(check.ok, true, `${id} invalid desktop config: ${check.errors.join('; ')}`);
  }

  // Reject unsafe non-HTTPS / loopback desktop URLs & malformed tokenRedirectTemplate
  assert.equal(validateDesktopConfig({
    loginUrl: 'javascript:alert(1)',
    publishUrl: 'https://example.com/edit',
    pasteMode: 'html',
    titleSelectors: ['input'],
    bodySelectors: ['div'],
  }).ok, false);
  assert.equal(validateDesktopConfig({
    loginUrl: 'https://127.0.0.1:8820/login',
    publishUrl: 'https://example.com/edit',
    pasteMode: 'html',
    titleSelectors: ['input'],
    bodySelectors: ['div'],
  }).ok, false);
  assert.equal(validateDesktopConfig({
    loginUrl: 'https://example.com/login',
    publishUrl: 'https://example.com/edit',
    tokenRedirectTemplate: 'https://not a url/{token}',
    pasteMode: 'html',
    titleSelectors: ['input'],
    bodySelectors: ['div'],
  }).ok, false);

  // Platform navigation guard blocks loopback and unsafe schemes
  assert.equal(isSafePlatformNavUrl('https://mp.weixin.qq.com/'), true);
  assert.equal(isSafePlatformNavUrl('http://127.0.0.1:8820/api/articles'), false);
  assert.equal(isSafePlatformNavUrl('http://localhost:8080/'), false);
  assert.equal(isSafePlatformNavUrl('http://[::1]:8820/'), false);
  assert.equal(isSafePlatformNavUrl('javascript:alert(1)'), false);
  assert.equal(isSafePlatformNavUrl('file:///etc/passwd'), false);

  // WeChat token redirect & login detection (including root-with-token & hostname pinning)
  const wechatCfg = map.get('wechat').desktop;
  assert.equal(isLoginUrl('https://mp.weixin.qq.com/', wechatCfg), true);
  assert.equal(isLoginUrl('https://mp.weixin.qq.com/?token=12345678', wechatCfg), false);
  assert.equal(isLoginUrl('https://mp.weixin.qq.com/cgi-bin/home?t=home/index&token=12345678', wechatCfg), false);
  const redir = resolveWechatTokenRedirect(
    'https://mp.weixin.qq.com/cgi-bin/home?t=home/index&token=12345678',
    wechatCfg.tokenRedirectTemplate,
  );
  assert.ok(redir && redir.includes('token=12345678') && redir.includes('appmsg_edit_v2'));
  assert.equal(resolveWechatTokenRedirect(redir, wechatCfg.tokenRedirectTemplate), null, 'must not redirect when already on editor');
  assert.equal(resolveWechatTokenRedirect('https://evil.example/?token=12345678', wechatCfg.tokenRedirectTemplate), null, 'must pin hostname');
  assert.equal(resolveWechatTokenRedirect('https://mp.weixin.qq.com/?token=bad<script>', wechatCfg.tokenRedirectTemplate), null);

  // Zhihu / Baijiahao login URL & strict auth cookie checks (reject anonymous visitor cookies)
  const zhihuCfg = map.get('zhihu').desktop;
  assert.equal(isLoginUrl('https://www.zhihu.com/signin?next=%2Fwrite', zhihuCfg), true);
  assert.equal(isLoginUrl('https://zhuanlan.zhihu.com/write', zhihuCfg), false);
  assert.equal(hasSessionCookie([{ name: 'd_c0', value: 'anon', domain: '.zhihu.com' }], zhihuCfg), false, 'anonymous visitor cookie must not report logged-in session');
  assert.equal(hasSessionCookie([{ name: 'z_c0', value: 'abc', domain: '.zhihu.com' }], zhihuCfg), true);
  assert.equal(hasSessionCookie([{ name: 'z_c0', value: 'abc', domain: '.other.com' }], zhihuCfg), false);

  // User-Agent sanitization (packaged + dev @elysianx/cde-desktop token)
  const cleanUa = sanitizeChromeUserAgent('Mozilla/5.0 Chrome/134.0.0.0 Electron/35.0.0 @elysianx/cde-desktop/0.1.0 CDE/0.1.0 Safari/537.36');
  assert.ok(cleanUa.includes('Chrome/134.0.0.0') && !cleanUa.includes('Electron') && !cleanUa.includes('CDE') && !cleanUa.includes('cde-desktop'));

  // Generated page scripts parse as valid JS even with hostile title quotes/newlines
  const hostileTitle = '标题 "引号" \'单引号\' \\n </script> ${alert(1)}';
  assert.doesNotThrow(() => new Function(`return ${buildEditorCheckScript(wechatCfg.titleSelectors, wechatCfg.bodySelectors)}`));
  assert.doesNotThrow(() => new Function(`return ${buildFillTitleScript(hostileTitle, wechatCfg.titleSelectors)}`));
  assert.doesNotThrow(() => new Function(`return ${buildFocusBodyScript(map.get('juejin').desktop.bodySelectors, map.get('juejin').desktop.titleSelectors, { directMarkdown: '# Hi\n`code`' })}`));

  // Local image path resolution & segmented native publish splitting
  const fakeArticlesDir = path.join(ROOT, 'articles');
  const fakeFixturesDir = path.join(ROOT, 'fixtures');
  assert.equal(
    resolveLocalAssetFilePath('/api/articles/demo/asset/pic-1.png', { articlesDir: fakeArticlesDir, fixturesDir: fakeFixturesDir }),
    path.join(fakeArticlesDir, 'demo', 'pic-1.png'),
  );
  assert.equal(
    resolveLocalAssetFilePath('/api/articles/demo/asset/pic-1.png?v=2#top', { articlesDir: fakeArticlesDir, fixturesDir: fakeFixturesDir }),
    path.join(fakeArticlesDir, 'demo', 'pic-1.png'),
  );
  assert.equal(
    resolveLocalAssetFilePath(`/api/articles/${encodeURIComponent('AI专栏/第一篇')}/asset/pic-1.png`, { articlesDir: fakeArticlesDir }),
    path.join(fakeArticlesDir, 'AI专栏', '第一篇', 'pic-1.png'),
    'resolveLocalAssetFilePath must support nested Vault bundle slugs',
  );
  assert.equal(
    resolveLocalAssetFilePath(`/api/articles/${encodeURIComponent('AI专栏/随笔.md')}/asset/pic-1.png`, { articlesDir: fakeArticlesDir }),
    path.join(fakeArticlesDir, 'AI专栏', 'pic-1.png'),
    'resolveLocalAssetFilePath must resolve loose .md asset relative to parent folder',
  );
  assert.equal(
    resolveLocalAssetFilePath('/api/articles/..%2Fsecret/asset/a.png', { articlesDir: fakeArticlesDir }),
    null,
    'resolveLocalAssetFilePath must block slug traversal',
  );
  assert.equal(
    resolveLocalAssetFilePath('/api/articles/demo/asset/..%2Foutside.png', { articlesDir: fakeArticlesDir }),
    null,
    'resolveLocalAssetFilePath must block file traversal',
  );
  assert.equal(
    resolveLocalAssetFilePath('/api/articles/demo/asset/evil.svg', { articlesDir: fakeArticlesDir }),
    null,
    'resolveLocalAssetFilePath must only allow raster image extensions',
  );

  // HTML segmentation preserves <section> wrapper, preserves captions, and keeps public https:// images intact
  const wechatHtml = [
    '<section style="font-size:15px;">',
    '<p>第一段</p>',
    '<figure><img src="/api/articles/demo/asset/local-1.png" alt="图一" /><figcaption>图一说明</figcaption></figure>',
    '<p>中间段 <img src="https://cdn.example.com/public.png" alt="外链图" /></p>',
    '<p><img src="/api/articles/demo/asset/local-2.jpg" alt="图二" /></p>',
    '<p>结尾段</p>',
    '</section>',
  ].join('\n');
  const htmlSegs = splitHtmlIntoSegments(wechatHtml);
  assert.deepEqual(
    htmlSegs.map((s) => s.type),
    ['html', 'image', 'html', 'html', 'image', 'html'],
    'expected alternating html/image/caption/html/image/html segments',
  );
  assert.equal(htmlSegs[1].url, '/api/articles/demo/asset/local-1.png');
  assert.equal(htmlSegs[4].url, '/api/articles/demo/asset/local-2.jpg');
  assert.ok(htmlSegs[0].html.startsWith('<section') && htmlSegs[0].html.endsWith('</section>'), 'first chunk must preserve section wrapper');
  assert.ok(htmlSegs[2].html.includes('图一说明'), 'figcaption must be preserved after image segment');
  assert.ok(htmlSegs[3].html.includes('https://cdn.example.com/public.png'), 'public https image must stay untouched in HTML');

  // HTML without local images returns single untouched segment
  const plainHtml = '<section><p>无本地图</p><img src="https://cdn.example.com/a.png" /></section>';
  assert.deepEqual(splitHtmlIntoSegments(plainHtml), [{ type: 'html', html: plainHtml }]);

  // Inline <img> inside <p> splits into balanced <p> chunks without unclosed tags
  const inlineImgHtml = '<section><p style="color:#333;">前文 <img src="/api/articles/demo/asset/mid.png" alt="中图" /> 后文</p></section>';
  const inlineSegs = splitHtmlIntoSegments(inlineImgHtml);
  assert.deepEqual(inlineSegs.map((s) => s.type), ['html', 'image', 'html']);
  assert.ok(inlineSegs[0].html.includes('<p style="color:#333;">前文</p>'), 'before chunk must close <p>');
  assert.ok(inlineSegs[2].html.includes('<p style="color:#333;">后文</p>'), 'after chunk must reopen <p>');

  // Markdown segmentation splits local images, skips fenced code blocks, and preserves public https:// images
  const mdWithImgs = [
    '开头',
    '',
    '```md',
    '![代码里的图](/api/articles/demo/asset/in-code.png)',
    '```',
    '',
    '![本地图](/api/articles/demo/asset/shot.webp)',
    '',
    '中间 ![外链](https://cdn.example.com/b.png)',
    '',
    '结尾',
  ].join('\n');
  const mdSegs = splitMarkdownIntoSegments(mdWithImgs);
  assert.deepEqual(mdSegs.map((s) => s.type), ['markdown', 'image', 'markdown']);
  assert.ok(mdSegs[0].text.includes('in-code.png'), 'fenced code block image must stay untouched');
  assert.equal(mdSegs[1].url, '/api/articles/demo/asset/shot.webp');
  assert.ok(mdSegs[2].text.includes('https://cdn.example.com/b.png'));

  // compileForProtocol resolves relative ./image.png paths to /api/articles/<slug>/asset/... for preview/desktop while keeping copyText safe
  const relAst = parseMarkdownAst('# 标题\n\n![相对图](./shot.png)\n');
  const wechatProto = JSON.parse(fs.readFileSync(path.join(ROOT, 'protocols', 'wechat.json'), 'utf8'));
  const compiledRelWechat = compileForProtocol(relAst, wechatProto, { slug: 'AI专栏/第一篇' });
  assert.equal(compiledRelWechat.localImages, 1, 'countLocalImages must count relative ./shot.png images');
  assert.ok(compiledRelWechat.previewHtml.includes(`/api/articles/${encodeURIComponent('AI专栏/第一篇')}/asset/shot.png`), 'relative ./shot.png must resolve to article asset URL');
  assert.ok(!compiledRelWechat.copyHtml.includes('./shot.png') && !compiledRelWechat.copyHtml.includes('/api/articles/'), 'copyHtml must sanitize relative local images');

  const juejinProtoForRel = JSON.parse(fs.readFileSync(path.join(ROOT, 'protocols', 'juejin.json'), 'utf8'));
  const compiledRelMd = compileForProtocol(relAst, juejinProtoForRel, { slug: 'AI专栏/第一篇' });
  assert.equal(compiledRelMd.localImages, 1);
  assert.ok(compiledRelMd.desktopMarkdown.includes(`/api/articles/${encodeURIComponent('AI专栏/第一篇')}/asset/shot.png`));
  assert.ok(!compiledRelMd.copyText.includes('./shot.png') && !compiledRelMd.copyText.includes('/api/articles/'));

  // compileForProtocol exposes desktopMarkdown with real local image URLs while copyText stays clipboard-safe
  const mdAst = parseMarkdownAst('# 标题\n\n![截图](/api/articles/demo/asset/s.png)\n');
  const juejinProto = JSON.parse(fs.readFileSync(path.join(ROOT, 'protocols', 'juejin.json'), 'utf8'));
  const compiledJuejin = compileForProtocol(mdAst, juejinProto, { slug: 'demo' });
  assert.ok(compiledJuejin.desktopMarkdown.includes('/api/articles/demo/asset/s.png'), 'desktopMarkdown must retain local image URL');
  assert.ok(!compiledJuejin.copyText.includes('/api/articles/demo/asset/s.png'), 'copyText must still sanitize local image URL');

  // Packaging guard: desktop/package.json must ship preload + publisher + splash + updater modules
  // and keep portable unpackDirName=false so double-clicks never delete a running instance's temp dir.
  const deskPkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'desktop', 'package.json'), 'utf8'));
  for (const required of ['main.mjs', 'preload.cjs', 'browser.mjs', 'browser-core.mjs', 'publisher.mjs', 'publisher-core.mjs', 'splash.mjs', 'updater.mjs', 'updater-core.mjs']) {
    assert.ok(deskPkg.build.files.includes(required), `desktop/package.json build.files missing ${required}`);
  }
  assert.equal(deskPkg.build.portable.unpackDirName, false, 'portable unpackDirName must be false to prevent self-deletion on second launch');
  assert.ok(
    deskPkg.build.extraResources.some((r) => r.from === '../assets' && r.to === 'kernel/assets'),
    'desktop/package.json extraResources must bundle ../assets to kernel/assets',
  );
  assert.ok(
    deskPkg.build.extraResources.some((r) => r.from === '../agent-runner.mjs' && r.to === 'kernel/agent-runner.mjs'),
    'desktop/package.json extraResources must bundle ../agent-runner.mjs to kernel/agent-runner.mjs',
  );
});

test('desktop/splash.mjs loads mascot assets and renders safe splash and error recovery screens', () => {
  const mascotUri = loadMascotDataUri(path.join(ROOT, 'assets'));
  assert.ok(mascotUri.startsWith('data:image/png;base64,'), 'expected writing.png / idle.png mascot data URI');
  assert.equal(loadMascotDataUri(path.join(ROOT, 'assets'), ['../package.json']), '', 'loadMascotDataUri must block path traversal');

  const splashHtml = buildSplashHtml({ mascotUri, version: '0.2.0', statusText: '正在启动…' });
  assert.ok(splashHtml.includes('image-rendering: pixelated') && splashHtml.includes('v0.2.0'));
  assert.ok(splashHtml.includes("default-src 'none'; img-src data:; style-src 'unsafe-inline';"), 'splash must include strict CSP');
  assert.ok(!buildSplashHtml({ mascotUri: 'javascript:alert(1)' }).includes('javascript:'), 'splash must reject non-data:image mascotUri');
  assert.ok(buildSplashDataUrl({ mascotUri, version: '0.2.0' }).startsWith('data:text/html;charset=utf-8,'));

  // Recovery page escapes hostile HTML and strips non-loopback or credentialed retry URLs
  assert.equal(isLoopbackRetryUrl('http://127.0.0.1:8820/'), true);
  assert.equal(isLoopbackRetryUrl('http://user:pass@127.0.0.1:8820/'), false);
  assert.equal(isLoopbackRetryUrl('javascript:alert(1)'), false);
  assert.equal(isLoopbackRetryUrl('https://evil.example/'), false);

  const errHtml = buildErrorRecoveryHtml({
    mascotUri,
    title: '<script>xss</script>',
    detail: 'ERR_FAILED',
    retryUrl: 'javascript:alert(1)',
  });
  assert.ok(!errHtml.includes('<script>xss'), 'recovery HTML must escape title');
  assert.ok(!errHtml.includes('javascript:alert'), 'recovery HTML must reject non-loopback retryUrl');

  const okRetryHtml = buildErrorRecoveryHtml({
    mascotUri,
    title: '加载失败',
    detail: '重试',
    retryUrl: 'http://127.0.0.1:8820/',
  });
  assert.ok(okRetryHtml.includes('href="http://127.0.0.1:8820/"'), 'recovery HTML must include valid loopback retry button');
  assert.ok(buildErrorRecoveryDataUrl({ mascotUri }).startsWith('data:text/html;charset=utf-8,'));
});

test('desktop/updater-core.mjs validates SemVer, GitHub download allowlist, SHA-256 digests, and OS asset selection', () => {
  // 1. SemVer parsing & ordering
  assert.equal(parseSemver('v0.2.1')?.version, '0.2.1');
  assert.equal(parseSemver('not-a-version'), null);
  assert.equal(compareSemver('v0.10.0', 'v0.2.0'), 1);
  assert.equal(compareSemver('0.2.0', 'v0.2.0'), 0);
  assert.equal(compareSemver('0.2.0-beta.1', '0.2.0'), -1);

  // 2. Host, repo path, port/creds & release page allowlist
  assert.equal(isAllowedDownloadUrl('https://github.com/elysianx138/cde/releases/download/v0.3.0/CDE-0.3.0-win-x64-Setup.exe'), true);
  assert.equal(isAllowedDownloadUrl('https://objects.githubusercontent.com/github-production-release-asset/123'), true);
  assert.equal(isAllowedDownloadUrl('https://github.com/other/repo/releases/download/v0.3.0/evil.exe'), false, 'github.com download must be pinned to repo');
  assert.equal(isAllowedDownloadUrl('https://github.com:8443/elysianx138/cde/releases/download/v0.3.0/a.exe'), false, 'non-default port must be rejected');
  assert.equal(isAllowedDownloadUrl('https://user:pass@github.com/elysianx138/cde/releases/download/v0.3.0/a.exe'), false, 'embedded credentials must be rejected');
  assert.equal(isAllowedDownloadUrl('http://github.com/elysianx138/cde/releases/download/v0.3.0/a.exe'), false);
  assert.equal(isAllowedDownloadUrl('https://evilgithub.com/a.exe'), false);
  assert.equal(isAllowedDownloadUrl('https://127.0.0.1:8820/a.exe'), false);
  assert.equal(isSafeReleasePageUrl('https://github.com/elysianx138/cde/releases/tag/v0.3.0'), true);
  assert.equal(isSafeReleasePageUrl('https://github.com/other/repo/releases/tag/v0.3.0'), false);

  // 3. Filename & digest validation
  assert.equal(sanitizeInstallerFilename('CDE-0.3.0-win-x64-Setup.exe'), 'CDE-0.3.0-win-x64-Setup.exe');
  assert.equal(sanitizeInstallerFilename('CDE-0.3.0-mac-arm64.dmg'), 'CDE-0.3.0-mac-arm64.dmg');
  assert.equal(sanitizeInstallerFilename('../evil.exe'), null);
  assert.equal(sanitizeInstallerFilename('payload.ps1'), null);
  assert.equal(sanitizeInstallerFilename('bad name.exe'), null);
  const sampleDigest = `sha256:${'a'.repeat(64)}`;
  assert.equal(parseSha256Digest(sampleDigest), 'a'.repeat(64));
  assert.equal(parseSha256Digest('sha256:short'), null);

  // 4. Asset selection & release evaluation
  const assets = [
    { name: 'CDE-0.3.0-win-x64-Setup.exe', browser_download_url: 'https://github.com/elysianx138/cde/releases/download/v0.3.0/CDE-0.3.0-win-x64-Setup.exe', size: 85000000, digest: sampleDigest },
    { name: 'CDE-0.3.0-win-x64-Portable.exe', browser_download_url: 'https://github.com/elysianx138/cde/releases/download/v0.3.0/CDE-0.3.0-win-x64-Portable.exe', size: 84000000, digest: sampleDigest },
    { name: 'CDE-0.3.0-mac-arm64.dmg', browser_download_url: 'https://github.com/elysianx138/cde/releases/download/v0.3.0/CDE-0.3.0-mac-arm64.dmg', size: 105000000, digest: sampleDigest },
    { name: 'CDE-0.3.0-win-x64-Setup.exe', browser_download_url: 'https://evil.example/malware.exe', size: 100 },
  ];
  assert.equal(selectReleaseAsset(assets, { platform: 'win32', isPortable: false })?.kind, 'setup');
  assert.equal(selectReleaseAsset(assets, { platform: 'win32', isPortable: true })?.kind, 'portable');
  assert.equal(selectReleaseAsset(assets, { platform: 'darwin', arch: 'arm64' })?.kind, 'dmg');
  assert.equal(selectReleaseAsset([assets[3]], { platform: 'win32' }), null, 'untrusted download host must be rejected');

  const releaseJson = {
    tag_name: 'v0.3.0',
    html_url: 'https://github.com/elysianx138/cde/releases/tag/v0.3.0',
    draft: false,
    prerelease: false,
    body: '## Highlights\n- Built-in updater',
    published_at: '2026-12-30T00:00:00Z',
    assets,
  };
  const evNew = evaluateRelease(releaseJson, '0.2.0', { platform: 'win32', isPortable: false });
  assert.equal(evNew.hasUpdate, true);
  assert.equal(evNew.latestVersion, '0.3.0');
  assert.equal(evNew.asset?.sha256, 'a'.repeat(64));

  const evSame = evaluateRelease(releaseJson, '0.3.0', { platform: 'win32' });
  assert.equal(evSame.hasUpdate, false);

  const evFromBeta = evaluateRelease(releaseJson, '0.3.0-beta.1', { platform: 'win32' });
  assert.equal(evFromBeta.hasUpdate, true, 'prerelease build must detect stable release as an update');

  const evDraft = evaluateRelease({ ...releaseJson, draft: true }, '0.2.0', { platform: 'win32' });
  assert.equal(evDraft.hasUpdate, false, 'draft release must be ignored');
  const evPre = evaluateRelease({ ...releaseJson, prerelease: true }, '0.2.0', { platform: 'win32' });
  assert.equal(evPre.hasUpdate, false, 'prerelease must be ignored');
});

test('public/vendor/cm6-editor.js bundles CodeMirror 6 cleanly as self-contained ESM', async () => {
  const bundlePath = path.join(ROOT, 'public', 'vendor', 'cm6-editor.js');
  assert.ok(fs.existsSync(bundlePath), 'cm6-editor.js bundle must exist');
  const mod = await import('../public/vendor/cm6-editor.js');
  assert.equal(typeof mod.createCodeMirrorEditor, 'function', 'bundle must export createCodeMirrorEditor');
});

test('public/vendor/oss-kit.js bundles js-yaml, marked, highlight.js, and diff safely as self-contained ESM', async () => {
  const bundlePath = path.join(ROOT, 'public', 'vendor', 'oss-kit.js');
  assert.ok(fs.existsSync(bundlePath), 'oss-kit.js bundle must exist');
  const { loadYaml, dumpYaml, renderSafeMarkdown, computeLineDiff } = await import('../public/vendor/oss-kit.js');

  // js-yaml handles nested Obsidian properties cleanly
  const y = loadYaml('title: "测试"\ntags:\n  - 写作\n  - AI\ncustom:\n  nested: true\n');
  assert.deepEqual(y, { title: '测试', tags: ['写作', 'AI'], custom: { nested: true } });
  assert.ok(dumpYaml(y).includes('nested: true'));

  // marked + highlight.js renders safe GFM Markdown and strips raw HTML / javascript: URLs
  const html = renderSafeMarkdown('## 标题\n\n<script>alert(1)</script>\n\n[bad](javascript:alert(1))\n\n```js\nconst x = 1;\n```');
  assert.ok(html.includes('<h2>标题</h2>'));
  assert.ok(!html.includes('<script>'), 'raw script tags must be escaped');
  assert.ok(!html.includes('javascript:'), 'javascript: links must be stripped');
  assert.ok(html.includes('hljs-keyword'), 'code blocks must be syntax highlighted by highlight.js');

  // diff computes accurate added/removed line counts
  const d = computeLineDiff('第一行\n第二行\n', '第一行\n第二行改写\n第三行\n');
  assert.equal(d.removed, 1);
  assert.equal(d.added, 2);

  // Prototype pollution guard in YAML frontmatter
  const evilFm = parseFrontmatter('---\ntitle: safe\n__proto__:\n  polluted: yes\npublished:\n  constructor: bad\n  wechat: 2026-12-30\n---\n\nbody\n');
  assert.equal(evilFm.extra.polluted, undefined, '__proto__ must not tamper with extra prototype');
  assert.equal(Object.prototype.hasOwnProperty.call(evilFm.meta.published, 'constructor'), false, 'constructor must be rejected in published');
  assert.equal(evilFm.meta.published.wechat, '2026-12-30');
});

test('frontmatter.js parses, serializes, preserves custom Obsidian properties, and strips cleanly in publish AST', () => {
  const raw = [
    '---',
    'title: "深度写作: 2026"',
    'status: ready',
    'published:',
    '  wechat: 2026-12-30',
    '  zhihu: 2026-12-30',
    'tags:',
    '  - writing',
    '  - ai',
    '---',
    '',
    '# 深度写作',
    '',
    '正文第一段。',
  ].join('\n');

  const parsed = parseFrontmatter(raw);
  assert.equal(parsed.hasFrontmatter, true);
  assert.equal(parsed.meta.title, '深度写作: 2026');
  assert.equal(parsed.meta.status, 'ready');
  assert.equal(parsed.meta.published.wechat, '2026-12-30');
  assert.equal(parsed.meta.published.zhihu, '2026-12-30');
  assert.equal(parsed.body, '# 深度写作\n\n正文第一段。', 'parseFrontmatter must strip single separator blank line cleanly');

  // Empty Frontmatter followed by a body horizontal rule must not swallow prose
  const emptyFmWithHr = '---\n---\n\n# 标题\n\n---\n\n正文';
  const parsedEmpty = parseFrontmatter(emptyFmWithHr);
  assert.equal(parsedEmpty.hasFrontmatter, true);
  assert.equal(parsedEmpty.body, '# 标题\n\n---\n\n正文');

  // YAML sequence under published: is parsed cleanly
  const seqPub = parseFrontmatter('---\npublished:\n  - wechat\n  - zhihu\n---\n\n正文');
  assert.equal(seqPub.meta.published.wechat, 'true');
  assert.equal(seqPub.meta.published.zhihu, 'true');

  const updated = serializeFrontmatter(raw, { status: 'archived', published: { juejin: '2026-12-31' } });
  assert.ok(updated.includes('status: archived'));
  assert.ok(updated.includes('juejin: 2026-12-31'));
  assert.ok(updated.includes('tags:') && updated.includes('- writing'), 'must preserve custom Obsidian properties verbatim');

  assert.equal(normalizeArticleStatus('drafting'), 'draft');
  assert.equal(normalizeArticleStatus('published'), 'archived');
  assert.ok(!stripFrontmatter(raw).includes('status: ready'));

  const ast = parseMarkdownAst(raw);
  assert.equal(ast[0].type, 'heading', 'parseMarkdownAst must strip YAML Frontmatter before parsing blocks');
  assert.equal(ast[0].children[0].value, '深度写作');
});

test('agent-runner.mjs discovers local CLI agents safely without shell injection and builds clean creator prompts', async () => {
  assert.ok(AGENT_CATALOG.length >= 4);
  const tmpBin = fs.mkdtempSync(path.join(os.tmpdir(), 'cde agents '));
  try {
    const winStub = path.join(tmpBin, 'claude.cmd');
    fs.writeFileSync(winStub, '@echo off\r\nmore\r\n', 'utf8');
    const foundWin = findExecutable('claude', { env: { PATH: tmpBin }, platform: 'win32' });
    assert.equal(foundWin, winStub);
    assert.equal(findExecutable('claude;whoami', { env: { PATH: tmpBin }, platform: 'win32' }), null, 'must reject unsafe command names');

    const disc = discoverLocalAgents({ env: { PATH: tmpBin }, platform: 'win32' });
    assert.equal(disc.defaultAgentId, 'claude');
    assert.equal(disc.agents.find((a) => a.id === 'claude').available, true);
    assert.equal(disc.agents.find((a) => a.id === 'codex').available, false);

    assert.equal(stripAnsi('\x1b[32mhello\x1b[0m'), 'hello');
    assert.equal(quoteWinCmdArg(''), '""');
    assert.equal(quoteWinCmdArg('a b'), '"a b"');

    // On Windows, verify spawning a .cmd inside a path containing spaces succeeds and receives stdin
    if (process.platform === 'win32') {
      const { child } = spawnLocalAgent({
        agentId: 'claude',
        prompt: 'hello-from-stdin\r\n',
        cwd: tmpBin,
        env: { ...process.env, PATH: `${tmpBin};${process.env.PATH || ''}` },
        platform: 'win32',
      });
      const out = await new Promise((resolve, reject) => {
        let buf = '';
        child.stdout.setEncoding('utf8');
        child.stdout.on('data', (d) => { buf += d; });
        child.on('error', reject);
        child.on('close', (code) => resolve({ code, buf }));
      });
      assert.equal(out.code, 0, 'Windows .cmd inside space-containing path must exit 0');
      assert.ok(out.buf.includes('hello-from-stdin'), 'stdin must reach spawned .cmd');
    }

    const fullPrompt = buildCreatorPrompt({
      prompt: '润色第一段',
      articleTitle: '测试标题',
      articleContent: '正文内容',
      stylePreview: '克制清晰',
    });
    assert.ok(fullPrompt.includes('测试标题') && fullPrompt.includes('正文内容') && fullPrompt.includes('克制清晰') && fullPrompt.includes('润色第一段'));
    const resumed = buildCreatorPrompt({ prompt: '继续', memory: '少用形容词', isResumed: true, articlePath: '/test/demo.md', articleContent: '刚保存的正文' });
    assert.match(resumed, /少用形容词/);
    assert.match(resumed, /刚保存的正文/);
    assert.match(resumed, /<cde-draft>/);

    const authErr = classifyAgentError(AGENT_CATALOG.find((a) => a.id === 'gemini'), 'status: 401 Unauthorized', 1);
    assert.equal(authErr.authRequired, true);
    assert.equal(authErr.loginCmd, 'gemini');

    // Model ID sanitization & per-engine arg building
    assert.equal(sanitizeModelId('gemini-helium-medium'), 'gemini-helium-medium');
    assert.equal(sanitizeModelId('opencode/deepseek-v4.1-flash-free'), 'opencode/deepseek-v4.1-flash-free');
    assert.equal(sanitizeModelId('--evil-flag'), '');
    assert.equal(sanitizeModelId('bad model;whoami'), '');

    const agySpec = AGENT_CATALOG.find((a) => a.id === 'agy');
    const codexSpec = AGENT_CATALOG.find((a) => a.id === 'codex');
    const geminiSpec = AGENT_CATALOG.find((a) => a.id === 'gemini');
    assert.ok(agySpec, 'Antigravity (agy) must be in AGENT_CATALOG');
    assert.deepEqual(buildAgentSpawnArgs(agySpec, 'gemini-helium-medium', '', 'hello'), ['--output-format', 'stream-json', '--mode', 'accept-edits', '--model', 'gemini-helium-medium', '--print', 'hello']);
    assert.deepEqual(buildAgentSpawnArgs(agySpec, 'gemini-helium-medium', '', 'hi', 'conv-12345678'), ['--output-format', 'stream-json', '--mode', 'accept-edits', '--resume', 'conv-12345678', '--model', 'gemini-helium-medium', '--print', 'hi']);
    assert.deepEqual(buildAgentSpawnArgs(codexSpec, 'gpt-6.3-astra', 'high'), ['exec', '--skip-git-repo-check', '--ignore-user-config', '--json', '-s', 'workspace-write', '-m', 'gpt-6.3-astra', '-c', 'model_reasoning_effort=high', '-']);
    assert.deepEqual(buildAgentSpawnArgs(codexSpec, 'gpt-6.3-astra', 'low', '', 'thread-12345678'), ['exec', 'resume', 'thread-12345678', '--skip-git-repo-check', '--ignore-user-config', '--json', '-m', 'gpt-6.3-astra', '-c', 'model_reasoning_effort=low', '-']);
    assert.deepEqual(buildAgentSpawnArgs(geminiSpec, 'gemini-2.5-pro'), ['-m', 'gemini-2.5-pro', '-y', '-p', '']);
    assert.deepEqual(buildAgentSpawnArgs(agySpec, '--bad'), ['--output-format', 'stream-json', '--mode', 'accept-edits']);
    assert.equal(sanitizeSessionId('abc-12345678'), 'abc-12345678');
    assert.equal(sanitizeSessionId('--inject'), '');
    assert.equal(sanitizeSessionId('short'), '');

    // Native stream-json parser normalizes agy, codex, and claude events cleanly
    const agyEvents = [];
    const agyParser = createAgentStreamParser('agy', (ev, data) => agyEvents.push([ev, data]));
    agyParser.push('{"event":"init","conversation_id":"conv-abcdef12"}\n{"event":"step_update","step_update":{"step_index":1,"state":"ACTIVE","step_type":"agent_response","text_delta":"你好"}}\n');
    agyParser.flush();
    assert.deepEqual(agyEvents, [
      ['session', { sessionId: 'conv-abcdef12' }],
      ['chunk', { text: '你好' }],
    ]);

    const codexEvents = [];
    const codexParser = createAgentStreamParser('codex', (ev, data) => codexEvents.push([ev, data]));
    // Split a JSON line across two chunks to verify line buffering
    codexParser.push('{"type":"thread.started","thread_id":"thr-12345678"}\n{"type":"item.updated","item":{"id":"r1","type":"rea');
    codexParser.push('soning","text":"先分析"}}\n{"type":"item.completed","item":{"id":"m1","type":"agent_message","text":"完成"}}\n');
    codexParser.flush();
    assert.deepEqual(codexEvents, [
      ['session', { sessionId: 'thr-12345678' }],
      ['thinking', { text: '先分析' }],
      ['chunk', { text: '完成' }],
    ]);

    const claudeEvents = [];
    const claudeParser = createAgentStreamParser('claude', (ev, data) => claudeEvents.push([ev, data]));
    claudeParser.push('{"type":"stream_event","session_id":"cl-12345678","event":{"type":"content_block_delta","delta":{"type":"thinking_delta","thinking":"想一想"}}}\n');
    claudeParser.push('{"type":"stream_event","session_id":"cl-12345678","event":{"type":"content_block_delta","delta":{"type":"text_delta","text":"好"}}}\n');
    claudeParser.flush();
    assert.deepEqual(claudeEvents, [
      ['session', { sessionId: 'cl-12345678' }],
      ['thinking', { text: '想一想' }],
      ['chunk', { text: '好' }],
    ]);
    const unknownModels = await listAgentModels('unknown');
    assert.ok(unknownModels.error, 'unknown agentId must return error');

    const parsedAgy = parseAgentModelsOutput('agy', 'Fetching available models...\ngemini-4-neon-high\tGemini Neon (High)\ngemini-4-neon-medium\tGemini Neon (Medium)\ngemini-helium-low\tGemini Helium (Low)\n');
    assert.deepEqual(parsedAgy, [
      {
        id: 'gemini-4-neon',
        label: 'Gemini Neon',
        efforts: ['medium', 'high'],
        effortModels: { high: 'gemini-4-neon-high', medium: 'gemini-4-neon-medium' },
        defaultEffort: 'medium',
      },
      {
        id: 'gemini-helium',
        label: 'Gemini Helium',
        efforts: ['low'],
        effortModels: { low: 'gemini-helium-low' },
        defaultEffort: 'low',
      },
    ]);
    const parsedOc = parseAgentModelsOutput('opencode', 'opencode/big-pickle\nopencode/deepseek-v4.1-flash-free\ninvalid line\n');
    assert.deepEqual(parsedOc, [
      { id: 'opencode/big-pickle', label: 'big-pickle' },
      { id: 'opencode/deepseek-v4.1-flash-free', label: 'deepseek-v4.1-flash-free' },
    ]);

    // Real local Codex models_cache.json discovery (filters out visibility === 'hide' & reads reasoning levels)
    const fakeHome = fs.mkdtempSync(path.join(os.tmpdir(), 'cde-home-'));
    try {
      fs.mkdirSync(path.join(fakeHome, '.codex'), { recursive: true });
      fs.writeFileSync(
        path.join(fakeHome, '.codex', 'models_cache.json'),
        JSON.stringify({
          models: [
            {
              slug: 'gpt-6.3-astra',
              display_name: 'GPT-6.3-Astra',
              visibility: 'list',
              default_reasoning_level: 'low',
              supported_reasoning_levels: [{ effort: 'low' }, { effort: 'high' }],
            },
            { slug: 'gpt-reserve', display_name: 'GPT-Reserve', visibility: 'hide' },
          ],
        }),
        'utf8',
      );
      const codexModels = readLocalConfiguredModels('codex', { homeDir: fakeHome });
      assert.deepEqual(codexModels, [{
        id: 'gpt-6.3-astra',
        label: 'GPT-6.3-Astra',
        efforts: ['low', 'high'],
        defaultEffort: 'low',
      }]);
    } finally {
      fs.rmSync(fakeHome, { recursive: true, force: true });
    }
  } finally {
    fs.rmSync(tmpBin, { recursive: true, force: true });
  }
});

test('desktop/browser-core.mjs normalizes URLs safely, blocks loopback/schemes, clamps bounds, and builds 9-platform launchpad', () => {
  assert.equal(MAX_BROWSER_TABS, 8);
  assert.equal(normalizeBrowserInput(''), '');
  assert.equal(normalizeBrowserInput('https://mp.weixin.qq.com/'), 'https://mp.weixin.qq.com/');
  assert.equal(normalizeBrowserInput('zhuanlan.zhihu.com/write'), 'https://zhuanlan.zhihu.com/write');
  assert.equal(normalizeBrowserInput('example.com:8080/docs'), 'https://example.com:8080/docs');
  assert.match(normalizeBrowserInput('曾国藩 写作'), /^https:\/\/www\.bing\.com\/search\?q=/);

  // Security guards: loopback (IPv4/IPv6/FQDN/mapped) & dangerous schemes must return null
  assert.equal(normalizeBrowserInput('http://127.0.0.1:8820/api/articles'), null);
  assert.equal(normalizeBrowserInput('127.0.0.1:8820/api/articles'), null);
  assert.equal(normalizeBrowserInput('http://localhost:8080/'), null);
  assert.equal(normalizeBrowserInput('http://localhost.:8820/'), null);
  assert.equal(normalizeBrowserInput('http://[::1]:8820/'), null);
  assert.equal(normalizeBrowserInput('http://[::]:8820/'), null);
  assert.equal(normalizeBrowserInput('http://[::ffff:127.0.0.1]:8820/'), null);
  assert.equal(normalizeBrowserInput('http://[::ffff:0.0.0.0]:8820/'), null);
  assert.equal(normalizeBrowserInput('javascript:alert(1)'), null);
  assert.equal(normalizeBrowserInput('file:///C:/Windows/win.ini'), null);
  assert.equal(normalizeBrowserInput('data:text/html,<h1>hi</h1>'), null);

  assert.deepEqual(sanitizeBrowserBounds({ x: 52.4, y: 72.6, width: 900.2, height: 600.8 }), { x: 52, y: 73, width: 900, height: 601 });
  assert.equal(sanitizeBrowserBounds({ x: 0, y: 0, width: 10, height: 10 }), null);
  assert.equal(sanitizeBrowserBounds({ x: -1, y: 0, width: 500, height: 500 }), null);

  const launchpad = buildLaunchpadEntries(path.join(ROOT, 'protocols'));
  assert.equal(launchpad.length, 9, 'expected all 9 domestic platforms on browser launchpad');
  assert.ok(launchpad.some((p) => p.id === 'wechat' && p.publishUrl.startsWith('https://')));
});

test('compileForProtocol emits structured auto-corrections and analyzeSanitizerDiff detects stripped elements', () => {
  const kitchenMd = fs.readFileSync(path.join(ROOT, 'fixtures', 'kitchen-sink.md'), 'utf8');
  const kitchenManifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'fixtures', 'article.json'), 'utf8'));
  const ast = parseMarkdownAst(kitchenMd);

  const bjh = JSON.parse(fs.readFileSync(path.join(ROOT, 'protocols', 'baijiahao.json'), 'utf8'));
  const bjhCompiled = compileForProtocol(ast, bjh, {
    slug: 'kitchen-sink',
    manifest: kitchenManifest,
    assetBaseUrl: '/api/fixture/asset',
  });
  const bjhRules = new Set((bjhCompiled.corrections || []).map((c) => c.rule));
  assert.ok(bjhRules.has('dropLeadingH1'), 'expected dropLeadingH1 auto-correction');
  assert.ok(bjhRules.has('stripSection'), 'expected stripSection auto-correction');
  assert.ok(bjhRules.has('flattenFigure'), 'expected flattenFigure auto-correction');
  assert.ok(bjhRules.has('linkPlain'), 'expected linkPlain auto-correction');
  assert.ok(bjhRules.has('flattenTable'), 'expected flattenTable auto-correction');

  const wechat = JSON.parse(fs.readFileSync(path.join(ROOT, 'protocols', 'wechat.json'), 'utf8'));
  const wcCompiled = compileForProtocol(ast, wechat, {
    slug: 'kitchen-sink',
    manifest: kitchenManifest,
    assetBaseUrl: '/api/fixture/asset',
  });
  const wcRules = new Set((wcCompiled.corrections || []).map((c) => c.rule));
  assert.ok(wcRules.has('inlineStyle'), 'expected inlineStyle auto-correction for WeChat');
  assert.ok(wcRules.has('linkFootnote'), 'expected linkFootnote auto-correction for WeChat');

  // Simulate a strict platform sanitizer stripping <section>, <figure>, <a>, <table>, <pre>, and inline styles
  const expectedHtml = [
    '<section style="font-size:15px;">',
    '<h1 style="font-weight:700;">Title</h1>',
    '<p style="margin:12px 0;">See <a href="https://example.com">link</a></p>',
    '<figure><img src="https://example.com/a.png" /><figcaption>Cap</figcaption></figure>',
    '<table><tr><th>A</th></tr><tr><td>1</td></tr></table>',
    '<pre><code>const x = 1;</code></pre>',
    '<blockquote><p>Quote</p></blockquote>',
    '</section>',
  ].join('\n');
  const sanitizedHtml = '<p>Title</p><p>See link</p><p><img src="https://example.com/a.png" /></p><p>A 1</p><p>const x = 1;</p><blockquote><p>Quote</p></blockquote>';

  const diff = analyzeSanitizerDiff(expectedHtml, sanitizedHtml, {
    capabilities: {
      dropLeadingH1: false,
      allowSection: true,
      allowFigure: true,
      styleMode: 'inline-rich',
      linkMode: 'keep',
      tableMode: 'keep',
      codeMode: 'pre',
    },
  });
  assert.equal(diff.suggestedCapabilities.allowSection, false);
  assert.equal(diff.suggestedCapabilities.allowFigure, false);
  assert.equal(diff.suggestedCapabilities.styleMode, 'none');
  assert.equal(diff.suggestedCapabilities.linkMode, 'footnote');
  assert.equal(diff.suggestedCapabilities.tableMode, 'flatten');
  assert.equal(diff.suggestedCapabilities.codeMode, 'plain');
  assert.equal(diff.suggestedCapabilities.dropLeadingH1, true);
  assert.ok(diff.summary.stripped >= 6, 'expected stripped elements to be counted');
  assert.ok(diff.changedKeys.includes('allowSection'));
  assert.ok(diff.changedKeys.includes('tableMode'));
});

test('built-in publish plugin manifest is valid and default', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'plugins', 'publish-native.json'), 'utf8'));
  assert.equal(manifest.id, 'cde-publish-native');
  assert.equal(manifest.slot, 'publish');
  assert.equal(manifest.transport, 'local-http');
  assert.equal(manifest.builtin, true);
  assert.equal(manifest.default, true);
});

test('cose-bridge.js supports native window.$cose API, progressive detection, logout, addTask, and revocation', async () => {
  const listeners = new Map();
  let taskCalled = null;
  let logoutCalled = null;
  const fakeWin = {
    location: { origin: 'http://127.0.0.1:8820' },
    addEventListener(type, fn) { listeners.set(type, fn); },
    removeEventListener(type) { listeners.delete(type); },
    postMessage() {},
    $cose: {
      async getPlatforms() {
        return [{ uid: 'wechat', type: 'wechat', title: '微信公众号', icon: 'https://mp.weixin.qq.com/favicon.ico' }];
      },
      async getLogoutPlatforms() {
        return ['wechat'];
      },
      async clearPlatformSession(id, locale) {
        logoutCalled = { id, locale };
        return { status: 'cleared' };
      },
      getAccountsProgressive(onAccount, onComplete) {
        onAccount({ uid: 'wechat', type: 'wechat', title: '微信公众号', displayName: 'Tester', loggedIn: true }, 1, 1);
        onComplete();
      },
      addTask(data, onProgress, onComplete) {
        taskCalled = data;
        onProgress({ accounts: [{ uid: 'wechat', type: 'wechat', title: '微信公众号', status: 'done', editResp: { draftLink: 'https://mp.weixin.qq.com/draft/1' } }] });
        onComplete();
      },
    },
  };

  const bridge = createCoseBridge(fakeWin);
  assert.equal(bridge.hasNativeApi(), true);
  assert.equal(bridge.isAvailable(), true);

  const probe = await bridge.probe();
  assert.equal(probe.connected, true);
  assert.equal(probe.mode, 'native');
  assert.equal(probe.platforms.length, 1);

  const logoutList = await bridge.getLogoutPlatforms();
  assert.deepEqual(logoutList, ['wechat']);

  const detected = [];
  let completed = false;
  const started = bridge.detectAccountsProgressive({
    onAccount(acc) { detected.push(acc); },
    onComplete() { completed = true; },
  });
  assert.equal(started, true);
  assert.equal(detected.length, 1);
  assert.equal(detected[0].displayName, 'Tester');
  assert.equal(completed, true);

  const progress = [];
  let taskDone = false;
  await bridge.addTask(
    { post: { title: 'T', content: '<p>Hi</p>', markdown: 'Hi', thumb: '', desc: 'Hi' }, accounts: detected },
    (st) => progress.push(st),
    () => { taskDone = true; },
  );
  assert.equal(taskCalled.post.title, 'T');
  assert.equal(progress.length, 1);
  assert.equal(taskDone, true);

  const logoutRes = await bridge.clearPlatformSession('wechat', 'zh-CN');
  assert.equal(logoutRes.status, 'cleared');
  assert.deepEqual(logoutCalled, { id: 'wechat', locale: 'zh-CN' });

  // Revocation event must flip isAvailable() to false even though win.$cose still exists
  listeners.get('cose-access-revoked')?.();
  assert.equal(bridge.isAvailable(), false);
  bridge.destroy();
});

test('server.mjs PUT /api/protocols/:id enforces JSON object validation, enum allowlists, and path safety', async () => {
  const srv = net.createServer();
  const port = await new Promise((resolve, reject) => {
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const p = srv.address().port;
      srv.close(() => resolve(p));
    });
  });

  const child = spawn(process.execPath, [path.join(ROOT, 'server.mjs')], {
    env: { ...process.env, CDE_HOST: '127.0.0.1', CDE_PORT: String(port) },
    stdio: 'ignore',
  });
  try {
    const base = `http://127.0.0.1:${port}`;
    let ready = false;
    for (let i = 0; i < 40; i++) {
      try {
        const r = await fetch(`${base}/api/health`);
        if (r.ok) { ready = true; break; }
      } catch { /* wait */ }
      await new Promise((r) => setTimeout(r, 80));
    }
    assert.ok(ready, 'server failed to start');

    const rTraversal = await fetch(`${base}/api/protocols/..%2Fpackage`, { method: 'PUT', body: '{}' });
    assert.equal(rTraversal.status, 404);

    const rMissing = await fetch(`${base}/api/protocols/nonexistent_plat`, { method: 'PUT', body: '{}' });
    assert.equal(rMissing.status, 404);

    const rNull = await fetch(`${base}/api/protocols/wechat`, { method: 'PUT', body: 'null' });
    assert.equal(rNull.status, 400);

    const rArr = await fetch(`${base}/api/protocols/wechat`, { method: 'PUT', body: '[]' });
    assert.equal(rArr.status, 400);

    const rBadJson = await fetch(`${base}/api/protocols/wechat`, { method: 'PUT', body: '{bad' });
    assert.equal(rBadJson.status, 400);

    const rBadEnum = await fetch(`${base}/api/protocols/wechat`, {
      method: 'PUT',
      body: JSON.stringify({ capabilities: { styleMode: 'invalid-mode' } }),
    });
    assert.equal(rBadEnum.status, 400);
  } finally {
    child.kill();
  }
});

test('core documentation, license, and SVG assets exist and are well-formed', () => {
  for (const rel of ['README.md', 'README_ZH.md', 'ARCHITECTURE.md', 'HANDOFF.md', 'AGENTS.md', 'LICENSE', 'assets/logo.svg', 'assets/banner.svg']) {
    const full = path.join(ROOT, rel);
    assert.ok(fs.existsSync(full), `missing required file: ${rel}`);
    assert.ok(fs.statSync(full).size > 0, `empty file: ${rel}`);
  }
  for (const rel of ['assets/logo.svg', 'assets/banner.svg']) {
    const svg = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    assertWellFormedSvg(svg, rel);
  }
});

test('Doc-Drift Gate: HANDOFF.md stays compact with SBAR schema and all referenced repo paths exist', () => {
  const handoffText = fs.readFileSync(path.join(ROOT, 'HANDOFF.md'), 'utf8');
  const handoffLines = handoffText.split(/\r?\n/).length;
  assert.ok(handoffLines <= 180, `HANDOFF.md must stay <= 180 lines for progressive disclosure (got ${handoffLines})`);
  for (const heading of ['SBAR Snapshot', 'Task → File Router', 'Standard Maintenance Protocol']) {
    assert.ok(handoffText.includes(heading), `HANDOFF.md missing required section: ${heading}`);
  }

  const REPO_PATH_RE = /`((?:desktop|public|protocols|plugins|fixtures|tests|editor-bundle|assets|\.github)\/[a-zA-Z0-9._/-]+\.(?:mjs|cjs|js|json|html|css|md|yml|png|svg)|(?:server|agent-runner)\.mjs|(?:README|README_ZH|ARCHITECTURE|HANDOFF|AGENTS)\.md|package\.json)`/g;
  for (const docName of ['HANDOFF.md', 'ARCHITECTURE.md']) {
    const text = fs.readFileSync(path.join(ROOT, docName), 'utf8');
    let match;
    while ((match = REPO_PATH_RE.exec(text)) !== null) {
      const refPath = match[1];
      assert.ok(
        fs.existsSync(path.join(ROOT, refPath)),
        `Doc-Drift in ${docName}: referenced path does not exist on disk -> ${refPath}`,
      );
    }
  }
});

import { collectReport } from '../desktop/analytics-core.mjs';

test('WeChat batch reports follow offsets and preserve identity, zero and unavailable metrics', async () => {
  const calls = [];
  const report = await collectReport(async params => {
    const index = calls.push([params.get('publish_list_type'), params.get('offset')]) - 1;
    const values = { msgid: ['42_1', '42_2', '42'][index], title: '同名',
      finish_read_rate: index ? 2500 : 0, read_user: index + 1, share_user: 0 };
    const fields = Object.entries(values).map(([key, value]) => ({ key, value }));
    return { body: { tables: [{ lines: [{ fields }], next_offset: index ? 0 : 10 }] } };
  }, 0, async () => {});
  assert.deepEqual(calls, [['0', '0'], ['0', '10'], ['1', '0']]);
  assert.deepEqual(report.rows.map(r => [r.id, r.completion]), [['42', 0], ['42_2', 0.25]]);
  assert.equal(report.readers, 3);
  assert.equal(report.shares, 0);
  assert.equal(report.follows, null);
});

test('WeChat failures reject the sync instead of producing an empty successful report', async () => {
  for (const ret of [200003, 200013]) {
    await assert.rejects(collectReport(async () => ({ base_resp: { ret } })), /登录|频率/);
  }
  await assert.rejects(collectReport(async () => ({})), /统计响应/);
});

import { collectWechat } from '../desktop/wechat-report.mjs';
import { parseQuery, queryReport } from '../public/review-query.js';

test('desktop review joins WeChat rows by id, strips session parameters and keeps cross-day history', async () => {
  const now = Date.parse('2026-12-30T12:00:00Z');
  const get = async (endpoint, params) => {
    if (endpoint === '/misc/appmsganalysis') {
      const fields = Object.entries({ msgid:'42_1', title:'文章', ref_date:'2026-12-28', read_user:50, finish_read_rate:35 })
        .map(([key,value]) => ({key,value}));
      return { tables:[{lines:[{fields}]}] };
    }
    if (endpoint === '/cgi-bin/appmsgpublish') {
      const appmsgex = [{ title:'文章', appmsgid:42, create_time:now/1000, like_num:9,
        link:'https://mp.weixin.qq.com/s/demo?token=123' }];
      return { publish_page:{ total_count:1, publish_list:[{publish_info:{appmsgex}}] } };
    }
    if (endpoint === '/misc/useranalysis') return params.has('action') ? { genders:[{name:'男',count:10}] }
      : { list:[{cumulate_user:123,netgain_user:4}] };
    return { summary:{income:1345,exposure_count:2595} };
  };
  const first = await collectWechat(get, null, now, async()=>{});
  assert.equal(first.rows.length, 1);
  assert.equal(first.rows[0].likes, 9);
  assert.equal(first.rows[0].completion, 0.35);
  assert.equal(first.rows[0].url, 'https://mp.weixin.qq.com/s/demo');
  assert.equal(first.db.revenueByPlatform.wechat.total30d, 13.45);
  assert.equal(first.db.audienceByPlatform.wechat.totalFollowers, 123);
  const second = await collectWechat(get, first, now+86400000, async()=>{});
  assert.equal(second.db.snapshots.length, 2);
  const sameDay = await collectWechat(get, second, now+86401000, async()=>{});
  assert.equal(sameDay.db.snapshots.length, 2);
});

test('WeChat snapshots and AI queries distinguish absent counters from explicit zero', async () => {
  const now = Date.parse('2026-12-30T12:00:00Z');
  const article = (id, stats = {}) => ({ appmsgid:id, title:'文章 ' + id, create_time:now / 1000, ...stats });
  const get = async (endpoint, params) => {
    if (endpoint === '/misc/appmsganalysis') {
      const fields = Object.entries({msgid:'43', title:'文章 43', ref_date:'2026-12-30', read_user:0})
        .map(([key,value]) => ({key,value}));
      return {tables:[{lines:[{fields}]}]};
    }
    if (endpoint === '/cgi-bin/appmsgpublish') {
      const appmsgex = [article(41, {read_num:'', stat:{share_num:null}}),
        article(42, {read_num:'0', share_num:0, like_num:0, comment_num:0}),
        article(43, {read_num:99, share_num:'7'})];
      return {publish_page:{total_count:3,publish_list:appmsgex.map(item => ({publish_info:{appmsgex:[item]}}))}};
    }
    if (endpoint === '/misc/useranalysis') return params.has('action') ? {genders:[{name:'男', count:1}]}
      : {list:[{cumulate_user:1}]};
    return {summary:{income:1}};
  };
  const previous = {rows:[{id:'41',readers:0,shares:0,likes:0,comments:0}]};
  const result = await collectWechat(get, previous, now, async () => {});
  const keys = ['readers','shares','likes','comments'];
  const row = id => result.rows.find(item => item.id === id);
  assert.deepEqual(keys.map(key => row('41')[key]), [null,null,null,null]);
  assert.deepEqual(keys.map(key => row('42')[key]), [0,0,0,0]);
  assert.deepEqual([row('43').readers,row('43').shares], [0,7]);
  assert.deepEqual(result.db.snapshots.find(item => item.platformArticleId === '41').metrics,
    {views:null,likes:null,comments:null,shares:null,followers:null,completionRate:null});
  assert.equal(result.partial, true);
  const query = keyword => JSON.parse(queryReport(result, {range:'all',keyword}, true, now));
  assert.equal(query('41').readers, null);
  assert.equal(query('42').readers, 0);
  assert.deepEqual(query('41').rows[0].slice(2), [null,null,null,null,null,null]);
});

test('agent reports enforce scoped queries and privacy, and never pass the underlying session or raw records', () => {
  const query = parseQuery('<cde-report>7d|写作</cde-report>');
  assert.equal(parseQuery('example <cde-report>all</cde-report>'), null);
  assert.equal(parseQuery('<cde-report>sync</cde-report>'), null);
  const report = { account:'private', db:{audienceByPlatform:{wechat:{totalFollowers:200}}},
    rows:[{date:'2026-12-28',title:'写作',readers:100,completion:0.6,url:'private'},
      {date:'2026-12-01',title:'写作',readers:400},{date:'2026-12-28',title:'其他',readers:20}] };
  const result = queryReport(report, query, true, Date.parse('2026-12-30T12:00:00Z'));
  assert.equal(JSON.parse(result).readers, 100);
  assert.doesNotMatch(result, /private|followers|其他/);
});

test('plugin lifecycle shares activation, isolates events and disposes in reverse order', async () => {
  const rt = createRuntime();
  const events = [];
  const load = () => ({activate({on,own,register}) {
    on('change',()=>events.push('event'));
    own(()=>events.push('first'));
    register('open',()=>42);
    return ()=>events.push('last');
  }});
  for (let i=0;i<10;i++) {
    const task = rt.activate('demo',load);
    assert.equal(rt.activate('demo',load),task);
    await task;
    assert.equal(await rt.call('demo','open'),42);
    rt.emit('change');
    rt.stop('demo');
    rt.emit('change');
    await assert.rejects(rt.call('demo','open'));
    assert.deepEqual(events.splice(0),['event','last','first']);
  }
  assert.equal(shortcuts.get('8'),'profile');
  assert.equal(shortcuts.get('3'),'calendar');
});

test('failed, timed out and stale activations cannot register or overwrite a replacement', async () => {
  const rt = createRuntime({timeout:100});
  await assert.rejects(rt.activate('a',()=>({activate({register}) {
    register('x',()=>1);
    register('x',()=>2);
  }})),/重复注册/);
  await assert.rejects(rt.activate('a',()=>Promise.reject(Error('missing'))),/missing/);
  await assert.rejects(rt.activate('a',()=>new Promise(()=>{})),/超时/);
  let finish;
  const wait = new Promise(resolve=>{finish=resolve;});
  let started;
  const boot = new Promise(resolve=>{started=resolve;});
  const stale = rt.activate('a',()=>({async activate({register}) {
    started();
    await wait;
    register('x',()=>0);
  }}));
  await boot;
  rt.stopAll();
  await assert.rejects(stale);
  await rt.activate('a',()=>({activate({register}) {
    register('x',()=>3);
    register('slow',()=>wait);
  }}));
  const slow = rt.call('a','slow');
  rt.stopAll();
  finish();
  await assert.rejects(slow);
  await rt.activate('a',()=>({activate({register}) { register('x',()=>4); }}));
  assert.equal(await rt.call('a','x'),4);
});

test('workspace policy persists per Vault and only accepts declarative local extensions', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(),'cde-ext-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const host = (vault='one')=>createPluginHost(path.join(root,vault),path.join,()=>{});
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT,'examples','brief.cde.json'),'utf8'));
  const {id} = pkg;
  const a = host();
  for (const bad of [{id:'editor'}, {id:'local.__proto__'}, {script:'run'}, {permissions:['files']},
    {format:2},{page:'x'.repeat(8001)},{settings:[...pkg.settings,pkg.settings[0]]}]) {
    assert.throws(()=>validatePackage({...pkg,...bad}));
  }
  const install = {action:'install',id,package:pkg};
  a.update(install);
  assert.throws(()=>a.update(install));
  const save = {action:'save',id,values:{reader:'A',question:'B',goal:'C'}};
  assert.throws(()=>a.update({...save,values:{...save.values,other:'D'}}));
  a.update(save);
  a.update({action:'toggle',id,enabled:false});
  assert.throws(()=>a.update(save));
  for (const p of catalog) a.update({action:'toggle',id:p.id,enabled:false});
  assert.equal(host().enabled('profile'),false);
  assert.equal(host('two').enabled('profile'),true);
  assert.deepEqual(host('two').snapshot().packages,[]);
  assert.deepEqual(host().snapshot().storage[id],save.values);
  a.update({action:'remove',id});
  assert.deepEqual(host().snapshot().storage,{});
  assert.deepEqual(host().snapshot().packages,[]);
  fs.writeFileSync(path.join(root,'one','extensions.json'),'{');
  assert.equal(host().snapshot().damaged,true);
  assert.equal(host().enabled('ai'),false);
  host().update({action:'recover'});
  assert.equal(host().enabled('ai'),true);
  assert.equal(fs.readdirSync(path.join(root,'one')).filter(n=>n.endsWith('.bak')).length,1);
});

test('assistant refuses saved analytics references and explicit report queries after revocation', async () => {
  const runtime = createRuntime();
  const noop = () => {};
  const running = new Map();
  let calls = 0;
  await runtime.activate('ai',()=>import('../public/assistant-plugin.js'),{
    running, chats:new Map(), state:{}, clear:noop, updateChatBar:noop, renderQueue:noop,
    persistChat:noop, flushPendingSave:noop, enabled:id=>id==='ai', canReview:()=>false,
    reviewService:()=>{calls++;},
  });
  const chat = {id:'test',turns:[]};
  await runtime.call('ai','send',chat,{prompt:'总结',refs:[{type:'analytics',text:'old data'}]});
  assert.match(chat.turns[0].notice,/复盘已停用/);
  await runtime.call('ai','send',chat,{prompt:'@公众号 统计',refs:[]});
  assert.match(chat.turns[1].notice,/启用公众号复盘/);
  assert.equal(calls,0);
  assert.equal(running.size,0);
  runtime.stopAll();
});
