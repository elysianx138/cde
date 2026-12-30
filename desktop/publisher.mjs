// Native Electron multi-platform publisher engine for CDE Desktop.
// Opens isolated, persistent-session platform BrowserWindows (`persist:cde-platforms`),
// prompts QR/login transparently when needed, and fills title + native-pasted
// protocol-compiled HTML/Markdown without requiring any external browser extension.

import { BrowserWindow, clipboard, nativeImage, session } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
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
} from './publisher-core.mjs';

function htmlToPlainFallback(html) {
  return String(html || '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|h[1-6]|blockquote|pre|tr)>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function isRealPathUnderAny(filePath, roots) {
  let realFile;
  try {
    realFile = fs.realpathSync(filePath);
  } catch {
    return false;
  }
  for (const root of roots) {
    if (!root) continue;
    try {
      const realRoot = fs.realpathSync(root);
      const prefix = realRoot.endsWith(path.sep) ? realRoot : realRoot + path.sep;
      if (realFile === realRoot || realFile.startsWith(prefix)) return true;
    } catch { /* root may not exist */ }
  }
  return false;
}

export function createDesktopPublisher({
  protocolsDir,
  iconPath = undefined,
  getArticlesDir = () => '',
  fixturesDir = '',
}) {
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
    const fallbackHtml = String(content.fallbackHtml || '');
    const fallbackMd = String(content.fallbackMarkdown || '');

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

    // Prepare segmented payload: prose chunks + local images for native clipboard paste.
    const pasteHtml = cfg.pasteMode === 'html' && htmlPayload;
    const segments = pasteHtml
      ? splitHtmlIntoSegments(htmlPayload)
      : splitMarkdownIntoSegments(mdPayload || htmlPayload || title);
    const totalImages = segments.filter((s) => s.type === 'image').length;
    const hasLocalImages = totalImages > 0;

    // Write clipboard-safe fallback (never leaking raw /api/articles/... URLs)
    // BEFORE focusing/pasting so if login times out or selectors fail, manual Ctrl+V is clean.
    const safeClipHtml = fallbackHtml || (!hasLocalImages ? htmlPayload : '');
    const safeClipMd = fallbackMd || (!hasLocalImages ? mdPayload : '') || title;
    if (pasteHtml && safeClipHtml) {
      clipboard.write({ html: safeClipHtml, text: safeClipMd });
    } else {
      clipboard.write({ text: safeClipMd });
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

    // 2. Focus body & fill (CodeMirror direct setValue when no local images,
    //    OR segmented native Electron webContents.paste() so platforms upload
    //    each local image to their own CDN automatically).
    let bodyResult = { ok: false };
    try {
      const directMarkdown = cfg.pasteMode === 'markdown' && !hasLocalImages ? mdPayload : '';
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

      if (!hasLocalImages) {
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

      const articlesDir = typeof getArticlesDir === 'function' ? getArticlesDir() : '';
      let pastedImages = 0;
      let failedImages = 0;
      let imageIndex = 0;

      for (let i = 0; i < segments.length; i += 1) {
        const guardSeg = cancelledOrClosed(proto, run, win);
        if (guardSeg) return guardSeg;

        const seg = segments[i];
        const nextSeg = segments[i + 1];
        if (seg.type === 'html') {
          clipboard.write({ html: seg.html, text: htmlToPlainFallback(seg.html) });
          win.webContents.paste();
          await sleepAbortable(480, run);
        } else if (seg.type === 'markdown') {
          const textOut = nextSeg?.type === 'image' ? `${seg.text}\n\n` : seg.text;
          clipboard.write({ text: textOut });
          win.webContents.paste();
          await sleepAbortable(480, run);
        } else if (seg.type === 'image') {
          imageIndex += 1;
          const filePath = resolveLocalAssetFilePath(seg.url, { articlesDir, fixturesDir });
          if (!filePath || !fs.existsSync(filePath) || !isRealPathUnderAny(filePath, [articlesDir, fixturesDir])) {
            failedImages += 1;
            continue;
          }
          const img = nativeImage.createFromPath(filePath);
          if (img.isEmpty()) {
            failedImages += 1;
            continue;
          }
          emit({
            id: proto.id,
            platformId: proto.id,
            status: 'syncing',
            message: `正在上传配图 (${imageIndex}/${totalImages})…`,
            draftLink: '',
          });
          clipboard.writeImage(img);
          win.webContents.paste();
          pastedImages += 1;
          await sleepAbortable(1400, run);
          const guardImg = cancelledOrClosed(proto, run, win);
          if (guardImg) return guardImg;

          if (i < segments.length - 1) {
            const returns = pasteHtml ? 1 : 2;
            try {
              for (let r = 0; r < returns; r += 1) {
                win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Return' });
                win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Return' });
              }
            } catch { /* best-effort newline after image */ }
            await sleepAbortable(180, run);
          }
        }
      }

      const guardEnd = cancelledOrClosed(proto, run, win);
      if (guardEnd) return guardEnd;

      const msg = failedImages > 0
        ? `已填入发文窗（${pastedImages}/${totalImages} 张配图已粘贴），请核对缺失图片`
        : `已填入发文窗（含 ${pastedImages} 张配图），请核对后发布`;
      return {
        id: proto.id,
        platformId: proto.id,
        status: 'done',
        message: msg,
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
