import { app, BrowserWindow, Menu, dialog, ipcMain, shell } from 'electron';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createDesktopPublisher } from './publisher.mjs';
import { createDesktopUpdater } from './updater.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const KERNEL_ROOT = app.isPackaged
  ? path.join(process.resourcesPath, 'kernel')
  : path.resolve(__dirname, '..');
const SERVER_ENTRY = path.join(KERNEL_ROOT, 'server.mjs');
const PROTOCOLS_DIR = path.join(KERNEL_ROOT, 'protocols');
const PRELOAD_PATH = path.join(__dirname, 'preload.cjs');
const ICON_PATH = path.join(__dirname, 'build', 'icon.png');
const CONFIG_PATH = path.join(app.getPath('userData'), 'config.json');
const MAX_STDERR_CHARS = 8192;

const publisher = createDesktopPublisher({
  protocolsDir: PROTOCOLS_DIR,
  iconPath: fs.existsSync(ICON_PATH) ? ICON_PATH : undefined,
});

const updater = createDesktopUpdater({
  onStateChange(snapshot) {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('cde:update:state', snapshot);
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
  const fallback = path.join(app.getPath('documents'), 'CDE-Workspace');
  fs.mkdirSync(path.join(fallback, 'articles'), { recursive: true });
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

function pingHealth(port) {
  return new Promise((resolve) => {
    const req = http.request(
      { host: '127.0.0.1', port, path: '/api/health', method: 'GET', timeout: 800 },
      (res) => {
        res.resume();
        resolve(res.statusCode === 200);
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
      CDE_HOST: '127.0.0.1',
      CDE_PORT: String(port),
      CDE_WORKSPACE: workspaceRoot,
    },
    stdio: ['ignore', 'ignore', 'pipe'],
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
  kernelProc = proc;
  kernelPort = port;
  currentWorkspace = workspaceRoot;
  stopProcess(prevProc);

  proc.once('exit', (code) => {
    if (kernelProc === proc) {
      kernelProc = null;
      kernelPort = null;
    }
    if (!expectedStops.has(proc) && !isQuitting && code && code !== 0) {
      dialog.showErrorBox('CDE 内核异常退出', stderrBuf.trim() || `Exit code: ${code}`);
    }
  });

  return `http://127.0.0.1:${port}`;
}

function ensureKernelStarted(workspaceRoot) {
  if (!startingPromise) {
    const target = workspaceRoot || currentWorkspace || resolveInitialWorkspace();
    startingPromise = startKernel(target).finally(() => {
      startingPromise = null;
    });
  }
  return startingPromise;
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
      title: '选择 CDE 稿件工作区（包含 articles/ 的目录）',
      defaultPath: currentWorkspace || app.getPath('documents'),
      properties: ['openDirectory', 'createDirectory'],
    };
    const res = mainWindow
      ? await dialog.showOpenDialog(mainWindow, opts)
      : await dialog.showOpenDialog(opts);
    if (seq !== switchSeq || res.canceled || !res.filePaths.length) return;
    const next = res.filePaths[0];
    const url = await startKernel(next, () => seq === switchSeq);
    if (!url || seq !== switchSeq || isQuitting) return;
    publisher.cancelPublish();
    writeConfig({ ...readConfig(), workspaceRoot: next });
    if (mainWindow) {
      mainWindow.loadURL(url);
    } else {
      createWindow(url);
    }
  } catch (err) {
    if (!isQuitting && seq === switchSeq) {
      dialog.showErrorBox('切换工作区失败', err instanceof Error ? err.message : String(err));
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
            const notify = () => {
              if (mainWindow && !mainWindow.isDestroyed()) {
                mainWindow.webContents.send('cde:update:open-modal');
              }
            };
            if (mainWindow.webContents.isLoading()) {
              mainWindow.webContents.once('did-finish-load', notify);
            } else {
              notify();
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

function registerPublishIpc() {
  ipcMain.handle('cde:publish:check', async (event, platformIds) => {
    if (!isTrustedKernelIpc(event)) throw new Error('Untrusted IPC origin');
    const list = Array.isArray(platformIds) ? platformIds.map((x) => String(x)) : [];
    return publisher.checkPlatforms(list);
  });

  ipcMain.handle('cde:publish:open', async (event, platformId) => {
    if (!isTrustedKernelIpc(event)) throw new Error('Untrusted IPC origin');
    return publisher.openPlatform(String(platformId || ''));
  });

  ipcMain.handle('cde:publish:run', async (event, tasks) => {
    if (!isTrustedKernelIpc(event)) throw new Error('Untrusted IPC origin');
    const list = Array.isArray(tasks) ? tasks : [];
    return publisher.publishMany(list, (item) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('cde:publish:progress', item);
      }
    });
  });

  ipcMain.handle('cde:publish:cancel', async (event) => {
    if (!isTrustedKernelIpc(event)) throw new Error('Untrusted IPC origin');
    return publisher.cancelPublish();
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
}

function createWindow(url) {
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

  win.webContents.setWindowOpenHandler(({ url: target }) => {
    if (!isSameKernelOrigin(target)) {
      openExternalIfHttp(target);
    }
    return { action: 'deny' };
  });

  win.webContents.on('will-navigate', (event, target) => {
    if (!isSameKernelOrigin(target)) {
      event.preventDefault();
      openExternalIfHttp(target);
    }
  });

  win.on('closed', () => {
    publisher.cancelPublish();
    if (mainWindow === win) mainWindow = null;
  });

  win.webContents.once('did-finish-load', () => {
    if (startupUpdateScheduled || isQuitting) return;
    startupUpdateScheduled = true;
    startupUpdateTimer = setTimeout(() => {
      startupUpdateTimer = null;
      if (!isQuitting) updater.checkForUpdates({ silent: true });
    }, 4000);
  });

  mainWindow = win;
  win.loadURL(url);
}

async function ensureMainWindow({ quitOnError = false } = {}) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
    return;
  }
  try {
    const healthy = kernelProc && kernelPort && (await pingHealth(kernelPort));
    const url = healthy ? `http://127.0.0.1:${kernelPort}` : await ensureKernelStarted(resolveInitialWorkspace());
    if (!url || isQuitting) return;
    if (!mainWindow || mainWindow.isDestroyed()) {
      createWindow(url);
    }
  } catch (err) {
    if (!isQuitting) {
      dialog.showErrorBox('CDE 启动失败', err instanceof Error ? err.message : String(err));
    }
    if (quitOnError) app.quit();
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
    publisher.closeAll();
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
