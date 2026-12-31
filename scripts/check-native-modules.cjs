// Checks that a packaged Studio app carries, and can load, the native module its server needs, sharp; and that it
// carries no ONNX runtime or model library of its own, as the icons' model is the shared Fornax4j server's (#272): a
// native ONNX runtime would send telemetry unless told not to (#271). Run it under the packaged app's own Electron, as
// its server runs:
//
//   ELECTRON_RUN_AS_NODE=1 <app's executable> scripts/check-native-modules.cjs <app's standalone node_modules>
//
// A module left out of the package, or one built for another platform or architecture, fails here instead of on a
// user's machine.
'use strict'

const fs = require('node:fs')
const path = require('node:path')

const [packaged] = process.argv.slice(2).map(p => p && path.resolve(p))
if (!packaged) {
  console.error('usage: check-native-modules.cjs <packaged standalone node_modules>')
  process.exit(2)
}

function fail(message) {
  console.log(`::error::${message}`)
  process.exit(1)
}

// The app is packaged inside the checkout (dist/), so a module, or a module's dependency, left out of the package still
// resolves upward to the repo's node_modules and loads. Fail on any file loaded from outside the package.
const packagedReal = fs.realpathSync(packaged) + path.sep
function fromPackage(what) {
  const outside = Object.keys(require.cache).filter(file => file !== __filename && !file.startsWith(packagedReal))
  if (outside.length) fail(`${what} loads ${outside.length} files from outside the packaged app, which lacks them: ${outside.slice(0, 3).join(', ')}…`)
}

const target = `${process.platform}/${process.arch}`
console.log(`Checking the native modules for ${target} in ${packaged}`)

const sharp = require(require.resolve('sharp', { paths: [packaged] }))
fromPackage('sharp')
console.log(`sharp ${sharp.versions.sharp}, libvips ${sharp.versions.vips}: loads`)

// Packaged by mistake, as a dependency's dependency the tracing took in: the studio has no use for them now.
for (const name of ['onnxruntime-node', 'onnxruntime-web', 'onnxruntime-common', '@huggingface/transformers']) {
  if (fs.existsSync(path.join(packaged, name))) fail(`${name} is in the packaged app, which embeds through Fornax4j and carries no model runtime`)
}
console.log('no ONNX runtime or model library packaged')
