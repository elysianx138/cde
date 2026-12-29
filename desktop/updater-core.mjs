// Pure, zero-dependency core logic for CDE Desktop's GitHub Releases updater.
// Kept Electron-free so `npm test` verifies SemVer parsing, asset selection,
// redirect host allowlisting, filename sanitization, and digest validation.

import path from 'node:path';

export const GITHUB_OWNER = 'elysianx138';
export const GITHUB_REPO = 'cde';
export const LATEST_RELEASE_API = `https://api.github.com/repos/${GITHUB_OWNER}/${GITHUB_REPO}/releases/latest`;
export const RELEASES_PAGE_URL = `https://github.com/${GITHUB_OWNER}/${GITHUB_REPO}/releases`;
export const MAX_DOWNLOAD_BYTES = 500 * 1024 * 1024; // 500 MB safety ceiling

export const ALLOWED_CDN_HOSTS = new Set([
  'objects.githubusercontent.com',
  'release-assets.githubusercontent.com',
  'github-releases.githubusercontent.com',
]);

export function parseSemver(raw) {
  const s = String(raw || '').trim().replace(/^v/i, '');
  const m = s.match(/^(\d+)\.(\d+)\.(\d+)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/);
  if (!m) return null;
  return {
    major: Number(m[1]),
    minor: Number(m[2]),
    patch: Number(m[3]),
    version: `${Number(m[1])}.${Number(m[2])}.${Number(m[3])}`,
    isPrerelease: s.includes('-'),
  };
}

export function compareSemver(a, b) {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (!pa || !pb) return 0;
  if (pa.major !== pb.major) return pa.major > pb.major ? 1 : -1;
  if (pa.minor !== pb.minor) return pa.minor > pb.minor ? 1 : -1;
  if (pa.patch !== pb.patch) return pa.patch > pb.patch ? 1 : -1;
  if (pa.isPrerelease !== pb.isPrerelease) return pa.isPrerelease ? -1 : 1;
  return 0;
}

export function isAllowedDownloadUrl(rawUrl) {
  const s = String(rawUrl || '').trim();
  if (!s) return false;
  try {
    const u = new URL(s);
    if (u.protocol !== 'https:') return false;
    if (u.port || u.username || u.password) return false;
    const host = u.hostname.toLowerCase();
    if (host === 'github.com') {
      return u.pathname.toLowerCase().startsWith(`/${GITHUB_OWNER}/${GITHUB_REPO}/releases/download/`);
    }
    return ALLOWED_CDN_HOSTS.has(host);
  } catch {
    return false;
  }
}

export function isSafeReleasePageUrl(rawUrl) {
  const s = String(rawUrl || '').trim();
  if (!s) return false;
  try {
    const u = new URL(s);
    if (u.protocol !== 'https:') return false;
    if (u.port || u.username || u.password) return false;
    if (u.hostname.toLowerCase() !== 'github.com') return false;
    return u.pathname.toLowerCase().startsWith(`/${GITHUB_OWNER}/${GITHUB_REPO}/releases`);
  } catch {
    return false;
  }
}

export function parseSha256Digest(digest) {
  const m = String(digest || '').trim().match(/^sha256:([a-fA-F0-9]{64})$/);
  return m ? m[1].toLowerCase() : null;
}

export function sanitizeInstallerFilename(name) {
  const base = path.basename(String(name || '').trim());
  if (!base || base !== String(name || '').trim()) return null;
  if (!/^[A-Za-z0-9._-]+$/.test(base)) return null;
  if (!/\.(exe|dmg)$/i.test(base)) return null;
  return base;
}

export function selectReleaseAsset(assets, { platform = process.platform, arch = process.arch, isPortable = false } = {}) {
  if (!Array.isArray(assets) || !assets.length) return null;

  const valid = [];
  for (const raw of assets) {
    if (!raw || typeof raw !== 'object') continue;
    const name = sanitizeInstallerFilename(raw.name);
    const url = String(raw.browser_download_url || raw.url || '').trim();
    if (!name || !isAllowedDownloadUrl(url)) continue;
    const size = Number.isFinite(Number(raw.size)) && Number(raw.size) > 0 ? Number(raw.size) : 0;
    const sha256 = parseSha256Digest(raw.digest);
    valid.push({ name, lower: name.toLowerCase(), url, size, sha256 });
  }

  if (!valid.length) return null;

  if (platform === 'win32') {
    const exes = valid.filter((a) => a.lower.endsWith('.exe'));
    if (!exes.length) return null;
    const setup = exes.find((a) => a.lower.includes('setup'));
    const portable = exes.find((a) => a.lower.includes('portable'));
    const picked = isPortable ? (portable || setup || exes[0]) : (setup || portable || exes[0]);
    const kind = picked.lower.includes('portable') ? 'portable' : 'setup';
    return { name: picked.name, url: picked.url, size: picked.size, sha256: picked.sha256, kind };
  }

  if (platform === 'darwin') {
    const dmgs = valid.filter((a) => a.lower.endsWith('.dmg'));
    if (!dmgs.length) return null;
    const archHint = arch === 'arm64' ? 'arm64' : 'x64';
    const picked = dmgs.find((a) => a.lower.includes(archHint)) || dmgs[0];
    return { name: picked.name, url: picked.url, size: picked.size, sha256: picked.sha256, kind: 'dmg' };
  }

  return null;
}

export function trimReleaseNotes(body, maxLen = 1200) {
  const clean = String(body || '').replace(/\r\n?/g, '\n').trim();
  if (clean.length <= maxLen) return clean;
  return `${clean.slice(0, maxLen).trimEnd()}\n…`;
}

export function evaluateRelease(releaseJson, currentVersion, env = {}) {
  const rawCurrent = String(currentVersion || '0.0.0').trim().replace(/^v/i, '');
  const curParsed = parseSemver(rawCurrent);
  const currentDisplay = curParsed ? rawCurrent : '0.0.0';

  if (!releaseJson || typeof releaseJson !== 'object' || releaseJson.draft || releaseJson.prerelease) {
    return {
      currentVersion: currentDisplay,
      latestVersion: currentDisplay,
      hasUpdate: false,
      releaseUrl: RELEASES_PAGE_URL,
      publishedAt: '',
      notes: '',
      asset: null,
    };
  }

  const latestParsed = parseSemver(releaseJson.tag_name);
  if (!latestParsed || latestParsed.isPrerelease) {
    return {
      currentVersion: currentDisplay,
      latestVersion: currentDisplay,
      hasUpdate: false,
      releaseUrl: RELEASES_PAGE_URL,
      publishedAt: '',
      notes: '',
      asset: null,
    };
  }

  const hasUpdate = compareSemver(latestParsed.version, rawCurrent) > 0;
  const releaseUrl = isSafeReleasePageUrl(releaseJson.html_url) ? releaseJson.html_url : RELEASES_PAGE_URL;
  const asset = hasUpdate ? selectReleaseAsset(releaseJson.assets, env) : null;

  return {
    currentVersion: currentDisplay,
    latestVersion: latestParsed.version,
    hasUpdate,
    releaseUrl,
    publishedAt: typeof releaseJson.published_at === 'string' ? releaseJson.published_at : '',
    notes: trimReleaseNotes(releaseJson.body || ''),
    asset,
  };
}
