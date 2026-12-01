/*
 * Moves Studio to the latest Drivine release: @liberation-data/drivine; the compiler, which Studio calls directly, at
 * exactly the version that Drivine names; and Studio's own version, so the merged update can be released as it is.
 * Writes package.json, and prints the Drivine version and Studio's as `key=value` lines. Prints nothing where there is
 * nothing to do. The lock file is npm's to write after it (.github/workflows/drivine-update.yml).
 */
import { readFileSync, writeFileSync } from 'fs'
import { pathToFileURL } from 'url'

const DRIVINE = '@liberation-data/drivine'
const COMPILER = '@liberation-data/drivine-cypher-compiler'
const RELEASE = /^(\d+)\.(\d+)\.(\d+)$/

// What the registry says is checked, as it ends up in a branch's name and in package.json: a release, and no pre-release.
const parts = version => {
  const match = RELEASE.exec(version ?? '')
  if (!match) throw new Error(`Not a released version: ${JSON.stringify(version)}`)
  return match.slice(1).map(Number)
}

export const newer = (a, b) => {
  const [x, y] = [parts(a), parts(b)]
  const at = x.findIndex((n, i) => n !== y[i])
  return at >= 0 && x[at] > y[at]
}

/**
 * The package.json moved to a release of Drivine, or null where Studio has it, or a later one. `installed` is the
 * Drivine the lock file has: the range in package.json takes later ones, so it doesn't say.
 */
export function updated(pkg, installed, release) {
  if (!newer(release.version, installed)) return null
  const compiler = release.dependencies?.[COMPILER]
  parts(compiler)
  const [major, minor, patch] = parts(pkg.version)
  return {
    ...pkg,
    version: `${major}.${minor}.${patch + 1}`,
    dependencies: { ...pkg.dependencies, [DRIVINE]: `^${release.version}`, [COMPILER]: compiler },
  }
}

async function main() {
  const answer = await fetch(`https://registry.npmjs.org/${DRIVINE.replace('/', '%2f')}/latest`)
  if (!answer.ok) throw new Error(`npm answered ${answer.status} for ${DRIVINE}`)
  const release = await answer.json()
  const lock = JSON.parse(readFileSync('package-lock.json', 'utf8'))
  const pkg = JSON.parse(readFileSync('package.json', 'utf8'))
  const next = updated(pkg, lock.packages[`node_modules/${DRIVINE}`].version, release)
  if (!next) return
  writeFileSync('package.json', `${JSON.stringify(next, null, 2)}\n`)
  console.log(`drivine=${release.version}\nstudio=${next.version}`)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main()
