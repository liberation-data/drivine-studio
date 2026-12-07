// main.cjs: the desktop app. It runs the studio's standalone Next.js server in Electron's own Node and
// opens a window on it, so the browser app talks to the same server here as it does from npm start.
const { app, BrowserWindow, Menu, Tray, dialog, ipcMain, nativeImage, nativeTheme, shell, utilityProcess } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { answers, waitForServer } = require('./server-start.cjs');
const { aboutOptions, drivineVersion } = require('./about.cjs');
const { showsSublabels, studioItems: templateOf, whileClosed } = require('./native-menus.cjs');

const PORT = process.env.PORT ?? '5187';
const URL = `http://localhost:${PORT}`;
const isDev = process.env.ELECTRON_DEV === '1';

// A log file, since a packaged app has no terminal to write to.
const logPath = path.join(os.tmpdir(), 'drivine-studio-electron.log');
const logStream = fs.createWriteStream(logPath, { flags: 'a' });

// Only while the stream is open: the server's exit is reported after before-quit has ended it, and a
// write after the end is an uncaught error rather than a lost line.
function log(...args) {
  if (logStream.writable) logStream.write(`[${new Date().toISOString()}] ${args.join(' ')}\n`);
  console.log(...args);
}

function logError(...args) {
  if (logStream.writable) logStream.write(`[${new Date().toISOString()}] ERROR: ${args.join(' ')}\n`);
  console.error(...args);
}

log('==================== Electron Starting ====================');
log('App path:', app.getAppPath());
log('ELECTRON_DEV:', process.env.ELECTRON_DEV);
log('Log file:', logPath);

// Before the app is ready, so the menu and dock carry it.
app.setName('Drivine Studio');
app.setAboutPanelOptions(aboutOptions(require('./package.json').version, drivineVersion(app.getAppPath(), isDev)));

// Drivine's cow on the water. Packaged, a Mac takes it from the bundle; run from source, the dock is told.
const ICON = path.join(__dirname, 'build', 'icon.png');

// A second launch would find this one's server on the port and refuse to start; bring this one forward instead.
if (!app.requestSingleInstanceLock()) {
  log('[Electron] Already running; leaving it to that instance');
  app.exit(0);
}
app.on('second-instance', () => {
  const win = BrowserWindow.getAllWindows()[0];
  if (!win) return;
  if (win.isMinimized()) win.restore();
  win.focus();
});

let serverProcess = null;
// No window until the server answers: on a Mac, launching the app also activates it.
let serverReady = false;

process.on('uncaughtException', error => logError('Uncaught exception:', error));
process.on('unhandledRejection', error => logError('Unhandled rejection:', error));

async function startServer() {
  // In development the Next.js dev server is already running.
  if (isDev) {
    log('[Electron] Dev mode - using the Next.js dev server at', URL);
    return waitForServer(URL);
  }

  const serverCwd = path.join(app.getAppPath(), '.next', 'standalone');
  const serverPath = path.join(serverCwd, 'server.js');
  log('[Electron] Starting the studio server:', serverPath);
  if (!fs.existsSync(serverPath)) throw new Error(`Server file not found at: ${serverPath}`);
  // Ours could not bind the port, and the window would show whatever does hold it in its place.
  if (await answers(URL)) {
    throw new Error(`Another server already answers at ${URL}. Stop it (npm run dev, say), or set PORT to a free port.`);
  }

  // Electron's utilityProcess runs it in Electron's own Node, so no separate Node is needed.
  // The environment passes on, DRIVINE_STUDIO_MODELS and DRIVINE_STUDIO_HOME included.
  serverProcess = utilityProcess.fork(serverPath, [], {
    cwd: serverCwd,
    env: { ...process.env, PORT, HOSTNAME: 'localhost' },
    stdio: 'pipe',
  });
  serverProcess.stdout.on('data', data => log('[Next.js]', data.toString().trim()));
  serverProcess.stderr.on('data', data => logError('[Next.js Error]', data.toString().trim()));
  let exited = null;
  serverProcess.on('exit', code => {
    exited = `The studio server exited with code ${code} before it answered at ${URL}`;
    log(`[Next.js] Process exited with code ${code}`);
  });

  return waitForServer(URL, { stopped: () => exited });
}

function createWindow() {
  log('[Electron] Creating window');

  const win = new BrowserWindow({
    show: false,
    // The window's own icon, where the system shows one (Windows, Linux); a Mac shows the bundle's.
    icon: ICON,
    // On a Mac, no title bar of its own: the app's name is in the menu bar just above, so the window's would only say
    // it again. The traffic lights sit over the page, which keeps a strip at its top to drag the window by.
    ...(process.platform === 'darwin' ? { titleBarStyle: 'hidden' } : {}),
    webPreferences: { contextIsolation: true, sandbox: true, preload: path.join(__dirname, 'preload.cjs') },
  });

  // Only the studio's own server; in dev, eval too, for Next.js hot reload.
  win.webContents.session.webRequest.onHeadersReceived((details, callback) => {
    const scriptSrc = isDev ? "'self' 'unsafe-inline' 'unsafe-eval'" : "'self' 'unsafe-inline'";
    const csp = [
      `default-src 'self'`,
      `script-src ${scriptSrc}`,
      `style-src 'self' 'unsafe-inline'`,
      `img-src 'self' data:`,
      `connect-src 'self' ws://localhost:${PORT}`,
      `font-src 'self' data:`,
    ].join('; ');
    callback({ responseHeaders: { ...details.responseHeaders, 'Content-Security-Policy': [csp] } });
  });

  // A link out of the studio opens in the browser, not in the studio's window.
  win.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url);
    return { action: 'deny' };
  });

  win.maximize();
  win.show();
  log('[Electron] Loading URL:', URL);
  win.loadURL(URL);

  win.webContents.on('did-fail-load', (e, code, desc, url) => {
    logError('[Electron] did-fail-load:', JSON.stringify({ code, desc, url }));
  });
  if (process.env.ELECTRON_DEVTOOLS === '1') {
    win.webContents.openDevTools({ mode: 'detach' });
  }
}

/*
 * The studio's own menus, as its page describes them (src/studio/nativeMenu.ts): on a Mac the page has no menu bar of
 * its own, and these are drawn in the Mac's. The app's menu joins the one named for the app; the rest stand after View,
 * and a Window menu of the studio's leads the Mac's own Window menu.
 */
const sublabels = showsSublabels(process.platform, process.getSystemVersion?.() ?? '');
function studioItems(win, items) {
  return templateOf(items, id => { if (!win.isDestroyed()) win.webContents.send('studio:menu', id); }, { sublabels });
}

/*
 * The page's status menu (the connection in use) as a menu bar extra, at the right of the Mac's menu bar where the
 * page keeps it: a database's drum and the connection's name, opening the same menu. Its menu changes as connections
 * go up and down, so it's swapped only while closed (native-menus.cjs).
 */
let tray = null;
let trayMenu = null;
function setTray(win, menu) {
  if (!menu) {
    tray?.destroy();
    tray = null;
    trayMenu = null;
    return;
  }
  if (!tray) {
    tray = new Tray(nativeImage.createFromPath(path.join(__dirname, 'build', 'trayTemplate.png')));
    tray.setToolTip('The connection Drivine Studio uses');
    const current = tray;
    const held = whileClosed(items => {
      if (current.isDestroyed()) return;
      const built = Menu.buildFromTemplate(items);
      built.on('menu-will-show', () => held.opened());
      built.on('menu-will-close', () => held.closed());
      current.setContextMenu(built);
    });
    trayMenu = held;
  }
  tray.setTitle(` ${String(menu.label)}`);
  trayMenu.set(studioItems(win, menu.items));
}

function setMenu(win = null, studioMenus = []) {
  const isMac = process.platform === 'darwin';
  const appMenu = studioMenus.find(menu => menu.app);
  const studioWindow = studioMenus.find(menu => !menu.app && !menu.status && menu.label === 'Window');
  const fileMenu = studioMenus.find(menu => !menu.app && !menu.status && menu.label === 'File');
  const others = studioMenus.filter(menu => menu !== appMenu && menu !== studioWindow && menu !== fileMenu && !menu.status);
  const status = studioMenus.find(menu => menu.status);
  // A Mac shows the status menu (the connection in use) as a menu bar extra; Linux's GNOME has no tray to show one in,
  // so elsewhere it is the menu bar's last menu, titled with its label.
  if (isMac) setTray(win, status);
  const template = [
    // Elsewhere, the app's own menu leads too, named for the app, as the page drew it before (#134).
    ...(!isMac ? [{
      label: app.getName(),
      submenu: [
        ...(appMenu ? [...studioItems(win, appMenu.items), { type: 'separator' }] : []),
        { label: 'Open Log File', click: () => shell.showItemInFolder(logPath) },
        { type: 'separator' },
        { role: 'quit' },
      ],
    }] : []),
    ...(isMac ? [{
      label: app.getName(),
      submenu: [
        { role: 'about' },
        { type: 'separator' },
        ...(appMenu ? [...studioItems(win, appMenu.items), { type: 'separator' }] : []),
        { label: 'Open Log File', click: () => shell.showItemInFolder(logPath) },
        { type: 'separator' },
        { role: 'services' },
        { type: 'separator' },
        { role: 'hide' },
        { role: 'hideOthers' },
        { role: 'unhide' },
        { type: 'separator' },
        { role: 'quit' },
      ],
    }] : []),
    // File first after the app's menu, as a Mac app has it; then Edit and View, the app's own, and Window.
    ...(fileMenu ? [{ label: 'File', submenu: studioItems(win, fileMenu.items) }] : []),
    {
      label: 'Edit',
      submenu: [
        { role: 'undo' },
        { role: 'redo' },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        ...(isMac
          ? [{ role: 'pasteAndMatchStyle' }, { role: 'delete' }, { role: 'selectAll' }]
          : [{ role: 'delete' }, { type: 'separator' }, { role: 'selectAll' }]),
      ],
    },
    {
      label: 'View',
      submenu: [
        { role: 'reload' },
        { role: 'forceReload' },
        { role: 'toggleDevTools' },
        { type: 'separator' },
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { type: 'separator' },
        { role: 'togglefullscreen' },
      ],
    },
    ...others.map(menu => ({ label: String(menu.label), submenu: studioItems(win, menu.items) })),
    {
      label: 'Window',
      submenu: [
        ...(studioWindow ? [...studioItems(win, studioWindow.items), { type: 'separator' }] : []),
        { role: 'minimize' },
        { role: 'zoom' },
        ...(isMac
          ? [{ type: 'separator' }, { role: 'front' }, { type: 'separator' }, { role: 'window' }]
          : [{ role: 'close' }]),
      ],
    },
    ...(!isMac && status ? [{ label: String(status.label), submenu: studioItems(win, status.items) }] : []),
  ];
  if (isMac) Menu.setApplicationMenu(Menu.buildFromTemplate(template));
  else bar.set(template);
}

/*
 * Elsewhere the status menu is in the menu bar, and changes as connections go up and down: the bar is drawn again only
 * while none of its menus is open, so one isn't swapped from under the person reading it (native-menus.cjs).
 */
const bar = whileClosed(template => {
  const built = Menu.buildFromTemplate(template);
  for (const item of built.items) {
    item.submenu?.on('menu-will-show', () => bar.opened());
    item.submenu?.on('menu-will-close', () => bar.closed());
  }
  Menu.setApplicationMenu(built);
});

// Only from the studio's own page, which draws no menu bar of its own in the desktop app (#134).
// On a Mac the menu bar is built again only when its own menus change, not when only the status menu does: that changes
// every time a connection goes up or down, and rebuilding the menu bar then would close a menu open in it. Elsewhere the
// status menu is in the menu bar, so the bar is built again when it changes too.
let drawn = { win: null, bar: null, status: null };
ipcMain.on('studio:menus', (event, menus) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  if (!win || !event.senderFrame?.url.startsWith(URL) || !Array.isArray(menus)) return;
  const status = menus.find(menu => menu?.status);
  const next = { win, bar: JSON.stringify(menus.filter(menu => menu !== status)), status: JSON.stringify(status ?? null) };
  if (next.win === drawn.win && next.bar === drawn.bar && (process.platform === 'darwin' || next.status === drawn.status)) {
    if (next.status !== drawn.status) setTray(win, status);
  } else {
    setMenu(win, menus);
  }
  drawn = next;
});

// The appearance chosen in the studio's Settings: the app's own menus, dialogs and window follow it, as the page does.
// Only from the studio's own page, and only one of the three.
ipcMain.on('studio:theme', (event, theme) => {
  if (!event.senderFrame?.url.startsWith(URL) || !['system', 'light', 'dark'].includes(theme)) return;
  nativeTheme.themeSource = theme;
});

// The system's folder picker, for the page to link a project by choosing it: the path chosen, or null. Only for the
// studio's own page; it is the person's choice, made in the system's own dialog, so nothing is read without it.
ipcMain.handle('studio:pick-folder', async event => {
  const win = BrowserWindow.fromWebContents(event.sender);
  if (!win || !event.senderFrame?.url.startsWith(URL)) return null;
  const chosen = await dialog.showOpenDialog(win, {
    title: 'Link a Project',
    message: 'Choose a project that uses Drivine: the studio reads the model files under it.',
    buttonLabel: 'Link',
    properties: ['openDirectory'],
  });
  return chosen.canceled ? null : (chosen.filePaths[0] ?? null);
});

// The system's file picker, for the page to point a SQLite connection at its file: the path chosen, or null. As the
// folder picker, only for the studio's own page, and the person's choice in the system's own dialog.
ipcMain.handle('studio:pick-file', async event => {
  const win = BrowserWindow.fromWebContents(event.sender);
  if (!win || !event.senderFrame?.url.startsWith(URL)) return null;
  const chosen = await dialog.showOpenDialog(win, {
    title: 'Choose a SQLite File',
    message: 'Choose the SQLite file an application using Drivine keeps its graph in.',
    buttonLabel: 'Choose',
    properties: ['openFile'],
  });
  return chosen.canceled ? null : (chosen.filePaths[0] ?? null);
});

app.whenReady().then(async () => {
  log('[Electron] App ready');
  try {
    await startServer();
  } catch (error) {
    logError('[Electron] Failed to start server:', error);
    // A packaged app has no terminal, so say why it is going rather than vanish.
    dialog.showErrorBox('Drivine Studio could not start', `${error.message}\n\nThe log is at ${logPath}.`);
    app.quit();
    return;
  }
  serverReady = true;
  if (process.platform === 'darwin' && !app.isPackaged && fs.existsSync(ICON)) app.dock.setIcon(ICON);
  setMenu();
  createWindow();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

app.on('activate', () => {
  if (serverReady && BrowserWindow.getAllWindows().length === 0) createWindow();
});

app.on('before-quit', () => {
  if (serverProcess) {
    log('[Electron] Stopping the studio server');
    serverProcess.kill();
  }
  log('[Electron] App quitting');
  logStream.end();
});
