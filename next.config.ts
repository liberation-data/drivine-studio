import type { NextConfig } from 'next'
import { readFileSync } from 'fs'
import path from 'path'

const versionIn = (file: string): string => JSON.parse(readFileSync(path.join(__dirname, file), 'utf8')).version

// Standalone, so the same build runs from `npm start`, inside Electron, and in a container. Traced from
// this directory, so server.js lands at .next/standalone/server.js wherever the checkout sits.
const config: NextConfig = {
  output: 'standalone',
  // The versions About shows, as built.
  env: {
    NEXT_PUBLIC_STUDIO_VERSION: versionIn('package.json'),
    NEXT_PUBLIC_DRIVINE_VERSION: versionIn('node_modules/@liberation-data/drivine/package.json'),
  },
  outputFileTracingRoot: __dirname,
  // Drivine, its compiler (which finds its Wasm beside itself) and the database clients it loads run on the server as
  // Node has them, not bundled.
  serverExternalPackages: [
    '@liberation-data/drivine', '@liberation-data/drivine-cypher-compiler', 'neo4j-driver', 'falkordb', 'oracledb', 'pg', 'pg-cursor', '@huggingface/transformers',
  ],
  // Read from disk by the icon routes, which tracing can't see: the icons' vectors, and Lucide's icons and tags.
  //
  // And onnxruntime-node, which the icons' model runs on: transformers loads it through createRequire, which tracing
  // can't follow, so without this it is left out and the model never loads in a packaged app. Its binding only for
  // the platform and architecture building, as each is tens of megabytes and the app is packaged on the one it's for.
  outputFileTracingIncludes: {
    // Drivine requires its compiler by a name tracing can't follow: its CommonJS entry is left out without this.
    //
    // And desk's backend, which desk-attest.cjs imports beside the app, not from it: tracing never sees that file.
    '/api/**': [
      './node_modules/@liberation-data/drivine-cypher-compiler/**', './node_modules/@js-joda/core/dist/**', './node_modules/@js-joda/core/package.json',
      './node_modules/@liberation-data/desk/package.json', './node_modules/@liberation-data/desk/dist/backend/**',
    ],
    '/api/icons/**': [
      './src/server/icons/icon-vectors.*', './node_modules/lucide-static/icons/*.svg', './node_modules/lucide-static/tags.json',
      './node_modules/onnxruntime-node/package.json', './node_modules/onnxruntime-node/dist/*.js',
      // onnxruntime-node requires onnxruntime-common's CommonJS build; tracing found only the ESM one transformers imports.
      './node_modules/onnxruntime-common/dist/cjs/**',
      `./node_modules/onnxruntime-node/bin/napi-v6/${process.platform}/${process.arch}/*`,
    ],
  },
  // Lucide's fonts, sprite and scripts, which tracing takes with the rest of the package, and nothing reads; and the
  // icons' sources and tests, which it takes with the vectors beside them.
  outputFileTracingExcludes: {
    '/api/icons/**': ['./src/server/icons/*.ts', './node_modules/lucide-static/font/**', './node_modules/lucide-static/dist/**', './node_modules/lucide-static/sprite.svg', './node_modules/lucide-static/icon-nodes.json'],
  },
}

export default config
