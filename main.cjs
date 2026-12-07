// main.cjs: the desktop app. It runs the studio's standalone Next.js server in Electron's own Node and
// opens a window on it, so the browser app talks to the same server here as it does from npm start.
const { app, BrowserWindow, Menu, Tray, dialog, ipcMain, nativeImage, nativeTheme, shell, utilityProcess } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { answers, waitForServer } = require('./server-start.cjs');
const { menuTemplate, offMacKey, rebuildsBar, showsSublabels, studioItems: templateOf, whileClosed } = require('./native-menus.cjs');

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

  // Off a Mac the page draws the menu bar (#162): the keys the native bar's roles answered are answered here.
  if (process.platform !== 'darwin') {
    win.webContents.on('before-input-event', (event, input) => {
      const action = offMacKey(input);
      if (!action) return;
      event.preventDefault();
      runKey(win, action);
    });
  }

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
 * The studio's own menus, as its page describes them (src/studio/nativeMenu.ts): in the desktop app the page has no
 * menu bar of its own on any system, and these are drawn in the app's (menuTemplate, native-menus.cjs).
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

/** What a key the native bar answered does, off a Mac (offMacKey, native-menus.cjs). */
function runKey(win, action) {
  const contents = win.webContents;
  if (action === 'quit') app.quit();
  else if (action === 'reload') contents.reload();
  else if (action === 'forceReload') contents.reloadIgnoringCache();
  else if (action === 'toggleDevTools') contents.toggleDevTools();
  else if (action === 'resetZoom') contents.setZoomLevel(0);
  else if (action === 'zoomIn') contents.setZoomLevel(contents.getZoomLevel() + 0.5);
  else if (action === 'zoomOut') contents.setZoomLevel(contents.getZoomLevel() - 0.5);
  else if (action === 'togglefullscreen') win.setFullScreen(!win.isFullScreen());
}

/*
 * The app's menu bar: on a Mac, the studio's menus among the app's own, in the menu bar at the top of the screen, and
 * the connection in use a menu bar extra. Off a Mac, none: the page draws Desk's menu bar, with the connection at its top
 * right, as the browser page does, and the keys the native bar answered are answered by runKey (#162).
 */
function setMenu(win = null, studioMenus = []) {
  if (process.platform !== 'darwin') {
    Menu.setApplicationMenu(null);
    return;
  }
  const template = menuTemplate({
    platform: process.platform,
    name: app.getName(),
    menus: studioMenus,
    items: items => studioItems(win, items),
    showLog: () => shell.showItemInFolder(logPath),
  });
  setTray(win, studioMenus.find(menu => menu.status));
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

// Only from the studio's own page, which on a Mac draws no menu bar of its own (#134, #162). The menu bar is built again
// only when it must (rebuildsBar, native-menus.cjs); else only the status menu, the menu bar extra, is changed.
let drawn = { win: null, bar: null, status: null };
ipcMain.on('studio:menus', (event, menus) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  if (process.platform !== 'darwin' || !win || !event.senderFrame?.url.startsWith(URL) || !Array.isArray(menus)) return;
  const status = menus.find(menu => menu?.status);
  const next = { win, bar: JSON.stringify(menus.filter(menu => menu !== status)), status: JSON.stringify(status ?? null) };
  if (rebuildsBar(drawn, next, process.platform)) setMenu(win, menus);
  else if (next.status !== drawn.status) setTray(win, status);
  drawn = next;
});

// Off a Mac, the page's drawn app menu has what the native one had: the log, and Quit. Only from the studio's own page.
ipcMain.on('studio:show-log', event => {
  if (event.senderFrame?.url.startsWith(URL)) shell.showItemInFolder(logPath);
});
ipcMain.on('studio:quit', event => {
  if (event.senderFrame?.url.startsWith(URL)) app.quit();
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
