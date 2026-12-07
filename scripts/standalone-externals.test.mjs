import { spawnSync } from 'node:child_process'
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const script = join(root, 'scripts', 'standalone-externals.cjs')
const { unalias } = createRequire(import.meta.url)(script)

let dir = null
afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true })
  dir = null
})

const ALIASES = { 'neo4j-driver': 'neo4j-driver-b5eb789ef5f02b78', '@liberation-data/drivine': '@liberation-data/drivine-f607ca87f2065c25' }

/**
 * A standalone build as Turbopack leaves it: each package in node_modules, an alias for it in .next/node_modules, and a
 * chunk that requires the one and imports the other by its alias. Each package says where it was loaded from.
 */
function standalone({ target = name => `node_modules/${name}` } = {}) {
  // Its real path: Node gives a module's file by it, and macOS's temporary folder is behind a symlink.
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'standalone-externals-')))
  for (const [name, alias] of Object.entries(ALIASES)) {
    const at = join(dir, 'node_modules', name)
    mkdirSync(at, { recursive: true })
    writeFileSync(join(at, 'package.json'), JSON.stringify({ name, main: 'index.js' }))
    writeFileSync(join(at, 'index.js'), 'module.exports = { from: __filename }\n')
    const link = join(dir, '.next', 'node_modules', alias)
    mkdirSync(dirname(link), { recursive: true })
    symlinkSync(join(dir, target(name)), link)
  }
  const chunk = join(dir, '.next', 'server', 'chunks', 'route.js')
  mkdirSync(dirname(chunk), { recursive: true })
  writeFileSync(
    chunk,
    `exports.driver = require("${ALIASES['neo4j-driver']}")\n` +
      `exports.drivine = () => import('${ALIASES['@liberation-data/drivine']}')\n` +
      `exports.sub = "${ALIASES['neo4j-driver']}/lib/index.js"\n` +
      `exports.other = "${ALIASES['neo4j-driver']}x"\n` +
      // As JSON inside a string, a quote and a slash escaped.
      `exports.json = "{\\"external\\":\\"${ALIASES['neo4j-driver']}\\",\\"sub\\":\\"${ALIASES['neo4j-driver']}\\/lib\\"}"\n`,
  )
  return { chunk }
}

const symlinksUnder = at => spawnSync('find', [at, '-type', 'l'], { encoding: 'utf8' }).stdout.trim()

describe('standalone-externals', () => {
  it('puts each alias back by its package\'s name and removes it, leaving no symlink', () => {
    const { chunk } = standalone()
    expect(unalias(dir)).toEqual({
      aliases: expect.arrayContaining([
        { alias: ALIASES['neo4j-driver'], bare: 'neo4j-driver' },
        { alias: ALIASES['@liberation-data/drivine'], bare: '@liberation-data/drivine' },
      ]),
      rewritten: 1,
    })
    const text = readFileSync(chunk, 'utf8')
    expect(text).toContain('require("neo4j-driver")')
    expect(text).toContain("import('@liberation-data/drivine')")
    expect(text).toContain('"neo4j-driver/lib/index.js"')
    expect(text).toContain('{\\"external\\":\\"neo4j-driver\\",\\"sub\\":\\"neo4j-driver\\/lib\\"}')
    // A longer name that merely starts with an alias is not one.
    expect(text).toContain(`"${ALIASES['neo4j-driver']}x"`)
    expect(existsSync(join(dir, '.next', 'node_modules'))).toBe(false)
    expect(symlinksUnder(dir)).toBe('')
  })

  it('leaves the chunk loading the one copy in node_modules the alias pointed at', async () => {
    const { chunk } = standalone()
    const require = createRequire(chunk)
    const before = require(chunk)
    const was = before.driver.from
    delete require.cache[chunk]
    unalias(dir)
    const after = require(chunk)
    expect(after.driver.from).toBe(was)
    expect(after.driver.from).toBe(join(dir, 'node_modules', 'neo4j-driver', 'index.js'))
    expect((await after.drivine()).default.from).toBe(join(dir, 'node_modules', '@liberation-data', 'drivine', 'index.js'))
  })

  it('refuses, changing nothing, an alias that points anywhere but its package in node_modules', () => {
    const { chunk } = standalone({ target: name => (name === 'neo4j-driver' ? 'node_modules/@liberation-data/drivine' : `node_modules/${name}`) })
    const text = readFileSync(chunk, 'utf8')
    expect(() => unalias(dir)).toThrow(/neo4j-driver-b5eb789ef5f02b78 points to .*drivine, not .*neo4j-driver: its package's own name would find another copy\./)
    expect(readFileSync(chunk, 'utf8')).toBe(text)
    expect(lstatSync(join(dir, '.next', 'node_modules', ALIASES['neo4j-driver'])).isSymbolicLink()).toBe(true)
  })

  it('points a route\'s trace at each package\'s own files, where it listed them through the alias, and names no alias anywhere', () => {
    standalone()
    const trace = join(dir, '.next', 'server', 'app', 'api', 'x', 'route.js.nft.json')
    mkdirSync(dirname(trace), { recursive: true })
    const files = [
      `../../../../node_modules/${ALIASES['neo4j-driver']}/index.js`,
      `../../../../node_modules/${ALIASES['neo4j-driver']}/package.json`,
      '../../../../../node_modules/neo4j-driver/index.js',
      '../../chunks/route.js',
    ]
    writeFileSync(trace, JSON.stringify({ version: 1, files }))
    writeFileSync(join(dir, '.next', 'manifest.json'), JSON.stringify({ external: ALIASES['@liberation-data/drivine'] }))
    unalias(dir)
    const listed = JSON.parse(readFileSync(trace, 'utf8')).files
    expect(listed).toEqual(['../../../../../node_modules/neo4j-driver/index.js', '../../../../../node_modules/neo4j-driver/package.json', '../../chunks/route.js'])
    for (const entry of listed.slice(0, 2)) expect(existsSync(join(dirname(trace), entry))).toBe(true)
    expect(JSON.parse(readFileSync(join(dir, '.next', 'manifest.json'), 'utf8'))).toEqual({ external: '@liberation-data/drivine' })
  })

  it('refuses a symlink left anywhere else in the build', () => {
    standalone()
    symlinkSync(join(dir, 'node_modules', 'neo4j-driver'), join(dir, 'node_modules', 'linked'))
    expect(() => unalias(dir)).toThrow('Symlinks are left in the build: node_modules/linked.')
  })

  it('does nothing to a build that has no aliases, and exits 0 from the command line', () => {
    dir = mkdtempSync(join(tmpdir(), 'standalone-externals-'))
    mkdirSync(join(dir, '.next', 'server'), { recursive: true })
    expect(unalias(dir)).toEqual({ aliases: [], rewritten: 0 })
    const run = spawnSync(process.execPath, [script, dir], { encoding: 'utf8' })
    expect(run.status).toBe(0)
    expect(run.stdout).toContain('Standalone build has no symlinks: 0 aliases')
  })
})
