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
    '@liberation-data/drivine', '@liberation-data/drivine-cypher-compiler', 'neo4j-driver', 'falkordb', 'oracledb', 'pg', 'pg-cursor',
  ],
  // Read from disk by the icon routes, which tracing can't see: the icons' vectors, and Lucide's icons and tags. (The
  // icons' model is the shared Fornax4j server's, #272: the app carries no model or runtime of its own.)
  outputFileTracingIncludes: {
    // Drivine requires its compiler by a name tracing can't follow: its CommonJS entry is left out without this.
    //
    // And desk's backend, which desk-attest.cjs imports beside the app, not from it: tracing never sees that file.
    '/api/**': [
      './node_modules/@liberation-data/drivine-cypher-compiler/**', './node_modules/@js-joda/core/dist/**', './node_modules/@js-joda/core/package.json',
      './node_modules/@liberation-data/desk/package.json', './node_modules/@liberation-data/desk/dist/backend/**',
    ],
    // The sample graphs (#76): read from disk by the samples route, which tracing can't see.
    '/api/samples': ['./src/server/samples/*/*'],
    '/api/icons/**': [
      './src/server/icons/icon-vectors.*', './node_modules/lucide-static/icons/*.svg', './node_modules/lucide-static/tags.json',
    ],
  },
  // Lucide's fonts, sprite and scripts, which tracing takes with the rest of the package, and nothing reads; and the
  // icons' sources and tests, which it takes with the vectors beside them.
  outputFileTracingExcludes: {
    // The samples' sources, tests and conversion script (#76), which tracing takes with the sample files it reads, and
    // nothing runs: every route has them, as each answers a SampleError (http.ts), and so does /desk/session.
    '/**': ['./src/server/samples/*.ts', './src/app/api/samples/*.ts', './scripts/samples/**'],
    '/api/icons/**': ['./src/server/icons/*.ts', './node_modules/lucide-static/font/**', './node_modules/lucide-static/dist/**', './node_modules/lucide-static/sprite.svg', './node_modules/lucide-static/icon-nodes.json'],
  },
}

export default config
