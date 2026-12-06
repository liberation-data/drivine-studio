import { createHmac, randomBytes } from 'node:crypto'
import { createServer, request as httpRequest } from 'node:http'
import type { IncomingMessage, OutgoingHttpHeaders, Server, ServerResponse } from 'node:http'
import { connect } from 'node:net'
import type { AddressInfo } from 'node:net'
import { createRequire } from 'node:module'
import { afterEach, describe, expect, it } from 'vitest'

/*
 * desk-attest.cjs, the attestation layer desk-server.cjs puts in front of Next, against desk's README ("A hosted app's
 * backend"): its test vector and the five checks it asks of every backend, then what the studio needs besides. Each
 * request goes over a real socket to a real Node server, as the host's would, so Node's own header handling (repeats
 * joined or dropped, writeHead's merge) is what's tested.
 */

const require = createRequire(import.meta.url)

interface Launch {
  readonly schema: 1
  readonly deskSession: { readonly secret: string; readonly workspace: string; readonly origin: string }
  readonly listen: { readonly host: string; readonly port: number }
}
type Gate = (req: IncomingMessage, res: ServerResponse) => Promise<boolean>
interface DeskAttest {
  readonly CHALLENGE_HEADER: string
  readonly ATTESTATION_HEADER: string
  answerChallenge(secret: string, challenge: string | readonly string[] | undefined): Promise<string | undefined>
  layer(launch: Launch, options?: { localhost?: boolean }): Promise<Gate>
}

const attest = require('../../desk-attest.cjs') as DeskAttest

// desk's README, "Test vector".
const VECTOR = {
  secret: 'BwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwc',
  nonce: 'AAECAwQFBgcICQoLDA0ODw',
  challenge: 'AAECAwQFBgcICQoLDA0ODw.zQw3csr8rrxwtjPoKo_8-sc6u8YnQhMmfNBtE2saLyQ',
  answer: 'i9qQf_yXB0RtVttuXfjE1AiDBdYA39vQ2ZnLazHi2pM',
}

const launchFor = (port: number, secret: string = VECTOR.secret): Launch => ({
  schema: 1,
  deskSession: { secret, workspace: 'drivine-studio', origin: `http://127.0.0.1:${port}` },
  listen: { host: '127.0.0.1', port },
})

/** Next, as the gate's caller hands it the request: here, whatever a test makes of the response. */
type Next = (req: IncomingMessage, res: ServerResponse) => void

let server: Server | undefined
let served: Array<boolean> = []

/** A server on a free port that runs the gate, then `next` where the gate lets the request through, as desk-server.cjs does. */
async function studio(next: Next = (_, res) => res.end('page'), options?: { localhost?: boolean }): Promise<number> {
  served = []
  let gate: Gate | undefined
  server = createServer({ requireHostHeader: false }, (req, res) => {
    void gate!(req, res).then(serve => {
      served.push(serve)
      if (serve) next(req, res)
    })
  })
  await new Promise<void>(done => server!.listen(0, '127.0.0.1', done))
  const port = (server.address() as AddressInfo).port
  gate = await attest.layer(launchFor(port), options)
  return port
}

afterEach(async () => {
  server?.closeAllConnections()
  if (server) await new Promise(done => server!.close(done))
  server = undefined
})

interface Answer {
  readonly status: number
  /** Every value of the attestation header in the response, as it came over the wire. */
  readonly attestations: string[]
  readonly cacheControl: string[]
  readonly body: string
}

/** A request as the host sends one: to 127.0.0.1:<port>, with the headers given (an array value is sent as repeats). */
function send(port: number, { method = 'GET', path = '/', headers = {} }: { method?: string; path?: string; headers?: OutgoingHttpHeaders } = {}): Promise<Answer> {
  return new Promise((done, failed) => {
    const req = httpRequest({ host: '127.0.0.1', port, method, path, headers: { Host: `127.0.0.1:${port}`, ...headers } }, res => {
      let body = ''
      res.setEncoding('utf8')
      res.on('data', chunk => (body += chunk))
      res.on('end', () => {
        const all = (name: string) => res.rawHeaders.filter((_, i) => i % 2 === 1 && res.rawHeaders[i - 1]!.toLowerCase() === name)
        done({ status: res.statusCode ?? 0, attestations: all('x-desk-attestation'), cacheControl: all('cache-control'), body })
      })
    })
    req.on('error', failed)
    req.end()
  })
}

/** A challenge the host would send under `secret`, with a fresh nonce, and the answer it expects. */
function challengeFor(secret: string): { challenge: string; answer: string } {
  const key = Buffer.from(secret, 'base64url')
  const nonce = randomBytes(16).toString('base64url')
  return {
    challenge: `${nonce}.${createHmac('sha256', key).update(`desk-challenge.v1.${nonce}`).digest('base64url')}`,
    answer: createHmac('sha256', key).update(`desk-attest.v1.${nonce}`).digest('base64url'),
  }
}

describe("desk's README: what every backend's tests check", () => {
  it('answers the vector challenge with exactly the vector answer', async () => {
    const port = await studio()
    const answer = await send(port, { headers: { 'X-Desk-Challenge': VECTOR.challenge } })
    expect(answer.status).toBe(200)
    expect(answer.attestations).toEqual([VECTOR.answer])
    expect(served).toEqual([true])
  })

  it("gives no answer when the challenge's mac is wrong, and serves the request as if unchallenged", async () => {
    const port = await studio()
    const wrong = `${VECTOR.nonce}.${'A'.repeat(43)}`
    const answer = await send(port, { headers: { 'X-Desk-Challenge': wrong } })
    expect(answer.status).toBe(200)
    expect(answer.body).toBe('page')
    expect(answer.attestations).toEqual([])
  })

  it('gives no answer when the answer is offered as a challenge', async () => {
    const port = await studio()
    const answer = await send(port, { headers: { 'X-Desk-Challenge': `${VECTOR.nonce}.${VECTOR.answer}` } })
    expect(answer.attestations).toEqual([])
  })

  it('gives no answer when two challenge headers are sent, both good', async () => {
    const port = await studio()
    const answer = await send(port, { headers: { 'X-Desk-Challenge': [VECTOR.challenge, VECTOR.challenge] } })
    expect(answer.status).toBe(200)
    expect(answer.attestations).toEqual([])
  })

  it('gives no answer when the Host check fails, and refuses the request, answered and ended', async () => {
    const port = await studio()
    for (const host of [`localhost:${port}`, `127.0.0.1:${port + 1}`, '127.0.0.1', 'evil.example', `attacker.example:${port}`]) {
      const answer = await send(port, { headers: { Host: host, 'X-Desk-Challenge': VECTOR.challenge } })
      expect(answer.status, host).toBe(403)
      expect(answer.attestations, host).toEqual([])
    }
    expect(served).toEqual([false, false, false, false, false])
  })

  it('gives no answer when the Origin check fails, and refuses the request, answered and ended', async () => {
    const port = await studio()
    for (const method of ['POST', 'PUT', 'DELETE', 'PATCH']) {
      const answer = await send(port, { method, headers: { Origin: 'http://evil.example', 'X-Desk-Challenge': VECTOR.challenge } })
      expect(answer.status, method).toBe(403)
      expect(answer.attestations, method).toEqual([])
    }
    expect(served).toEqual([false, false, false, false])
  })
})

describe('the layer', () => {
  it('refuses a request with no Host header, or two', async () => {
    const port = await studio()
    // Written by hand, as Node's client sends neither. Node's server keeps only the first of two Host lines in
    // req.headers; the layer reads every one. Written, not ended: as a host's client, it waits for the answer, which
    // the server closes. Ended at once, Node's server drops a response still awaiting desk's Web Crypto MAC.
    const raw = (head: string) => new Promise<string>((done, failed) => {
      const socket = connect(port, '127.0.0.1', () => socket.write(`GET / HTTP/1.1\r\n${head}Connection: close\r\n\r\n`))
      let text = ''
      socket.setEncoding('utf8').on('data', chunk => (text += chunk)).on('end', () => done(text)).on('error', failed)
    })
    expect(await raw(`Host: 127.0.0.1:${port}\r\nHost: evil.example\r\nX-Desk-Challenge: ${VECTOR.challenge}\r\n`)).toMatch(/^HTTP\/1\.1 403 (?![\s\S]*x-desk-attestation)/i)
    expect(await raw(`X-Desk-Challenge: ${VECTOR.challenge}\r\n`)).toMatch(/^HTTP\/1\.1 403 (?![\s\S]*x-desk-attestation)/i)
    expect(await raw(`Host: 127.0.0.1:${port}\r\nX-Desk-Challenge: ${VECTOR.challenge}\r\n`)).toMatch(new RegExp(`^HTTP/1\\.1 200 [\\s\\S]*X-Desk-Attestation: ${VECTOR.answer}`))
    expect(served).toEqual([false, false, true])
  })

  it('refuses an unsafe request with two Origin lines, even where one or both are its own', async () => {
    const port = await studio()
    const own = `http://127.0.0.1:${port}`
    for (const origins of [[own, 'http://evil.example'], ['http://evil.example', own], [own, own]]) {
      const answer = await send(port, { method: 'POST', headers: { Origin: origins, 'X-Desk-Challenge': VECTOR.challenge } })
      expect(answer.status, origins.join(' + ')).toBe(403)
      expect(answer.attestations, origins.join(' + ')).toEqual([])
    }
    expect(served).toEqual([false, false, false])
  })

  it("serves the studio's own Origin, any method, and answers it", async () => {
    const port = await studio()
    const { challenge, answer } = challengeFor(VECTOR.secret)
    const posted = await send(port, { method: 'POST', headers: { Origin: `http://127.0.0.1:${port}`, 'X-Desk-Challenge': challenge } })
    expect(posted.status).toBe(200)
    expect(posted.attestations).toEqual([answer])
  })

  it('lets a GET, HEAD or OPTIONS with a foreign Origin past the Origin check, answered', async () => {
    const port = await studio()
    for (const method of ['GET', 'HEAD', 'OPTIONS']) {
      const { challenge, answer } = challengeFor(VECTOR.secret)
      const passed = await send(port, { method, headers: { Origin: 'http://evil.example', 'X-Desk-Challenge': challenge } })
      expect(passed.status, method).toBe(200)
      expect(passed.attestations, method).toEqual([answer])
    }
  })

  it('serves localhost:<port> only where told the studio serves that name', async () => {
    const port = await studio(undefined, { localhost: true })
    const answer = await send(port, { headers: { Host: `localhost:${port}`, 'X-Desk-Challenge': VECTOR.challenge } })
    expect(answer.status).toBe(200)
    // A host name's case is not significant (RFC 9110), and some clients keep what the user typed.
    const shouted = await send(port, { headers: { Host: `LocalHost:${port}`, 'X-Desk-Challenge': VECTOR.challenge } })
    expect(shouted.status).toBe(200)
    expect(shouted.attestations).toEqual([VECTOR.answer])
  })

  it("takes localhost:<port>'s Origin as its own for an unsafe request only where told the studio serves that name", async () => {
    const port = await studio(undefined, { localhost: true })
    const posted = await send(port, { method: 'POST', headers: { Origin: `http://localhost:${port}`, 'X-Desk-Challenge': VECTOR.challenge } })
    expect(posted.status).toBe(200)
    expect(posted.attestations).toEqual([VECTOR.answer])
    server!.closeAllConnections()
    await new Promise(done => server!.close(done))
    const plain = await studio()
    const refused = await send(plain, { method: 'POST', headers: { Origin: `http://localhost:${plain}`, 'X-Desk-Challenge': VECTOR.challenge } })
    expect(refused.status).toBe(403)
  })

  it('sets Cache-Control: no-store on an attested response, and leaves an unchallenged one to Next', async () => {
    const port = await studio((_, res) => {
      res.setHeader('Cache-Control', 'public, max-age=31536000, immutable')
      res.end('page')
    })
    const answered = await send(port, { headers: { 'X-Desk-Challenge': VECTOR.challenge } })
    expect(answered.cacheControl).toEqual(['no-store'])
    const unchallenged = await send(port)
    expect(unchallenged.cacheControl).toEqual(['public, max-age=31536000, immutable'])
  })

  it('keeps the answer on every response, whatever Next sets, removes or writes after the gate', async () => {
    const nexts: Record<string, Next> = {
      // Next's own errors and redirects: headers set progressively, then writeHead with more.
      '/error': (_, res) => {
        res.setHeader('Cache-Control', 'private, no-cache')
        res.writeHead(500, { 'Content-Type': 'text/html', 'Cache-Control': 'public', 'X-Desk-Attestation': 'forged' })
        res.end('boom')
      },
      '/redirect': (_, res) => {
        res.writeHead(307, ['Location', '/elsewhere', 'X-Desk-Attestation', 'forged', 'Cache-Control', 'max-age=60'])
        res.end()
      },
      '/not-modified': (_, res) => {
        res.statusCode = 304
        res.removeHeader('X-Desk-Attestation')
        res.removeHeader('Cache-Control')
        res.end()
      },
      '/stream': (_, res) => {
        res.appendHeader('Cache-Control', 'max-age=1')
        res.appendHeader('X-Desk-Attestation', 'forged')
        res.setHeaders(new Map([['cache-control', 's-maxage=1'], ['x-desk-attestation', 'forged']]))
        res.flushHeaders()
        res.write('a')
        setTimeout(() => res.end('b'), 5)
      },
    }
    const port = await studio((req, res) => nexts[req.url!]!(req, res))
    for (const [path, status] of [['/error', 500], ['/redirect', 307], ['/not-modified', 304], ['/stream', 200]] as const) {
      const { challenge, answer } = challengeFor(VECTOR.secret)
      const got = await send(port, { path, headers: { 'X-Desk-Challenge': challenge } })
      expect(got.status, path).toBe(status)
      expect(got.attestations, path).toEqual([answer])
      expect(got.cacheControl, path).toEqual(['no-store'])
    }
  })

  it('leaves the rest of what Next writes alone', async () => {
    const port = await studio((_, res) => {
      res.setHeader('X-Other', 'one')
      res.removeHeader('X-Other')
      res.appendHeader('X-Kept', 'a')
      res.writeHead(201, { 'X-Kept-Too': 'b' })
      res.end()
    })
    const got = await new Promise<IncomingMessage>(done => {
      httpRequest({ host: '127.0.0.1', port, headers: { 'X-Desk-Challenge': VECTOR.challenge } }, res => {
        res.resume()
        done(res)
      }).end()
    })
    expect(got.statusCode).toBe(201)
    expect(got.headers['x-other']).toBeUndefined()
    expect(got.headers['x-kept']).toBe('a')
    expect(got.headers['x-kept-too']).toBe('b')
  })

  it("answers as desk's backend does, which it takes its checks from", async () => {
    const desk = await import('@liberation-data/desk/backend')
    const other = randomBytes(32).toString('base64url')
    const { challenge } = challengeFor(other)
    for (const [secret, given] of [[VECTOR.secret, VECTOR.challenge], [other, challenge], [other, VECTOR.challenge], [VECTOR.secret, `${VECTOR.nonce}.${'A'.repeat(43)}`]] as const) {
      expect(await attest.answerChallenge(secret, given)).toBe(await desk.answerChallenge(secret, given))
    }
  })

  it("answers nothing for a challenge that isn't <22-character nonce>.<43-character mac>", async () => {
    const [nonce, given] = VECTOR.challenge.split('.') as [string, string]
    for (const challenge of [undefined, '', nonce, `${nonce}.${given}.x`, `${nonce}A.${given}`, `${nonce}.${given}=`, `${nonce} .${given}`, [], [VECTOR.challenge, VECTOR.challenge]]) {
      expect(await attest.answerChallenge(VECTOR.secret, challenge), JSON.stringify(challenge)).toBeUndefined()
    }
  })

  it('answers only under the secret it was launched with', async () => {
    const other = randomBytes(32).toString('base64url')
    expect(await attest.answerChallenge(other, VECTOR.challenge)).toBeUndefined()
    const { challenge, answer } = challengeFor(other)
    expect(await attest.answerChallenge(other, challenge)).toBe(answer)
  })

  it('refuses a malformed secret, or an origin not where the studio listens, without saying the secret', async () => {
    for (const secret of ['', 'short', `${VECTOR.secret}=`, `${VECTOR.secret}A`, VECTOR.secret.replace('B', '+'), undefined]) {
      const launch = { ...launchFor(5190), deskSession: { ...launchFor(5190).deskSession, secret: secret as string } }
      await expect(attest.layer(launch), String(secret)).rejects.toThrow(TypeError)
    }
    const elsewhere = { ...launchFor(5190), deskSession: { ...launchFor(5190).deskSession, origin: 'http://127.0.0.1:5191' } }
    await expect(attest.layer(elsewhere)).rejects.toThrow(/origin/)
    await expect(attest.layer(elsewhere)).rejects.not.toThrow(VECTOR.secret)
  })

  it('refuses a launch whose listen port is not a TCP port, even where the origin names it', async () => {
    for (const port of [0, 65536, -1, 5190.5, '5190' as unknown as number]) {
      const launch = { ...launchFor(5190), deskSession: { ...launchFor(5190).deskSession, origin: `http://127.0.0.1:${port}` }, listen: { host: '127.0.0.1', port } }
      await expect(attest.layer(launch), String(port)).rejects.toThrow(/origin/)
    }
  })

  it('rejects a malformed secret with a TypeError once the challenge is well formed, and not before', async () => {
    await expect(attest.answerChallenge('short', VECTOR.challenge)).rejects.toThrow(TypeError)
    expect(await attest.answerChallenge('short', 'not a challenge')).toBeUndefined()
  })

  it('reads req.headers where a request has no headersDistinct', async () => {
    const gate = await attest.layer(launchFor(5190))
    const headers = new Map<string, unknown>()
    const res = {
      statusCode: 200,
      setHeader: (name: string, value: unknown) => headers.set(name.toLowerCase(), value),
      removeHeader: (name: string) => headers.delete(name.toLowerCase()),
      end: () => undefined,
    } as unknown as ServerResponse
    const req = (host: string) => ({ method: 'GET', headers: { host, 'x-desk-challenge': VECTOR.challenge } }) as unknown as IncomingMessage
    expect(await gate(req('127.0.0.1:5190'), res)).toBe(true)
    expect(headers.get('x-desk-attestation')).toBe(VECTOR.answer)
    expect(await gate(req('evil.example'), res)).toBe(false)
  })

  it("names its headers as desk's backend does", () => {
    expect(attest.CHALLENGE_HEADER).toBe('X-Desk-Challenge')
    expect(attest.ATTESTATION_HEADER).toBe('X-Desk-Attestation')
  })
})
