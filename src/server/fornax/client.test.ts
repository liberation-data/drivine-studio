import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import type { IncomingMessage, Server, ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHash, createHmac } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { FornaxClient, FornaxError, FornaxUnavailable, lineOf } from './client'
import type { Where } from './locations'

describe('lineOf', () => {
  it('is 0.y before 1.0 and the major after, a suffix aside', () => {
    expect(lineOf('0.4.11')).toBe('0.4')
    expect(lineOf('0.10.0')).toBe('0.10')
    expect(lineOf('0.4.12-SNAPSHOT')).toBe('0.4')
    expect(lineOf('1.2.3')).toBe('1')
    expect(lineOf('dev')).toBeUndefined()
  })
})

type Handler = (req: IncomingMessage, res: ServerResponse, body: string) => void

/** A Fornax4j server stand-in on loopback that holds `token` and attests every response, as the real one does. */
async function fornax(token: string, handle: Handler, attests = true) {
  const K = createHash('sha256').update(token).digest()
  const seen: { path: string; authorization: string; first: string; conn: number }[] = []
  // The path of the first request on each connection, and each connection's number: the token may only go on one a
  // /health proof came first on, and each call has a connection of its own.
  const firsts = new WeakMap<object, string>()
  const conns = new WeakMap<object, number>()
  let opened = 0
  const server = createServer((req, res) => {
    if (!firsts.has(req.socket)) firsts.set(req.socket, req.url ?? '')
    if (!conns.has(req.socket)) conns.set(req.socket, ++opened)
    const chunks: Buffer[] = []
    req.on('data', (c: Buffer) => chunks.push(c))
    req.on('end', () => {
      seen.push({ path: req.url ?? '', authorization: String(req.headers.authorization ?? ''), first: firsts.get(req.socket) ?? '', conn: conns.get(req.socket) ?? 0 })
      const challenge = String(req.headers['x-desk-challenge'] ?? '')
      const nonce = challenge.slice(0, 22)
      if (attests && createHmac('sha256', K).update('fornax-challenge.v1.' + nonce).digest('base64url') === challenge.slice(23)) {
        res.setHeader('X-Desk-Attestation', createHmac('sha256', K).update('fornax-attest.v1.' + nonce).digest('base64url'))
      }
      if (req.url === '/health') {
        res.statusCode = 200
        res.end('{"status":"ok"}')
        return
      }
      if (req.headers.authorization !== `Bearer ${token}`) {
        res.statusCode = 401
        res.end('{"error":{"message":"no key"}}')
        return
      }
      handle(req, res, Buffer.concat(chunks).toString('utf8'))
    })
  })
  await new Promise<void>(done => server.listen(0, '127.0.0.1', done))
  return { server, port: (server.address() as AddressInfo).port, seen }
}

const info = (version: string): Handler => (req, res, body) => {
  if (req.url === '/v1/info') {
    res.setHeader('Content-Type', 'application/json')
    res.end(JSON.stringify({ version, line: lineOf(version), plugins: [], installed: 'unknown' }))
    return
  }
  embeddings(req, res, body)
}

const embeddings: Handler = (req, res, body) => {
  if (req.url !== '/v1/embeddings') {
    res.statusCode = 404
    res.end('{"error":{"message":"no such route"}}')
    return
  }
  const { model, input } = JSON.parse(body) as { model: string; input: string[] }
  if (model !== 'all-minilm-l6-v2') {
    res.statusCode = 404
    res.end(JSON.stringify({ error: { message: `no model ${model}` } }))
    return
  }
  // Out of order on purpose: the client puts them back by index.
  const data = input.map((text, index) => ({ object: 'embedding', index, embedding: [text.length, index] })).reverse()
  res.end(JSON.stringify({ object: 'list', data, model }))
}

describe.runIf(process.platform !== 'win32')('FornaxClient', () => {
  let tmp: string
  const servers: Server[] = []
  beforeEach(async () => {
    tmp = await mkdtemp(join(tmpdir(), 'fornax-client-'))
    await chmod(tmp, 0o700)
  })
  afterEach(async () => {
    await Promise.all(servers.splice(0).map(s => new Promise(done => s.close(done))))
    await rm(tmp, { recursive: true, force: true })
  })

  const where = (): Where => ({
    env: { FORNAX_DATA_DIR: tmp },
    platform: process.platform,
    home: () => tmp,
    uid: process.getuid!(),
  })
  const client = () => new FornaxClient({ where, host: 'box', timeout: 1_000, busyFor: 300 })

  /** server.json for a server on `port` holding `token`, as a server writes it. */
  async function discovery(port: number, token: string, version = '0.4.11', pid = process.pid) {
    const dir = join(tmp, 'hosts', 'box')
    await mkdir(dir, { recursive: true, mode: 0o700 })
    await chmod(join(tmp, 'hosts'), 0o700)
    await chmod(dir, 0o700)
    const file = join(dir, 'server.json')
    await writeFile(file, JSON.stringify({ format: 1, url: `http://127.0.0.1:${port}`, port, pid, version, token, started: '2026-12-31T00:00:00Z' }))
    await chmod(file, 0o600)
  }

  async function running(token: string, handle: Handler = info('0.4.11'), attests = true) {
    const f = await fornax(token, handle, attests)
    servers.push(f.server)
    await discovery(f.port, token)
    return f
  }

  it("embeds through a server that proves itself, sending the token only after the proof", async () => {
    const f = await running('token-one')
    const c = client()
    expect(await c.embed('all-minilm-l6-v2', ['kiln', 'furnace'])).toEqual([
      [4, 0],
      [7, 1],
    ])
    expect(f.seen.map(s => [s.path, s.authorization !== '', s.conn])).toEqual([
      ['/health', false, 1],
      ['/v1/info', true, 1],
      ['/health', false, 2],
      ['/v1/embeddings', true, 2],
    ])
    expect(String(await c.server())).not.toContain('token-one')
  })

  it('is unavailable with no server.json, saying so', async () => {
    await expect(client().server()).rejects.toMatchObject({ state: { why: 'none' } })
  })

  it('is unavailable for a stale file whose port nothing holds', async () => {
    const f = await fornax('gone', info('0.4.11'))
    await new Promise(done => f.server.close(done))
    await discovery(f.port, 'gone')
    await expect(client().server()).rejects.toBeInstanceOf(FornaxUnavailable)
  })

  it('never sends the token to a process on the port that cannot prove it holds it', async () => {
    const f = await running('real-token')
    await discovery(f.port, 'what-the-file-says')
    // Its pid is alive, so it is asked again until it is called busy: never sent the token.
    await expect(client().server()).rejects.toMatchObject({ state: { why: 'busy' } })
    expect(f.seen.length).toBeGreaterThan(1)
    expect(f.seen.every(s => s.path === '/health' && s.authorization === '')).toBe(true)
  })

  it('is unavailable for a server of another line, and leaves it running', async () => {
    const f = await running('token', info('0.5.0'))
    await expect(client().server()).rejects.toMatchObject({ state: { why: 'version', version: '0.5.0' } })
    expect(f.seen.map(s => s.path)).toEqual(['/health', '/v1/info'])
  })

  it("takes server.json's version from a server older than /v1/info", async () => {
    await running('token', embeddings)
    expect((await client().server()).version).toBe('0.4.11')
  })

  it("is unavailable when server.json says a version of another line and /v1/info isn't there", async () => {
    const f = await fornax('token', embeddings)
    servers.push(f.server)
    await discovery(f.port, 'token', '0.3.9')
    await expect(client().server()).rejects.toMatchObject({ state: { why: 'version' } })
  })

  it("says the server's own error for a model it can't run", async () => {
    await running('token')
    await expect(client().embed('no-such-model', ['x'])).rejects.toEqual(new FornaxError(404, 'no model no-such-model'))
  })

  it('finds the server again after a restart: a new token, a new port', async () => {
    const first = await running('first')
    const c = client()
    await c.embed('all-minilm-l6-v2', ['a'])
    await new Promise(done => first.server.close(done))
    first.server.closeAllConnections()
    servers.splice(servers.indexOf(first.server), 1)
    await running('second')
    expect(await c.embed('all-minilm-l6-v2', ['abc'])).toEqual([[3, 0]])
  })

  it('drops the server on a 401 and fails that call, then finds it again', async () => {
    let refuse = false
    const f = await running('token', (req, res, body) => {
      if (refuse && req.url === '/v1/embeddings') {
        res.statusCode = 401
        res.end('{"error":{"message":"refused"}}')
        return
      }
      info('0.4.11')(req, res, body)
    })
    const c = client()
    await c.embed('all-minilm-l6-v2', ['a'])
    refuse = true
    await expect(c.embed('all-minilm-l6-v2', ['a'])).rejects.toMatchObject({ status: 401 })
    expect(f.seen.filter(s => s.path === '/v1/embeddings')).toHaveLength(2)
    refuse = false
    await c.embed('all-minilm-l6-v2', ['a'])
    expect(f.seen.filter(s => s.path === '/v1/info'), 'found again after the 401').toHaveLength(2)
  })

  it('drops a reply without the proof, and does not send the request again', async () => {
    let attest = true
    const f = await fornax('token', (req, res, body) => {
      if (!attest) res.removeHeader('X-Desk-Attestation')
      info('0.4.11')(req, res, body)
    })
    servers.push(f.server)
    await discovery(f.port, 'token')
    const c = client()
    await c.embed('all-minilm-l6-v2', ['a'])
    attest = false
    await expect(c.embed('all-minilm-l6-v2', ['a'])).rejects.toBeInstanceOf(FornaxUnavailable)
    expect(f.seen.filter(s => s.path === '/v1/embeddings')).toHaveLength(2)
  })

  it('finishes the calls on their own connections when another gets a 401, and finds the server again for the next', async () => {
    let calls = 0
    const f = await running('token', (req, res, body) => {
      if (req.url === '/v1/embeddings' && ++calls === 1) {
        res.statusCode = 401
        res.end('{"error":{"message":"refused"}}')
        return
      }
      info('0.4.11')(req, res, body)
    })
    const c = client()
    await c.server()
    const [a, b] = await Promise.allSettled([c.embed('all-minilm-l6-v2', ['a']), c.embed('all-minilm-l6-v2', ['bb'])])
    expect(a).toMatchObject({ status: 'rejected', reason: { status: 401 } })
    expect(b).toEqual({ status: 'fulfilled', value: [[2, 0]] })
    expect(await c.embed('all-minilm-l6-v2', ['abc'])).toEqual([[3, 0]])
    expect(f.seen.filter(s => s.path === '/v1/embeddings'), 'none sent again').toHaveLength(3)
    expect(f.seen.filter(s => s.path === '/v1/info'), 'found again after the 401').toHaveLength(2)
  })

  it('gives up on a server that hangs on /v1/info, rather than hold every call', async () => {
    const f = await running('token', (req, res, body) => {
      if (req.url === '/v1/info') return
      info('0.4.11')(req, res, body)
    })
    const started = Date.now()
    await expect(new FornaxClient({ where, host: 'box', timeout: 300 }).server()).rejects.toMatchObject({ state: { why: 'none' } })
    expect(Date.now() - started).toBeLessThan(1_500)
    f.server.closeAllConnections()
  })

  it("says it can't check server.json where this user's uid is unknown", async () => {
    await expect(new FornaxClient({ where: () => ({ ...where(), uid: -1 }), host: 'box' }).server()).rejects.toThrow("can't check a Fornax4j server.json on this system")
  })

  it('refuses vectors it cannot read', async () => {
    await running('token', (req, res, body) => {
      if (req.url === '/v1/embeddings') {
        res.end(JSON.stringify({ data: [{ index: 0, embedding: ['x'] }] }))
        return
      }
      info('0.4.11')(req, res, body)
    })
    await expect(client().embed('all-minilm-l6-v2', ['a'])).rejects.toBeInstanceOf(FornaxError)
  })

  it("is unavailable, saying the config, for a shared-server.properties fornax-api refuses", async () => {
    const config = join(tmp, 'config')
    await mkdir(config, { mode: 0o700 })
    await writeFile(join(config, 'shared-server.properties'), 'data-dir = relative\n')
    await chmod(join(config, 'shared-server.properties'), 0o600)
    const refused = new FornaxClient({ where: () => ({ ...where(), env: {}, machineConfigDir: join(tmp, 'none'), userConfigDir: config }), host: 'box' })
    await expect(refused.server()).rejects.toMatchObject({ state: { why: 'config' } })
  })

  it('is unavailable for a server whose /v1/info fails', async () => {
    await running('token', (req, res, body) => {
      if (req.url === '/v1/info') {
        res.statusCode = 500
        res.end('{"error":{"message":"broken"}}')
        return
      }
      info('0.4.11')(req, res, body)
    })
    await expect(client().server()).rejects.toMatchObject({ state: { why: 'none', detail: "Fornax4j's /v1/info answered 500" } })
  })

  it('refuses a vector count other than the texts, or two vectors for one text', async () => {
    let data: unknown[] = []
    await running('token', (req, res, body) => {
      if (req.url === '/v1/embeddings') {
        res.end(JSON.stringify({ data }))
        return
      }
      info('0.4.11')(req, res, body)
    })
    const c = client()
    data = [{ index: 0, embedding: [1] }]
    await expect(c.embed('all-minilm-l6-v2', ['a', 'b'])).rejects.toThrow('gave 1 vectors for 2 texts')
    data = [{ index: 0, embedding: [1] }, { index: 0, embedding: [2] }]
    await expect(c.embed('all-minilm-l6-v2', ['a', 'b'])).rejects.toThrow("couldn't read")
    data = [{ index: 0, embedding: [1] }, { index: 2, embedding: [2] }]
    await expect(c.embed('all-minilm-l6-v2', ['a', 'b'])).rejects.toThrow("couldn't read")
  })

  it('refuses a vector list with a null in it as vectors it cannot read', async () => {
    await running('token', (req, res, body) => {
      if (req.url === '/v1/embeddings') {
        res.end(JSON.stringify({ data: [null] }))
        return
      }
      info('0.4.11')(req, res, body)
    })
    await expect(client().embed('all-minilm-l6-v2', ['a'])).rejects.toEqual(new FornaxError(200, "all-minilm-l6-v2 gave a vector the studio couldn't read"))
  })

  it('gives up on a server whose /v1/info answer never ends', async () => {
    const f = await running('token', (req, res, body) => {
      if (req.url === '/v1/info') {
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.write('{"version":')
        return
      }
      info('0.4.11')(req, res, body)
    })
    const started = Date.now()
    await expect(new FornaxClient({ where, host: 'box', timeout: 300 }).server()).rejects.toMatchObject({ state: { why: 'none' } })
    expect(Date.now() - started).toBeLessThan(1_500)
    f.server.closeAllConnections()
  })

  it('finds the server again after forget(), letting a call on its way finish on its own connection', async () => {
    const f = await running('token')
    const c = client()
    await c.server()
    const onItsWay = c.embed('all-minilm-l6-v2', ['a'])
    c.forget()
    expect(await onItsWay).toEqual([[1, 0]])
    expect(await c.embed('all-minilm-l6-v2', ['abc'])).toEqual([[3, 0]])
    expect(f.seen.filter(s => s.path === '/v1/info'), 'found again after forget()').toHaveLength(2)
    expect(f.seen.filter(s => s.path === '/v1/embeddings')).toHaveLength(2)
  })

  it("is unavailable, saying so, when the account's home can't be had", async () => {
    const homeless = new FornaxClient({ where: () => ({ ...where(), env: {}, home: () => { throw new Error('no passwd entry') } }), host: 'box' })
    await expect(homeless.server()).rejects.toMatchObject({ state: { why: 'none', detail: "Fornax4j's data directory can't be found: no passwd entry" } })
  })

  it('is unavailable for a /v1/info that answers 200 naming no version, as every server with the route says it', async () => {
    await running('token', (req, res, body) => {
      if (req.url === '/v1/info') {
        res.end('{"line":"0.4"}')
        return
      }
      info('0.4.11')(req, res, body)
    })
    await expect(client().server()).rejects.toMatchObject({ state: { why: 'none', detail: "Fornax4j's /v1/info named no version" } })
  })

  it("takes /v1/info's line over the one the studio would work out from its version", async () => {
    await running('token', (req, res, body) => {
      if (req.url === '/v1/info') {
        res.end('{"version":"0.4.11","line":"0.5"}')
        return
      }
      info('0.4.11')(req, res, body)
    })
    await expect(client().server()).rejects.toMatchObject({ state: { why: 'version', version: '0.4.11' } })
  })

  it("takes a dev server by /v1/info's line, where its version names none", async () => {
    await running('token', (req, res, body) => {
      if (req.url === '/v1/info') {
        res.end('{"version":"dev","line":"0.4"}')
        return
      }
      info('0.4.11')(req, res, body)
    })
    expect((await client().server()).version).toBe('0.4.11')
  })

  it("is unavailable for a dev server whose /v1/info line is null, as a dev build's is", async () => {
    await running('token', (req, res, body) => {
      if (req.url === '/v1/info') {
        res.end('{"version":"dev","line":null}')
        return
      }
      info('0.4.11')(req, res, body)
    })
    await expect(client().server()).rejects.toMatchObject({ state: { why: 'version', version: 'dev' } })
  })

  it('takes vectors without an index in their order', async () => {
    await running('token', (req, res, body) => {
      if (req.url === '/v1/embeddings') {
        res.end(JSON.stringify({ data: [{ embedding: [1] }, { embedding: [2] }] }))
        return
      }
      info('0.4.11')(req, res, body)
    })
    expect(await client().embed('all-minilm-l6-v2', ['a', 'b'])).toEqual([[1], [2]])
  })

  it("says the status for an error without OpenAI's shape", async () => {
    await running('token', (req, res, body) => {
      if (req.url === '/v1/embeddings') {
        res.statusCode = 503
        res.end('busy')
        return
      }
      info('0.4.11')(req, res, body)
    })
    await expect(client().embed('all-minilm-l6-v2', ['a'])).rejects.toEqual(new FornaxError(503, 'Fornax4j answered 503'))
  })

  /** Whether every request with the token went on a connection of its own, right after a /health proof on it. */
  const pinned = (seen: { path: string; authorization: string; conn: number }[]): boolean => {
    const byConn = new Map<number, string[]>()
    for (const s of seen) byConn.set(s.conn, [...(byConn.get(s.conn) ?? []), s.authorization === '' ? s.path : `${s.path}+token`])
    return [...byConn.values()].every(paths => paths[0] === '/health' && paths.slice(1).length <= 1 && paths.slice(1).every(p => p.endsWith('+token')))
  }

  it('makes each call on a connection of its own, the token only after a proof on it, however many run at once', async () => {
    const f = await running('token')
    const c = client()
    const results = await Promise.all(Array.from({ length: 40 }, (_, i) => c.embed('all-minilm-l6-v2', ['x'.repeat(i + 1)])))
    expect(results).toEqual(results.map((_, i) => [[i + 1, 0]]))
    expect(pinned(f.seen), 'one proof, then one request, on each connection').toBe(true)
    expect(f.seen.filter(s => s.path === '/v1/embeddings')).toHaveLength(40)
  })

  it('never sends the token to a process that took the port and cannot prove it, and sends the calls nowhere else', async () => {
    let attest = true
    const f = await fornax('token', (req, res, body) => info('0.4.11')(req, res, body))
    servers.push(f.server)
    await discovery(f.port, 'token')
    f.server.prependListener('request', (_req, res) => {
      if (!attest) {
        const set = res.setHeader.bind(res)
        res.setHeader = (name, value) => (name === 'X-Desk-Attestation' ? res : set(name, value))
      }
    })
    const c = client()
    await c.embed('all-minilm-l6-v2', ['a'])
    attest = false
    const calls = await Promise.allSettled([c.embed('all-minilm-l6-v2', ['b']), c.embed('all-minilm-l6-v2', ['c'])])
    expect(calls.map(r => r.status)).toEqual(['rejected', 'rejected'])
    for (const r of calls) expect((r as PromiseRejectedResult).reason).toBeInstanceOf(FornaxUnavailable)
    expect(f.seen.filter(s => s.authorization !== ''), 'only the first call, and the version check before it').toHaveLength(2)
  })

  it('never sends the token to a server that closes each connection after its proof', async () => {
    const f = await running('token')
    f.server.prependListener('request', (req, res) => {
      if (req.url === '/health') res.setHeader('Connection', 'close')
    })
    await expect(client().server()).rejects.toMatchObject({ state: { why: 'busy' } })
    expect(f.seen.every(s => s.path === '/health' && s.authorization === '')).toBe(true)
  })

  it('finds the server again, once, for a call whose proved connection closed before its request went', async () => {
    let close = false
    const f = await running('token')
    f.server.prependListener('request', (req, res) => {
      if (close && req.url === '/health') {
        close = false
        res.setHeader('Connection', 'close')
      }
    })
    const c = client()
    await c.server()
    close = true
    expect(await c.embed('all-minilm-l6-v2', ['abc'])).toEqual([[3, 0]])
    expect(f.seen.filter(s => s.path === '/v1/embeddings'), 'sent once, after the server was found again').toHaveLength(1)
    expect(pinned(f.seen)).toBe(true)
  })

  it('finds the server again only once for a call whose proved connection closes before its request went each time', async () => {
    let healths = 0
    const f = await running('token')
    f.server.prependListener('request', (req, res) => {
      // The call's proofs (the 2nd and 4th): the version checks after the 1st and 3rd go on as usual.
      if (req.url === '/health' && ++healths % 2 === 0) res.setHeader('Connection', 'close')
    })
    const c = client()
    await c.server()
    await expect(c.embed('all-minilm-l6-v2', ['a'])).rejects.toBeInstanceOf(FornaxUnavailable)
    expect(f.seen.filter(s => s.path === '/v1/embeddings'), 'never sent').toHaveLength(0)
    expect(f.seen.filter(s => s.path === '/v1/info'), 'found again once, not twice').toHaveLength(2)
    expect(healths).toBe(4)
  })

  it('fails, never sends again, a call whose connection was lost once its request was written', async () => {
    const f = await running('token', (req, res, body) => {
      if (req.url === '/v1/embeddings') {
        req.socket.destroy()
        return
      }
      info('0.4.11')(req, res, body)
    })
    await expect(client().embed('all-minilm-l6-v2', ['a'])).rejects.toBeInstanceOf(FornaxUnavailable)
    expect(f.seen.filter(s => s.path === '/v1/embeddings')).toHaveLength(1)
  })

  it('fails, never sends again, a call whose connection was lost in the middle of its reply', async () => {
    const f = await running('token', (req, res, body) => {
      if (req.url === '/v1/embeddings') {
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.write('{"data":', () => req.socket.destroy())
        return
      }
      info('0.4.11')(req, res, body)
    })
    const c = client()
    await expect(c.embed('all-minilm-l6-v2', ['a'])).rejects.toBeInstanceOf(FornaxUnavailable)
    expect(f.seen.filter(s => s.path === '/v1/embeddings')).toHaveLength(1)
    await c.server()
    expect(f.seen.filter(s => s.path === '/v1/info'), 'the server forgotten, and found again').toHaveLength(2)
  })

  it('never takes the old token to the server restarted on a new port, nor sends a call twice, across a restart mid-batch', async () => {
    let started!: () => void
    const going = new Promise<void>(done => (started = done))
    const first = await running('old-token', (req, res, body) => {
      if (req.url === '/v1/embeddings') {
        started()
        return // held: the server dies with it
      }
      info('0.4.11')(req, res, body)
    })
    const c = client()
    await c.server()
    const before = Array.from({ length: 5 }, (_, i) => c.embed('all-minilm-l6-v2', [`b${i}`]))
    before.forEach(p => p.catch(() => undefined))
    await going
    first.server.close()
    first.server.closeAllConnections()
    servers.splice(servers.indexOf(first.server), 1)
    const second = await running('new-token')
    const outcomes = await Promise.allSettled(before)
    // A call the old server had is lost with it, and fails; one it never had found the new server, and went there.
    const lost = outcomes.filter(o => o.status === 'rejected')
    for (const o of lost) expect((o as PromiseRejectedResult).reason).toBeInstanceOf(FornaxUnavailable)
    for (const o of outcomes) if (o.status === 'fulfilled') expect(o.value).toEqual([[2, 0]])
    // Every call the old server had is lost; so is one written as it went, which may have reached it.
    expect(lost.length, 'the old server had these').toBeGreaterThanOrEqual(first.seen.filter(s => s.path === '/v1/embeddings').length)
    expect(lost.length).toBeGreaterThanOrEqual(1)
    const after = await Promise.all(Array.from({ length: 5 }, (_, i) => c.embed('all-minilm-l6-v2', ['x'.repeat(i + 1)])))
    expect(after).toEqual(after.map((_, i) => [[i + 1, 0]]))
    expect(second.seen.every(s => s.authorization !== 'Bearer old-token'), 'the old token never reached the new server').toBe(true)
    expect(second.seen.filter(s => s.path === '/v1/embeddings'), 'none of the calls lost with the old server sent again').toHaveLength(5 + outcomes.length - lost.length)
    expect(pinned(second.seen)).toBe(true)
  })

  it('is unavailable at once, not busy, for a server.json whose pid is dead', async () => {
    const f = await fornax('token', info('0.4.11'))
    servers.push(f.server)
    await discovery(f.port, 'other-token', '0.4.11', 2 ** 22 + 12345)
    const started = Date.now()
    await expect(client().server()).rejects.toMatchObject({ state: { why: 'none', detail: expect.stringContaining("isn't running") } })
    expect(Date.now() - started).toBeLessThan(250)
    expect(f.seen).toEqual([])
  })

  it('joins a live server that proves itself once it is done being busy', async () => {
    // Its first three proofs come back without the answer, as from a server too busy to give one.
    let busy = 3
    const f = await running('token')
    f.server.prependListener('request', (req, res) => {
      if (req.url === '/health' && busy-- > 0) {
        const set = res.setHeader.bind(res)
        res.setHeader = (name, value) => (name === 'X-Desk-Attestation' ? res : set(name, value))
      }
    })
    const c = new FornaxClient({ where, host: 'box', timeout: 1_000, busyFor: 2_000 })
    expect((await c.server()).version).toBe('0.4.11')
    expect(f.seen.filter(s => s.path === '/health')).toHaveLength(4)
    expect(f.seen.filter(s => s.authorization !== '').map(s => s.path)).toEqual(['/v1/info'])
  })

  it("says why a server.json isn't taken, with the chmod that fixes it", async () => {
    const f = await running('token')
    await chmod(join(tmp, 'hosts', 'box', 'server.json'), 0o644)
    await expect(client().server()).rejects.toMatchObject({ state: { why: 'refused', detail: expect.stringContaining('chmod 600') } })
    expect(f.seen).toEqual([])
  })

  it('gives up on an ordinary call that hangs, after its time limit, and never sends it again', async () => {
    const f = await running('token', (req, res, body) => {
      if (req.url === '/v1/embeddings') return
      info('0.4.11')(req, res, body)
    })
    const c = new FornaxClient({ where, host: 'box', timeout: 1_000, callTimeout: 300 })
    await expect(c.embed('all-minilm-l6-v2', ['a'])).rejects.toBeInstanceOf(FornaxUnavailable)
    expect(f.seen.filter(s => s.path === '/v1/embeddings')).toHaveLength(1)
    f.server.closeAllConnections()
  })

  it('asks nothing for no texts', async () => {
    expect(await client().embed('all-minilm-l6-v2', [])).toEqual([])
  })
})
