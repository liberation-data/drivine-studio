// desk-server.cjs: the studio as a Desk host's workspace. The host runs it with its own Node, in .next/standalone:
//
//   node desk-server.cjs      (cwd .next/standalone, nothing secret in argv or env)
//
// and writes the launch to fd 0 as one JSON line (desk-launch.cjs). Then:
//
// - stdin stays open as the lease: its end means the host has gone, and the studio stops;
// - the studio listens on 127.0.0.1 and the launch's port alone, and only once Next is ready, so the host's first
//   answered probe of GET / is the sign it is up;
// - every request goes through the attestation layer (desk-attest.cjs) before Next sees it;
// - SIGTERM, or the lease's end, stops it within the host's 4 seconds.
//
// The launch is kept on a global, in this process's memory alone (src/server/launch.ts), never in the environment.
// Nothing here logs the secret, the database's password, a token or a cookie.
'use strict'

const http = require('node:http')
const path = require('node:path')
const { onLeaseEnd, readLaunch } = require('./desk-launch.cjs')

const LAUNCH = Symbol.for('drivine-studio.desk-launch')

/** How long a stop may take before the process exits anyway: under the host's 4 seconds before it SIGTERMs. */
const STOP_MS = 3000

const say = message => process.stderr.write(`Drivine Studio: ${message}\n`)

async function main() {
  // The lease is heard from the start: a host that goes while Next is still getting ready stops the studio too.
  let server
  let stopping = false
  const stop = (why, code = 0) => {
    if (stopping) return
    stopping = true
    say(`stopping: ${why}`)
    setTimeout(() => process.exit(code), STOP_MS).unref()
    if (!server) return process.exit(code)
    server.close(() => process.exit(code))
    server.closeIdleConnections()
    // Connections still busy (a stream, a long read) are not waited for past the host's patience.
    setTimeout(() => server.closeAllConnections(), STOP_MS / 2).unref()
  }

  let launch
  try {
    launch = await readLaunch(process.stdin)
  } catch (e) {
    say(`can't start hosted: ${e.message}`)
    process.exit(e.exitCode ?? 2)
  }
  onLeaseEnd(process.stdin, () => stop('the host closed stdin'))
  process.on('SIGTERM', () => stop('SIGTERM'))
  process.on('SIGINT', () => stop('SIGINT'))

  globalThis[LAUNCH] = launch
  process.env.NODE_ENV = 'production'
  process.env.NEXT_TELEMETRY_DISABLED = '1'
  // Not secret: where the studio keeps its connections and queries, which the host gives it, private to it.
  if (launch.dataDir) process.env.DRIVINE_STUDIO_HOME = launch.dataDir
  process.chdir(__dirname)

  const { config } = require(path.join(__dirname, '.next', 'required-server-files.json'))
  process.env.__NEXT_PRIVATE_STANDALONE_CONFIG = JSON.stringify(config)
  const next = require('next')
  const { host, port } = launch.listen
  const app = next({ dir: __dirname, dev: false, conf: config, hostname: host, port, customServer: true })
  await app.prepare()
  if (stopping) return
  const handle = app.getRequestHandler()
  const attest = await require('./desk-attest.cjs').layer(launch)

  server = http.createServer(
    // Requests the server would refuse before the studio's code runs go unanswered, and the host cancels them: keep
    // that set small (desk's README), so the attestation layer refuses them itself, answered.
    { maxHeaderSize: 64 * 1024, requireHostHeader: false },
    (req, res) => {
      const failed = e => {
        say(`a request failed: ${e instanceof Error ? e.message : String(e)}`)
        if (!res.headersSent) res.statusCode = 500
        res.end()
      }
      // The layer may answer at once or later (desk's backend is async): either is taken, and always awaited. Never
      // `if (!attest(req, res))`: a promise is truthy, and the gate would open for every request.
      let asked
      try {
        asked = Promise.resolve(attest(req, res))
      } catch (e) {
        return failed(e)
      }
      asked.then(serve => (serve ? handle(req, res) : undefined)).catch(failed)
    },
  )
  server.on('error', e => {
    say(`can't listen on ${host}:${port}: ${e.message}`)
    process.exit(1)
  })
  server.listen(port, host, () => say(`listening on http://${host}:${port}`))
}

main().catch(e => {
  say(`can't start hosted: ${e instanceof Error ? e.message : String(e)}`)
  process.exit(1)
})
