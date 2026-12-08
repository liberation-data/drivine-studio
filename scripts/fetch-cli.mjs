#!/usr/bin/env node
// Fetches the `drivine` command the desktop app carries (#94) into build/cli/<os>-<arch>/drivine, for electron-builder's
// extraResources (resources/cli/drivine), which reads the folder for the system and arch it packages: a package for
// another system than the one fetched for carries none, never another's binary. It is drivine4j's own release binary, at the version package.json pins (`drivineCli.version`),
// checked against the sha256 package.json pins for it and the .sha256 published beside it: signed and notarized on macOS by drivine4j's release, and not signed
// again here but as electron-builder signs every Mach-O in the app. Nothing is fetched for a system drivine4j has no
// binary for: the app then carries none, and offers no Install drivine Command….
//
//   node scripts/fetch-cli.mjs [platform] [arch]      (default: this machine's)
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')

/** Where the drivine for a system goes: build/cli/${os}-${arch}, in electron-builder's names (mac, linux, win). */
export function outDir(platform, arch) {
  const os = { darwin: 'mac', win32: 'win' }[platform] ?? platform
  return join(ROOT, 'build', 'cli', `${os}-${arch}`)
}

/** drivine4j's release asset for a system, or null where it has none. */
export function assetFor(platform, arch) {
  if (platform === 'darwin' && arch === 'arm64') return 'drivine-macos-arm64.zip'
  if (platform === 'linux' && (arch === 'x64' || arch === 'arm64')) return `drivine-linux-${arch}.tar.gz`
  return null
}

/** The sha256 a .sha256 file gives for asset: its `<hash>  <name>` line, or a bare hash. */
export function expectedSha(text, asset) {
  for (const line of text.split('\n')) {
    const [hash, name] = line.trim().split(/\s+/)
    if (/^[0-9a-f]{64}$/i.test(hash ?? '') && (!name || name.replace(/^\*/, '') === asset)) return hash.toLowerCase()
  }
  return null
}

/**
 * The archive must be the one package.json pins (`drivineCli.sha256`), as well as the one drivine4j published beside it:
 * the pin is what was reviewed, so a release changed after it is refused rather than carried.
 */
export function checkSha({ asset, actual, published, pinned }) {
  if (!pinned) throw new Error(`package.json pins no sha256 for ${asset} (drivineCli.sha256): add the one drivine4j published.`)
  if (published !== pinned) throw new Error(`drivine4j's published sha256 for ${asset} (${published}) is not the one package.json pins (${pinned}).`)
  if (actual !== pinned) throw new Error(`${asset} is not the one package.json pins: sha256 ${actual}, expected ${pinned}.`)
}

async function download(url) {
  const response = await fetch(url, { redirect: 'follow' })
  if (!response.ok) throw new Error(`${url}: ${response.status} ${response.statusText}`)
  return Buffer.from(await response.arrayBuffer())
}

async function main() {
  const [platform = process.platform, arch = process.arch] = process.argv.slice(2)
  const { drivineCli } = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'))
  const version = drivineCli?.version
  if (!version) throw new Error('package.json has no drivineCli.version: the drivine command the app carries.')
  const asset = assetFor(platform, arch)
  const OUT = outDir(platform, arch)
  rmSync(OUT, { recursive: true, force: true })
  if (!asset) {
    console.log(`fetch-cli: drivine4j has no drivine for ${platform} ${arch}: the app carries none.`)
    return
  }
  const base = `https://github.com/liberation-data/drivine4j/releases/download/v${version}`
  const [archive, sums] = await Promise.all([download(`${base}/${asset}`), download(`${base}/${asset}.sha256`)])
  const expected = expectedSha(sums.toString('utf8'), asset)
  const actual = createHash('sha256').update(archive).digest('hex')
  if (!expected) throw new Error(`${asset}.sha256 gives no sha256 for ${asset}.`)
  checkSha({ asset, actual, published: expected, pinned: drivineCli.sha256?.[asset] })
  const work = mkdtempSync(join(tmpdir(), 'drivine-cli-'))
  try {
    const file = join(work, asset)
    writeFileSync(file, archive)
    mkdirSync(OUT, { recursive: true })
    // ditto keeps a Mac binary's signature and its extended attributes as they were zipped.
    if (asset.endsWith('.zip')) execFileSync(platform === 'darwin' && process.platform === 'darwin' ? 'ditto' : 'unzip', platform === 'darwin' && process.platform === 'darwin' ? ['-x', '-k', file, OUT] : ['-q', file, '-d', OUT])
    else execFileSync('tar', ['-xzf', file, '-C', OUT, 'drivine'])
    const binary = join(OUT, 'drivine')
    if (!existsSync(binary)) throw new Error(`${asset} has no drivine at its top.`)
    chmodSync(binary, 0o755)
    console.log(`fetch-cli: drivine ${version} for ${platform} ${arch} (sha256 ${actual.slice(0, 12)}…) in build/cli/${basename(OUT)}/drivine.`)
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch(error => {
    console.error(`fetch-cli: ${error.message}`)
    process.exit(1)
  })
}
