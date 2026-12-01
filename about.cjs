// about.cjs: what the Mac's About panel says. Apart from main.cjs, which needs Electron, so a test can drive it.
const fs = require('fs');
const path = require('path');

/**
 * The version of the Drivine library the app runs: the one packaged with the standalone server, or, in development,
 * the one installed. Read from the package itself, so it cannot differ from what runs. Null when neither is there.
 */
function drivineVersion(appPath, isDev) {
  const roots = [path.join(appPath, '.next', 'standalone'), appPath];
  for (const root of isDev ? roots.reverse() : roots) {
    try {
      const file = path.join(root, 'node_modules', '@liberation-data', 'drivine', 'package.json');
      return JSON.parse(fs.readFileSync(file, 'utf8')).version;
    } catch {
      // Not in this one.
    }
  }
  return null;
}

/** The About panel's options: the studio's version, and the Drivine library's. */
function aboutOptions(studio, drivine) {
  return {
    applicationName: 'Drivine Studio',
    applicationVersion: studio,
    // Else the Mac puts Electron's build number beside the studio's version.
    version: '',
    credits: drivine ? `Drivine ${drivine}` : '',
  };
}

module.exports = { aboutOptions, drivineVersion };
