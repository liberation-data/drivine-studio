// Builds the studio in the browser (#78) into dist-page: static files, for any folder of any site. No Next: the page has
// no server. `node scripts/build-page.mjs [folder]`.
import { createHash } from 'node:crypto'
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const out = process.argv[2] ? resolve(process.argv[2]) : join(root, 'dist-page')
const here = createRequire(join(root, 'package.json'))
const packageDir = name => {
  let dir = dirname(here.resolve(name))
  while (!existsSync(join(dir, 'package.json'))) dir = dirname(dir)
  return dir
}
const versionIn = file => JSON.parse(readFileSync(file, 'utf8')).version
const drivine = join(packageDir('@liberation-data/drivine'))
const version = versionIn(join(root, 'package.json'))

rmSync(out, { recursive: true, force: true })
mkdirSync(out, { recursive: true })
const common = {
  bundle: true, minify: true, format: 'esm', platform: 'browser', target: 'es2022', jsx: 'automatic', absWorkingDir: root, logLevel: 'warning', metafile: true,
  define: {
    'process.env.NODE_ENV': '"production"',
    'process.env.NEXT_PUBLIC_STUDIO_VERSION': JSON.stringify(version),
    'process.env.NEXT_PUBLIC_DRIVINE_VERSION': JSON.stringify(versionIn(join(drivine, 'package.json'))),
  },
}
// Paths from the site's root, as the server serves them, are the page's own files.
const publicFiles = { name: 'public', setup: b => b.onResolve({ filter: /^\/desk\// }, ({ path }) => ({ path: join(root, 'public', path) })) }
const worker = await build({
  ...common, entryPoints: { worker: 'src/page/worker.ts' }, outdir: out, write: false,
  // Drivine's own entry is Node's; each thing the worker takes from it is in its browser entry.
  plugins: [{ name: 'drivine', setup: b => b.onResolve({ filter: /^@liberation-data\/drivine(\/browser\/index\.mjs)?$/ }, () => ({ path: join(drivine, 'browser', 'index.mjs') })) }],
  // Reached on Node alone, where each package loads its Wasm from disk.
  external: ['node:*', 'https://*'],
})
const wasm = {
  'sqlite3.wasm': join(packageDir('@sqlite.org/sqlite-wasm'), 'dist', 'sqlite3.wasm'),
  'drivine-cypher-compiler.wasm': join(packageDir('@liberation-data/drivine-cypher-compiler'), 'drivine-cypher-compiler.wasm'),
}
// In a folder named by what is in it: a page kept by a browser from before finds the worker and the Wasm it was built with, or none.
const digest = createHash('sha256').update(worker.outputFiles[0].contents)
for (const file of Object.values(wasm)) digest.update(readFileSync(file))
const engine = `engine-${digest.digest('hex').slice(0, 12)}`
mkdirSync(join(out, engine))
writeFileSync(join(out, engine, 'worker.js'), worker.outputFiles[0].contents)
for (const [name, file] of Object.entries(wasm)) cpSync(file, join(out, engine, name))
const window = await build({
  ...common, entryPoints: { studio: 'src/page/main.tsx' }, outdir: out, splitting: true, entryNames: '[name]-[hash]', chunkNames: 'chunks/[name]-[hash]', assetNames: 'assets/[name]-[hash]',
  define: { ...common.define, 'process.env.PAGE_ENGINE': JSON.stringify(engine) },
  loader: { '.png': 'file', '.jpg': 'file', '.woff2': 'file' }, plugins: [publicFiles],
})
// What a page has not must not be in what it loads: Node, or another database's client, is a wrong import.
for (const [name, { metafile }] of Object.entries({ window, worker })) {
  const wrong = Object.keys(metafile.inputs).filter(it => /node_modules\/(neo4j-driver|falkordb|oracledb|pg|@redis|@huggingface|next)\//.test(it)
    || (name === 'window' && /node_modules\/@liberation-data\/(drivine|drivine-cypher-compiler)\/|sqlite-wasm/.test(it)))
  if (wrong.length) throw new Error(`The ${name} holds what a page has not: ${wrong.slice(0, 5).join(', ')}`)
}
const lucide = join(root, 'node_modules', 'lucide-static')
cpSync(join(lucide, 'icons'), join(out, 'icons'), { recursive: true })
cpSync(join(lucide, 'tags.json'), join(out, 'icons', 'tags.json'))
cpSync(join(lucide, 'LICENSE'), join(out, 'icons', 'LICENSE'))
cpSync(join(root, 'LICENSE'), join(out, 'LICENSE'))
// The licence and notice of each package the bundles hold, which each asks to have with a copy of it.
const packages = new Set([window, worker].flatMap(({ metafile }) => Object.keys(metafile.inputs)).flatMap(it => it.match(/^.*node_modules\/(?:@[^/]+\/)?[^/]+(?=\/)/)?.[0] ?? []))
const licences = [...packages].sort().map(it => {
  const { name, version, license } = JSON.parse(readFileSync(join(root, it, 'package.json'), 'utf8'))
  const texts = readdirSync(join(root, it)).filter(file => /^(licen[cs]e|notice|copying)(\.(md|txt))?$/i.test(file)).sort()
    .map(file => readFileSync(join(root, it, file), 'utf8').trim())
  // SQLite's Wasm build comes with none: it is under this studio's own, which is here as LICENSE.
  if (!texts.length && license !== 'Apache-2.0') throw new Error(`${name} has no licence to give with the page.`)
  return [`${name} ${version} (${license})`, ...texts].join('\n\n')
})
writeFileSync(join(out, 'THIRD-PARTY-LICENSES.txt'), `${licences.join(`\n\n${'-'.repeat(80)}\n\n`)}\n`)

const built = Object.keys(window.metafile.outputs).map(it => it.split('/').pop())
const [script] = built.filter(it => /^studio-.*\.js$/.test(it))
const [style] = built.filter(it => /^studio-.*\.css$/.test(it))
// Read as text, as the module is TypeScript.
const early = await build({ ...common, stdin: { contents: "export { EARLY_APPEARANCE as default } from './src/studio/appearance'", resolveDir: root, loader: 'ts' }, write: false })
const { default: appearance } = await import(`data:text/javascript;base64,${Buffer.from(early.outputFiles[0].contents).toString('base64')}`)
const csp = [
  `default-src 'none'`,
  // The window compiles no Wasm. The Worker does, and is not under this: a Worker has the policy its own file is served
  // with, and a site of static files serves none. What it asks for is held to the page's own files by the page's tests.
  `script-src 'self' 'sha256-${createHash('sha256').update(appearance).digest('base64')}'`,
  `style-src 'self' 'unsafe-inline'`, `img-src 'self' data: blob:`, `font-src 'self' data:`, `connect-src 'self'`, `worker-src 'self'`, `base-uri 'none'`, `form-action 'none'`,
].join('; ')
writeFileSync(join(out, 'index.html'), `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Drivine Studio</title>
<meta name="description" content="Try Drivine Studio in your browser: Cypher on SQLite, all in this page.">
<link rel="stylesheet" href="./${style}">
<style>body { overflow: hidden; }</style>
<script>${appearance}</script>
</head>
<body>
<div id="root">Drivine Studio is loading. If it stays so, reload the page, or try a newer browser.</div>
<noscript>Drivine Studio needs JavaScript.</noscript>
<script type="module" src="./${script}"></script>
</body>
</html>
`)
writeFileSync(join(out, 'version.json'), `${JSON.stringify({ studio: version, drivine: versionIn(join(drivine, 'package.json')) })}\n`)
console.log(`Built the studio ${version} in the browser into ${out}: ${readdirSync(out).length} files and folders.`)
