import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const pkg = JSON.parse(readFileSync('package.json', 'utf8'))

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
