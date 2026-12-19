import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { MARKER, packagedBy, parseMarker } from './installed-by-package.cjs'

const pkg = JSON.parse(readFileSync('package.json', 'utf8'))

let root
beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'installed-by-package-')) })
afterEach(() => rmSync(root, { recursive: true, force: true }))

/** An installed app's folder, and a marker naming `prefix` as written by `manager`. */
const installed = ({ manager = 'dnf', prefix } = {}) => {
  const app = join(root, 'opt', 'Drivine Studio')
  mkdirSync(app, { recursive: true })
  const marker = join(root, 'installed-by-package')
  writeFileSync(marker, `manager=${manager}\npackage=drivine-studio\nprefix=${prefix ?? app}\nsetup=https://packages.liberation-data.com\n`)
  return { app, marker, execPath: join(app, 'drivine-studio') }
}

describe('packagedBy', () => {
  it('says a copy the package installed is updated by its manager, with the command', () => {
    const { marker, execPath, app } = installed()
    expect(packagedBy({ platform: 'linux', marker, execPath })).toEqual({
      manager: 'dnf', package: 'drivine-studio', prefix: app, setup: 'https://packages.liberation-data.com',
      command: 'sudo dnf upgrade drivine-studio', message: 'Installed with dnf: update with your package manager.',
    })
    const apt = installed({ manager: 'apt' })
    expect(packagedBy({ platform: 'linux', marker: apt.marker, execPath: apt.execPath })?.command).toMatch(/^sudo apt update && /)
  })

  it('matches the prefix to the app folder by real path, through a link either side', () => {
    const { app, marker, execPath } = installed()
    const link = join(root, 'linked')
    symlinkSync(app, link)
    expect(packagedBy({ platform: 'linux', marker, execPath: join(link, 'drivine-studio') })?.manager).toBe('dnf')
    const viaLink = installed({ prefix: link })
    expect(packagedBy({ platform: 'linux', marker: viaLink.marker, execPath })?.manager).toBe('dnf')
  })

  it('ignores a marker that names another folder: a dev build or an unpacked copy beside the package', () => {
    const { marker } = installed()
    const elsewhere = join(root, 'dev', 'drivine-studio')
    mkdirSync(join(root, 'dev'))
    expect(packagedBy({ platform: 'linux', marker, execPath: elsewhere })).toBeNull()
  })

  it('is null with no marker, off Linux, or with a manager or prefix it does not know', () => {
    const { marker, execPath } = installed()
    expect(packagedBy({ platform: 'linux', marker: join(root, 'none'), execPath })).toBeNull()
    expect(packagedBy({ platform: 'darwin', marker, execPath })).toBeNull()
    const snap = installed({ manager: 'snap' })
    expect(packagedBy({ platform: 'linux', marker: snap.marker, execPath })).toBeNull()
    writeFileSync(marker, 'manager=dnf\npackage=drivine-studio\n')
    expect(packagedBy({ platform: 'linux', marker, execPath })).toBeNull()
    // A name every object has, which isn't a manager either.
    for (const manager of ['constructor', 'toString', '__proto__']) {
      const odd = installed({ manager })
      expect(packagedBy({ platform: 'linux', marker: odd.marker, execPath })).toBeNull()
    }
  })
})

describe('parseMarker', () => {
  it('reads key=value lines, keeping spaces and = inside a value, and skips blanks, comments and stray lines', () => {
    expect(parseMarker('# a comment\n\nmanager = apt\r\nprefix=/opt/Drivine Studio\nsetup=https://x/?a=b\nstray\n=nokey\n'))
      .toEqual({ manager: 'apt', prefix: '/opt/Drivine Studio', setup: 'https://x/?a=b' })
  })
})

// The package repository refuses a package without the marker; CI's Linux build checks it is in both built packages.
describe('the packages carry the marker', () => {
  it('carry this module in the app, for the updater that will require it from main.cjs', () => {
    expect(pkg.build.files).toContain('installed-by-package.cjs')
  })

  for (const [target, manager] of [['deb', 'apt'], ['rpm', 'dnf']]) {
    it(`maps the .${target}'s marker, saying ${manager}, to ${MARKER}`, () => {
      const source = `build/linux/installed-by-package.${target}`
      expect(pkg.build[target].fpm).toContain(`${source}=${MARKER}`)
      // electron-builder installs a Linux app in /opt/<productName>, as the released packages do.
      expect(parseMarker(readFileSync(source, 'utf8'))).toEqual({
        manager, package: pkg.name, prefix: `/opt/${pkg.build.productName}`, setup: 'https://packages.liberation-data.com',
      })
    })
  }
})
