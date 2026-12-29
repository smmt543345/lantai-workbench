import { app, BrowserWindow, Menu, dialog, shell } from 'electron';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';

const moduleDir = path.dirname(fileURLToPath(import.meta.url));
const RELEASE_REPO = 'smmt543345/lantai-workbench';
app.setPath('userData', path.join(app.getPath('appData'), 'lantai'));

const hasSingleInstanceLock = app.requestSingleInstanceLock();
if (!hasSingleInstanceLock) {
  app.quit();
}

let httpServer = null;
let serverCtx = null;
let mainWindow = null;
let activeDataDir = '';
let quitting = false;
let relaunchRequested = false;
let currentUrl = '';

function settingsFilePath() {
  return path.join(app.getPath('userData'), 'app-settings.json');
}

function readAppSettings() {
  try {
    return JSON.parse(fs.readFileSync(settingsFilePath(), 'utf8')) || {};
  } catch {
    return {};
  }
}

function writeAppSettings(patch) {
  const next = { ...readAppSettings(), ...patch };
  fs.mkdirSync(path.dirname(settingsFilePath()), { recursive: true });
  fs.writeFileSync(settingsFilePath(), JSON.stringify(next, null, 2), 'utf8');
}

function resolveDataDir() {
  if (process.env.HW_DATA_DIR) return path.resolve(process.env.HW_DATA_DIR);
  const configured = readAppSettings().dataDir;
  if (configured && typeof configured === 'string') return path.resolve(configured);
  return path.join(app.getPath('userData'), 'data');
}

function snapshotDatabases(dataDir) {
  try {
    if (!fs.existsSync(path.join(dataDir, 'hw.sqlite'))) return;
    const stamp = new Date().toISOString().replace(/[:T]/g, '-').slice(0, 19);
    const destDir = path.join(dataDir, 'backups', `db-${stamp}`);
    fs.mkdirSync(path.join(destDir, 'projects'), { recursive: true });

    const globalDb = path.join(dataDir, 'hw.sqlite');
    fs.copyFileSync(globalDb, path.join(destDir, 'hw.sqlite'));

    const projectsRoot = path.join(dataDir, 'projects');
    if (fs.existsSync(projectsRoot)) {
      for (const entry of fs.readdirSync(projectsRoot, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const srcDb = path.join(projectsRoot, entry.name, 'project.sqlite');
        if (fs.existsSync(srcDb)) {
          fs.mkdirSync(path.join(destDir, 'projects', entry.name), { recursive: true });
          fs.copyFileSync(srcDb, path.join(destDir, 'projects', entry.name, 'project.sqlite'));
        }
      }
    }

    const backupsRoot = path.join(dataDir, 'backups');
    const dirs = fs.readdirSync(backupsRoot)
      .filter((d) => d.startsWith('db-') && fs.statSync(path.join(backupsRoot, d)).isDirectory())
      .sort();
    while (dirs.length > 7) {
      const oldest = dirs.shift();
      fs.rmSync(path.join(backupsRoot, oldest), { recursive: true, force: true });
    }
  } catch (err) {
    console.error('自动备份数据库失败：', err);
  }
}

async function startBackend() {
  const appPath = app.getAppPath();
  const baseDir = app.isPackaged ? process.resourcesPath : path.resolve(moduleDir, '..');
  const dataDir = resolveDataDir();
  activeDataDir = dataDir;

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

async function chooseDataDirectory() {
  const result = await dialog.showOpenDialog({
    title: '选择兰台数据保存文件夹',
    defaultPath: activeDataDir,
    properties: ['openDirectory', 'createDirectory'],
    buttonLabel: '使用此文件夹',
  });
  if (result.canceled || !result.filePaths[0]) return;
  const nextDir = path.resolve(result.filePaths[0]);
  if (nextDir === path.resolve(activeDataDir)) return;

  writeAppSettings({ dataDir: nextDir });
  const { response } = await dialog.showMessageBox({
    type: 'info',
    title: '数据目录已更改',
    message: `下次启动将使用新数据目录：\n${nextDir}`,
    detail: [
      '说明：软件不会自动搬移旧目录中的文件。新目录若为空会创建全新项目库。',
      `如需保留原项目，请先关闭软件，再把原目录（${activeDataDir}）里的全部内容复制到新目录。`,
    ].join('\n\n'),
    buttons: ['立即重启生效', '稍后手动重启'],
    defaultId: 0,
    cancelId: 1,
  });
  if (response === 0) {
    relaunchRequested = true;
    app.quit();
  }
}

function compareVersions(a, b) {
  const pa = a.replace(/^v/i, '').split('-')[0].split('.').map((n) => Number.parseInt(n, 10) || 0);
  const pb = b.replace(/^v/i, '').split('-')[0].split('.').map((n) => Number.parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d !== 0) return d;
  }
  return 0;
}

async function checkForUpdates() {
  try {
    const res = await fetch(`https://api.github.com/repos/${RELEASE_REPO}/releases/latest`, {
      headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'lantai-desktop-updater' },
      signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) throw new Error(`GitHub 返回 HTTP ${res.status}`);
    const release = await res.json();
    const latestTag = String(release.tag_name || '');
    const current = app.getVersion();
    if (latestTag && compareVersions(latestTag, current) > 0) {
      const { response } = await dialog.showMessageBox({
        type: 'info',
        title: '发现新版本',
        message: `发现兰台新版本 ${latestTag}（当前 v${current}）`,
        detail: '下载安装新版安装包即可覆盖升级，数据目录中的研究数据不会受影响。',
        buttons: ['前往 GitHub 下载', '暂不更新'],
        defaultId: 0,
        cancelId: 1,
      });
      if (response === 0 && release.html_url) shell.openExternal(release.html_url);
    } else {
      dialog.showMessageBox({
        type: 'info',
        title: '检查更新',
        message: `当前已是最新版本（v${current}）。`,
      });
    }
  } catch (err) {
    dialog.showMessageBox({
      type: 'warning',
      title: '检查更新未完成',
      message: '暂时无法连接 GitHub 获取版本信息。',
      detail: `${err instanceof Error ? err.message : String(err)}\n你也可以直接访问项目 Release 页面查看新版本：\nhttps://github.com/${RELEASE_REPO}/releases`,
      buttons: ['知道了'],
    });
  }
}

function buildMenu() {
  const template = [
    {
      label: '文件',
      submenu: [
        {
          label: '在资源管理器中打开数据目录',
          click: () => shell.openPath(activeDataDir),
        },
        { label: '更改数据保存位置…', click: () => { void chooseDataDirectory(); } },
        { type: 'separator' },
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
        { label: '检查更新…', click: () => { void checkForUpdates(); } },
        {
          label: '关于兰台',
          click: () => {
            dialog.showMessageBox({
              type: 'info',
              title: '关于兰台',
              message: `兰台 Lantai v${app.getVersion()}`,
              detail: [
                '面向历史研究的本地优先工作台：证据链、对读考证、插件扩展与外部工具连接。',
                `数据目录：${activeDataDir}`,
                `本地服务：${currentUrl}`,
                '自动保护：每次正常退出软件会自动快照各项目数据库（保留最近 7 份于 data/backups/）。',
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
    buildMenu();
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
    .then(() => {
      if (activeDataDir) snapshotDatabases(activeDataDir);
    })
    .catch(() => {})
    .finally(() => {
      if (relaunchRequested) app.relaunch();
      app.exit(0);
    });
});
