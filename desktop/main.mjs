import { app, BrowserWindow, Menu, dialog, shell } from 'electron';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const KERNEL_ROOT = app.isPackaged
  ? path.join(process.resourcesPath, 'kernel')
  : path.resolve(__dirname, '..');
const SERVER_ENTRY = path.join(KERNEL_ROOT, 'server.mjs');
const ICON_PATH = path.join(__dirname, 'build', 'icon.png');
const CONFIG_PATH = path.join(app.getPath('userData'), 'config.json');

let mainWindow = null;
let kernelProc = null;
let kernelPort = null;
let currentWorkspace = null;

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

async function waitForKernel(port, timeoutMs = 10000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await pingHealth(port)) return;
    await new Promise((r) => setTimeout(r, 80));
  }
  throw new Error(`CDE kernel failed to start on 127.0.0.1:${port}`);
}

function stopKernel() {
  if (!kernelProc) return;
  try {
    kernelProc.kill();
  } catch {
    // Ignore already-exited kernel process.
  }
  kernelProc = null;
}

async function startKernel(workspaceRoot) {
  stopKernel();
  currentWorkspace = workspaceRoot;
  const port = await getFreePort();
  kernelPort = port;

  const proc = spawn(process.execPath, [SERVER_ENTRY], {
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: '1',
      CDE_HOST: '127.0.0.1',
      CDE_PORT: String(port),
      CDE_WORKSPACE: workspaceRoot,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  kernelProc = proc;

  let stderrBuf = '';
  proc.stderr?.on('data', (chunk) => {
    stderrBuf += chunk.toString('utf8');
  });
  proc.once('exit', (code) => {
    if (kernelProc === proc) kernelProc = null;
    if (code && code !== 0 && !app.isQuitting) {
      dialog.showErrorBox('CDE 内核异常退出', stderrBuf.trim() || `Exit code: ${code}`);
    }
  });

  await waitForKernel(port);
  return `http://127.0.0.1:${port}`;
}

async function chooseWorkspace() {
  const res = await dialog.showOpenDialog(mainWindow, {
    title: '选择 CDE 稿件工作区（包含 articles/ 的目录）',
    defaultPath: currentWorkspace || app.getPath('documents'),
    properties: ['openDirectory', 'createDirectory'],
  });
  if (res.canceled || !res.filePaths.length) return;
  const next = res.filePaths[0];
  writeConfig({ ...readConfig(), workspaceRoot: next });
  const url = await startKernel(next);
  mainWindow?.loadURL(url);
}

function buildMenu() {
  const template = [
    {
      label: '文件',
      submenu: [
        { label: '选择稿件工作区…', accelerator: 'CmdOrCtrl+O', click: () => chooseWorkspace() },
        { label: '打开工作区目录', click: () => currentWorkspace && shell.openPath(currentWorkspace) },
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
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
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
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  win.webContents.setWindowOpenHandler(({ url: target }) => {
    const allowedOrigin = `http://127.0.0.1:${kernelPort}`;
    if (!target.startsWith(allowedOrigin) && /^https?:\/\//i.test(target)) {
      shell.openExternal(target);
      return { action: 'deny' };
    }
    return { action: 'allow' };
  });

  win.on('closed', () => {
    if (mainWindow === win) mainWindow = null;
  });

  mainWindow = win;
  win.loadURL(url);
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  });

  app.whenReady().then(async () => {
    buildMenu();
    try {
      const workspace = resolveInitialWorkspace();
      const url = await startKernel(workspace);
      createWindow(url);
    } catch (err) {
      dialog.showErrorBox('CDE 启动失败', err instanceof Error ? err.message : String(err));
      app.quit();
    }
  });

  app.on('before-quit', () => {
    app.isQuitting = true;
    stopKernel();
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') {
      app.quit();
    }
  });

  app.on('activate', async () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      const url = kernelPort ? `http://127.0.0.1:${kernelPort}` : await startKernel(resolveInitialWorkspace());
      createWindow(url);
    }
  });
}
