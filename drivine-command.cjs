// drivine-command.cjs: "Install drivine Command…" (#94), as VS Code's "Install 'code' command in PATH". The desktop app
// carries drivine4j's signed `drivine` binary (resources/cli/drivine, fetched at package time by scripts/fetch-cli.mjs)
// and puts a symlink to it in a folder on PATH. A symlink, so an update of the app, which replaces it in place, is
// followed with nothing run again. After fornax-studio's fornax-command.cjs; apart from main.cjs, which needs Electron and
// shows the dialogs, so a test can drive it.
//
// Studio installs for this user only, in ~/.local/bin, with no password. It never runs anything as an administrator: for
// all users, it shows the one line an administrator runs in a terminal (allUsersLine), and only for a copy of the app
// only an administrator can change. No shell profile is ever edited: the line to add is shown. Only a link Studio made,
// one into a Drivine Studio app, is replaced or removed.
const { execFile } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

/** The command's name, and where the app carries it under its resources. */
const COMMAND = 'drivine';
const BUNDLED = path.join('cli', COMMAND);

/** The bundled drivine, or null when the app carries none (a build without it, or a system it isn't built for). */
function bundledCli({ resourcesPath, exists = fs.existsSync }) {
  const file = path.join(resourcesPath, BUNDLED);
  return exists(file) ? file : null;
}

/**
 * Why the command can't be installed from where the app runs now, or null. The link points into the app, so it must be
 * somewhere that stays: not its disk image, nor the copy macOS translocates an app to when opened from Downloads, nor an
 * AppImage's mount.
 */
function locationProblem({ platform, resourcesPath, env = process.env }) {
  if (platform === 'darwin') {
    if (resourcesPath.startsWith('/Volumes/')) {
      // A disk image, or another disk (an external drive): either is ejected, and the link would go with it.
      return 'Drivine Studio is running from a disk in /Volumes: its disk image, or another disk that can be ejected. Drag it into Applications on this Mac, open it from there, and install the drivine command again.';
    }
    if (resourcesPath.includes('/AppTranslocation/')) {
      return 'macOS is running Drivine Studio from a temporary copy. Move it into Applications, open it from there, and install the drivine command again.';
    }
  }
  if (platform === 'linux' && (env.APPIMAGE || resourcesPath.startsWith('/tmp/.mount_'))) {
    return 'Drivine Studio is running as an AppImage, whose files go away when it quits. Install the .deb or .rpm to get the drivine command.';
  }
  return null;
}

/**
 * Where the command may go: for all users, /usr/local/bin, which a package manager leaves to the machine's own files and
 * which is on PATH on macOS and Linux alike; or for this user, ~/.local/bin, which needs no password. None off macOS and
 * Linux: Studio has no build of drivine for Windows.
 */
function installTargets({ platform, home = os.homedir() }) {
  if (platform !== 'darwin' && platform !== 'linux') return null;
  return { system: path.join('/usr/local/bin', COMMAND), user: path.join(home, '.local', 'bin', COMMAND) };
}

/** Whether a link's target is a drivine some Drivine Studio carries: the only links Studio replaces or removes. */
const isStudioTarget = target =>
  target.endsWith(`${path.sep}${BUNDLED}`) && /Drivine Studio/.test(target);

/** 'absent', 'studio' (a link to a Drivine Studio's drivine, with where it points) or 'other' (anything else there). */
function commandState(file) {
  let stat;
  try {
    stat = fs.lstatSync(file);
  } catch {
    return { kind: 'absent' };
  }
  if (!stat.isSymbolicLink()) return { kind: 'other' };
  const target = fs.readlinkSync(file);
  return isStudioTarget(target) ? { kind: 'studio', target } : { kind: 'other' };
}

/** Whether this user may make and remove files in dir, or in the nearest folder above it that exists. */
function writable(dir) {
  for (let at = dir; ; at = path.dirname(at)) {
    if (fs.existsSync(at)) {
      try {
        fs.accessSync(at, fs.constants.W_OK);
        return true;
      } catch {
        return false;
      }
    }
    if (path.dirname(at) === at) return false;
  }
}

/**
 * Whether only an administrator may change file: it and each folder above it, as given and as its links resolve, are
 * root's, written to by no one else (but a Mac's admin group, whose members may become root anyway). A link for all users
 * runs its target for each of them, so it may point only at such a file: an app a person copied in (as a Mac's
 * Applications holds a dragged app, owned by whoever dragged it) is theirs to change, and the link would run what they
 * put there for every user, root too. Each link in the way is followed in turn, a link to a link too, so the folder each
 * is made in is checked: whoever may write there may point it elsewhere.
 */
function onlyAdminChanges(file, { stat = fs.lstatSync, platform = process.platform, realpath = fs.realpathSync, readlink = fs.readlinkSync } = {}) {
  const adminGroups = platform === 'darwin' ? [0, 80] : [0];
  let links = 0;
  const safe = at => {
    for (; ; at = path.dirname(at)) {
      const s = stat(at);
      if (s.isSymbolicLink()) {
        if (++links > 40 || !safe(path.resolve(path.dirname(at), readlink(at)))) return false;
      } else if (s.uid !== 0 || s.mode & 0o002 || (s.mode & 0o020 && !adminGroups.includes(s.gid))) {
        return false;
      }
      if (path.dirname(at) === at) return true;
    }
  };
  try {
    return safe(path.resolve(file)) && safe(realpath(file));
  } catch {
    return false;
  }
}

/** Makes file a link to target, replacing a link there in one step (a rename), never writing through it. */
function linkCommand(file, target) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const next = `${file}.drivine-studio-${process.pid}`;
  try {
    fs.rmSync(next, { force: true });
    fs.symlinkSync(target, next);
    fs.renameSync(next, file);
  } catch (error) {
    fs.rmSync(next, { force: true });
    throw error;
  }
}

/** Removes file if it is a link Studio made; answers whether it did. */
function unlinkCommand(file) {
  if (commandState(file).kind !== 'studio') return false;
  fs.unlinkSync(file);
  return true;
}

/** value as one sh word, in single quotes: a ' in it becomes '\''. */
const shellQuote = value => `'${value.replace(/'/g, "'\\''")}'`;

/**
 * The question Install drivine Command… asks before pointing Studio's link at this copy, where the copy it points at
 * now is still there (one gone is followed with no question, as at launch); null where there is nothing to ask.
 */
function repointQuestion({ found, bundled, exists = fs.existsSync }) {
  if (!exists(found.target)) return null;
  return {
    message: 'Point the drivine command at this copy of Drivine Studio?',
    detail: `${found.file} runs the drivine of another copy of Drivine Studio, which is still there:\n${found.target}\n\nIt would run this one’s instead:\n${bundled}`,
  };
}

/**
 * The line an administrator runs in a terminal to give every user the drivine command, a link in /usr/local/bin to the
 * one this app carries; Studio shows it and never runs it. Only for a copy only an administrator can change
 * (onlyAdminChanges): a link for all users to a file its owner may change would run what they put there for each user,
 * root too. Null with why, where it isn't offered.
 */
function allUsersLine({ targets, bundled }) {
  if (commandState(targets.system).kind === 'other') {
    return { line: null, why: `${targets.system} is a drivine that isn’t Studio’s, so Studio offers nothing there.` };
  }
  if (!onlyAdminChanges(bundled)) {
    return {
      line: null,
      why: `A drivine for every user runs for each of them, root too, so it is offered only from a copy of the app only an administrator can change (as the .deb or .rpm installs under /opt), and this one can be changed without one.`,
    };
  }
  // The folder may not be there yet (a new Mac has no /usr/local/bin), so it is made first.
  return { line: `sudo mkdir -p ${shellQuote(path.dirname(targets.system))} && sudo ln -sfn ${shellQuote(bundled)} ${shellQuote(targets.system)}`, why: null };
}

/** The line an administrator runs to remove Studio's link where this user may not: shown, never run. */
const removeLine = file => `sudo rm ${shellQuote(file)}`;

/** Why found's folder can't be written in by this user, where it is their own (~/.local/bin, made by a command run with sudo). */
const notYours = file => `${path.dirname(file)} isn’t yours to write in (a command run with sudo may have made it), so Studio can’t change ${file}.`;

/**
 * Whether Install for Me is offered: not over a drivine in ~/.local/bin that isn't Studio's, nor where this user can't
 * write in that folder (made by a command run with sudo), where the link would fail. Null why where it is offered.
 */
function forMeLink({ targets }) {
  if (commandState(targets.user).kind === 'other') {
    return { offered: false, why: `${targets.user} is a drivine that isn’t Studio’s, so it is left as it is.` };
  }
  if (!writable(path.dirname(targets.user))) return { offered: false, why: notYours(targets.user) };
  return { offered: true, why: null };
}

/**
 * Where Studio's link to another copy is in a folder this user can't write in: the line an administrator runs to point
 * it here, for the link for all users only (allUsersLine); for one in this user's own folder, null with why, as that
 * line would leave it as it is.
 */
function adminRepoint({ found, targets, bundled }) {
  if (found.file !== targets.system) return { line: null, why: notYours(found.file) };
  return allUsersLine({ targets, bundled });
}

/** Where Studio's link is in a folder this user can't write in: why, and the line that removes it, shown, never run. */
function adminRemoval({ found, targets }) {
  const detail = found.file === targets.system
    ? `${found.file} is for all users, so an administrator removes it, in a terminal:`
    : `${notYours(found.file)} It is removed in a terminal:`;
  return { detail, line: removeLine(found.file) };
}

/** True when dir is one of PATH's folders. */
function onPath(dir, PATH = '') {
  const norm = p => p.replace(/\/+$/, '') || '/';
  return PATH.split(path.delimiter).filter(Boolean).some(p => norm(p) === norm(dir));
}

/**
 * The PATH a new terminal gets, from the shell started as a terminal starts it (a desktop app's own PATH is often
 * shorter), else env.PATH. A Mac's terminal starts a login shell; a Linux one an interactive shell that isn't one, which
 * keeps the session's PATH and never reads the login files (Ubuntu's ~/.profile adds ~/.local/bin once it is there, but
 * only at the next login), as profileLine. An rc file that hangs must not hold up the install: after timeout the shell
 * is killed and env.PATH answers.
 */
function terminalPath({ env = process.env, platform = process.platform, timeout = 5000 } = {}) {
  const fallback = env.PATH ?? '';
  return new Promise(resolve => {
    const child = execFile(env.SHELL || '/bin/sh', [platform === 'darwin' ? '-ilc' : '-ic', 'printf "\\n__DRIVINE_PATH__%s__DRIVINE_PATH__\\n" "$PATH"'], { env },
      (error, stdout) => {
        clearTimeout(timer);
        const found = /__DRIVINE_PATH__(.*)__DRIVINE_PATH__/.exec(stdout ?? '');
        resolve(found ? found[1] : fallback);
      });
    const timer = setTimeout(() => { child.kill('SIGKILL'); resolve(fallback); }, timeout);
  });
}

/**
 * The one line that puts dir on a new terminal's PATH, for the person's shell, and the file it goes in: shown, never
 * written. fish has its own command for it.
 */
function profileLine({ dir, shell = process.env.SHELL || '', platform, home = os.homedir() }) {
  const shown = dir.startsWith(`${home}${path.sep}`) ? `$HOME${dir.slice(home.length)}` : dir;
  const name = path.basename(shell);
  if (name === 'fish') return { file: '~/.config/fish/config.fish', line: `fish_add_path ${shown.replace('$HOME', '~')}` };
  // A Mac's terminal starts a login shell; a Linux one an interactive shell that isn't one, which reads only the rc file.
  const login = platform === 'darwin';
  const file = name === 'zsh' ? (login ? '~/.zprofile' : '~/.zshrc') : name === 'bash' ? (login ? '~/.bash_profile' : '~/.bashrc') : '~/.profile';
  return { file, line: `export PATH="${shown}:$PATH"` };
}

/** What `drivine --version` says, or null where it says nothing. */
function versionOf(binary, { timeout = 10000 } = {}) {
  return new Promise(resolve => {
    execFile(binary, ['--version'], { timeout }, (error, stdout) => {
      const said = (stdout ?? '').trim().split('\n')[0];
      resolve(error || !said ? null : said);
    });
  });
}

/**
 * Where Studio's command is installed, of the targets: the first that is a link Studio made, with where it points.
 * Null when neither is.
 */
function installed(targets) {
  if (!targets) return null;
  for (const file of [targets.system, targets.user]) {
    const state = commandState(file);
    if (state.kind === 'studio') return { file, target: state.target };
  }
  return null;
}

/**
 * What the app menu's item needs: null where the app carries no drivine; else Studio's link that runs this copy's
 * drivine, if one does. A link to another copy's reads as not installed, so the item is Install, whose dialog re-points it.
 */
function menuState({ targets, bundled }) {
  if (!bundled || !targets) return null;
  const found = installed(targets);
  return { installed: found && found.target === bundled ? found.file : null };
}

/**
 * At launch: a link Studio made that points at another Drivine Studio's drivine (the app was moved, or another copy
 * made it) is pointed at this one's, where that needs no password. Answers the link re-pointed, or null.
 */
function repoint({ targets, bundled, platform = process.platform, env = process.env }) {
  const found = installed(targets);
  if (!found || !bundled || found.target === bundled || !writable(path.dirname(found.file))) return null;
  // Not into a copy whose files go away: a disk image, a translocated copy, an AppImage's mount.
  if (locationProblem({ platform, resourcesPath: path.dirname(path.dirname(bundled)), env })) return null;
  // The one it points at is still there: another copy's link, left to it.
  if (fs.existsSync(found.target)) return null;
  linkCommand(found.file, bundled);
  return found.file;
}

module.exports = {
  COMMAND, BUNDLED, bundledCli, locationProblem, installTargets, isStudioTarget, commandState, writable, linkCommand,
  unlinkCommand, onlyAdminChanges, shellQuote, repointQuestion, allUsersLine, forMeLink, removeLine, adminRepoint, adminRemoval, onPath, terminalPath,
  profileLine, versionOf, installed, menuState, repoint,
};
