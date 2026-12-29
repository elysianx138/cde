// Pure, zero-dependency HTML builders for CDE Desktop's instant mascot splash
// screen and load-failure recovery screen. Kept Electron-free so `npm test`
// verifies mascot loading, HTML escaping, CSP headers, and strict retry guards.

import fs from 'node:fs';
import path from 'node:path';

function escapeHtml(s) {
  return String(s ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function normalizeLoopbackRetryUrl(rawUrl) {
  const s = String(rawUrl || '').trim();
  if (!s) return '';
  try {
    const u = new URL(s);
    if (u.protocol !== 'http:') return '';
    if (u.username || u.password) return '';
    if (u.hostname !== '127.0.0.1' && u.hostname !== 'localhost') return '';
    return u.href;
  } catch {
    return '';
  }
}

export function isLoopbackRetryUrl(rawUrl) {
  return Boolean(normalizeLoopbackRetryUrl(rawUrl));
}

function isSafeMascotDataUri(uri) {
  const s = String(uri || '').trim();
  return s.startsWith('data:image/png;base64,') || s.startsWith('data:image/svg+xml;base64,');
}

export function loadMascotDataUri(assetsDir, preferred = ['mascot/writing.png', 'mascot/idle.png', 'logo.svg']) {
  if (!assetsDir) return '';
  const base = path.resolve(assetsDir);
  for (const rel of preferred) {
    const resolved = path.resolve(base, String(rel || ''));
    if (resolved !== base && !resolved.startsWith(base + path.sep)) continue;
    try {
      if (!fs.existsSync(resolved) || fs.statSync(resolved).isDirectory()) continue;
      const buf = fs.readFileSync(resolved);
      if (!buf.length) continue;
      const mime = resolved.toLowerCase().endsWith('.svg') ? 'image/svg+xml' : 'image/png';
      return `data:${mime};base64,${buf.toString('base64')}`;
    } catch {
      // Try next fallback asset
    }
  }
  return '';
}

const SPLASH_CSP = "default-src 'none'; img-src data:; style-src 'unsafe-inline';";

export function buildSplashHtml({ mascotUri = '', version = '', statusText = '正在启动本地工作区…' } = {}) {
  const verLabel = version ? `v${String(version).replace(/^v/i, '')}` : '';
  const safeMascot = isSafeMascotDataUri(mascotUri) ? mascotUri : '';
  const imgTag = safeMascot
    ? `<img class="mascot" src="${escapeHtml(safeMascot)}" alt="CDE Mascot" width="76" height="76" />`
    : '<div class="mark">C</div>';

  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta http-equiv="Content-Security-Policy" content="${SPLASH_CSP}" />
<title>CDE</title>
<style>
  html, body {
    margin: 0;
    height: 100%;
    background: #f5f5f7;
    color: #1d1d1f;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
    -webkit-font-smoothing: antialiased;
    user-select: none;
  }
  .wrap {
    height: 100%;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 14px;
  }
  .mascot {
    width: 76px;
    height: 76px;
    object-fit: contain;
    image-rendering: pixelated;
    animation: bob 1.8s ease-in-out infinite;
  }
  .mark {
    width: 56px;
    height: 56px;
    border-radius: 14px;
    background: #1d1d1f;
    color: #fff;
    display: grid;
    place-items: center;
    font-size: 28px;
    font-weight: 700;
  }
  .title {
    display: flex;
    align-items: baseline;
    gap: 8px;
    font-size: 16px;
    font-weight: 600;
    letter-spacing: -0.01em;
  }
  .ver {
    font-size: 11.5px;
    font-weight: 500;
    color: #86868b;
  }
  .status {
    font-size: 12.5px;
    color: #6e6e73;
  }
  .bar {
    width: 148px;
    height: 3px;
    border-radius: 99px;
    background: #e5e5ea;
    overflow: hidden;
  }
  .bar i {
    display: block;
    width: 44%;
    height: 100%;
    background: #0071e3;
    border-radius: 99px;
    animation: slide 1.2s ease-in-out infinite;
  }
  @keyframes bob {
    0%, 100% { transform: translateY(0); }
    50% { transform: translateY(-4px); }
  }
  @keyframes slide {
    0% { transform: translateX(-110%); }
    100% { transform: translateX(260%); }
  }
</style>
</head>
<body>
  <main class="wrap">
    ${imgTag}
    <div class="title"><span>CDE</span>${verLabel ? `<span class="ver">${escapeHtml(verLabel)}</span>` : ''}</div>
    <div class="bar"><i></i></div>
    <div class="status">${escapeHtml(statusText)}</div>
  </main>
</body>
</html>`;
}

export function buildSplashDataUrl(opts = {}) {
  return `data:text/html;charset=utf-8,${encodeURIComponent(buildSplashHtml(opts))}`;
}

export function buildErrorRecoveryHtml({
  mascotUri = '',
  title = '页面加载失败',
  detail = '本地内核服务暂时不可用，请重试或重启 CDE。',
  retryUrl = '',
} = {}) {
  const safeRetry = normalizeLoopbackRetryUrl(retryUrl);
  const safeMascot = isSafeMascotDataUri(mascotUri) ? mascotUri : '';
  const imgTag = safeMascot
    ? `<img class="mascot" src="${escapeHtml(safeMascot)}" alt="CDE Mascot" width="68" height="68" />`
    : '';
  const actionHtml = safeRetry
    ? `<a class="btn" href="${escapeHtml(safeRetry)}">重新加载</a>`
    : '';

  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta http-equiv="Content-Security-Policy" content="${SPLASH_CSP}" />
<title>CDE · 加载恢复</title>
<style>
  html, body {
    margin: 0;
    height: 100%;
    background: #f5f5f7;
    color: #1d1d1f;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
  }
  .wrap {
    height: 100%;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 12px;
    padding: 24px;
    text-align: center;
  }
  .mascot {
    width: 68px;
    height: 68px;
    object-fit: contain;
    image-rendering: pixelated;
  }
  h1 {
    margin: 0;
    font-size: 16px;
    font-weight: 600;
  }
  p {
    margin: 0;
    max-width: 440px;
    font-size: 12.5px;
    line-height: 1.6;
    color: #6e6e73;
    word-break: break-word;
  }
  .btn {
    margin-top: 6px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    padding: 7px 18px;
    border-radius: 7px;
    background: #1d1d1f;
    color: #fff;
    font-size: 12.5px;
    font-weight: 500;
    text-decoration: none;
  }
  .btn:hover { opacity: 0.88; }
</style>
</head>
<body>
  <main class="wrap">
    ${imgTag}
    <h1>${escapeHtml(title)}</h1>
    <p>${escapeHtml(detail)}</p>
    ${actionHtml}
  </main>
</body>
</html>`;
}

export function buildErrorRecoveryDataUrl(opts = {}) {
  return `data:text/html;charset=utf-8,${encodeURIComponent(buildErrorRecoveryHtml(opts))}`;
}
