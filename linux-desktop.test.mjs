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
