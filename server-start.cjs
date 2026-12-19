// server-start.cjs: how the desktop app knows its studio server is up. Apart from main.cjs, which needs
// Electron, so a test can drive it.
const path = require('node:path');
const { fileURLToPath } = require('node:url');

/**
 * True when something answers at url within timeoutMs. Bounded, since a process that holds the port but
 * never answers would otherwise keep the app waiting for ever, past any timeout of the caller's.
 */
async function answers(url, timeoutMs = 2000) {
  try {
    await fetch(url, { method: 'HEAD', signal: AbortSignal.timeout(timeoutMs) });
    return true;
  } catch {
    return false;
  }
}

/**
 * Resolves once the server at url answers, rather than after a guess at how long it takes to start.
 * stopped() answers why the server has stopped, or null while it runs: a server that has exited will
 * never answer, so the wait fails then rather than at the timeout.
 */
async function waitForServer(url, { timeoutMs = 30000, intervalMs = 250, stopped = () => null } = {}) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const reason = stopped();
    if (reason) throw new Error(reason);
    if (await answers(url, Math.max(1, deadline - Date.now()))) return;
    await new Promise(resolve => setTimeout(resolve, intervalMs));
  }
  throw new Error(`The studio server did not answer at ${url} within ${timeoutMs / 1000}s`);
}

/**
 * Whether a page's URL is the studio's own: the same origin (scheme, host and port) as the server it serves, compared
 * parsed, never as a prefix, which would let http://localhost:51870 or http://localhost:5187.example.com pass (#205).
 * A URL that doesn't parse isn't, nor one with no origin ('null': about:, data:, file:), which another such would equal.
 */
function ownPage(url, studio) {
  try {
    const origin = typeof url === 'string' && new URL(url).origin;
    return !!origin && origin !== 'null' && origin === new URL(studio).origin;
  } catch {
    return false;
  }
}

/**
 * Keeps the studio's window on the studio's own pages (#205): a link to another origin, or a new window, opens in the
 * browser instead. Only a web page or a mail address is handed to the system: a file: or another scheme could start a
 * program, so it isn't opened at all.
 */
function guardWindow(contents, studio, openExternal) {
  const outside = url => {
    if (/^(https?|mailto):/i.test(url)) openExternal(url);
  };
  contents.setWindowOpenHandler(({ url }) => {
    outside(url);
    return { action: 'deny' };
  });
  contents.on('will-navigate', event => {
    if (ownPage(event.url, studio)) return;
    event.preventDefault();
    outside(event.url);
  });
}

/**
 * What dialog.showOpenDialog is given before its options: the window the picker belongs to, except on Linux, where it
 * belongs to none (#237). Electron takes no input in a dialog's window until the dialog answers, and on Linux the picker
 * is the desktop portal's, drawn by another process. A portal that never shows it, or never answers, left Studio's
 * window taking no clicks until the app was restarted, though its page was fine. Owned by no window, a lost picker
 * leaves the window working, and Choose… asks for another.
 */
function pickerParent(win, platform = process.platform) {
  return platform === 'linux' ? [] : [win];
}

/**
 * The files a launch names, as `drivine-studio ~/app/store.db` does (#236): absolute paths, none where it names none.
 * argv is Electron's: the executable, then what was typed, among Chromium's and Electron's flags and a Mac's -psn_
 * process serial, and, run from source, the app's own path first of what isn't a flag. Not always second: Chromium
 * puts the flags first in the argv a second launch hands over. A relative path is the launching shell's, `cwd`, which a
 * second launch gives as its working directory: the running app's own folder is not the person's. A Linux desktop's
 * Open With hands each file as a file:// URL (the launcher's Exec ends in %U); a URL of any other kind names no file
 * here, and is passed over.
 */
function filesToOpen(argv, { cwd, packaged }) {
  return argv
    .slice(1)
    .filter(arg => typeof arg === 'string' && arg !== '' && !arg.startsWith('-'))
    .slice(packaged ? 0 : 1)
    .flatMap(arg => {
      if (/^file:/i.test(arg)) {
        try {
          return [fileURLToPath(arg)];
        } catch {
          return [];
        }
      }
      return /^[a-z][a-z0-9+.-]+:\/\//i.test(arg) ? [] : [path.resolve(cwd, arg)];
    });
}

module.exports = { answers, filesToOpen, guardWindow, ownPage, pickerParent, waitForServer };
