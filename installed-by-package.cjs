// installed-by-package.cjs: whether this copy of Studio was installed by a Linux package manager (#239). The .deb and
// the .rpm own /usr/share/drivine-studio/installed-by-package (build/linux/installed-by-package.deb and .rpm), as every
// product in Liberation Data's package repository does. A copy the package installed is updated by apt or dnf, so
// whatever checks for or applies updates asks this first, and never downloads or replaces a packaged app: it says to
// update with the package manager. Studio has no updater yet; this is what one reads.
//
// The marker counts only for the copy it names: its prefix must be the folder this app runs from. A dev build, or an
// unpacked copy, on a machine that also has the package installed is not the packaged app.
const fs = require('fs');
const path = require('path');

/** Where the package puts the marker. */
const MARKER = '/usr/share/drivine-studio/installed-by-package';

/** The command that updates the package with each manager. */
const UPDATE_COMMANDS = {
  apt: 'sudo apt update && sudo apt install --only-upgrade drivine-studio',
  dnf: 'sudo dnf upgrade drivine-studio',
};

/** The marker's key=value lines, as an object. Blank lines, comments and lines with no `=` are skipped. */
function parseMarker(text) {
  const fields = {};
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const at = trimmed.indexOf('=');
    if (at <= 0) continue;
    fields[trimmed.slice(0, at).trim()] = trimmed.slice(at + 1).trim();
  }
  return fields;
}

/** A path with its links followed, or the path as given when it can't be (it no longer exists). */
function real(file, realpath) {
  try {
    return realpath(file);
  } catch {
    return path.resolve(file);
  }
}

/**
 * The package manager that installed this copy of Studio, with what to tell the user, or null when it wasn't installed
 * by one: on macOS or Windows, with no marker, with a marker that names another folder, or with one naming a manager
 * this doesn't know.
 */
function packagedBy({
  platform = process.platform,
  execPath = process.execPath,
  marker = MARKER,
  readFile = file => fs.readFileSync(file, 'utf8'),
  realpath = fs.realpathSync,
} = {}) {
  if (platform !== 'linux') return null;
  let text;
  try {
    text = readFile(marker);
  } catch {
    return null;
  }
  const fields = parseMarker(text);
  // Own keys only: a marker saying manager=constructor names no manager.
  const command = Object.hasOwn(UPDATE_COMMANDS, fields.manager) ? UPDATE_COMMANDS[fields.manager] : undefined;
  if (!command || !fields.prefix) return null;
  if (real(fields.prefix, realpath) !== real(path.dirname(execPath), realpath)) return null;
  return {
    manager: fields.manager,
    package: fields.package,
    prefix: fields.prefix,
    setup: fields.setup,
    command,
    message: `Installed with ${fields.manager}: update with your package manager.`,
  };
}

module.exports = { MARKER, UPDATE_COMMANDS, packagedBy, parseMarker };
