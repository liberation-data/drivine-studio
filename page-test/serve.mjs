// Serves the built page from a folder of a site, as drivine.org does: `node page-test/serve.mjs <built page> <port>`.
import { readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { join, normalize } from 'node:path'

const [root, port] = [process.argv[2] ?? 'dist-page', Number(process.argv[3] ?? 5311)]
const TYPES = { html: 'text/html; charset=utf-8', js: 'text/javascript', mjs: 'text/javascript', css: 'text/css', wasm: 'application/wasm', svg: 'image/svg+xml', json: 'application/json', png: 'image/png', jpg: 'image/jpeg' }
createServer((request, response) => {
  const path = decodeURIComponent(new URL(request.url, 'http://site').pathname)
  const file = path === '/studio/' ? 'index.html' : path.startsWith('/studio/') ? normalize(path.slice('/studio/'.length)) : ''
  try {
    if (!file || file.startsWith('..')) throw new Error('elsewhere')
    const body = readFileSync(join(root, file))
    response.setHeader('content-type', TYPES[file.split('.').pop()] ?? 'application/octet-stream')
    response.end(body)
  } catch {
    response.statusCode = 404
    response.end()
  }
}).listen(port, '127.0.0.1')
