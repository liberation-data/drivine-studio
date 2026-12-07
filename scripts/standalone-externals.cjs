// Leaves Next's standalone build with no symlinks: regular files only, as a Desk host's runtime takes it.
//
//   node scripts/standalone-externals.cjs [.next/standalone]
//
// Turbopack reaches each of the server's external packages (next.config.ts's serverExternalPackages) through an alias
// of its own: a symlink, .next/node_modules/<package>-<16 hex>, to ../../node_modules/<package>, which the server's
// chunks require or import by that name. Node follows a symlink to its real path, so the alias and the package are one
// module: one neo4j-driver Driver, one Drivine registry. This puts the package's own name back in the chunks, where the
// alias was, and removes the alias. Asked from .next/server, the bare name finds the same folder the alias pointed at,
// standalone/node_modules/<package>, so it is still one module, read with the same export conditions.
//
// It refuses (exits 1), before changing anything, where an alias points anywhere else, as a second copy of a package
// would mean; and, after, where a symlink is left in the build: either needs looking at, not packaging.
'use strict'

const fs = require('node:fs')
const path = require('node:path')

const ALIAS = /^(.+)-([0-9a-f]{16})$/
// Every file that can name an alias as text: code, and the manifests and traces beside it.
const TEXT = /\.((c|m)?js|json|map|html|txt)$/

/** Every file and symlink under a folder, symlinks not followed. */
function* walk(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const at = path.join(dir, entry.name)
    if (entry.isDirectory()) yield* walk(at)
    else yield at
  }
}

/** The aliases under .next/node_modules, each with the package it stands for, or why it can't be put back. */
function aliasesIn(standalone) {
  const dir = path.join(standalone, '.next', 'node_modules')
  if (!fs.existsSync(dir)) return []
  const found = []
  for (const link of walk(dir)) {
    const name = path.relative(dir, link).split(path.sep).join('/')
    if (!fs.lstatSync(link).isSymbolicLink()) throw new Error(`${name} in .next/node_modules is not an alias: a symlink is all Turbopack puts there.`)
    const parts = ALIAS.exec(name)
    if (!parts) throw new Error(`${name} in .next/node_modules is not named <package>-<16 hex>, as Turbopack names an alias.`)
    const bare = parts[1]
    const target = path.resolve(path.dirname(link), fs.readlinkSync(link))
    const expected = path.join(standalone, 'node_modules', ...bare.split('/'))
    if (target !== expected) throw new Error(`${name} points to ${target}, not ${expected}: its package's own name would find another copy.`)
    if (!fs.existsSync(expected) || fs.lstatSync(expected).isSymbolicLink() || !fs.statSync(expected).isDirectory()) {
      throw new Error(`${name} points to ${expected}, which is not a folder of the build's own.`)
    }
    found.push({ link, alias: name, bare })
  }
  return found
}

const escaped = text => text.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')

function unalias(standalone) {
  const root = path.resolve(standalone)
  const aliases = aliasesIn(root)
  // Each alias wherever it is spelled, in a quote of any kind, escaped or not, or before a subpath's slash, but never as
  // part of a longer name. The same pattern finds any left after.
  const replacements = aliases.map(a => ({ ...a, pattern: new RegExp(`${escaped(a.alias)}(?![\\w-])`, 'g') }))
  const named = text => replacements.some(({ pattern }) => new RegExp(pattern.source).test(text))
  // The build's own files, never a package's: node_modules holds no name Turbopack made up.
  const files = () => [...walk(root)].filter(file => TEXT.test(file) && !path.relative(root, file).split(path.sep).includes('node_modules'))
  const rewritten = new Set()
  for (const file of replacements.length ? files() : []) {
    const text = fs.readFileSync(file, 'utf8')
    if (!named(text)) continue
    // A trace (.nft.json) lists the files a route reads, by path: an alias's becomes its package's own folder's.
    const next = file.endsWith('.nft.json') ? traced(file, text, aliases, root) : replacements.reduce((t, { pattern, bare }) => t.replace(pattern, bare), text)
    fs.writeFileSync(file, next)
    rewritten.add(file)
  }
  for (const { link } of aliases) fs.unlinkSync(link)
  const aliasDir = path.join(root, '.next', 'node_modules')
  if (fs.existsSync(aliasDir)) fs.rmSync(aliasDir, { recursive: true })

  const left = [...walk(root)].filter(file => fs.lstatSync(file).isSymbolicLink())
  if (left.length) throw new Error(`Symlinks are left in the build: ${left.map(file => path.relative(root, file)).join(', ')}.`)
  const still = files().filter(file => named(fs.readFileSync(file, 'utf8')))
  if (still.length) throw new Error(`An alias is still named in ${still.map(file => path.relative(root, file)).join(', ')}.`)
  return { aliases: aliases.map(({ alias, bare }) => ({ alias, bare })), rewritten: rewritten.size }
}

/** A route's trace with each path into an alias made the same path into its package's own folder, each listed once. */
function traced(file, text, aliases, root) {
  const trace = JSON.parse(text)
  const from = path.dirname(file)
  const real = entry => {
    const at = path.resolve(from, entry)
    for (const { link, bare } of aliases) {
      if (at === link || at.startsWith(link + path.sep)) {
        const into = path.join(root, 'node_modules', ...bare.split('/'), path.relative(link, at))
        return path.relative(from, into).split(path.sep).join('/')
      }
    }
    return entry
  }
  trace.files = [...new Set((trace.files ?? []).map(real))]
  return JSON.stringify(trace)
}

module.exports = { unalias }

if (require.main === module) {
  const standalone = process.argv[2] ?? path.join('.next', 'standalone')
  try {
    const { aliases, rewritten } = unalias(standalone)
    for (const { alias, bare } of aliases) console.log(`${alias} -> ${bare}`)
    console.log(`Standalone build has no symlinks: ${aliases.length} aliases put back by name in ${rewritten} files.`)
  } catch (e) {
    console.error(e instanceof Error ? e.message : String(e))
    process.exit(1)
  }
}
