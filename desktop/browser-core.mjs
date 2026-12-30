/* Pure, zero-dependency core helpers for CDE Desktop's lightweight embedded
 * browser (WebContentsView). Kept Electron-free so `npm test` verifies URL
 * normalization, loopback/scheme blocking, bounds clamping, and Launchpad data.
 */

import { isSafePlatformNavUrl, loadDesktopProtocols } from './publisher-core.mjs';

export const MAX_BROWSER_TABS = 8;

/**
 * Normalize user input from the browser address bar into a safe public HTTP(S)
 * URL (or empty string for Launchpad). Blocks loopback, file:, javascript:, data:.
 */
export function normalizeBrowserInput(raw) {
  const s = String(raw || '').trim();
  if (!s) return '';

  if (/^https?:\/\//i.test(s)) {
    return isSafePlatformNavUrl(s) ? new URL(s).href : null;
  }

  // Bare domain / host with dot (e.g. mp.weixin.qq.com, zhihu.com/write, example.com:8080)
  if (!/\s/.test(s) && /^[a-z0-9-]+(\.[a-z0-9-]+)+(:\d+)?(\/.*)?$/i.test(s)) {
    const candidate = `https://${s}`;
    return isSafePlatformNavUrl(candidate) ? new URL(candidate).href : null;
  }

  // Reject dangerous or non-HTTP schemes explicitly (file:, javascript:, data:, localhost:8080, etc.)
  if (/^[a-z][a-z0-9+.-]*:/i.test(s)) {
    return null;
  }

  // Plain search query -> safe HTTPS search
  return `https://www.bing.com/search?q=${encodeURIComponent(s)}`;
}

/**
 * Clamp and validate WebContentsView bounds so setBounds never receives NaN or
 * negative dimensions during window minimize/resize transitions.
 */
export function sanitizeBrowserBounds(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const x = Math.round(Number(raw.x));
  const y = Math.round(Number(raw.y));
  const width = Math.round(Number(raw.width));
  const height = Math.round(Number(raw.height));
  if (![x, y, width, height].every(Number.isFinite)) return null;
  if (width < 40 || height < 40 || x < 0 || y < 0) return null;
  return { x, y, width, height };
}

/**
 * Build Contextual Launchpad shortcuts directly from protocols/*.json.
 */
export function buildLaunchpadEntries(protocolsDir) {
  const map = loadDesktopProtocols(protocolsDir);
  return Array.from(map.values()).map((p) => ({
    id: p.id,
    name: p.name,
    publishUrl: p.desktop.publishUrl,
    loginUrl: p.desktop.loginUrl,
  }));
}
