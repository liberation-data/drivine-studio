// native-menus.cjs: how the desktop app turns the menus its page describes (src/studio/nativeMenu.ts) into Electron's
// menu templates, and when it draws them again. Apart from main.cjs, which needs Electron, so a test can drive it.

/** Whether this Mac shows a menu item's sublabel: Electron draws one only from macOS 14.4. */
function showsSublabels(platform, systemVersion) {
  if (platform !== 'darwin') return false;
  const [major = 0, minor = 0] = String(systemVersion).split('.').map(Number);
  return major > 14 || (major === 14 && minor >= 4);
}

/** Electron takes a single & in a label for the key that opens it, and drops it: a connection named R&D keeps its &. */
const plain = label => String(label).replaceAll('&', '&&');

/**
 * The page's items as an Electron menu template. An item's detail (a connection's database, and why it can't be chosen
 * when it can't) goes under its label where the Mac shows a sublabel, and after it where it doesn't, so a connection
 * greyed out still says it isn't running. choose(id) is told the id of the item chosen.
 */
function studioItems(items, choose, { sublabels = true } = {}) {
  return items.map(item => {
    if (item.type === 'separator') return { type: 'separator' };
    const detail = item.detail ? String(item.detail) : '';
    return {
      label: plain(detail && !sublabels ? `${String(item.label)} (${detail})` : String(item.label)),
      enabled: item.enabled !== false,
      ...(typeof item.checked === 'boolean' ? { type: 'checkbox', checked: item.checked } : {}),
      ...(item.accelerator ? { accelerator: String(item.accelerator) } : {}),
      ...(detail && sublabels ? { sublabel: detail } : {}),
      // Electron flips a checkbox's tick before calling this; put back what the page says, which draws the menu again
      // only if choosing it changed anything (choosing the connection in use doesn't).
      click: menuItem => {
        if (menuItem && typeof item.checked === 'boolean') menuItem.checked = item.checked;
        choose(String(item.id));
      },
    };
  });
}

/**
 * Hands apply() the latest value given, but not while the menu it draws is open: the page tells the app of a
 * connection going up or down every few seconds, and a menu swapped from under the person reading it would change
 * as they read it, or be let go while still shown. What was given while it was open is applied once it has closed,
 * the latest only. Tell it opened() and closed() as the menu shows and closes.
 */
function whileClosed(apply, later = fn => setTimeout(fn, 0)) {
  let open = false;
  let pending = null;
  return {
    set(value) {
      if (open) pending = { value };
      else {
        // Newer than anything still held from while it was open, which mustn't be applied after it.
        pending = null;
        apply(value);
      }
    },
    opened() {
      open = true;
    },
    closed() {
      open = false;
      // After the click the menu closed for has been handled: the item it chose belongs to the menu still drawn.
      later(() => {
        if (open || !pending) return;
        const { value } = pending;
        pending = null;
        apply(value);
      });
    },
  };
}

/**
 * The menu bar as an Electron template, with the page's menus (src/studio/nativeMenu.ts) among the app's own; with
 * none, as while the page loads, the app's own are all there. items(menuItems) makes a page menu's items a template.
 * The app's menu joins the one named for the app, File leads Edit and View, a Window menu of the page's leads the app's
 * own Window menu, and the rest stand between. Only a Mac has it (main.cjs): the status menu (the connection in use)
 * is a menu bar extra there, and the page draws no menu bar of its own (#134). Off a Mac the page draws Desk's, and the
 * app has none (#162).
 */
function menuTemplate({ name, menus, items, showLog }) {
  const appMenu = menus.find(menu => menu.app);
  const studioWindow = menus.find(menu => !menu.app && !menu.status && menu.label === 'Window');
  const fileMenu = menus.find(menu => !menu.app && !menu.status && menu.label === 'File');
  const others = menus.filter(menu => menu !== appMenu && menu !== studioWindow && menu !== fileMenu && !menu.status);
  return [
    {
      label: name,
      submenu: [
        // About is the page's, Desk's with the Drivine cow (#156), first among the app's own items, on a Mac too.
        ...(appMenu ? [...items(appMenu.items), { type: 'separator' }] : []),
        { label: 'Open Log File', click: showLog },
        { type: 'separator' },
        { role: 'services' },
        { type: 'separator' },
        { role: 'hide' },
        { role: 'hideOthers' },
        { role: 'unhide' },
        { type: 'separator' },
        { role: 'quit' },
      ],
    },
    // File first after the app's menu, as a Mac app has it; then Edit and View, the app's own, and Window.
    ...(fileMenu ? [{ label: 'File', submenu: items(fileMenu.items) }] : []),
    {
      label: 'Edit',
      submenu: [
        { role: 'undo' },
        { role: 'redo' },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { role: 'pasteAndMatchStyle' },
        { role: 'delete' },
        { role: 'selectAll' },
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
    ...others.map(menu => ({ label: plain(menu.label), submenu: items(menu.items) })),
    {
      label: 'Window',
      submenu: [
        ...(studioWindow ? [...items(studioWindow.items), { type: 'separator' }] : []),
        { role: 'minimize' },
        { role: 'zoom' },
        { type: 'separator' },
        { role: 'front' },
        { type: 'separator' },
        { role: 'window' },
      ],
    },
  ];
}

/*
 * Whether menus the page sent call for the Mac's menu bar to be built again: not when only the status menu changed, as
 * it changes every time a connection goes up or down, is a menu bar extra of its own, and building the menu bar again
 * would close a menu open in it. drawn and next are { win, bar }: the window, and its menus but the status menu as JSON.
 */
const rebuildsBar = (drawn, next) => next.win !== drawn.win || next.bar !== drawn.bar;

/*
 * Which key a press was, as the native bar's accelerators read it on any layout (#188): its name where it has one
 * (F11, or Process and Dead, which are none of these keys); the character it types where that is a Latin letter, a
 * digit, =, + or -, so a remapped Latin layout keeps its own letters (AZERTY's Ctrl+A is not Ctrl+Q); else, where the
 * layout types no such character there (Russian's й, Greek's ;), the letter or digit printed on that key on a US
 * keyboard. Only a letter or digit key falls back: AZERTY types ) where US has -, and that is not Ctrl+-.
 */
function keyOf(input) {
  const typed = String(input.key ?? '').toLowerCase();
  if (/^[a-z0-9=+-]$/.test(typed) || typed.length > 1) return typed;
  const at = /^(?:Key([A-Z])|Digit([0-9]))$/.exec(String(input.code ?? ''));
  return at ? (at[1] ?? at[2]).toLowerCase() : typed;
}

/*
 * Off a Mac the app has no menu bar of its own: the page draws Desk's, whose items bind their own shortcuts (Settings…
 * Ctrl+, among them), and the connection in use is its top-right item (#162). What the native bar's roles did by key,
 * the page can't: offMacKey says which a key press was, for main.cjs to do, and null for any other, which the page gets.
 * Copy, paste, undo and select all are the page's own, in a text field, with no menu.
 */
function offMacKey(input) {
  if (!input || input.type !== 'keyDown' || input.meta) return null;
  const key = keyOf(input);
  if (key === 'f11') return input.control || input.alt || input.shift ? null : 'togglefullscreen';
  if (!input.control || input.alt) return null;
  if (key === 'q') return input.shift ? null : 'quit';
  if (key === 'r') return input.shift ? 'forceReload' : 'reload';
  if (key === 'i') return input.shift ? 'toggleDevTools' : null;
  if (key === '0') return input.shift ? null : 'resetZoom';
  if (key === '=' || key === '+') return 'zoomIn';
  if (key === '-') return input.shift ? null : 'zoomOut';
  return null;
}

/** Does what offMacKey said a key was, to win (a BrowserWindow); quit() quits the app. */
function runKey(win, action, quit) {
  const contents = win.webContents;
  if (action === 'quit') quit();
  else if (action === 'reload') contents.reload();
  else if (action === 'forceReload') contents.reloadIgnoringCache();
  else if (action === 'toggleDevTools') contents.toggleDevTools();
  // As Electron's zoom roles do: half a level a step.
  else if (action === 'resetZoom') contents.setZoomLevel(0);
  else if (action === 'zoomIn') contents.setZoomLevel(contents.getZoomLevel() + 0.5);
  else if (action === 'zoomOut') contents.setZoomLevel(contents.getZoomLevel() - 0.5);
  else if (action === 'togglefullscreen') win.setFullScreen(!win.isFullScreen());
}

module.exports = { menuTemplate, offMacKey, runKey, rebuildsBar, showsSublabels, studioItems, whileClosed };
