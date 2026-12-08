import { describe, expect, it } from 'vitest'
import { assetFor, checkSha, expectedSha, outDir } from './fetch-cli.mjs'

describe('the drivine command the app carries (#94)', () => {
  it('is drivine4j\'s asset for macOS arm64 and Linux, and none elsewhere', () => {
    expect(assetFor('darwin', 'arm64')).toBe('drivine-macos-arm64.zip')
    expect(assetFor('linux', 'x64')).toBe('drivine-linux-x64.tar.gz')
    expect(assetFor('linux', 'arm64')).toBe('drivine-linux-arm64.tar.gz')
    expect(assetFor('darwin', 'x64')).toBeNull()
    expect(assetFor('win32', 'x64')).toBeNull()
  })

  it('reads the sha256 published for it', () => {
    const hash = '6bcd5279b84c7edddbfe01715a67e216898349ea08daf4e3fecde2020aad4877'
    expect(expectedSha(`${hash}  drivine-linux-x64.tar.gz\n`, 'drivine-linux-x64.tar.gz')).toBe(hash)
    expect(expectedSha(`${hash} *drivine-linux-x64.tar.gz`, 'drivine-linux-x64.tar.gz')).toBe(hash)
    expect(expectedSha(hash, 'drivine-linux-x64.tar.gz')).toBe(hash)
    expect(expectedSha(`${hash}  drivine-linux-arm64.tar.gz`, 'drivine-linux-x64.tar.gz')).toBeNull()
    expect(expectedSha('not a hash', 'x')).toBeNull()
  })
})

describe('the archive fetched', () => {
  const a = 'a'.repeat(64)
  const b = 'b'.repeat(64)
  it('is carried only where it is the one package.json pins, and drivine4j published', () => {
    expect(() => checkSha({ asset: 'x', actual: a, published: a, pinned: a })).not.toThrow()
    expect(() => checkSha({ asset: 'x', actual: a, published: a, pinned: undefined })).toThrow(/pins no sha256/)
    expect(() => checkSha({ asset: 'x', actual: b, published: b, pinned: a })).toThrow(/published sha256/)
    expect(() => checkSha({ asset: 'x', actual: b, published: a, pinned: a })).toThrow(/is not the one package.json pins/)
  })

  it('has a pin for every asset there is one for', async () => {
    const { readFileSync } = await import('node:fs')
    const { drivineCli } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
    for (const [platform, arch] of [['darwin', 'arm64'], ['linux', 'x64'], ['linux', 'arm64']]) {
      expect(drivineCli.sha256[assetFor(platform, arch)]).toMatch(/^[0-9a-f]{64}$/)
    }
  })
})

describe('which package carries it', () => {
  it('is only a package for the system it was fetched for, never another\'s, as package:all builds several', async () => {
    const { readFileSync } = await import('node:fs')
    const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
    // electron-builder reads build/cli/${os}-${arch}: its own names for the system and arch it packages.
    const from = pkg.build.extraResources.find(r => r.to === 'cli').from
    expect(from).toBe('build/cli/${os}-${arch}')
    const expand = (os, arch) => from.replace('${os}', os).replace('${arch}', arch)
    expect(outDir('darwin', 'arm64')).toMatch(new RegExp(`${expand('mac', 'arm64')}$`))
    expect(outDir('linux', 'x64')).toMatch(new RegExp(`${expand('linux', 'x64')}$`))
    expect(outDir('linux', 'arm64')).toMatch(new RegExp(`${expand('linux', 'arm64')}$`))
    // Each package script fetches for the systems it packages, not this machine's.
    for (const [name, script] of Object.entries(pkg.scripts).filter(([n]) => n.startsWith('package:'))) {
      for (const [flag, platform] of [['--mac', 'darwin'], ['--linux', 'linux']]) {
        if (script.includes(flag)) expect(script, name).toContain(`fetch-cli.mjs ${platform}`)
      }
    }
  })
})
