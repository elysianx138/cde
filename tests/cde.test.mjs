import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const VALID_SLOTS = new Set(['radar', 'style', 'agent', 'publish', 'analytics']);
const VALID_TRANSPORTS = new Set(['mcp', 'local-cli', 'local-http', 'filesystem']);

test('package.json maintains zero external dependencies', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.equal(pkg.type, 'module');
  assert.equal(pkg.license, 'MIT');
  assert.equal(pkg.dependencies, undefined, 'CDE kernel must stay zero-dependency');
  assert.equal(pkg.devDependencies, undefined, 'CDE kernel must stay zero-dependency');
  assert.ok(pkg.scripts?.test, 'package.json must define test script');
});

test('server.mjs and public/app.js pass syntax check', () => {
  execFileSync(process.execPath, ['--check', path.join(ROOT, 'server.mjs')]);
  execFileSync(process.execPath, ['--check', path.join(ROOT, 'public', 'app.js')]);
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

test('server.mjs enforces path traversal guard and image extension allowlist', () => {
  const src = fs.readFileSync(path.join(ROOT, 'server.mjs'), 'utf8');
  assert.match(src, /function\s+safeJoin\s*\(/, 'server.mjs must define safeJoin');
  assert.match(src, /\/api\/articles\/:slug|parts\[1\]\s*===\s*'asset'/, 'asset route check');
  assert.match(src, /\['\.jpg',\s*'\.jpeg',\s*'\.png',\s*'\.webp',\s*'\.gif',\s*'\.svg'\]/, 'asset extension allowlist required');
  assert.match(src, /process\.env\.CDE_HOST\s*\|\|\s*'127\.0\.0\.1'/, 'default bind host must stay loopback');
});

test('core documentation, license, and SVG assets exist and are valid', () => {
  for (const rel of ['README.md', 'README_ZH.md', 'ARCHITECTURE.md', 'AGENTS.md', 'LICENSE', 'assets/logo.svg', 'assets/banner.svg']) {
    const full = path.join(ROOT, rel);
    assert.ok(fs.existsSync(full), `missing required file: ${rel}`);
    assert.ok(fs.statSync(full).size > 0, `empty file: ${rel}`);
  }
  for (const rel of ['assets/logo.svg', 'assets/banner.svg']) {
    const svg = fs.readFileSync(path.join(ROOT, rel), 'utf8').trim();
    assert.ok(svg.startsWith('<svg') && svg.endsWith('</svg>'), `${rel} must be a complete SVG element`);
    assert.ok(!/<script/i.test(svg), `${rel} must not contain script tags`);
  }
});
