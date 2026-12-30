/* Lightweight multi-tab embedded browser for CDE Desktop built on Electron's
 * modern `WebContentsView`. Shares `persist:cde-platforms` session partition
 * with the 9-platform publisher so platform logins work seamlessly across both.
 */

import { WebContentsView } from 'electron';
import {
  MAX_BROWSER_TABS,
  normalizeBrowserInput,
  sanitizeBrowserBounds,
} from './browser-core.mjs';
import {
  DESKTOP_PARTITION,
  isSafePlatformNavUrl,
  sanitizeChromeUserAgent,
} from './publisher-core.mjs';

export function createEmbeddedBrowser({ getMainWindow, onStateChange = () => {} }) {
  const tabs = new Map();
  let tabSeq = 0;
  let activeTabId = null;
  let visible = false;
  let bounds = null;

  function emitState() {
    const list = [];
    for (const tab of tabs.values()) {
      const wc = tab.view?.webContents;
      const alive = Boolean(wc && !wc.isDestroyed());
      list.push({
        id: tab.id,
        title: tab.title || (tab.url ? tab.url : '新标签'),
        url: tab.url || '',
        loading: Boolean(tab.loading),
        canGoBack: alive ? wc.navigationHistory.canGoBack() : false,
        canGoForward: alive ? wc.navigationHistory.canGoForward() : false,
      });
    }
    try {
      onStateChange({ tabs: list, activeTabId });
    } catch { /* ignore */ }
  }

  function detachTabView(tab) {
    if (!tab?.view) return;
    const prevWin = tab.attachedWindow;
    if (prevWin && !prevWin.isDestroyed()) {
      try { tab.view.setVisible(false); } catch { /* ignore */ }
      try { prevWin.contentView.removeChildView(tab.view); } catch { /* ignore */ }
    }
    tab.attachedWindow = null;
  }

  function disposeTabView(tab) {
    if (!tab?.view) return;
    const view = tab.view;
    detachTabView(tab);
    tab.view = null;
    if (view.webContents && !view.webContents.isDestroyed()) {
      try { view.webContents.close(); } catch { /* ignore */ }
    }
  }

  function syncActiveView() {
    const win = typeof getMainWindow === 'function' ? getMainWindow() : null;
    if (!win || win.isDestroyed()) return;

    for (const tab of tabs.values()) {
      if (!tab.view) continue;
      const shouldShow = visible && tab.id === activeTabId && Boolean(tab.url) && Boolean(bounds);
      if (shouldShow) {
        if (tab.attachedWindow !== win) {
          detachTabView(tab);
          win.contentView.addChildView(tab.view);
          tab.attachedWindow = win;
        }
        tab.view.setVisible(true);
        tab.view.setBounds(bounds);
      } else if (tab.attachedWindow) {
        detachTabView(tab);
      }
    }
  }

  function ensureWebView(tab) {
    if (tab.view && !tab.view.webContents.isDestroyed()) return tab.view;
    const view = new WebContentsView({
      webPreferences: {
        partition: DESKTOP_PARTITION,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    });

    const wc = view.webContents;
    const cleanUa = sanitizeChromeUserAgent(wc.userAgent);
    if (cleanUa) wc.setUserAgent(cleanUa);

    wc.setWindowOpenHandler(({ url }) => {
      if (isSafePlatformNavUrl(url)) {
        newTab(url);
      }
      return { action: 'deny' };
    });

    wc.on('will-navigate', (event, target) => {
      if (!isSafePlatformNavUrl(target)) event.preventDefault();
    });

    wc.on('will-frame-navigate', (event) => {
      if (!isSafePlatformNavUrl(event.url)) event.preventDefault();
    });

    wc.on('will-redirect', (event, target) => {
      if (!isSafePlatformNavUrl(target)) event.preventDefault();
    });

    wc.on('did-start-loading', () => {
      if (tab.view !== view) return;
      tab.loading = true;
      emitState();
    });

    wc.on('did-stop-loading', () => {
      if (tab.view !== view) return;
      tab.loading = false;
      const cur = wc.getURL();
      if (isSafePlatformNavUrl(cur)) tab.url = cur;
      const t = wc.getTitle();
      if (t) tab.title = t;
      emitState();
    });

    wc.on('page-title-updated', (_ev, title) => {
      if (tab.view !== view) return;
      if (title) {
        tab.title = title;
        emitState();
      }
    });

    wc.on('did-navigate', (_ev, url) => {
      if (tab.view !== view) return;
      if (isSafePlatformNavUrl(url)) {
        tab.url = url;
        emitState();
      }
    });

    wc.on('did-navigate-in-page', (_ev, url) => {
      if (tab.view !== view) return;
      if (isSafePlatformNavUrl(url)) {
        tab.url = url;
        emitState();
      }
    });

    tab.view = view;
    tab.attachedWindow = null;
    return view;
  }

  function newTab(rawUrl = '') {
    if (tabs.size >= MAX_BROWSER_TABS) {
      const oldest = tabs.keys().next().value;
      if (oldest) closeTab(oldest);
    }
    const id = `tab-${++tabSeq}`;
    const tab = { id, title: '新标签', url: '', loading: false, view: null, attachedWindow: null };
    tabs.set(id, tab);
    activeTabId = id;

    const normalized = normalizeBrowserInput(rawUrl);
    if (normalized) {
      tab.url = normalized;
      tab.title = normalized;
      const view = ensureWebView(tab);
      view.webContents.loadURL(normalized).catch(() => {});
    }

    syncActiveView();
    emitState();
    return getState();
  }

  function activateTab(tabId) {
    if (!tabs.has(tabId)) return getState();
    activeTabId = tabId;
    syncActiveView();
    emitState();
    return getState();
  }

  function closeTab(tabId) {
    const tab = tabs.get(tabId);
    if (!tab) return getState();
    disposeTabView(tab);
    tabs.delete(tabId);
    if (activeTabId === tabId) {
      const remaining = Array.from(tabs.keys());
      activeTabId = remaining.length ? remaining[remaining.length - 1] : null;
    }
    if (!tabs.size) {
      return newTab('');
    }
    syncActiveView();
    emitState();
    return getState();
  }

  function navigate(rawInput) {
    if (!activeTabId || !tabs.has(activeTabId)) {
      newTab('');
    }
    const tab = tabs.get(activeTabId);
    const normalized = normalizeBrowserInput(rawInput);
    if (normalized === null) {
      return { ok: false, error: '仅支持打开公网 HTTP/HTTPS 网址' };
    }
    if (!normalized) {
      disposeTabView(tab);
      tab.url = '';
      tab.title = '新标签';
      tab.loading = false;
      syncActiveView();
      emitState();
      return { ok: true, state: getState() };
    }
    tab.url = normalized;
    const view = ensureWebView(tab);
    syncActiveView();
    view.webContents.loadURL(normalized).catch(() => {});
    emitState();
    return { ok: true, state: getState() };
  }

  function navAction(action) {
    const tab = tabs.get(activeTabId);
    const wc = tab?.view?.webContents;
    if (!wc || wc.isDestroyed()) return getState();
    if (action === 'back' && wc.navigationHistory.canGoBack()) {
      wc.navigationHistory.goBack();
    } else if (action === 'forward' && wc.navigationHistory.canGoForward()) {
      wc.navigationHistory.goForward();
    } else if (action === 'reload') {
      wc.reload();
    }
    return getState();
  }

  function setBounds(payload) {
    const p = payload && typeof payload === 'object' ? payload : {};
    visible = Boolean(p.visible);
    const nextBounds = sanitizeBrowserBounds(p);
    if (nextBounds) {
      bounds = nextBounds;
    } else if (visible) {
      bounds = null;
    }
    syncActiveView();
    return { ok: true };
  }

  function detachAll() {
    visible = false;
    for (const tab of tabs.values()) {
      detachTabView(tab);
    }
  }

  function getState() {
    if (!tabs.size) {
      const id = `tab-${++tabSeq}`;
      tabs.set(id, { id, title: '新标签', url: '', loading: false, view: null, attachedWindow: null });
      activeTabId = id;
    }
    const list = [];
    for (const tab of tabs.values()) {
      const wc = tab.view?.webContents;
      const alive = Boolean(wc && !wc.isDestroyed());
      list.push({
        id: tab.id,
        title: tab.title || (tab.url ? tab.url : '新标签'),
        url: tab.url || '',
        loading: Boolean(tab.loading),
        canGoBack: alive ? wc.navigationHistory.canGoBack() : false,
        canGoForward: alive ? wc.navigationHistory.canGoForward() : false,
      });
    }
    return { tabs: list, activeTabId };
  }

  function destroy() {
    visible = false;
    for (const tab of tabs.values()) {
      disposeTabView(tab);
    }
    tabs.clear();
    activeTabId = null;
  }

  return {
    getState,
    newTab,
    activateTab,
    closeTab,
    navigate,
    navAction,
    setBounds,
    detachAll,
    destroy,
  };
}
