import { spawn } from 'node:child_process'
import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { existsSync, lstatSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { request } from 'node:http'
import type { IncomingHttpHeaders } from 'node:http'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join, relative, resolve, sep } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import config from '../../next.config'
import { hostToken, newSecret, WORKSPACE } from './fixtures/hosted'

/*
 * The standalone fallback, on the built server: .next/standalone/server.js, started as `npm start`, the desktop app
 * (main.cjs) and a host that sets DESK_* all start it, run on its own and hosted from the environment, exactly as
 * before the launch pipe (desk-server.cjs). Whatever the pipe adds, this path must keep doing what it does today.
 *
 *   npm run build && npm run test:standalone
 *
 * Not in `npm test`, as it needs the build; it skips where there is none, but fails in CI (CI set), which builds first,
 * so that a build that made no server.js is a failure there and not a run of nothing.
 */

const STANDALONE = resolve(__dirname, '../../.next/standalone')
const BUILT = existsSync(join(STANDALONE, 'server.js'))
const SLOW = 60_000

if (!BUILT && process.env.CI) throw new Error(`standaloneServer: ${STANDALONE}/server.js is not there: did npm run build fail?`)
if (!BUILT) console.warn(`standaloneServer: skipped, ${STANDALONE}/server.js is not there: npm run build first`)

const freePort = (): Promise<number> =>
  new Promise((done, fail) => {
    const probe = createServer().once('error', fail)
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address() as { port: number }
      probe.close(() => done(port))
    })
  })

interface Server {
  readonly port: number
  readonly child: ChildProcessWithoutNullStreams
  readonly exited: Promise<{ code: number | null; signal: NodeJS.Signals | null }>
  output(): string
  stop(): Promise<void>
}

/**
 * server.js as main.cjs and a host start it: from its directory, with the environment given and a home of its own, and
 * any arguments for node before it.
 */
async function start(env: Record<string, string>, port?: number, node: readonly string[] = []): Promise<Server> {
  const home = mkdtempSync(join(tmpdir(), 'studio-standalone-'))
  const listen = port ?? await freePort()
  const child = spawn(process.execPath, [...node, 'server.js'], {
    cwd: STANDALONE,
    stdio: 'pipe',
    env: { PATH: process.env.PATH ?? '', HOME: home, DRIVINE_STUDIO_HOME: join(home, 'studio'), NODE_ENV: 'production', NEXT_TELEMETRY_DISABLED: '1', PORT: String(listen), ...env },
  })
  let output = ''
  child.stdout.on('data', (chunk: Buffer) => (output += chunk))
  child.stderr.on('data', (chunk: Buffer) => (output += chunk))
  let gone: string | null = null
  const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>(done =>
    child.on('exit', (code, signal) => {
      gone = `server.js exited ${code ?? signal}`
      done({ code, signal })
    }))
  return {
    port: listen,
    child,
    exited,
    output: () => output,
    stop: async () => {
      if (gone === null) {
        child.kill('SIGKILL')
        await exited
      }
      rmSync(home, { recursive: true, force: true })
    },
  }
}

/** Waits until server.js answers on 127.0.0.1, as main.cjs does, failing as soon as it exits. */
const { waitForServer } = createRequire(import.meta.url)('../../server-start.cjs') as {
  waitForServer(url: string, options: { stopped(): string | null }): Promise<void>
}

async function ready(server: Server): Promise<void> {
  let gone: string | null = null
  void server.exited.then(({ code, signal }) => (gone = `server.js exited ${code ?? signal} before it answered`))
  try {
    await waitForServer(`http://127.0.0.1:${server.port}/`, { stopped: () => gone })
  } catch (e) {
    throw new Error(`${(e as Error).message}:\n${server.output()}`)
  }
}

interface Answer {
  readonly status?: number
  readonly headers: IncomingHttpHeaders
  readonly body: string
  readonly error?: string
}

/** One request, with the Host header as given (fetch can't set it). */
function ask(address: string, port: number, options: { method?: string; path?: string; host?: string; headers?: Record<string, string>; body?: string } = {}): Promise<Answer> {
  const headers: Record<string, string> = { host: options.host ?? `127.0.0.1:${port}`, ...options.headers }
  if (options.body !== undefined) headers['content-length'] = String(Buffer.byteLength(options.body))
  return new Promise(done => {
    const sent = request({ host: address, port, method: options.method ?? 'GET', path: options.path ?? '/', headers, agent: false, timeout: 10_000 }, response => {
      let body = ''
      response.on('data', (chunk: Buffer) => (body += chunk))
      response.on('end', () => done({ status: response.statusCode, headers: response.headers, body }))
    })
    sent.on('timeout', () => sent.destroy(new Error('no answer')))
    sent.on('error', e => done({ headers: {}, body: '', error: (e as NodeJS.ErrnoException).code ?? e.message }))
    sent.end(options.body)
  })
}

/** A challenge as a Desk host sends it, whose MAC needn't be right: what matters is that nothing answers it here. */
const challenge = (): string => `${randomBytes(16).toString('base64url')}.${randomBytes(32).toString('base64url')}`

describe.skipIf(!BUILT)('the built server.js, run on its own', () => {
  let server: Server

  beforeAll(async () => {
    server = await start({ HOSTNAME: '127.0.0.1' })
    await ready(server)
  }, SLOW)

  afterAll(() => server?.stop())

  it('serves the page', async () => {
    expect((await ask('127.0.0.1', server.port)).status).toBe(200)
  })

  it('serves /api with no session, to its own pages', async () => {
    const answer = await ask('127.0.0.1', server.port, { path: '/api/connections' })
    expect(answer.status).toBe(200)
    expect(JSON.parse(answer.body)).toEqual([])
  })

  it('makes a sample graph from the files it carries, and carries none of their sources (#76)', async () => {
    const origin = `http://127.0.0.1:${server.port}`
    const listed = await ask('127.0.0.1', server.port, { path: '/api/samples' })
    expect((JSON.parse(listed.body) as { id: string }[]).map(s => s.id).sort()).toEqual(['kitchen', 'northwind'])
    const made = await ask('127.0.0.1', server.port, { method: 'POST', path: '/api/samples', headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify({ id: 'kitchen' }) })
    expect(made.status, made.body).toBe(200)
    expect(JSON.parse(made.body)).toMatchObject({ connection: { name: 'Kitchen', type: 'SQLITE' }, query: { title: 'Which chef trained whom' } })
    expect(existsSync(join(STANDALONE, 'src', 'server', 'samples', 'index.ts'))).toBe(false)
  }, SLOW)

  it('has no /desk/session to sign in at', async () => {
    const answer = await ask('127.0.0.1', server.port, { method: 'POST', path: '/desk/session', headers: { origin: `http://127.0.0.1:${server.port}`, 'content-type': 'application/json' }, body: '{}' })
    expect(answer.status).toBe(404)
  })

  it('answers no X-Desk-Challenge: it attests nothing', async () => {
    const answer = await ask('127.0.0.1', server.port, { headers: { 'x-desk-challenge': challenge() } })
    expect(answer.status).toBe(200)
    expect(answer.headers['x-desk-attestation']).toBeUndefined()
  })
})

describe.skipIf(!BUILT)('the built server.js, hosted by DESK_* in its environment', () => {
  const secret = newSecret()
  let server: Server
  let origin: string
  let host: string

  beforeAll(async () => {
    const port = await freePort()
    host = `127.0.0.1:${port}`
    origin = `http://${host}`
    server = await start({ DESK_SESSION_SECRET: secret, DESK_WORKSPACE_ID: WORKSPACE, DESK_ORIGIN: origin, HOSTNAME: '127.0.0.1' }, port)
    await ready(server)
  }, SLOW)

  afterAll(() => server?.stop())

  /** A token as the host signs it, for this server's origin. */
  const token = () => hostToken(secret, { o: origin })

  const signIn = (given: string) =>
    ask('127.0.0.1', server.port, { method: 'POST', path: '/desk/session', headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify({ token: given }) })

  it('serves the page with no session', async () => {
    expect((await ask('127.0.0.1', server.port)).status).toBe(200)
  })

  it('refuses /api without the session cookie', async () => {
    expect((await ask('127.0.0.1', server.port, { path: '/api/connections' })).status).toBe(401)
    // And Next's image optimizer, which would fetch an /api path from the studio itself.
    expect((await ask('127.0.0.1', server.port, { path: '/_next/image?url=%2Fapi%2Fconnections&w=64&q=75' })).status).toBe(401)
  })

  it('refuses a Host other than the registered origin\'s', async () => {
    expect((await ask('127.0.0.1', server.port, { host: `localhost:${server.port}` })).status).toBe(403)
    expect((await ask('127.0.0.1', server.port, { host: `evil.example:${server.port}` })).status).toBe(403)
  })

  it('refuses a page of another origin', async () => {
    expect((await ask('127.0.0.1', server.port, { headers: { origin: 'https://evil.example' } })).status).toBe(403)
  })

  it('gives the session cookie for the host\'s token at /desk/session, and /api serves it', async () => {
    const answer = await signIn(token())
    expect(answer.status).toBe(204)
    const cookie = String(answer.headers['set-cookie'])
    expect(cookie).toMatch(/^drivine-studio-session=[^;]+; Path=\/; HttpOnly; SameSite=Strict$/)
    const session = cookie.split(';')[0] as string
    expect((await ask('127.0.0.1', server.port, { path: '/api/connections', headers: { cookie: session } })).status).toBe(200)
  })

  it('takes a token once only, and none signed with another secret', async () => {
    const once = token()
    expect((await signIn(once)).status).toBe(204)
    expect((await signIn(once)).status).toBe(403)
    expect((await signIn(hostToken(newSecret(), { o: origin }))).status).toBe(403)
  })

  it('answers no X-Desk-Challenge: hosted from the environment, it attests nothing, as before', async () => {
    const answer = await ask('127.0.0.1', server.port, { headers: { 'x-desk-challenge': challenge() } })
    expect(answer.status).toBe(200)
    expect(answer.headers['x-desk-attestation']).toBeUndefined()
  })

  it('listens on 127.0.0.1 only', async () => {
    const others = ['::1', ...(process.platform === 'linux' ? ['127.0.0.2'] : [])]
    for (const address of others) expect((await ask(address, server.port)).error, address).toBeDefined()
  })

  it('logs no secret', () => {
    expect(server.output()).not.toContain(secret)
  })
})

describe.skipIf(!BUILT)('the built server.js, hosted by DESK_* set wrong', () => {
  const secret = newSecret()

  it.each([
    ['listening on every interface', { HOSTNAME: '0.0.0.0' }, 0],
    ['on a port other than the origin\'s', { HOSTNAME: '127.0.0.1' }, 1],
    ['half set up', { HOSTNAME: '127.0.0.1', DESK_WORKSPACE_ID: '' }, 0],
  ])('refuses to start %s, saying why but not the secret', async (_, change, offset) => {
    const port = await freePort()
    const server = await start({ DESK_SESSION_SECRET: secret, DESK_WORKSPACE_ID: WORKSPACE, DESK_ORIGIN: `http://127.0.0.1:${port + offset}`, ...change }, port)
    try {
      const exit = await Promise.race([server.exited, new Promise<null>(done => setTimeout(() => done(null), 30_000))])
      expect(exit?.code).toBe(1)
      expect(server.output()).toContain('Drivine Studio can\'t start hosted: ')
      expect(server.output()).not.toContain(secret)
    } finally {
      await server.stop()
    }
  }, SLOW)
})

/*
 * As a Desk host's runtime takes it: regular files only. Turbopack reaches each of the server's external packages
 * through a symlinked alias, which the build puts back by name (scripts/standalone-externals.cjs); each package must
 * still be one module, as neo4j-driver's Driver and Drivine's registry are held once.
 */
describe.skipIf(!BUILT)('the built server.js, as packaged', () => {
  const walk = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap(entry => (entry.isDirectory() ? walk(join(dir, entry.name)) : [join(dir, entry.name)]))
  const external = (config.serverExternalPackages ?? []).map(name => name.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')).join('|')
  const alias = new RegExp(`(${external})-[0-9a-f]{16}(?![\\w-])`)

  it('holds no symlinks, and names none of the aliases it had', () => {
    const files = walk(STANDALONE)
    expect(files.filter(file => lstatSync(file).isSymbolicLink()).map(file => relative(STANDALONE, file))).toEqual([])
    const own = files.filter(file => /\.((c|m)?js|json)$/.test(file) && !relative(STANDALONE, file).split(sep).includes('node_modules'))
    expect(own.filter(file => alias.test(readFileSync(file, 'utf8'))).map(file => relative(STANDALONE, file))).toEqual([])
  })

  it('loads each of neo4j-driver, Drivine and its compiler once, from its own node_modules, hosted, as it connects and runs', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'studio-single-'))
    // Every module file node compiles, as it compiles it: a package loaded twice is two files, or one file twice.
    const probe = join(dir, 'probe.cjs')
    const loaded = join(dir, 'loaded.txt')
    writeFileSync(probe, [
      "const fs = require('node:fs')",
      "const Module = require('node:module')",
      'const compile = Module.prototype._compile',
      'Module.prototype._compile = function (content, filename) {',
      '  if (/[\\\\/](neo4j-driver[\\\\/]lib[\\\\/]index\\.js|@liberation-data[\\\\/]drivine[\\\\/]index\\.js|@liberation-data[\\\\/]drivine-cypher-compiler[\\\\/]index\\.cjs)$/.test(filename)) fs.appendFileSync(process.env.PROBE_OUT, filename + "\\n")',
      '  return compile.call(this, content, filename)',
      '}',
    ].join('\n'))
    const file = join(dir, 'world.db')
    new DatabaseSync(file).close()
    const secret = newSecret()
    const port = await freePort()
    const origin = `http://127.0.0.1:${port}`
    const server = await start({ DESK_SESSION_SECRET: secret, DESK_WORKSPACE_ID: WORKSPACE, DESK_ORIGIN: origin, HOSTNAME: '127.0.0.1', PROBE_OUT: loaded }, port, ['--require', probe])
    try {
      await ready(server)
      const signedIn = await ask('127.0.0.1', port, { method: 'POST', path: '/desk/session', headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify({ token: hostToken(secret, { o: origin }) }) })
      const cookie = String(signedIn.headers['set-cookie']).split(';')[0] as string
      const post = (path: string, body: unknown) =>
        ask('127.0.0.1', port, { method: 'POST', path, headers: { origin, cookie, 'content-type': 'application/json' }, body: JSON.stringify(body) })
      const added = await post('/api/connections', { name: 'World', type: 'SQLITE', host: '', database: file, allowWrites: true })
      const { id } = JSON.parse(added.body) as { id: string }
      expect((await post(`/api/connections/${id}/graph`, {})).status).toBe(200)
      expect((await post('/api/cypher', { connection: id, statement: "CREATE (:Person {name: 'Ada'}) RETURN 1 AS one", writes: true })).status).toBe(200)
      const read = await post('/api/cypher', { connection: id, statement: 'MATCH (p:Person) RETURN p.name AS name' })
      expect(JSON.parse(read.body)).toMatchObject({ rows: [[{ kind: 'value', value: 'Ada' }]] })
      expect((await post('/api/cypher/sql', { connection: id, statement: 'MATCH (p:Person) RETURN p' })).status).toBe(200)
      // Neo4j's driver, as a connection to nothing listening tries it.
      const neo4j = JSON.parse((await post('/api/connections', { name: 'Nothing', type: 'NEO4J', host: '127.0.0.1', port: 1, user: 'neo4j', password: 'x' })).body) as { id: string }
      expect((await post(`/api/connections/${neo4j.id}/test`, {})).status).toBe(502)
      const files = readFileSync(loaded, 'utf8').trim().split('\n')
      expect(files.sort()).toEqual([
        join(STANDALONE, 'node_modules', '@liberation-data', 'drivine', 'index.js'),
        join(STANDALONE, 'node_modules', '@liberation-data', 'drivine-cypher-compiler', 'index.cjs'),
        join(STANDALONE, 'node_modules', 'neo4j-driver', 'lib', 'index.js'),
      ].sort())
    } finally {
      await server.stop()
      rmSync(dir, { recursive: true, force: true })
    }
  }, SLOW)
})
