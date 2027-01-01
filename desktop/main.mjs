import { app, BrowserWindow, Menu, dialog, ipcMain, shell } from 'electron';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createEmbeddedBrowser } from './browser.mjs';
import { createAnalytics, reviewMetadata } from './analytics.mjs';
import { createDesktopPublisher } from './publisher.mjs';
import { buildErrorRecoveryDataUrl, buildSplashDataUrl, loadMascotDataUri } from './splash.mjs';
import { createDesktopUpdater } from './updater.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const KERNEL_ROOT = app.isPackaged
  ? path.join(process.resourcesPath, 'kernel')
  : path.resolve(__dirname, '..');
const SERVER_ENTRY = path.join(KERNEL_ROOT, 'server.mjs');
const PROTOCOLS_DIR = path.join(KERNEL_ROOT, 'protocols');
const FIXTURES_DIR = path.join(KERNEL_ROOT, 'fixtures');
const ASSETS_DIR = path.join(KERNEL_ROOT, 'assets');
const PRELOAD_PATH = path.join(__dirname, 'preload.cjs');
const ICON_PATH = path.join(__dirname, 'build', 'icon.png');
const CONFIG_PATH = path.join(app.getPath('userData'), 'config.json');
const MAX_STDERR_CHARS = 8192;

let analytics, publisher, embeddedBrowser;
const getPublisher = () => publisher ??= createDesktopPublisher({
  protocolsDir: PROTOCOLS_DIR,
  iconPath: fs.existsSync(ICON_PATH) ? ICON_PATH : undefined,
  getArticlesDir: () => currentWorkspace || '',
  fixturesDir: FIXTURES_DIR,
});

const updater = createDesktopUpdater({
  onStateChange(snapshot) {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('cde:update:state', snapshot);
    }
  },
});

const getBrowser = () => embeddedBrowser ??= createEmbeddedBrowser({
  getMainWindow: () => mainWindow,
  onStateChange(snapshot) {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('cde:browser:update', snapshot);
    }
  },
});

let startupUpdateTimer = null;
let startupUpdateScheduled = false;

let mainWindow = null;
let kernelProc = null;
let kernelPort = null;
let currentWorkspace = null;
let isQuitting = false;
let startingPromise = null;
let switchSeq = 0;
const expectedStops = new WeakSet();

function readConfig() {
  try {
    return JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
  } catch {
    return {};
  }
}

function writeConfig(next) {
  fs.mkdirSync(path.dirname(CONFIG_PATH), { recursive: true });
  fs.writeFileSync(CONFIG_PATH, JSON.stringify(next, null, 2) + '\n', 'utf8');
}

function resolveInitialWorkspace() {
  if (process.env.CDE_WORKSPACE) {
    return path.resolve(process.env.CDE_WORKSPACE);
  }
  const cfg = readConfig();
  if (cfg.workspaceRoot && fs.existsSync(cfg.workspaceRoot)) {
    return cfg.workspaceRoot;
  }
  const fallback = path.join(app.getPath('documents'), 'CDE-Vault');
  fs.mkdirSync(fallback, { recursive: true });
  return fallback;
}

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

function getSplashUrl(statusText = '正在启动本地工作区…') {
  const mascotUri = loadMascotDataUri(ASSETS_DIR, ['mascot/writing.png', 'mascot/idle.png', 'logo.svg']);
  return buildSplashDataUrl({ mascotUri, version: app.getVersion(), statusText });
}

function getRecoveryUrl({ title, detail, retryUrl = '' }) {
  const mascotUri = loadMascotDataUri(ASSETS_DIR, ['mascot/idle.png', 'mascot/writing.png', 'logo.svg']);
  return buildErrorRecoveryDataUrl({ mascotUri, title, detail, retryUrl });
}

function pingHealth(port) {
  return new Promise((resolve) => {
    const req = http.request(
      { host: '127.0.0.1', port, path: '/api/health', method: 'GET', timeout: 800 },
      (res) => {
        if (res.statusCode !== 200) {
          res.resume();
          resolve(false);
          return;
        }
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          try {
            const data = JSON.parse(Buffer.concat(chunks).toString('utf8'));
            resolve(Boolean(data?.ok) && data.indexReady !== false);
          } catch {
            resolve(false);
          }
        });
        res.on('error', () => resolve(false));
      },
    );
    req.on('error', () => resolve(false));
    req.on('timeout', () => {
      req.destroy();
      resolve(false);
    });
    req.end();
  });
}

function stopProcess(proc) {
  if (!proc) return;
  expectedStops.add(proc);
  try {
    proc.kill();
  } catch {
    // Ignore already-exited process.
  }
}

function stopKernel() {
  stopProcess(kernelProc);
  kernelProc = null;
}

function waitForKernel(port, proc, getStderr, timeoutMs = 10000) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const deadline = Date.now() + timeoutMs;

    const finish = (err) => {
      if (settled) return;
      settled = true;
      proc.removeListener('exit', onExit);
      proc.removeListener('error', onError);
      if (err) reject(err);
      else resolve();
    };

    const onExit = (code) => {
      const detail = getStderr().trim();
      finish(new Error(detail || `CDE 内核提前退出（code ${code ?? 'unknown'}）`));
    };

    const onError = (err) => {
      finish(new Error(`无法启动 CDE 内核：${err.message}`));
    };

    proc.once('exit', onExit);
    proc.once('error', onError);

    const poll = async () => {
      while (!settled) {
        if (await pingHealth(port)) {
          finish(null);
          return;
        }
        if (Date.now() >= deadline) {
          stopProcess(proc);
          const detail = getStderr().trim();
          finish(new Error(detail || `CDE 内核启动超时（127.0.0.1:${port}）`));
          return;
        }
        await new Promise((r) => setTimeout(r, 80));
      }
    };

    poll();
  });
}

function appendStderr(current, chunk) {
  const combined = current + chunk.toString('utf8');
  return combined.length > MAX_STDERR_CHARS ? combined.slice(-MAX_STDERR_CHARS) : combined;
}

async function startKernel(workspaceRoot, shouldCommit = () => true) {
  const port = await getFreePort();
  const proc = spawn(process.execPath, [SERVER_ENTRY], {
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: '1',
      CDE_DESKTOP: '1',
      CDE_HOST: '127.0.0.1',
      CDE_PORT: String(port),
      CDE_WORKSPACE: workspaceRoot,
      CDE_VERSION: app.getVersion(),
    },
    stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
  });

  proc.disabled = new Set(['browser','publish','review']);
  proc.on('message', msg => {
    if (msg?.type !== 'plugin-policy' || !Array.isArray(msg.disabled)) return;
    const next = new Set(msg.disabled);
    if (kernelProc === proc) {
      for (const id of next) if (!proc.disabled.has(id)) releaseFeature(id);
    }
    proc.disabled = next;
    if (proc.connected) proc.send({type:'plugin-ack', version:msg.version});
  });
  let stderrBuf = '';
  proc.stderr?.on('data', (chunk) => {
    stderrBuf = appendStderr(stderrBuf, chunk);
  });

  try {
    await waitForKernel(port, proc, () => stderrBuf);
  } catch (err) {
    stopProcess(proc);
    throw err;
  }

  if (isQuitting || !shouldCommit()) {
    stopProcess(proc);
    return null;
  }

  // Only swap live references and stop the previous kernel once the new one is healthy.
  const prevProc = kernelProc;
  if (prevProc) releaseWorkspace();
  kernelProc = proc;
  kernelPort = port;
  currentWorkspace = workspaceRoot;
  stopProcess(prevProc);

  proc.once('exit', (code) => {
    if (kernelProc === proc) {
      releaseWorkspace();
      kernelProc = null;
      kernelPort = null;
    }
    if (!expectedStops.has(proc) && !isQuitting && code && code !== 0) {
      dialog.showErrorBox('CDE 内核异常退出', stderrBuf.trim() || `Exit code: ${code}`);
    }
  });

  return `http://127.0.0.1:${port}`;
}

function ensureKernelStarted(workspaceRoot, shouldCommit = () => true) {
  if (!startingPromise) {
    const target = workspaceRoot || currentWorkspace || resolveInitialWorkspace();
    startingPromise = startKernel(target, shouldCommit).finally(() => {
      startingPromise = null;
    });
  }
  return startingPromise;
}

function isLoopbackHttpUrl(rawUrl) {
  try {
    const u = new URL(rawUrl);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
    const h = u.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    return h === '127.0.0.1' || h === 'localhost' || h === '::1' || h === '0.0.0.0';
  } catch {
    return false;
  }
}

function isSameKernelOrigin(rawUrl) {
  if (!kernelPort) return false;
  try {
    const parsed = new URL(rawUrl);
    return parsed.origin === `http://127.0.0.1:${kernelPort}`;
  } catch {
    return false;
  }
}

function openExternalIfHttp(rawUrl) {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      shell.openExternal(parsed.href).catch(() => {});
    }
  } catch {
    // Ignore malformed URLs safely.
  }
}

async function chooseWorkspace() {
  const seq = ++switchSeq;
  try {
    const opts = {
      title: '选择 CDE 稿件仓库文件夹',
      defaultPath: currentWorkspace || app.getPath('documents'),
      properties: ['openDirectory', 'createDirectory'],
    };
    const res = mainWindow
      ? await dialog.showOpenDialog(mainWindow, opts)
      : await dialog.showOpenDialog(opts);
    if (seq !== switchSeq || res.canceled || !res.filePaths.length) return;
    const next = res.filePaths[0];
    if (mainWindow && !mainWindow.isDestroyed()) {
      embeddedBrowser?.setBounds({ visible: false });
      mainWindow.loadURL(getSplashUrl('正在切换工作区…')).catch(() => {});
    }
    const url = await startKernel(next, () => seq === switchSeq);
    if (!url || seq !== switchSeq || isQuitting) return;
    writeConfig({ ...readConfig(), workspaceRoot: next });
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.loadURL(url).catch(() => {});
    } else {
      createWindow(url);
    }
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    if (!isQuitting && seq === switchSeq) {
      if (mainWindow && !mainWindow.isDestroyed()) {
        if (kernelPort) {
          mainWindow.loadURL(`http://127.0.0.1:${kernelPort}`).catch(() => {});
        } else {
          mainWindow.loadURL(getRecoveryUrl({ title: '切换工作区失败', detail })).catch(() => {});
        }
      }
      dialog.showErrorBox('切换工作区失败', detail);
    }
  }
}

async function openWorkspaceFolder() {
  if (!currentWorkspace) return;
  const errMsg = await shell.openPath(currentWorkspace);
  if (errMsg) {
    dialog.showErrorBox('无法打开工作区目录', errMsg);
  }
}

function buildMenu() {
  const template = [
    ...(process.platform === 'darwin' ? [{ role: 'appMenu' }] : []),
    {
      label: '文件',
      submenu: [
        { label: '选择稿件工作区…', accelerator: 'CmdOrCtrl+O', click: () => { chooseWorkspace(); } },
        { label: '打开工作区目录', click: () => { openWorkspaceFolder(); } },
        { type: 'separator' },
        { role: 'quit', label: '退出 CDE' },
      ],
    },
    {
      label: '编辑',
      submenu: [
        { role: 'undo', label: '撤销' },
        { role: 'redo', label: '重做' },
        { type: 'separator' },
        { role: 'cut', label: '剪切' },
        { role: 'copy', label: '复制' },
        { role: 'paste', label: '粘贴' },
        { role: 'selectAll', label: '全选' },
      ],
    },
    {
      label: '视图',
      submenu: [
        { role: 'reload', label: '重新加载' },
        { role: 'forceReload', label: '强制重新加载' },
        { role: 'toggleDevTools', label: '开发者工具' },
        { type: 'separator' },
        { role: 'resetZoom', label: '实际大小' },
        { role: 'zoomIn', label: '放大' },
        { role: 'zoomOut', label: '缩小' },
        { type: 'separator' },
        { role: 'togglefullscreen', label: '全屏' },
      ],
    },
    {
      label: '帮助',
      submenu: [
        {
          label: '检查更新…',
          click: async () => {
            await ensureMainWindow();
            if (!mainWindow || mainWindow.isDestroyed()) return;
            const win = mainWindow;
            const wc = win.webContents;
            const sendOpenModal = () => {
              if (!win.isDestroyed()) {
                wc.send('cde:update:open-modal');
              }
            };
            if (isSameKernelOrigin(wc.getURL()) && !wc.isLoading()) {
              sendOpenModal();
            } else {
              const onKernelLoad = () => {
                if (win.isDestroyed()) return;
                if (!isSameKernelOrigin(wc.getURL())) return;
                wc.removeListener('did-finish-load', onKernelLoad);
                sendOpenModal();
              };
              wc.on('did-finish-load', onKernelLoad);
              win.once('closed', () => {
                if (!wc.isDestroyed()) wc.removeListener('did-finish-load', onKernelLoad);
              });
            }
            updater.checkForUpdates({ silent: false });
          },
        },
        { label: `关于 CDE v${app.getVersion()}`, enabled: false },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function isTrustedKernelIpc(event) {
  if (!mainWindow || mainWindow.isDestroyed()) return false;
  if (event.sender !== mainWindow.webContents) return false;
  const frame = event.senderFrame;
  if (!frame || frame !== mainWindow.webContents.mainFrame) return false;
  return isSameKernelOrigin(frame.url);
}

let reviewController = new AbortController();
function releaseFeature(id) {
  if (id === 'review') {
    analytics = null;
    reviewController.abort();
    reviewController = new AbortController();
  }
  if (id === 'browser') {
    embeddedBrowser?.destroy();
    embeddedBrowser = null;
  }
  if (id === 'publish') {
    publisher?.cancelPublish();
    publisher?.closeAll();
    publisher = null;
  }
}
function releaseWorkspace() {
  for (const id of ['review','publish','browser']) releaseFeature(id);
}
function requireFeature(event, id) {
  if (!isTrustedKernelIpc(event) || !kernelProc || kernelProc.disabled.has(id)) throw Error('插件不可用');
}

function registerPublishIpc() {
  ipcMain.handle('cde:workspace:choose', async (event) => {
    if (!isTrustedKernelIpc(event)) throw new Error('Untrusted IPC origin');
    await chooseWorkspace();
    return { ok: true };
  });

  let metadataQueue = Promise.resolve();
  ipcMain.handle('cde:analytics:metadata', (event, change) => {
    requireFeature(event, 'review');
    const workspace = currentWorkspace;
    const {signal} = reviewController;
    const work = metadataQueue.then(() => {
      signal.throwIfAborted();
      return reviewMetadata(app.getPath('userData'), workspace, change);
    });
    metadataQueue = work.catch(() => {});
    return work;
  });

  ipcMain.handle('cde:analytics:wechat', async (event, refresh) => {
    requireFeature(event, 'review');
    analytics ??= createAnalytics(app.getPath('userData'));
    return analytics(currentWorkspace, refresh === true, reviewController.signal);
  });

  ipcMain.handle('cde:publish:check', async (event, platformIds) => {
    requireFeature(event, 'publish');
    const list = Array.isArray(platformIds) ? platformIds.map((x) => String(x)) : [];
    return getPublisher().checkPlatforms(list);
  });

  ipcMain.handle('cde:publish:open', async (event, platformId) => {
    requireFeature(event, 'publish');
    return getPublisher().openPlatform(String(platformId || ''));
  });

  ipcMain.handle('cde:publish:run', async (event, tasks) => {
    requireFeature(event, 'publish');
    const list = Array.isArray(tasks) ? tasks : [];
    const active = getPublisher();
    return active.publishMany(list, (item) => {
      if (publisher === active && mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('cde:publish:progress', item);
      }
    });
  });

  ipcMain.handle('cde:publish:cancel', async (event) => {
    requireFeature(event, 'publish');
    return getPublisher().cancelPublish();
  });

  ipcMain.handle('cde:update:get', async (event) => {
    if (!isTrustedKernelIpc(event)) throw new Error('Untrusted IPC origin');
    return updater.getState();
  });

  ipcMain.handle('cde:update:check', async (event) => {
    if (!isTrustedKernelIpc(event)) throw new Error('Untrusted IPC origin');
    return updater.checkForUpdates({ silent: false });
  });

  ipcMain.handle('cde:update:download', async (event) => {
    if (!isTrustedKernelIpc(event)) throw new Error('Untrusted IPC origin');
    return updater.downloadUpdate();
  });

  ipcMain.handle('cde:update:install', async (event) => {
    if (!isTrustedKernelIpc(event)) throw new Error('Untrusted IPC origin');
    return updater.installUpdate();
  });

  ipcMain.handle('cde:update:cancel', async (event) => {
    if (!isTrustedKernelIpc(event)) throw new Error('Untrusted IPC origin');
    return updater.cancelDownload();
  });

  ipcMain.handle('cde:browser:state', async (event) => {
    requireFeature(event, 'browser');
    return getBrowser().getState();
  });

  ipcMain.handle('cde:browser:new-tab', async (event, url) => {
    requireFeature(event, 'browser');
    return getBrowser().newTab(typeof url === 'string' ? url : '');
  });

  ipcMain.handle('cde:browser:activate-tab', async (event, tabId) => {
    requireFeature(event, 'browser');
    return getBrowser().activateTab(String(tabId || ''));
  });

  ipcMain.handle('cde:browser:close-tab', async (event, tabId) => {
    requireFeature(event, 'browser');
    return getBrowser().closeTab(String(tabId || ''));
  });

  ipcMain.handle('cde:browser:navigate', async (event, input) => {
    requireFeature(event, 'browser');
    return getBrowser().navigate(String(input ?? ''));
  });

  ipcMain.handle('cde:browser:nav-action', async (event, action) => {
    requireFeature(event, 'browser');
    return getBrowser().navAction(String(action || ''));
  });

  ipcMain.handle('cde:browser:bounds', async (event, payload) => {
    requireFeature(event, 'browser');
    return getBrowser().setBounds(payload);
  });
}

function createWindow(initialUrl = null) {
  const win = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 880,
    minHeight: 600,
    title: 'CDE',
    backgroundColor: '#f5f5f7',
    autoHideMenuBar: true,
    icon: fs.existsSync(ICON_PATH) ? ICON_PATH : undefined,
    webPreferences: {
      preload: PRELOAD_PATH,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  let autoRetryCount = 0;
  let retryTimer = null;

  win.webContents.setWindowOpenHandler(({ url: target }) => {
    if (!isSameKernelOrigin(target)) {
      openExternalIfHttp(target);
    }
    return { action: 'deny' };
  });

  win.webContents.on('will-navigate', (event, target) => {
    if (!isSameKernelOrigin(target)) {
      event.preventDefault();
      if (isLoopbackHttpUrl(target)) {
        // Stale loopback retry link after kernel restart/port change: redirect to live kernel or restart.
        if (kernelPort) {
          win.loadURL(`http://127.0.0.1:${kernelPort}/`).catch(() => {});
        } else {
          const seq = switchSeq;
          win.loadURL(getSplashUrl('正在重新启动本地内核…')).catch(() => {});
          ensureKernelStarted(resolveInitialWorkspace(), () => seq === switchSeq)
            .then((nextUrl) => {
              if (nextUrl && seq === switchSeq && !win.isDestroyed() && !isQuitting) {
                win.loadURL(nextUrl).catch(() => {});
              }
            })
            .catch((err) => {
              if (!win.isDestroyed() && !isQuitting) {
                win.loadURL(getRecoveryUrl({
                  title: 'CDE 本地内核启动失败',
                  detail: err instanceof Error ? err.message : String(err),
                })).catch(() => {});
              }
            });
        }
        return;
      }
      openExternalIfHttp(target);
    }
  });

  win.webContents.on('did-finish-load', () => {
    if (win.isDestroyed()) return;
    const loadedUrl = win.webContents.getURL();
    if (!isSameKernelOrigin(loadedUrl)) return;
    autoRetryCount = 0;
    if (retryTimer) {
      clearTimeout(retryTimer);
      retryTimer = null;
    }
    if (startupUpdateScheduled || isQuitting) return;
    startupUpdateScheduled = true;
    startupUpdateTimer = setTimeout(() => {
      startupUpdateTimer = null;
      if (!isQuitting) updater.checkForUpdates({ silent: true });
    }, 4000);
  });

  win.webContents.on('did-fail-load', (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
    if (!isMainFrame || win.isDestroyed() || isQuitting) return;
    if (errorCode === -3) return; // ERR_ABORTED on normal navigation
    if (String(validatedURL || '').startsWith('data:')) return;

    if (retryTimer) {
      clearTimeout(retryTimer);
      retryTimer = null;
    }

    if (kernelPort && autoRetryCount < 1) {
      autoRetryCount += 1;
      retryTimer = setTimeout(() => {
        retryTimer = null;
        if (!win.isDestroyed() && !isQuitting && kernelPort) {
          win.loadURL(`http://127.0.0.1:${kernelPort}/`).catch(() => {});
        }
      }, 600);
      return;
    }

    const retryUrl = kernelPort ? `http://127.0.0.1:${kernelPort}/` : '';
    embeddedBrowser?.setBounds({ visible: false });
    win.loadURL(getRecoveryUrl({
      title: '本地工作区加载失败',
      detail: `${errorDescription || '无法连接到本地内核'} (code ${errorCode})。请点击下方重试，或重启 CDE。`,
      retryUrl,
    })).catch(() => {});
  });

  win.webContents.on('render-process-gone', (_event, details) => {
    if (win.isDestroyed() || isQuitting || details?.reason === 'clean-exit') return;
    if (retryTimer) {
      clearTimeout(retryTimer);
      retryTimer = null;
    }
    const retryUrl = kernelPort ? `http://127.0.0.1:${kernelPort}/` : '';
    embeddedBrowser?.setBounds({ visible: false });
    win.loadURL(getRecoveryUrl({
      title: '页面渲染进程意外中断',
      detail: `原因：${details?.reason || 'unknown'}。你的本地稿件已安全保留，点击下方即可恢复。`,
      retryUrl,
    })).catch(() => {});
  });

  win.on('closed', () => {
    if (retryTimer) {
      clearTimeout(retryTimer);
      retryTimer = null;
    }
    publisher?.cancelPublish();
    embeddedBrowser?.detachAll();
    if (mainWindow === win) mainWindow = null;
  });

  mainWindow = win;
  win.loadURL(initialUrl || getSplashUrl()).catch(() => {});
  return win;
}

async function ensureMainWindow({ quitOnError = false } = {}) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
    return;
  }

  const seq = switchSeq;
  // Show the mascot splash screen immediately so launch never appears blank or unresponsive.
  const win = createWindow(getSplashUrl());

  try {
    const healthy = kernelProc && kernelPort && (await pingHealth(kernelPort));
    const url = healthy
      ? `http://127.0.0.1:${kernelPort}`
      : await ensureKernelStarted(resolveInitialWorkspace(), () => seq === switchSeq);
    if (!url || seq !== switchSeq || isQuitting) return;
    if (win && !win.isDestroyed()) {
      win.loadURL(url).catch(() => {});
    }
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    if (!isQuitting && seq === switchSeq) {
      if (win && !win.isDestroyed()) {
        win.loadURL(getRecoveryUrl({
          title: 'CDE 本地内核启动失败',
          detail,
        })).catch(() => {});
      } else {
        dialog.showErrorBox('CDE 启动失败', detail);
        if (quitOnError) app.quit();
      }
    }
  }
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    ensureMainWindow();
  });

  app.whenReady().then(async () => {
    buildMenu();
    registerPublishIpc();
    await ensureMainWindow({ quitOnError: true });
  });

  app.on('before-quit', () => {
    isQuitting = true;
    if (startupUpdateTimer) {
      clearTimeout(startupUpdateTimer);
      startupUpdateTimer = null;
    }
    updater.destroy();
    releaseWorkspace();
    stopKernel();
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') {
      app.quit();
    }
  });

  app.on('activate', () => {
    ensureMainWindow();
  });
}
