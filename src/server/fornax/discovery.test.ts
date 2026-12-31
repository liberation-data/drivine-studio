import { chmod, mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHash, createHmac } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { agentFor, alive, Challenge, discoveryFile, MAX_BYTES, parseServer, provedSocket, proves, readDiscovery, readServer, RunningServer } from './discovery'

const TOKEN = 'kM3vT0k3n_with-only-base64url-characters01'

/** A server.json as a server writes one, with `extra` fields added. */
const file = (url: string, port: number, pid: number, extra = ''): string =>
  `{"format": 1, "url": "${url}", "port": ${port}, "pid": ${pid}, "version": "0.4.5", "token": "${TOKEN}", "started": "2026-12-18T05:12:09Z"${extra}}`

describe('parseServer', () => {
  it('reads a format 1 file and ignores the fields it does not know', () => {
    const s = parseServer(file('http://127.0.0.1:54154', 54154, 41237, ', "later": {"nested": [1, 2]}, "cluster": null'))!
    expect(s.url).toBe('http://127.0.0.1:54154')
    expect(s.port).toBe(54154)
    expect(s.pid).toBe(41237)
    expect(s.version).toBe('0.4.5')
    expect(s.reveal()).toBe(TOKEN)
    expect(String(s)).not.toContain(TOKEN)
    expect(JSON.stringify(s)).not.toContain(TOKEN)
    expect(parseServer(file('http://127.0.0.1:54154', 54154, 41237, ', "pidStarted": "2026-12-18T05:12:07.412Z"'))).toBeDefined()
    expect(parseServer(file('http://[::1]:8080', 8080, 7))).toBeDefined()
  })

  // fornax-api's ServerDiscoveryTest.anythingButFormat1IsNoServer, case for case.
  const good = file('http://127.0.0.1:54154', 54154, 41237)
  it.each([
    good.replace('"format": 1', '"format": 2'),
    good.replace('"format": 1', '"format": "1"'),
    good.replace('"format": 1', '"format": 1.5'),
    good.replace('"format": 1, ', ''),
    good.replace('"pid": 41237, ', ''),
    good.replace('"pid": 41237', '"pid": "41237"'),
    good.replace('"pid": 41237', '"pid": 0'),
    good.replace(`"token": "${TOKEN}"`, '"token": ""'),
    good.replace(TOKEN, `${TOKEN}\\r\\nX-Other: 1`),
    good.replace(TOKEN, 'two words'),
    good.replace('2026-12-18T05:12:09Z', 'yesterday'),
    file('http://127.0.0.1:54155', 54154, 41237),
    file('http://192.168.1.5:54154', 54154, 41237),
    file('http://example.com:54154', 54154, 41237),
    file('http://localhost:54154', 54154, 41237),
    file('http://LOCALHOST:54154', 54154, 41237),
    file('http://127.0.0.2:54154', 54154, 41237),
    file('http://127.1:54154', 54154, 41237),
    file('http://[0:0:0:0:0:0:0:1]:54154', 54154, 41237),
    file('http://[::ffff:127.0.0.1]:54154', 54154, 41237),
    file('https://127.0.0.1:54154', 54154, 41237),
    file('http://127.0.0.1:54154/v1', 54154, 41237),
    file('http://127.0.0.1:54154?v=1', 54154, 41237),
    file('http://127.0.0.1:54154#v1', 54154, 41237),
    file('http://me@127.0.0.1:54154', 54154, 41237),
    file('http://127.0.0.1:70000', 70000, 41237),
    file('http://127.0.0.1', 80, 41237),
    good.replace('}', ', "pidStarted": "soon"}'),
    good.replace('}', ', "pidStarted": 1734498729}'),
    good.replace('}', ', "pidStarted": null}'),
    '[1]',
    '{',
    '',
    'null',
  ])('is no server for %s', bad => {
    expect(parseServer(bad)).toBeUndefined()
  })
})

describe('Challenge', () => {
  // openai-server.md, "Checking it's your server": the vectors fornax4j's AttestationTest checks.
  const nonce = Buffer.from([...Array(16).keys()])

  it('makes the contract challenge and takes its answer, for the key fxk_test', () => {
    expect(createHash('sha256').update('fxk_test').digest('hex')).toBe('b8cc9f62f66bc25ef9a193f05f6415698a5677af06fb81f9efb0fa55f98c319c')
    const c = Challenge.of('fxk_test', nonce)
    expect(c.nonce).toBe('AAECAwQFBgcICQoLDA0ODw')
    expect(c.header).toBe('AAECAwQFBgcICQoLDA0ODw.YDLHsHeuoVeCMhzX3yG8YehDnNrZrN9SNkYtIvMdydY')
    expect(c.answers('R5BgXi6zCQY19u-cX1EYgpvgBFRrddk4vyTF4GdG9Ls')).toBe(true)
    expect(c.answers('R5BgXi6zCQY19u-cX1EYgpvgBFRrddk4vyTF4GdG9Lt')).toBe(false)
    expect(c.answers('R5BgXi6zCQY19u-cX1EYgpvgBFRrddk4vyTF4GdG9Ls=')).toBe(false)
    expect(c.answers('')).toBe(false)
  })

  it("answers Desk's 0x07 vector with Fornax4j's labels, never Desk's", () => {
    // K is the token's SHA-256, so this vector's K is reached by its MACs directly.
    const K = Buffer.alloc(32, 7)
    const mac = (label: string) => createHmac('sha256', K).update(label + 'AAECAwQFBgcICQoLDA0ODw').digest('base64url')
    expect(`AAECAwQFBgcICQoLDA0ODw.${mac('fornax-challenge.v1.')}`).toBe('AAECAwQFBgcICQoLDA0ODw.kIt4LnPmMg6rs_xlXuyJg0J9FPR6bAeRJtWC2_yyU40')
    expect(mac('fornax-attest.v1.')).toBe('yTq0zDMv9qcDfqYfS70Iw0TuX-Ubpqv78Mb9tiX7Wrk')
    expect(`AAECAwQFBgcICQoLDA0ODw.${mac('desk-challenge.v1.')}`).toBe('AAECAwQFBgcICQoLDA0ODw.zQw3csr8rrxwtjPoKo_8-sc6u8YnQhMmfNBtE2saLyQ')
  })

  it('makes a new nonce of 16 random bytes for each challenge', () => {
    const a = Challenge.of(TOKEN)
    const b = Challenge.of(TOKEN)
    expect(a.nonce).toMatch(/^[A-Za-z0-9_-]{22}$/)
    expect(a.header).toMatch(/^[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{43}$/)
    expect(a.nonce).not.toBe(b.nonce)
  })
})

describe('discoveryFile', () => {
  it('is in hosts/<host>, the host normalised', () => {
    expect(discoveryFile('/srv/fornax', 'box')).toBe('/srv/fornax/hosts/box/server.json')
    expect(discoveryFile('/srv/fornax/', 'box')).toBe('/srv/fornax/hosts/box/server.json')
    expect(discoveryFile('/', 'box')).toBe('/hosts/box/server.json')
    expect(discoveryFile('/srv/fornax', ' Studio-Mac.local')).toBe('/srv/fornax/hosts/studio-mac/server.json')
    expect(discoveryFile('/srv/fornax', '..')).toBe('/srv/fornax/hosts/localhost/server.json')
  })
})

const posix = process.platform !== 'win32'

describe.runIf(posix)('readServer', () => {
  let tmp: string
  beforeEach(async () => {
    tmp = await mkdtemp(join(tmpdir(), 'fornax-'))
    await chmod(tmp, 0o700)
  })
  afterEach(() => rm(tmp, { recursive: true, force: true }))

  const ownerOnly = async (path: string, content: string) => {
    await writeFile(path, content, { mode: 0o600 })
    await chmod(path, 0o600)
    return path
  }

  it('reads a file that is this user alone, in a folder of theirs', async () => {
    const f = await ownerOnly(join(tmp, 'server.json'), file('http://127.0.0.1:1', 1, 1))
    expect(await readServer(f)).toBeDefined()
  })

  it('is no server for a missing file, a folder, a root or a huge file', async () => {
    expect(await readServer(join(tmp, 'server.json'))).toBeUndefined()
    await mkdir(join(tmp, 'dir'))
    expect(await readServer(join(tmp, 'dir'))).toBeUndefined()
    expect(await readServer('/')).toBeUndefined()
    const huge = await ownerOnly(join(tmp, 'huge.json'), file('http://127.0.0.1:1', 1, 1, `, "pad": "${'x'.repeat(MAX_BYTES)}"`))
    expect(await readServer(huge)).toBeUndefined()
  })

  it('is no server for a link, or a file its group or others may read or write', async () => {
    const good = await ownerOnly(join(tmp, 'good.json'), file('http://127.0.0.1:1', 1, 1))
    await symlink(good, join(tmp, 'server.json'))
    expect(await readServer(join(tmp, 'server.json'))).toBeUndefined()
    for (const mode of [0o640, 0o620, 0o604, 0o602]) {
      await chmod(good, mode)
      expect(await readServer(good), mode.toString(8)).toBeUndefined()
    }
    await chmod(good, 0o400)
    expect(await readServer(good), 'read-only for its owner is fine').toBeDefined()
  })

  it('is no server when this user is unknown', async () => {
    const f = await ownerOnly(join(tmp, 'server.json'), file('http://127.0.0.1:1', 1, 1))
    expect(await readServer(f, -1)).toBeUndefined()
  })

  it('is no server for a file of another uid', async () => {
    const f = await ownerOnly(join(tmp, 'server.json'), file('http://127.0.0.1:1', 1, 1))
    expect(await readServer(f, (process.getuid?.() ?? 0) + 1)).toBeUndefined()
  })

  it('is no server in a folder its group or others may write, or reached through one', async () => {
    const data = join(tmp, 'data')
    await mkdir(join(data, 'hosts', 'box'), { recursive: true })
    const f = await ownerOnly(join(data, 'hosts', 'box', 'server.json'), file('http://127.0.0.1:1', 1, 1))
    expect(await readServer(f)).toBeDefined()
    for (const mode of [0o750, 0o755]) {
      await chmod(join(data, 'hosts', 'box'), mode)
      expect(await readServer(f), `the folder ${mode.toString(8)}`).toBeDefined()
    }
    for (const mode of [0o770, 0o707, 0o777, 0o1777]) {
      await chmod(join(data, 'hosts', 'box'), mode)
      expect(await readServer(f), `the folder ${mode.toString(8)}`).toBeUndefined()
    }
    await chmod(join(data, 'hosts', 'box'), 0o700)
    expect(await readServer(join(data, 'hosts', 'box', '..', 'box', 'server.json')), '..').toBeDefined()
    await chmod(join(data, 'hosts'), 0o777)
    expect(await readServer(f), 'a folder on the way others may write').toBeUndefined()
    await chmod(join(data, 'hosts'), 0o1777)
    expect(await readServer(f), 'sticky, it may be passed through').toBeDefined()
    await chmod(join(data, 'hosts'), 0o700)
  })

  it('follows a link of this user on the way to the folder', async () => {
    await mkdir(join(tmp, 'real'))
    await chmod(join(tmp, 'real'), 0o700)
    await ownerOnly(join(tmp, 'real', 'server.json'), file('http://127.0.0.1:1', 1, 1))
    await symlink(join(tmp, 'real'), join(tmp, 'via'))
    expect(await readServer(join(tmp, 'via', 'server.json'))).toBeDefined()
  })

  it('reads a data directory with ".." after a link where the kernel, and so the server, has it', async () => {
    await mkdir(join(tmp, 'a', 'b'), { recursive: true })
    await mkdir(join(tmp, 'a', 'data', 'hosts', 'box'), { recursive: true, mode: 0o700 })
    await ownerOnly(join(tmp, 'a', 'data', 'hosts', 'box', 'server.json'), file('http://127.0.0.1:1', 1, 1))
    await symlink(join(tmp, 'a', 'b'), join(tmp, 'deep'))
    const f = discoveryFile(`${tmp}/deep/../data`, 'box')
    expect(f).toBe(`${tmp}/deep/../data/hosts/box/server.json`)
    expect(await readServer(f)).toBeDefined()
  })

  it('says why a file is missing or not taken, with the chmod that fixes a mode', async () => {
    expect(await readDiscovery(join(tmp, 'server.json')), 'no file').toEqual({ missing: true })
    expect(await readDiscovery(join(tmp, 'hosts', 'box', 'server.json')), 'no folder').toEqual({ missing: true })
    const good = await ownerOnly(join(tmp, 'good.json'), file('http://127.0.0.1:1', 1, 1))
    expect(await readDiscovery(good)).toHaveProperty('server')
    await symlink(good, join(tmp, 'server.json'))
    expect(await readDiscovery(join(tmp, 'server.json'))).toEqual({ refused: expect.stringContaining('symbolic link') })
    await chmod(good, 0o640)
    expect(await readDiscovery(good)).toEqual({ refused: expect.stringContaining(`chmod 600 ${good}`) })
    await chmod(good, 0o600)
    expect(await readDiscovery(good, (process.getuid?.() ?? 0) + 1)).toEqual({ refused: expect.stringContaining('belongs to uid') })
    await mkdir(join(tmp, 'dir'))
    expect(await readDiscovery(join(tmp, 'dir'))).toEqual({ refused: expect.stringContaining("isn't a regular file") })
    await chmod(join(tmp, 'dir'), 0o777)
    expect(await readDiscovery(join(tmp, 'dir', 'server.json'))).toEqual({ refused: expect.stringContaining(`chmod 700 ${await realpath(join(tmp, 'dir'))}`) })
    const huge = await ownerOnly(join(tmp, 'huge.json'), file('http://127.0.0.1:1', 1, 1, `, "pad": "${'x'.repeat(MAX_BYTES)}"`))
    expect(await readDiscovery(huge)).toEqual({ refused: expect.stringContaining(`over ${MAX_BYTES} bytes`) })
    const other = await ownerOnly(join(tmp, 'other.json'), '{"format": 2}')
    expect(await readDiscovery(other)).toEqual({ refused: expect.stringContaining("isn't a server.json") })
  })

  it('gives up on a FIFO in the file place without waiting for a writer', async () => {
    const { execFileSync } = await import('node:child_process')
    const fifo = join(tmp, 'server.json')
    execFileSync('mkfifo', ['-m', '600', fifo])
    const started = Date.now()
    expect(await readServer(fifo, undefined, 500)).toBeUndefined()
    expect(Date.now() - started).toBeLessThan(1_500)
  })
})

describe('alive', () => {
  it('is this process, and not a pid no process has', () => {
    expect(alive(process.pid)).toBe(true)
    expect(alive(2 ** 22 + 12345)).toBe(false)
    expect(alive(1), "another user's live process (EPERM), as init or launchd is").toBe(true)
  })
})

/** A stub on loopback that answers /health as a server holding `token` would, or as `how` says. */
async function stub(token: string, how: 'answers' | 'twice' | 'wrong' | 'none' | 'refuses' | 'hangs' | 'endless' = 'answers'): Promise<{ server: Server; port: number; seen: string[] }> {
  const K = createHash('sha256').update(token).digest()
  const seen: string[] = []
  const server = createServer((req, res) => {
    seen.push(String(req.headers.authorization ?? ''))
    if (how === 'hangs') return
    const challenge = String(req.headers['x-desk-challenge'] ?? '')
    const nonce = challenge.slice(0, 22)
    const answer = createHmac('sha256', K).update('fornax-attest.v1.' + nonce).digest('base64url')
    const ok = createHmac('sha256', K).update('fornax-challenge.v1.' + nonce).digest('base64url') === challenge.slice(23)
    if (ok && how !== 'none') {
      res.setHeader('X-Desk-Attestation', how === 'twice' ? [answer, answer] : how === 'wrong' ? answer.slice(1) + 'A' : answer)
    }
    res.statusCode = how === 'refuses' ? 401 : 200
    if (how === 'endless') {
      const drip = setInterval(() => res.write('x'.repeat(1024)), 10)
      res.on('close', () => clearInterval(drip))
      return
    }
    res.end('{"status":"ok"}')
  })
  await new Promise<void>(done => server.listen(0, '127.0.0.1', done))
  return { server, port: (server.address() as AddressInfo).port, seen }
}

describe('proves', () => {
  const servers: Server[] = []
  afterEach(async () => {
    await Promise.all(servers.splice(0).map(s => new Promise(done => s.close(done))))
  })

  const named = (port: number, pid = process.pid) => new RunningServer(`http://127.0.0.1:${port}`, port, pid, '0.4.11', TOKEN, '2026-12-18T05:12:09Z')

  it('takes a server that answers, and never sends it the token', async () => {
    const s = await stub(TOKEN)
    servers.push(s.server)
    expect(await proves(named(s.port), agentFor())).toBe(true)
    expect(s.seen).toEqual([''])
  })

  it('takes a refusal that answers: a server with API keys', async () => {
    const s = await stub(TOKEN, 'refuses')
    servers.push(s.server)
    expect(await proves(named(s.port), agentFor())).toBe(true)
  })

  it.each(['twice', 'wrong', 'none'] as const)('takes no server whose answer is %s', async how => {
    const s = await stub(TOKEN, how)
    servers.push(s.server)
    expect(await proves(named(s.port), agentFor())).toBe(false)
  })

  it('takes no impostor that holds another token, and never sends it this one', async () => {
    const s = await stub('another-token')
    servers.push(s.server)
    expect(await proves(named(s.port), agentFor())).toBe(false)
    expect(s.seen).toEqual([''])
  })

  it('takes a server once its answer is in, without waiting on a body that never ends', async () => {
    const s = await stub(TOKEN, 'endless')
    servers.push(s.server)
    const agent = agentFor()
    const started = Date.now()
    expect(await proves(named(s.port), agent, 1_000)).toBe(true)
    expect(Date.now() - started).toBeLessThan(900)
    agent.destroy()
    s.server.closeAllConnections()
  })

  it('calls nothing for a dead pid', async () => {
    const s = await stub(TOKEN)
    servers.push(s.server)
    expect(await proves(named(s.port), agentFor(), 2_000, () => false)).toBe(false)
    expect(s.seen).toEqual([])
  })

  it('takes no server that does not answer in time, nor one where nothing listens', async () => {
    const s = await stub(TOKEN, 'hangs')
    servers.push(s.server)
    const started = Date.now()
    expect(await proves(named(s.port), agentFor(), 300)).toBe(false)
    expect(Date.now() - started).toBeLessThan(1_500)
    const closed = await stub(TOKEN)
    await new Promise(done => closed.server.close(done))
    expect(await proves(named(closed.port), agentFor(), 500)).toBe(false)
  })
})

describe('provedSocket', () => {
  const servers: Server[] = []
  afterEach(async () => {
    await Promise.all(servers.splice(0).map(s => new Promise(done => s.close(done))))
  })

  const named = (port: number) => new RunningServer(`http://127.0.0.1:${port}`, port, process.pid, '0.4.11', TOKEN, '2026-12-18T05:12:09Z')

  it.each(['answers', 'refuses'] as const)('gives the connection a server that %s proved on, never sending it the token', async how => {
    const s = await stub(TOKEN, how)
    servers.push(s.server)
    const agent = agentFor()
    const socket = await provedSocket(named(s.port), agent)
    expect(socket).toBeDefined()
    expect(socket!.destroyed).toBe(false)
    expect(s.seen).toEqual([''])
    agent.destroy()
  })

  it.each(['twice', 'wrong', 'none'] as const)('gives none for a server whose answer is %s', async how => {
    const s = await stub(TOKEN, how)
    servers.push(s.server)
    const agent = agentFor()
    expect(await provedSocket(named(s.port), agent)).toBeUndefined()
    agent.destroy()
  })

  it("gives none, within the time, for a proof whose body never ends: the connection isn't free for the request", async () => {
    const s = await stub(TOKEN, 'endless')
    servers.push(s.server)
    const agent = agentFor()
    const started = Date.now()
    expect(await provedSocket(named(s.port), agent, 300)).toBeUndefined()
    expect(Date.now() - started).toBeLessThan(1_500)
    agent.destroy()
    s.server.closeAllConnections()
  })

  it('calls nothing for a dead pid, and gives none for a server that does not answer in time', async () => {
    const s = await stub(TOKEN, 'hangs')
    servers.push(s.server)
    const agent = agentFor()
    expect(await provedSocket(named(s.port), agent, 2_000, () => false)).toBeUndefined()
    expect(s.seen).toEqual([])
    const started = Date.now()
    expect(await provedSocket(named(s.port), agent, 300)).toBeUndefined()
    expect(Date.now() - started).toBeLessThan(1_500)
    agent.destroy()
    s.server.closeAllConnections()
  })
})
