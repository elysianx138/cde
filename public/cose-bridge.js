// Zero-dependency client bridge for the external doocs/cose browser extension.
// Strictly integrates via COSE's documented window.postMessage contract without
// bundling or merging any upstream COSE code.

import { isLocalAssetUrl } from './publish.js';

function escapeHtml(s) {
  return String(s ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

export const COSE_WECHAT_HTML_PLATFORMS = new Set([
  'wechat',
  'baijiahao',
  'wangyihao',
  'xiaohongshu',
  'rednote',
  'medium',
  'sspai',
  'weibo',
]);

function isLoopbackHost(hostname) {
  const h = String(hostname || '').trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!h) return false;
  if (h === 'localhost' || h.endsWith('.localhost')) return true;
  if (h === '::1' || h === '0.0.0.0' || h === '0:0:0:0:0:0:0:1') return true;
  if (/^127(?:\.\d{1,3}){3}$/.test(h)) return true;
  return false;
}

export function safeExternalUrl(url) {
  const s = String(url || '').trim();
  if (!s) return '';
  try {
    const parsed = new URL(s);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.href;
    }
    return '';
  } catch {
    return '';
  }
}

export function safePublicThumb(url) {
  const safe = safeExternalUrl(url);
  if (!safe) return '';
  if (isLocalAssetUrl(safe)) return '';
  try {
    const parsed = new URL(safe);
    if (isLoopbackHost(parsed.hostname)) return '';
  } catch {
    return '';
  }
  return safe;
}

function plainTextToHtml(text) {
  const blocks = String(text || '')
    .replace(/\r\n?/g, '\n')
    .split(/\n{2,}/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (!blocks.length) return '';
  return blocks
    .map((b) => `<p>${escapeHtml(b).replace(/\n/g, '<br/>')}</p>`)
    .join('\n');
}

export function extractPlainDesc(text, maxLen = 120) {
  const clean = String(text || '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/<[^>]+>/g, ' ')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/[*_`>#~-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return clean.slice(0, maxLen);
}

/**
 * Build a COSE SYNC_TO_PLATFORM payload from a CDE protocol + compiled output.
 * Every field is guaranteed to be a string so COSE's prepareArticle() validator
 * always accepts the payload cleanly, and uncompiled local asset URLs / H1s
 * are never leaked via content.markdown.
 */
export function buildCosePayload(protocol, compiled, meta = {}) {
  const platformId = String(protocol?.coseId || protocol?.id || '').trim();
  const title = String(meta.title || '').trim() || '未命名稿件';
  const copyHtml = String(compiled?.copyHtml || '');
  const copyText = String(compiled?.copyText || '');
  const safeMarkdown = String(meta.safeMarkdown || '');
  const format = protocol?.format || 'html';

  let body = '';
  let markdown = '';

  if (format === 'html') {
    body = copyHtml;
    markdown = safeMarkdown || copyText;
  } else if (format === 'markdown') {
    body = copyHtml;
    markdown = copyText;
  } else {
    // cards (xiaohongshu) / thread (twitter)
    body = copyHtml || plainTextToHtml(copyText);
    markdown = copyText;
  }

  const wechatHtml = COSE_WECHAT_HTML_PLATFORMS.has(platformId) ? (copyHtml || body) : '';
  const desc = extractPlainDesc(meta.desc || copyText || safeMarkdown, 120);
  const thumb = safePublicThumb(meta.thumb || '');

  return {
    platformId,
    content: {
      title,
      body,
      markdown,
      wechatHtml,
      desc,
      thumb,
    },
  };
}

function createAbortError(message = '已停止') {
  const err = new Error(message);
  err.name = 'AbortError';
  return err;
}

/**
 * Create a window.postMessage client speaking COSE's extension bridge protocol:
 * - Page -> Extension: { source: 'cose-page', type, requestId, payload }
 * - Extension -> Page: { source: 'cose-extension', requestId, result, error }
 */
export function createCoseBridge(win = globalThis.window) {
  let reqSeq = 0;
  let connected = Boolean(win && win.$cose);
  const pending = new Map();
  const stateListeners = new Set();

  const getOrigin = () => (win && win.location && win.location.origin) || '';

  function emitState() {
    for (const fn of stateListeners) {
      try { fn(connected); } catch { /* ignore listener errors */ }
    }
  }

  function cleanupEntry(entry) {
    clearTimeout(entry.timer);
    if (entry.signal && entry.onAbort) {
      entry.signal.removeEventListener('abort', entry.onAbort);
    }
  }

  function rejectAll(reason) {
    for (const entry of pending.values()) {
      cleanupEntry(entry);
      entry.reject(new Error(reason));
    }
    pending.clear();
  }

  function onMessage(event) {
    if (!win) return;
    if (event.source !== win) return;
    const origin = getOrigin();
    if (!origin || origin === 'null' || event.origin !== origin) return;
    const data = event.data;
    if (!data || data.source !== 'cose-extension') return;
    if (data.requestId == null) return;

    const entry = pending.get(data.requestId);
    if (!entry) return;
    pending.delete(data.requestId);
    cleanupEntry(entry);

    if (data.error) {
      const msg = String(data.error);
      entry.reject(new Error(msg.includes('Extension context invalidated') ? 'COSE 扩展已重载，请刷新页面' : msg));
    } else {
      entry.resolve(data.result);
    }
  }

  function onCoseReady() {
    connected = true;
    emitState();
  }

  function onCoseRevoked() {
    connected = false;
    rejectAll('COSE 站点授权已撤销');
    emitState();
  }

  if (win && typeof win.addEventListener === 'function') {
    win.addEventListener('message', onMessage);
    win.addEventListener('cose-ready', onCoseReady);
    win.addEventListener('cose-access-revoked', onCoseRevoked);
  }

  function send(type, payload = {}, timeoutMs = 15000, { signal } = {}) {
    if (signal?.aborted) {
      return Promise.reject(createAbortError('已停止'));
    }
    if (!win || typeof win.postMessage !== 'function') {
      return Promise.reject(new Error('当前环境不支持扩展桥接'));
    }
    const origin = getOrigin();
    if (!origin || origin === 'null') {
      return Promise.reject(new Error('当前页面来源不支持 COSE 扩展桥接'));
    }

    return new Promise((resolve, reject) => {
      const requestId = `cde-${++reqSeq}`;
      const entry = { resolve, reject, timer: null, signal: signal || null, onAbort: null };

      entry.timer = setTimeout(() => {
        pending.delete(requestId);
        cleanupEntry(entry);
        reject(new Error('COSE 响应超时'));
      }, timeoutMs);

      if (signal) {
        entry.onAbort = () => {
          pending.delete(requestId);
          cleanupEntry(entry);
          reject(createAbortError('已停止'));
        };
        signal.addEventListener('abort', entry.onAbort, { once: true });
      }

      pending.set(requestId, entry);

      try {
        win.postMessage(
          {
            source: 'cose-page',
            type,
            requestId,
            payload,
          },
          origin,
        );
      } catch (err) {
        pending.delete(requestId);
        cleanupEntry(entry);
        reject(err);
      }
    });
  }

  function getNativeCose() {
    return (win && win.$cose && typeof win.$cose === 'object') ? win.$cose : null;
  }

  function hasNativeApi() {
    const c = getNativeCose();
    return Boolean(c && (typeof c.getPlatforms === 'function' || typeof c.addTask === 'function'));
  }

  async function probe({ timeoutMs = 1200, signal } = {}) {
    const native = getNativeCose();
    if (native && typeof native.getPlatforms === 'function') {
      try {
        const platforms = native.getPlatforms();
        if (Array.isArray(platforms)) {
          connected = true;
          emitState();
          return { connected: true, mode: 'native', platforms };
        }
      } catch {
        /* fall through to postMessage probe */
      }
    }
    try {
      const res = await send('GET_PLATFORMS', {}, timeoutMs, { signal });
      if (res && Array.isArray(res.platforms)) {
        connected = true;
        emitState();
        return { connected: true, mode: 'postMessage', platforms: res.platforms };
      }
    } catch {
      /* extension not present or site not yet granted */
    }
    connected = false;
    emitState();
    return { connected: false, mode: 'none', platforms: [] };
  }

  function detectAccountsProgressive({ onAccount, onComplete } = {}) {
    const native = getNativeCose();
    if (!native) return false;
    if (typeof native.getAccountsProgressive === 'function') {
      native.getAccountsProgressive(
        (account, completed, total) => {
          if (typeof onAccount === 'function') onAccount(account, completed, total);
        },
        () => {
          if (typeof onComplete === 'function') onComplete();
        },
      );
      return true;
    }
    if (typeof native.getAccounts === 'function') {
      native.getAccounts((accounts) => {
        if (Array.isArray(accounts) && typeof onAccount === 'function') {
          accounts.forEach((acc, i) => onAccount(acc, i + 1, accounts.length));
        }
        if (typeof onComplete === 'function') onComplete();
      });
      return true;
    }
    return false;
  }

  async function clearPlatformSession(platformId, locale = 'zh-CN') {
    const native = getNativeCose();
    if (native && typeof native.clearPlatformSession === 'function') {
      return native.clearPlatformSession(platformId, locale);
    }
    return { status: 'unsupported' };
  }

  async function getLogoutPlatforms() {
    const native = getNativeCose();
    if (native && typeof native.getLogoutPlatforms === 'function') {
      try {
        const res = await native.getLogoutPlatforms();
        return Array.isArray(res) ? res : [];
      } catch {
        return [];
      }
    }
    return [];
  }

  function addTask(taskData, onProgress, onComplete) {
    const native = getNativeCose();
    if (!native || typeof native.addTask !== 'function') {
      return Promise.reject(new Error('COSE 扩展未连接'));
    }
    return Promise.resolve(native.addTask(taskData, onProgress, onComplete));
  }

  async function checkStatuses(platformIds, { timeoutMs = 15000, signal } = {}) {
    const ids = Array.from(new Set((platformIds || []).filter(Boolean)));
    if (!ids.length) return { ok: true, status: {} };
    try {
      const res = await send('CHECK_PLATFORM_STATUS', { platforms: ids }, timeoutMs, { signal });
      const map = res && typeof res.status === 'object' && res.status ? res.status : {};
      return { ok: true, status: map };
    } catch (err) {
      return { ok: false, status: {}, error: err?.message || '登录状态检测失败' };
    }
  }

  async function startSyncBatch({ timeoutMs = 5000, signal } = {}) {
    try {
      await send('START_SYNC_BATCH', {}, timeoutMs, { signal });
      return true;
    } catch {
      return false;
    }
  }

  async function syncToPlatform(platformId, content, { timeoutMs, signal } = {}) {
    const body = typeof content?.body === 'string' ? content.body : '';
    const imgCount = platformId === 'toutiao'
      ? (body.match(/<(?:img|svg)(?=[\s/>])/gi) || []).length
      : 0;
    const effectiveTimeout = timeoutMs ?? Math.min(600_000, 120_000 + imgCount * 45_000);
    const res = await send('SYNC_TO_PLATFORM', { platformId, content }, effectiveTimeout, { signal });
    if (res && res.success) {
      return {
        success: true,
        draftLink: safeExternalUrl(res.draftLink || ''),
        message: String(res.message || '已生成草稿'),
      };
    }
    return {
      success: false,
      draftLink: '',
      message: String(res?.message || res?.error || '同步失败'),
    };
  }

  /**
   * Sequentially dispatch compiled payloads to COSE so browser focus &
   * clipboard operations across platform tabs never race each other.
   * Aborts immediately on AbortSignal or COSE extension revocation.
   *
   * Each task: { id, platformId, content }
   */
  async function syncMany(tasks, { onProgress, signal, perPlatformTimeoutMs } = {}) {
    const results = [];
    if (!Array.isArray(tasks) || !tasks.length) return results;

    if (!signal?.aborted && connected) {
      await startSyncBatch({ signal });
    }

    for (const task of tasks) {
      if (signal?.aborted) {
        const cancelled = { id: task.id, platformId: task.platformId, status: 'cancelled', message: '已停止', draftLink: '' };
        results.push(cancelled);
        if (typeof onProgress === 'function') onProgress(cancelled);
        continue;
      }

      if (!connected) {
        const revoked = { id: task.id, platformId: task.platformId, status: 'failed', message: 'COSE 站点授权已断开', draftLink: '' };
        results.push(revoked);
        if (typeof onProgress === 'function') onProgress(revoked);
        continue;
      }

      if (typeof onProgress === 'function') {
        onProgress({ id: task.id, platformId: task.platformId, status: 'syncing', message: '正在同步到草稿箱…', draftLink: '' });
      }

      try {
        const r = await syncToPlatform(task.platformId, task.content, { timeoutMs: perPlatformTimeoutMs, signal });
        const item = {
          id: task.id,
          platformId: task.platformId,
          status: r.success ? 'done' : 'failed',
          message: r.message,
          draftLink: r.draftLink,
        };
        results.push(item);
        if (typeof onProgress === 'function') onProgress(item);
      } catch (err) {
        const aborted = err?.name === 'AbortError' || Boolean(signal?.aborted);
        const item = {
          id: task.id,
          platformId: task.platformId,
          status: aborted ? 'cancelled' : 'failed',
          message: aborted ? '已停止' : String(err?.message || '同步失败'),
          draftLink: '',
        };
        results.push(item);
        if (typeof onProgress === 'function') onProgress(item);
      }
    }

    return results;
  }

  function onStateChange(fn) {
    if (typeof fn === 'function') stateListeners.add(fn);
    return () => stateListeners.delete(fn);
  }

  function destroy() {
    if (win && typeof win.removeEventListener === 'function') {
      win.removeEventListener('message', onMessage);
      win.removeEventListener('cose-ready', onCoseReady);
      win.removeEventListener('cose-access-revoked', onCoseRevoked);
    }
    rejectAll('COSE 桥接已销毁');
    stateListeners.clear();
  }

  return {
    isAvailable: () => connected || hasNativeApi(),
    hasNativeApi,
    probe,
    detectAccountsProgressive,
    clearPlatformSession,
    getLogoutPlatforms,
    addTask,
    checkStatuses,
    startSyncBatch,
    syncToPlatform,
    syncMany,
    onStateChange,
    destroy,
  };
}
