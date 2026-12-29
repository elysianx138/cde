// Native Electron multi-platform publisher engine for CDE Desktop.
// Opens isolated, persistent-session platform BrowserWindows (`persist:cde-platforms`),
// prompts QR/login transparently when needed, and fills title + native-pasted
// protocol-compiled HTML/Markdown without requiring any external browser extension.

import { BrowserWindow, clipboard, session } from 'electron';
import {
  DESKTOP_PARTITION,
  buildEditorCheckScript,
  buildFillTitleScript,
  buildFocusBodyScript,
  hasSessionCookie,
  isLoginUrl,
  isSafePlatformNavUrl,
  loadDesktopProtocols,
  resolveWechatTokenRedirect,
  sanitizeChromeUserAgent,
} from './publisher-core.mjs';

export function createDesktopPublisher({ protocolsDir, iconPath = undefined }) {
  const platformWindows = new Map();
  const childWindows = new Set();
  let activeRun = null;
  let runSeq = 0;
  let runTail = Promise.resolve();

  function getProtocols() {
    return loadDesktopProtocols(protocolsDir);
  }

  function getSession() {
    return session.fromPartition(DESKTOP_PARTITION);
  }

  function abortActiveRun() {
    if (!activeRun) return;
    activeRun.aborted = true;
    for (const wake of activeRun.waiters) wake();
    activeRun.waiters.clear();
  }

  function sleepAbortable(ms, run) {
    if (run.aborted) return Promise.resolve(false);
    return new Promise((resolve) => {
      const done = (ok) => {
        clearTimeout(timer);
        run.waiters.delete(onAbort);
        resolve(ok);
      };
      const onAbort = () => done(false);
      const timer = setTimeout(() => done(true), ms);
      run.waiters.add(onAbort);
    });
  }

  function hardenPlatformWebContents(wc) {
    const cleanUa = sanitizeChromeUserAgent(wc.userAgent);
    if (cleanUa) {
      wc.setUserAgent(cleanUa);
    }

    // Allow legitimate platform OAuth / preview popups inside the same isolated
    // partition without any preload or Node access; block non-HTTP(S) & loopback.
    wc.setWindowOpenHandler(({ url }) => {
      if (!isSafePlatformNavUrl(url)) return { action: 'deny' };
      return {
        action: 'allow',
        overrideBrowserWindowOptions: {
          width: 1024,
          height: 760,
          autoHideMenuBar: true,
          webPreferences: {
            partition: DESKTOP_PARTITION,
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: true,
          },
        },
      };
    });

    wc.on('did-create-window', (childWin) => {
      childWindows.add(childWin);
      hardenPlatformWebContents(childWin.webContents);
      childWin.on('closed', () => {
        childWindows.delete(childWin);
      });
    });

    wc.on('will-navigate', (event, target) => {
      if (!isSafePlatformNavUrl(target)) {
        event.preventDefault();
      }
    });

    wc.on('will-redirect', (event, target) => {
      if (!isSafePlatformNavUrl(target)) {
        event.preventDefault();
      }
    });
  }

  function createOrFocusPlatformWindow(proto, { initialUrl }) {
    const existing = platformWindows.get(proto.id);
    if (existing && !existing.isDestroyed()) {
      if (existing.isMinimized()) existing.restore();
      existing.show();
      existing.focus();
      return { win: existing, reused: true };
    }

    const win = new BrowserWindow({
      width: 1180,
      height: 820,
      minWidth: 900,
      minHeight: 620,
      title: `${proto.name} · CDE 发布窗`,
      backgroundColor: '#ffffff',
      autoHideMenuBar: true,
      icon: iconPath,
      webPreferences: {
        partition: DESKTOP_PARTITION,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        // Never attach CDE preload to third-party platform pages.
      },
    });

    hardenPlatformWebContents(win.webContents);

    win.on('closed', () => {
      if (platformWindows.get(proto.id) === win) {
        platformWindows.delete(proto.id);
      }
    });

    platformWindows.set(proto.id, win);
    if (initialUrl) {
      win.loadURL(initialUrl).catch(() => {});
    }
    return { win, reused: false };
  }

  async function waitForPageReady(win, run, timeoutMs = 20000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (run.aborted || win.isDestroyed()) return false;
      if (!win.webContents.isLoading()) return true;
      await sleepAbortable(150, run);
    }
    return !run.aborted && !win.isDestroyed();
  }

  async function loadAndWait(win, url, run, timeoutMs = 25000) {
    if (run.aborted || win.isDestroyed()) return false;

    let finished = false;
    const stopNav = () => {
      if (!finished && !win.isDestroyed()) {
        try { win.webContents.stop(); } catch { /* ignore */ }
      }
    };
    run.waiters.add(stopNav);

    try {
      const loadPromise = win.loadURL(url).catch((err) => {
        // ERR_ABORTED (-3) happens normally on SPA / SSO redirects or stopNav;
        // ignore late rejections once the race already settled.
        if (finished || err?.code === 'ERR_ABORTED' || run.aborted || win.isDestroyed()) return;
        throw err;
      });
      const timeoutPromise = sleepAbortable(timeoutMs, run).then(() => {
        if (!finished) stopNav();
      });
      await Promise.race([loadPromise, timeoutPromise]);
    } finally {
      finished = true;
      run.waiters.delete(stopNav);
    }

    if (run.aborted || win.isDestroyed()) return false;
    return waitForPageReady(win, run, Math.min(timeoutMs, 15000));
  }

  async function checkEditorMounted(win, desktopCfg) {
    if (win.isDestroyed()) return { hasTitle: false, hasBody: false };
    try {
      const script = buildEditorCheckScript(desktopCfg.titleSelectors, desktopCfg.bodySelectors);
      const res = await win.webContents.executeJavaScript(script, true);
      return { hasTitle: Boolean(res?.hasTitle), hasBody: Boolean(res?.hasBody) };
    } catch {
      return { hasTitle: false, hasBody: false };
    }
  }

  async function checkPlatforms(platformIds = []) {
    const protocols = getProtocols();
    const ids = Array.isArray(platformIds) && platformIds.length
      ? platformIds
      : Array.from(protocols.keys());
    const ses = getSession();
    let allCookies = [];
    try {
      allCookies = await ses.cookies.get({});
    } catch {
      allCookies = [];
    }

    const status = {};
    for (const id of ids) {
      const proto = protocols.get(id);
      if (!proto) continue;
      const win = platformWindows.get(id);
      status[id] = {
        supported: true,
        hasSession: hasSessionCookie(allCookies, proto.desktop),
        windowOpen: Boolean(win && !win.isDestroyed()),
      };
    }
    return {
      engine: 'desktop',
      platforms: Array.from(protocols.keys()),
      status,
    };
  }

  async function openPlatform(platformId) {
    const protocols = getProtocols();
    const proto = protocols.get(platformId);
    if (!proto) {
      return { ok: false, message: '该平台不支持桌面内置发文窗' };
    }
    const ses = getSession();
    let cookies = [];
    try { cookies = await ses.cookies.get({}); } catch { cookies = []; }
    const startUrl = hasSessionCookie(cookies, proto.desktop)
      ? proto.desktop.publishUrl
      : proto.desktop.loginUrl;
    const { win, reused } = createOrFocusPlatformWindow(proto, { initialUrl: startUrl });
    if (reused && win.webContents.getURL() === 'about:blank') {
      win.loadURL(startUrl).catch(() => {});
    }
    return { ok: true, id: proto.id, url: startUrl };
  }

  function cancelledOrClosed(proto, run, win) {
    if (run.aborted) {
      return { id: proto.id, platformId: proto.id, status: 'cancelled', message: '已停止', draftLink: '' };
    }
    if (win.isDestroyed()) {
      return { id: proto.id, platformId: proto.id, status: 'failed', message: '发文窗已关闭', draftLink: '' };
    }
    return null;
  }

  async function syncSinglePlatform(task, proto, run, emit) {
    const cfg = proto.desktop;
    const content = task.content || {};
    const title = String(content.title || '').trim() || '未命名稿件';
    const htmlPayload = String(content.wechatHtml || content.body || '');
    const mdPayload = String(content.markdown || '');

    emit({ id: proto.id, platformId: proto.id, status: 'syncing', message: '正在打开发文窗…', draftLink: '' });

    const { win } = createOrFocusPlatformWindow(proto, { initialUrl: null });
    const loaded = await loadAndWait(win, cfg.publishUrl, run, 25000);
    const guard1 = cancelledOrClosed(proto, run, win);
    if (guard1) return guard1;
    if (!loaded) {
      return { id: proto.id, platformId: proto.id, status: 'failed', message: '页面加载超时', draftLink: '' };
    }

    // Handle login wall, WeChat token redirect, or post-login dashboard redirect.
    let tokenRedirected = false;
    let postLoginRedirected = false;
    let notifiedLogin = false;
    let hydrationStart = null;
    const waitDeadline = Date.now() + 180_000;
    let editorReady = { hasTitle: false, hasBody: false };

    while (Date.now() < waitDeadline) {
      const guardLoop = cancelledOrClosed(proto, run, win);
      if (guardLoop) return guardLoop;

      const curUrl = win.webContents.getURL();
      if (cfg.tokenRedirectTemplate && !tokenRedirected) {
        const nextUrl = resolveWechatTokenRedirect(curUrl, cfg.tokenRedirectTemplate);
        if (nextUrl) {
          tokenRedirected = true;
          hydrationStart = Date.now();
          emit({ id: proto.id, platformId: proto.id, status: 'syncing', message: '已登录，正在进入编辑页…', draftLink: '' });
          await loadAndWait(win, nextUrl, run, 25000);
          continue;
        }
      }

      const onLogin = isLoginUrl(curUrl, cfg);
      if (onLogin) {
        hydrationStart = null;
        if (!notifiedLogin) {
          notifiedLogin = true;
          win.show();
          win.focus();
          emit({ id: proto.id, platformId: proto.id, status: 'syncing', message: '请在弹出窗口扫码登录，完成后自动继续…', draftLink: '' });
        }
      } else {
        editorReady = await checkEditorMounted(win, cfg);
        const guardCheck = cancelledOrClosed(proto, run, win);
        if (guardCheck) return guardCheck;
        if (editorReady.hasBody || editorReady.hasTitle) break;

        if (hydrationStart === null) {
          hydrationStart = Date.now();
        }

        // Many domestic portals land on creator dashboard after QR login instead of publishUrl.
        // Give the page 2.5s to self-redirect, then navigate once to cfg.publishUrl.
        if (notifiedLogin && !cfg.tokenRedirectTemplate && !postLoginRedirected && Date.now() - hydrationStart >= 2500) {
          postLoginRedirected = true;
          hydrationStart = Date.now();
          emit({ id: proto.id, platformId: proto.id, status: 'syncing', message: '已登录，正在跳转发文页…', draftLink: '' });
          await loadAndWait(win, cfg.publishUrl, run, 25000);
          continue;
        }

        // Bounded 14s hydration timeout once off login page so we never hang 3 minutes.
        if (Date.now() - hydrationStart >= 14_000) {
          break;
        }
      }

      await sleepAbortable(700, run);
    }

    const guard2 = cancelledOrClosed(proto, run, win);
    if (guard2) return guard2;

    // Write compiled payload to native clipboard BEFORE focusing/pasting so even
    // if a platform updated its DOM selectors, the user can immediately Ctrl+V.
    const pasteHtml = cfg.pasteMode === 'html' && htmlPayload;
    if (pasteHtml) {
      clipboard.write({ html: htmlPayload, text: mdPayload || title });
    } else {
      clipboard.write({ text: mdPayload || htmlPayload || title });
    }

    if (!editorReady.hasBody && !editorReady.hasTitle) {
      const curUrl = win.webContents.getURL();
      win.show();
      win.focus();
      const msg = isLoginUrl(curUrl, cfg)
        ? '等待登录超时，已复制内容到剪贴板'
        : '已打开发文窗，内容已复制到剪贴板，请直接 Ctrl+V';
      return { id: proto.id, platformId: proto.id, status: 'done', message: msg, draftLink: '' };
    }

    emit({ id: proto.id, platformId: proto.id, status: 'syncing', message: '正在填入标题与正文…', draftLink: '' });

    // 1. Fill title
    try {
      await win.webContents.executeJavaScript(buildFillTitleScript(title, cfg.titleSelectors), true);
    } catch { /* best-effort title fill */ }
    const guard3 = cancelledOrClosed(proto, run, win);
    if (guard3) return guard3;

    await sleepAbortable(180, run);
    const guard4 = cancelledOrClosed(proto, run, win);
    if (guard4) return guard4;

    // 2. Focus body & fill (CodeMirror direct setValue OR native Electron webContents.paste())
    let bodyResult = { ok: false };
    try {
      const directMarkdown = cfg.pasteMode === 'markdown' ? mdPayload : '';
      bodyResult = await win.webContents.executeJavaScript(
        buildFocusBodyScript(cfg.bodySelectors, cfg.titleSelectors, { directMarkdown }),
        true,
      );
    } catch {
      bodyResult = { ok: false };
    }
    const guard5 = cancelledOrClosed(proto, run, win);
    if (guard5) return guard5;

    if (bodyResult?.ok && bodyResult.mode === 'codemirror') {
      win.show();
      win.focus();
      return {
        id: proto.id,
        platformId: proto.id,
        status: 'done',
        message: '已填入发文窗，请核对后发布',
        draftLink: '',
      };
    }

    if (bodyResult?.ok) {
      win.show();
      win.focus();
      await sleepAbortable(120, run);
      const guard6 = cancelledOrClosed(proto, run, win);
      if (guard6) return guard6;

      win.webContents.paste();
      await sleepAbortable(550, run);
      const guard7 = cancelledOrClosed(proto, run, win);
      if (guard7) return guard7;

      return {
        id: proto.id,
        platformId: proto.id,
        status: 'done',
        message: '已填入发文窗，请核对后发布',
        draftLink: '',
      };
    }

    win.show();
    win.focus();
    return {
      id: proto.id,
      platformId: proto.id,
      status: 'done',
      message: '已填标题，正文已复制到剪贴板，请直接 Ctrl+V',
      draftLink: '',
    };
  }

  async function publishMany(tasks, onProgress) {
    abortActiveRun();
    const mySeq = ++runSeq;
    const prevTail = runTail;

    let releaseTail;
    runTail = new Promise((resolve) => { releaseTail = resolve; });

    try {
      await prevTail.catch(() => {});
      if (mySeq !== runSeq) {
        return (Array.isArray(tasks) ? tasks : []).map((t) => ({
          id: String(t?.id || ''),
          platformId: String(t?.id || ''),
          status: 'cancelled',
          message: '已停止',
          draftLink: '',
        }));
      }

      const run = { seq: mySeq, aborted: false, waiters: new Set() };
      activeRun = run;

      const protocols = getProtocols();
      const results = [];
      const safeEmit = (item) => {
        if (activeRun !== run) return;
        if (typeof onProgress === 'function') {
          try { onProgress(item); } catch { /* ignore */ }
        }
      };

      try {
        for (const task of Array.isArray(tasks) ? tasks : []) {
          const id = String(task?.id || '');
          if (run.aborted) {
            const cancelled = { id, platformId: id, status: 'cancelled', message: '已停止', draftLink: '' };
            results.push(cancelled);
            safeEmit(cancelled);
            continue;
          }
          const proto = protocols.get(id);
          if (!proto) {
            const unsupported = { id, platformId: id, status: 'failed', message: '该平台不支持桌面内置发文', draftLink: '' };
            results.push(unsupported);
            safeEmit(unsupported);
            continue;
          }
          try {
            const res = await syncSinglePlatform(task, proto, run, safeEmit);
            results.push(res);
            safeEmit(res);
          } catch (err) {
            const failed = {
              id,
              platformId: id,
              status: 'failed',
              message: String(err?.message || '填充失败'),
              draftLink: '',
            };
            results.push(failed);
            safeEmit(failed);
          }
        }
      } finally {
        if (activeRun === run) {
          activeRun = null;
        }
      }

      return results;
    } finally {
      releaseTail();
    }
  }

  function cancelPublish() {
    runSeq += 1;
    abortActiveRun();
    return { ok: true };
  }

  function closeAll() {
    abortActiveRun();
    for (const win of childWindows) {
      if (win && !win.isDestroyed()) {
        try { win.destroy(); } catch { /* ignore */ }
      }
    }
    childWindows.clear();
    for (const win of platformWindows.values()) {
      if (win && !win.isDestroyed()) {
        try { win.destroy(); } catch { /* ignore */ }
      }
    }
    platformWindows.clear();
  }

  return {
    checkPlatforms,
    openPlatform,
    publishMany,
    cancelPublish,
    closeAll,
  };
}
