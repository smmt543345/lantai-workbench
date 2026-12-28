import { app, BrowserWindow, Menu, dialog, shell } from 'electron';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';

const moduleDir = path.dirname(fileURLToPath(import.meta.url));
app.setPath('userData', path.join(app.getPath('appData'), 'lantai'));

const hasSingleInstanceLock = app.requestSingleInstanceLock();
if (!hasSingleInstanceLock) {
  app.quit();
}

let httpServer = null;
let serverCtx = null;
let mainWindow = null;
let quitting = false;
let currentUrl = '';

async function startBackend() {
  const appPath = app.getAppPath();
  const baseDir = app.isPackaged ? process.resourcesPath : path.resolve(moduleDir, '..');
  const dataDir = process.env.HW_DATA_DIR || path.join(app.getPath('userData'), 'data');

  fs.mkdirSync(dataDir, { recursive: true });
  process.env.HW_DATA_DIR = dataDir;
  process.env.HW_STATIC_DIR = process.env.HW_STATIC_DIR
    || (app.isPackaged ? path.join(baseDir, 'client') : path.join(appPath, 'dist', 'client'));
  process.env.HW_BUILTIN_PLUGINS_DIR = process.env.HW_BUILTIN_PLUGINS_DIR || path.join(baseDir, 'plugins');
  process.env.HW_SDK_DIR = process.env.HW_SDK_DIR || path.join(baseDir, 'sdk', 'python');
  process.env.HW_CSL_DIR = process.env.HW_CSL_DIR
    || (app.isPackaged ? path.join(baseDir, 'csl') : path.join(appPath, 'server', 'assets', 'csl'));
  process.env.HW_PDFJS_DIR = process.env.HW_PDFJS_DIR || path.join(appPath, 'node_modules', 'pdfjs-dist');

  const entryPath = path.join(appPath, 'dist-electron', 'server.mjs');
  const mod = await import(pathToFileURL(entryPath).href);
  serverCtx = await mod.createWorkbenchApp({ dataDir });

  httpServer = await new Promise((resolve, reject) => {
    const s = serverCtx.app.listen(0, '127.0.0.1', () => resolve(s));
    s.on('error', reject);
  });
  const port = httpServer.address().port;
  return { port, dataDir };
}

function buildMenu(port, dataDir) {
  const template = [
    {
      label: '文件',
      submenu: [
        {
          label: '在资源管理器中打开数据目录',
          click: () => shell.openPath(dataDir),
        },
        {
          label: '用系统浏览器打开当前工作台',
          click: () => shell.openExternal(currentUrl),
        },
        { type: 'separator' },
        { role: 'quit', label: '退出' },
      ],
    },
    {
      label: '视图',
      submenu: [
        { role: 'reload', label: '刷新页面' },
        { role: 'forceReload', label: '强制刷新' },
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
          label: '关于兰台',
          click: () => {
            dialog.showMessageBox({
              type: 'info',
              title: '关于兰台',
              message: `兰台 Lantai v${app.getVersion()}`,
              detail: [
                '面向历史研究的本地优先工作台：证据链、对读考证、插件扩展与外部工具连接。',
                `数据目录：${dataDir}`,
                `本地服务：${currentUrl}`,
                '提示：按 Alt 键可显示/隐藏顶部菜单栏。',
              ].join('\n'),
            });
          },
        },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1080,
    minHeight: 700,
    title: '兰台 · 历史研究工作台',
    backgroundColor: '#e9dfcf',
    autoHideMenuBar: true,
    icon: app.isPackaged
      ? path.join(process.resourcesPath, 'icon.ico')
      : path.join(app.getAppPath(), 'assets', 'lantai.ico'),
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  const origin = new URL(currentUrl).origin;
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith(origin)) return { action: 'allow' };
    if (url.startsWith('http://') || url.startsWith('https://')) shell.openExternal(url);
    return { action: 'deny' };
  });
  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (!url.startsWith(origin)) {
      event.preventDefault();
      if (url.startsWith('http://') || url.startsWith('https://')) shell.openExternal(url);
    }
  });
  mainWindow.on('closed', () => {
    mainWindow = null;
  });
  mainWindow.loadURL(currentUrl);
}

async function bootstrap() {
  try {
    const { port, dataDir } = await startBackend();
    currentUrl = `http://127.0.0.1:${port}/`;
    buildMenu(port, dataDir);
    createWindow();
  } catch (err) {
    const message = err instanceof Error ? (err.stack || err.message) : String(err);
    dialog.showErrorBox('兰台启动失败', message);
    app.exit(1);
  }
}

app.whenReady().then(() => {
  bootstrap();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0 && currentUrl) createWindow();
  });
});

app.on('second-instance', () => {
  if (mainWindow) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  }
});

app.on('window-all-closed', () => {
  app.quit();
});

app.on('before-quit', (event) => {
  if (quitting) return;
  quitting = true;
  event.preventDefault();
  const closeServer = httpServer ? new Promise((r) => httpServer.close(() => r())) : Promise.resolve();
  Promise.resolve(closeServer)
    .then(() => (serverCtx ? serverCtx.close() : undefined))
    .catch(() => {})
    .finally(() => app.exit(0));
});
