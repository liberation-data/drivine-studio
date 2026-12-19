// main.cjs: the desktop app. It runs the studio's standalone Next.js server in Electron's own Node and
// opens a window on it, so the browser app talks to the same server here as it does from npm start.
const { app, BrowserWindow, Menu, Tray, clipboard, dialog, ipcMain, nativeImage, nativeTheme, shell, utilityProcess } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { answers, filesToOpen, guardWindow, ownPage, pickerParent, waitForServer } = require('./server-start.cjs');
const cli = require('./drivine-command.cjs');
const { menuTemplate, offMacKey, rebuildsBar, runKey, showsSublabels, studioItems: templateOf, whileClosed } = require('./native-menus.cjs');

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
// SQLite files handed to the app (#236), as `drivine-studio store.db` names one, until its page takes them. The page asks
// when it starts, and is told when another comes, so one handed over before it is ready waits rather than being lost.
const filesWaiting = [];
function handFile(file) {
  if (!file) return;
  log('[Electron] File handed over:', file);
  filesWaiting.push(file);
  for (const win of BrowserWindow.getAllWindows()) win.webContents.send('studio:files-waiting');
}
// A launch that found Studio running leaves its files to that one, by second-instance.
if (app.hasSingleInstanceLock()) filesToOpen(process.argv, { cwd: process.cwd(), packaged: app.isPackaged }).forEach(handFile);

/** Brings the window forward for what was handed to the app; on a Mac with its window closed, one is made for a file. */
function showFor(files) {
  const win = BrowserWindow.getAllWindows()[0];
  if (win) {
    if (win.isMinimized()) win.restore();
    win.focus();
  } else if (files.length > 0 && serverReady) {
    // On a Mac the app runs on with its window closed: a file handed to it gets a window, whose page takes it.
    createWindow();
  }
  files.forEach(handFile);
}

// A second `drivine-studio store.db`, or a Linux desktop's Open With while Studio runs, hands its files to this one,
// relative to where it was typed.
app.on('second-instance', (_event, argv, workingDirectory) => showFor(filesToOpen(argv, { cwd: workingDirectory, packaged: app.isPackaged })));

// Finder's Open With, or a file dropped on the Dock icon: macOS hands each file by open-file, not argv, and may before
// the app is ready, as when it is what launched the app. Then it waits with the rest for the page, which the window
// made once the server answers takes it.
app.on('open-file', (event, file) => {
  event.preventDefault();
  showFor([file]);
});

ipcMain.handle('studio:take-files', event => (ownPage(event.senderFrame?.url, URL) ? filesWaiting.splice(0) : []));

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

  // A link out of the studio, or a new window, opens in the browser: the window stays on the studio's own pages.
  guardWindow(win.webContents, URL, url => shell.openExternal(url));

  // Off a Mac the page draws the menu bar (#162): the keys the native bar's roles answered are answered here.
  if (process.platform !== 'darwin') {
    win.webContents.on('before-input-event', (event, input) => {
      const action = offMacKey(input);
      if (!action) return;
      event.preventDefault();
      runKey(win, action, () => app.quit());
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
 * The studio's own menus, as its page describes them (src/studio/nativeMenu.ts): in the desktop app on a Mac the page
 * has no menu bar of its own, and these are drawn in the app's (menuTemplate, native-menus.cjs).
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

/*
 * The app's menu bar: on a Mac, the studio's menus among the app's own, in the menu bar at the top of the screen, and
 * the connection in use a menu bar extra. Off a Mac, none: the page draws Desk's menu bar, with the connection at its top
 * right, as the browser page does, and the keys the native bar answered are answered by runKey (native-menus.cjs, #162).
 */
function setMenu(win = null, studioMenus = []) {
  if (process.platform !== 'darwin') {
    Menu.setApplicationMenu(null);
    return;
  }
  const template = menuTemplate({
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
  if (process.platform !== 'darwin' || !win || !ownPage(event.senderFrame?.url, URL) || !Array.isArray(menus)) return;
  const status = menus.find(menu => menu?.status);
  const next = { win, bar: JSON.stringify(menus.filter(menu => menu !== status)), status: JSON.stringify(status ?? null) };
  if (rebuildsBar(drawn, next)) setMenu(win, menus);
  else if (next.status !== drawn.status) setTray(win, status);
  drawn = next;
});

// Off a Mac, the page's drawn app menu has what the native one had: the log, and Quit. Only from the studio's own page.
ipcMain.on('studio:show-log', event => {
  if (ownPage(event.senderFrame?.url, URL)) shell.showItemInFolder(logPath);
});
ipcMain.on('studio:quit', event => {
  if (ownPage(event.senderFrame?.url, URL)) app.quit();
});

// The appearance chosen in the studio's Settings: the app's own menus, dialogs and window follow it, as the page does.
// Only from the studio's own page, and only one of the three.
ipcMain.on('studio:theme', (event, theme) => {
  if (!ownPage(event.senderFrame?.url, URL) || !['system', 'light', 'dark'].includes(theme)) return;
  nativeTheme.themeSource = theme;
});

/**
 * The system's picker, over the window except on Linux (pickerParent, #237): the path chosen, or null. Logged when asked
 * and when answered, so a picker that never answers shows in the log.
 */
async function pick(win, options) {
  log('[Electron] Picker asked:', options.title);
  const chosen = await dialog.showOpenDialog(...pickerParent(win), options);
  log('[Electron] Picker answered:', options.title, chosen.canceled ? '(cancelled)' : '(chosen)');
  return chosen.canceled ? null : (chosen.filePaths[0] ?? null);
}

// The system's folder picker, for the page to link a project by choosing it: the path chosen, or null. Only for the
// studio's own page; it is the person's choice, made in the system's own dialog, so nothing is read without it.
ipcMain.handle('studio:pick-folder', async event => {
  const win = BrowserWindow.fromWebContents(event.sender);
  if (!win || !ownPage(event.senderFrame?.url, URL)) return null;
  return pick(win, {
    title: 'Link a Project',
    message: 'Choose a project that uses Drivine: the studio reads the model files under it.',
    buttonLabel: 'Link',
    properties: ['openDirectory'],
  });
});

// The system's file picker, for the page to point a SQLite connection at its file: the path chosen, or null. As the
// folder picker, only for the studio's own page, and the person's choice in the system's own dialog.
ipcMain.handle('studio:pick-file', async event => {
  const win = BrowserWindow.fromWebContents(event.sender);
  if (!win || !ownPage(event.senderFrame?.url, URL)) return null;
  return pick(win, {
    title: 'Choose a SQLite File',
    message: 'Choose the SQLite file an application using Drivine keeps its graph in.',
    buttonLabel: 'Choose',
    properties: ['openFile'],
  });
});

/*
 * The drivine command (#94): Install drivine Command… and Uninstall drivine Command…, in the studio's own app menu,
 * which a Mac draws in its menu bar and the page draws elsewhere. Only for the studio's own page, and only where the app
 * carries drivine (drivine-command.cjs). Studio links it for this user, in ~/.local/bin, with no password, and runs
 * nothing as an administrator: for all users it shows the line to run, with Copy. No shell profile is edited.
 */
const cliTargets = () => cli.installTargets({ platform: process.platform });
const cliBundled = () => (app.isPackaged ? cli.bundledCli({ resourcesPath: process.resourcesPath }) : null);

/** What the page's menu needs: null where the app carries no drivine, else where Studio's runs this copy's, if it does. */
const cliState = () => cli.menuState({ targets: cliTargets(), bundled: cliBundled() });

const fromOwnPage = event => {
  const win = BrowserWindow.fromWebContents(event.sender);
  return win && ownPage(event.senderFrame?.url, URL) ? win : null;
};

/** A line for the person to run in a terminal: shown, with Copy, and never run here. */
async function showLine(win, { message, detail, line }) {
  const { response } = await dialog.showMessageBox(win, {
    message,
    detail: `${detail}\n\n${line}`,
    buttons: ['Copy Line', 'Done'],
    defaultId: 0,
    cancelId: 1,
  });
  if (response === 0) clipboard.writeText(line);
}

/** Links file to the bundled drivine with no password, then says where, and the profile line where it isn't on PATH. */
async function linkForMe(win, file, bundled, version) {
  try {
    cli.linkCommand(file, bundled);
  } catch (error) {
    logError('[CLI] Install failed:', error);
    await dialog.showMessageBox(win, { type: 'error', message: 'The drivine command was not installed', detail: error.message });
    return;
  }
  log('[CLI] Installed', file, '->', bundled);
  const dir = path.dirname(file);
  if (cli.onPath(dir, await cli.terminalPath())) {
    await dialog.showMessageBox(win, { message: `${version} is installed`, detail: `The drivine command is at ${file}. Open a new terminal and run drivine --version.` });
    return;
  }
  const { file: profile, line } = cli.profileLine({ dir, platform: process.platform });
  await showLine(win, {
    message: `${version} is installed, in a folder a terminal doesn’t search yet`,
    detail: `The drivine command is at ${file}. To run it as drivine, add this line to ${profile}, then open a new terminal:`,
    line,
  });
}

ipcMain.handle('studio:cli', event => (fromOwnPage(event) ? cliState() : null));

ipcMain.handle('studio:cli-install', async event => {
  const win = fromOwnPage(event);
  const bundled = cliBundled();
  const targets = cliTargets();
  if (!win || !bundled || !targets) return null;
  const problem = cli.locationProblem({ platform: process.platform, resourcesPath: process.resourcesPath });
  if (problem) {
    await dialog.showMessageBox(win, { type: 'warning', message: 'The drivine command can’t be installed from here', detail: problem });
    return cliState();
  }
  const version = (await cli.versionOf(bundled)) ?? 'drivine';
  const found = cli.installed(targets);
  if (found && found.target === bundled) {
    await dialog.showMessageBox(win, { message: `${version} is installed`, detail: `The drivine command is at ${found.file}. Open a new terminal and run drivine --version.` });
    return cliState();
  }
  if (found) {
    // Studio's link, to another copy of the app: pointed at this one, once asked where that copy is still there.
    const question = cli.repointQuestion({ found, bundled });
    if (question) {
      const { response } = await dialog.showMessageBox(win, { ...question, buttons: ['Point at This Copy', 'Cancel'], defaultId: 0, cancelId: 1 });
      if (response !== 0) return cliState();
    }
    if (cli.writable(path.dirname(found.file))) await linkForMe(win, found.file, bundled, version);
    else await dialog.showMessageBox(win, { type: 'warning', message: 'The drivine command is left as it is', detail: cli.notYours(found.file) });
    return cliState();
  }
  const forMe = cli.forMeLink({ targets });
  const allUsers = cli.allUsersLine({ targets, bundled });
  const buttons = [...(forMe.offered ? ['Install for Me'] : []), ...(allUsers.line ? ['Copy All-Users Line'] : [])];
  const notes = [
    forMe.offered ? `For you: in ${targets.user}, with no password.` : forMe.why,
    allUsers.line ? `For every user: an administrator runs this in a terminal (Studio never does):\n${allUsers.line}` : allUsers.why,
  ];
  const { response } = await dialog.showMessageBox(win, {
    type: buttons.length === 0 ? 'warning' : 'none',
    message: 'Install the drivine command',
    detail: `So a terminal can run ${version}, the one this app carries. An update of the app updates it too.\n\n${notes.join('\n\n')}`,
    buttons: [...buttons, buttons.length === 0 ? 'OK' : 'Cancel'],
    defaultId: 0,
    cancelId: buttons.length,
  });
  if (buttons[response] === 'Install for Me') await linkForMe(win, targets.user, bundled, version);
  else if (buttons[response] === 'Copy All-Users Line') clipboard.writeText(allUsers.line);
  return cliState();
});

ipcMain.handle('studio:cli-uninstall', async event => {
  const win = fromOwnPage(event);
  const found = cli.installed(cliTargets());
  if (!win || !found) return cliState();
  if (!cli.writable(path.dirname(found.file))) {
    // In a folder of this user's they can't write in (made by a command run with sudo): removed in a terminal.
    await showLine(win, { message: 'Uninstall the drivine command', detail: `${cli.notYours(found.file)} It is removed in a terminal:`, line: cli.removeLine(found.file) });
    return cliState();
  }
  const { response } = await dialog.showMessageBox(win, {
    message: 'Uninstall the drivine command?',
    detail: `Removes ${found.file}, Studio’s link to a Drivine Studio’s drivine. The app keeps its own, to install again.`,
    buttons: ['Uninstall', 'Cancel'],
    defaultId: 0,
    cancelId: 1,
  });
  if (response !== 0) return cliState();
  try {
    if (cli.unlinkCommand(found.file)) log('[CLI] Uninstalled', found.file);
    else await dialog.showMessageBox(win, { type: 'warning', message: 'The drivine command was left as it is', detail: `${found.file} is no longer Studio’s link.` });
  } catch (error) {
    logError('[CLI] Uninstall failed:', error);
    await dialog.showMessageBox(win, { type: 'error', message: 'The drivine command was not removed', detail: error.message });
  }
  return cliState();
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
  // A drivine command another place of this app installed follows it here, where that needs no password (#94).
  try {
    const moved = cli.repoint({ targets: cliTargets(), bundled: cliBundled() });
    if (moved) log('[CLI] Pointed', moved, 'at this app\'s drivine');
  } catch (error) {
    logError('[CLI] Could not re-point the drivine command:', error);
  }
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
  // No window is made from here on, for a file handed over or the Dock clicked while quitting: its server is going.
  serverReady = false;
  if (serverProcess) {
    log('[Electron] Stopping the studio server');
    serverProcess.kill();
  }
  log('[Electron] App quitting');
  logStream.end();
});
