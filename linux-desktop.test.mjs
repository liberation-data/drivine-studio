import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { describe, expect, it } from 'vitest'

const pkg = JSON.parse(readFileSync('package.json', 'utf8'))
const FpmTarget = createRequire(import.meta.url)('app-builder-lib/out/targets/FpmTarget.js').default

// A Linux desktop puts a running window under the launcher whose .desktop entry's StartupWMClass is the window's class
// (#85). Electron takes the window's class from package.json's desktopName, and electron-builder, with syncDesktopName,
// names the entry and its StartupWMClass after it: one name for all three. CI's Linux build checks the packages and the
// running window's class (linux-build.yml).
describe('the Linux launcher', () => {
  it("names the window's class and the launcher's entry the same, drivine-studio", () => {
    expect(pkg.desktopName).toBe('drivine-studio.desktop')
    expect(pkg.build.linux.syncDesktopName).toBe(true)
  })

  it("is the entry the packages already install, named as the executable, so the icon's name is unchanged", () => {
    // electron-builder's executable name, absent linux.executableName: the package's name.
    expect(pkg.build.linux.executableName ?? pkg.name).toBe(pkg.desktopName.replace(/\.desktop$/, ''))
  })
})

// Another app's .rpm on the same Electron owns the same /usr/lib/.build-id links, to the same build ids, so rpm refuses
// whichever of the two is installed second (#96). The .rpm is built without them; CI's Linux build checks the built .rpm
// owns none (linux-build.yml).
describe('the .rpm', () => {
  const fpm = pkg.build.rpm.fpm

  it('is built with no build-id links', () => {
    const at = fpm.indexOf('--rpm-rpmbuild-define')
    expect(at).toBeGreaterThanOrEqual(0)
    // One argument, space and all: electron-builder hands fpm its arguments without a shell.
    expect(fpm[at + 1]).toBe('_build_id_links none')
  })

  it('takes the define among the options, ahead of its src=dest file mappings', () => {
    expect(fpm.indexOf('--rpm-rpmbuild-define')).toBeLessThan(fpm.findIndex(arg => arg.includes('=')))
  })
})

// Open With (#236): Studio is offered for SQLite files, never made their default app by being installed. On a Mac as
// an alternate viewer (macos-signed.yml checks the Info.plist); on Linux in the launcher's MimeType, under both names
// desktops give the type, with no MIME type of its own, so shared-mime-info's still types *.db (linux-build.yml checks
// the .deb's launcher).
describe('Open With', () => {
  it('offers Studio on a Mac for .db, .sqlite and .sqlite3 files, as an alternate viewer with a document icon of its own', () => {
    // In the Info.plist as written, not by fileAssociations: electron-builder gives those the app's own icon, so a data
    // file would look like the app where Studio is the only app that opens it. macOS draws the document icon instead.
    expect(pkg.build.fileAssociations).toBeUndefined()
    expect(pkg.build.mac.fileAssociations).toBeUndefined()
    expect(pkg.build.mac.extendInfo.CFBundleDocumentTypes).toEqual([
      { CFBundleTypeName: 'SQLite database', CFBundleTypeExtensions: ['db', 'sqlite', 'sqlite3'], CFBundleTypeRole: 'Viewer', LSHandlerRank: 'Alternate', CFBundleTypeIconSystemGenerated: 1 },
    ])
  })

  it("offers Studio on Linux for SQLite's MIME type, under both its names, defining none", () => {
    expect(pkg.build.linux.mimeTypes).toEqual(['application/vnd.sqlite3', 'application/x-sqlite3'])
    expect(pkg.build.linux.fileAssociations).toBeUndefined()
  })
})

// The app links the sound and GBM libraries (libasound.so.2, libgbm.so.1), which a minimal system lacks, and neither
// package asked for them, so on a minimal Ubuntu it didn't start (#262). Fedora's gtk3 happens to pull both in today.
// fpm builds the .rpm with AutoReqProv off, so rpm adds no library either: 0.6.0's .rpm requires only electron-builder's
// list. A depends list replaces that list, so each keeps it whole (app-builder-lib's FpmTarget getDefaultDepends) and
// adds the two.
describe('the packages', () => {
  it("make apt install electron-builder's own list, the sound and the GBM libraries", () => {
    expect(pkg.build.deb.depends).toEqual([
      'libgtk-3-0', 'libnotify4', 'libnss3', 'libxss1', 'libxtst6', 'xdg-utils', 'libatspi2.0-0', 'libuuid1', 'libsecret-1-0',
      'libasound2t64 | libasound2', 'libgbm1',
    ])
  })

  it("make dnf install electron-builder's own list, the sound and the GBM libraries", () => {
    expect(pkg.build.rpm.depends).toEqual([
      'gtk3', 'libnotify', 'nss', 'libXScrnSaver', '(libXtst or libXtst6)', 'xdg-utils', 'at-spi2-core', '(libuuid or libuuid1)',
      'alsa-lib', 'mesa-libgbm',
    ])
  })

  // An electron-builder update may change its own list; then this fails, and the copy above takes the new one.
  it.each(['deb', 'rpm'])("keep the %s list electron-builder would use, whole and first", (target) => {
    const own = FpmTarget.prototype.getDefaultDepends(target)
    expect(own.length).toBeGreaterThan(0)
    expect(pkg.build[target].depends.slice(0, own.length)).toEqual(own)
  })
})
