import { constants } from 'node:fs'
import { open } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { Agent, request } from 'node:http'
import type { IncomingMessage } from 'node:http'
import type { Socket } from 'node:net'
import { hostFolder, normalizeHost } from './host'
import { absolute, ownFolder, under, UnsafePath } from './strictModes'

/**
 * Finding the shared Fornax4j server this user's apps share on this computer, by F4J-001 section 2 (fornax4j's
 * sharing.md, and openai-server.md's "Find the running server" and "Checking it's your server"), read-only: the studio
 * joins a server that runs, and never starts or installs one (rules 2.12 and 3, which would be the person's choice).
 * fornax-api's ServerDiscovery is the reference; discovery.test.ts copies its cases.
 *
 * A server writes `<data dir>/hosts/<host>/server.json` once it listens. A file is no server unless it is this user's
 * alone, in a folder of this user's alone reached by a safe path, format 1, with a loopback url on its own port; and
 * then a stale one unless its pid is alive and the process at its url proves, within 2 s, that it holds the file's
 * token, without being sent it. Only then is the token sent, and every response after carries the proof too
 * ({@link Challenge}). A stale file is left alone: the next server replaces it under its lock (rule 2.7).
 */

export const FILE_NAME = 'server.json'
export const HOSTS_DIR = 'hosts'
const FORMAT = 1

/** How long a read of server.json, its folder walk included, and the proof may each take. */
export const READ_TIMEOUT = 2_000
export const HEALTH_TIMEOUT = 2_000

/** The most of the file read: far more than a server writes, so a huge one is refused, not read whole. */
export const MAX_BYTES = 64 << 10

export const CHALLENGE_HEADER = 'X-Desk-Challenge'
export const ANSWER_HEADER = 'X-Desk-Attestation'
const CHALLENGE_LABEL = 'fornax-challenge.v1.'
const ANSWER_LABEL = 'fornax-attest.v1.'

/** A running server, as its server.json names it. The token never prints. */
export class RunningServer {
  readonly #token: string
  constructor(
    readonly url: string,
    readonly port: number,
    readonly pid: number,
    readonly version: string,
    token: string,
    readonly started: string,
  ) {
    this.#token = token
  }

  /** The token, for the Authorization header alone: never logged, never in a URL. */
  reveal(): string {
    return this.#token
  }

  toString(): string {
    return `Fornax4j ${this.version} (pid ${this.pid}, port ${this.port})`
  }

  toJSON(): object {
    return { url: this.url, port: this.port, pid: this.pid, version: this.version }
  }
}

/**
 * The discovery file of a data directory for the machine `host` names: `<dataDir>/hosts/<host>/server.json`, the host
 * normalised ({@link normalizeHost}) as ServerDiscovery.file does, so a name given as gethostname() has it finds the
 * server's folder and never one outside `hosts`; the data directory as given, never normalised, so a `..` after a
 * link in it leads where the server's does ({@link absolute}).
 */
export const discoveryFile = (dataDir: string, host: string = hostFolder()): string => under(dataDir, HOSTS_DIR, normalizeHost(host), FILE_NAME)

/** A loopback url as a server writes it, and nothing more: never a name, localhost included, nor another spelling. */
const URL = /^http:\/\/(127\.0\.0\.1|\[::1\]):([1-9][0-9]{0,4})$/

/** RFC 6750's b64token, as fornax-api takes a token: one with other characters could break the header, or add one. */
const TOKEN = /^[A-Za-z0-9._~+/-]+=*$/

/** RFC 3339 / ISO 8601 times as Java's Instant.parse takes them: a Z or an offset, seconds, and optional fractions. */
const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,9})?(Z|[+-]\d{2}:\d{2})$/
const instant = (s: string): boolean => INSTANT.test(s) && !Number.isNaN(Date.parse(s))

/** A discovery file's content as a server, by the rules above; undefined for none. Fields it doesn't know are ignored. */
export function parseServer(json: string): RunningServer | undefined {
  let doc: unknown
  try {
    doc = JSON.parse(json)
  } catch {
    return undefined
  }
  if (typeof doc !== 'object' || doc === null || Array.isArray(doc)) return undefined
  const d = doc as Record<string, unknown>
  if (d.format !== FORMAT) return undefined
  const { url, port, pid, version, token, started } = d
  if (typeof url !== 'string' || typeof version !== 'string' || typeof token !== 'string' || typeof started !== 'string') return undefined
  if (!Number.isSafeInteger(port) || !Number.isSafeInteger(pid)) return undefined
  if ((port as number) < 1 || (port as number) > 65535 || (pid as number) < 1 || !TOKEN.test(token)) return undefined
  if (!instant(started)) return undefined
  if ('pidStarted' in d && (typeof d.pidStarted !== 'string' || !instant(d.pidStarted))) return undefined
  const m = URL.exec(url)
  if (!m || Number(m[2]) !== port) return undefined
  return new RunningServer(url, port as number, pid as number, version, token, started)
}

/** What reading a discovery file found: a server, no file there, or a file that isn't taken, and why. */
export type ServerRead = { server: RunningServer } | { missing: true } | { refused: string }

/**
 * The server a discovery file names, without the stale check; undefined when there is no file, or it isn't taken
 * ({@link readDiscovery}, which says why).
 */
export async function readServer(file: string, uid: number = process.geteuid?.() ?? -1, limit: number = READ_TIMEOUT): Promise<RunningServer | undefined> {
  const read = await readDiscovery(file, uid, limit)
  return 'server' in read ? read.server : undefined
}

/**
 * A discovery file read by rule 2.6, saying why one isn't taken, so the person can fix it (a `chmod`, as fornax-api's
 * refusals give one): a folder that isn't this user's alone or a path someone else could change ({@link ownFolder}),
 * a link or not a regular file, another user's, one its group or others may read or write, over {@link MAX_BYTES},
 * changed while it was read, or not a server by {@link parseServer}. `uid` is the effective uid, as the kernel checks a
 * file's owner by it. Given up after `limit`: a FIFO in the file's place is opened without waiting (O_NONBLOCK), and a
 * folder on a hung network mount leaves one of libuv's threads blocked, not the studio.
 */
export async function readDiscovery(file: string, uid: number = process.geteuid?.() ?? -1, limit: number = READ_TIMEOUT): Promise<ServerRead> {
  if (uid < 0) return { refused: `${file} can't be checked: this process's user isn't known` }
  let timer: NodeJS.Timeout | undefined
  const late = new Promise<ServerRead>(done => {
    timer = setTimeout(() => done({ refused: `${file} took over ${limit} ms to read` }), limit)
  })
  try {
    return await Promise.race([
      readNow(file, uid).catch((e: unknown): ServerRead => {
        const code = (e as NodeJS.ErrnoException).code
        if (code === 'ENOENT' || code === 'ENOTDIR') return { missing: true }
        if (e instanceof UnsafePath) return { refused: `${file} ${e.message}` }
        if (code === 'ELOOP' || code === 'EMLINK') return { refused: `${file} is a symbolic link, which isn't taken` }
        return { refused: `${file} can't be read: ${(e as Error).message}` }
      }),
      late,
    ])
  } finally {
    clearTimeout(timer)
  }
}

async function readNow(file: string, uid: number): Promise<ServerRead> {
  const abs = absolute(file)
  if (dirname(abs) === abs) return { missing: true }
  const at = under(await ownFolder(dirname(abs), uid), basename(abs))
  const handle = await open(at, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const before = await handle.stat()
    const unsafe = unsafeFile(before, uid, file)
    if (unsafe) return { refused: unsafe }
    const buffer = Buffer.alloc(MAX_BYTES + 1)
    let read = 0
    for (;;) {
      const { bytesRead } = await handle.read(buffer, read, buffer.length - read, read)
      if (bytesRead === 0) break
      read += bytesRead
      if (read > MAX_BYTES) return { refused: `${file} is over ${MAX_BYTES} bytes, which no server writes` }
    }
    const after = await handle.stat()
    if (after.ino !== before.ino || after.dev !== before.dev || after.mtimeMs !== before.mtimeMs) return { refused: `${file} changed while it was read` }
    const unsafeAfter = unsafeFile(after, uid, file)
    if (unsafeAfter) return { refused: unsafeAfter }
    const server = parseServer(buffer.subarray(0, read).toString('utf8'))
    return server ? { server } : { refused: `${file} isn't a server.json a Fornax4j server writes (format 1, a loopback url on its port)` }
  } finally {
    await handle.close()
  }
}

/** Why a discovery file isn't this user's alone, with the fix where there is one; undefined when it is. */
function unsafeFile(s: { uid: number; mode: number; isFile(): boolean }, uid: number, file: string): string | undefined {
  if (!s.isFile()) return `${file} isn't a regular file`
  if (s.uid !== uid) return `${file} belongs to uid ${s.uid}, not this user`
  if ((s.mode & 0o066) !== 0) return `${file} can be read or written by others, so its token isn't this user's alone: chmod 600 ${file}`
  return undefined
}


/** `base64url(HMAC-SHA256(key, label + nonce))`, unpadded, as text: the form both sides compare. */
const mac = (key: Buffer, label: string, nonce: string): string => createHmac('sha256', key).update(label + nonce, 'ascii').digest('base64url')

/**
 * A challenge to a server to prove it holds a token, new for each request: K is the SHA-256 of the token's UTF-8 (the
 * raw 32 bytes), the nonce 16 fresh random bytes as unpadded base64url, and the header `<nonce>.<mac>`.
 */
export class Challenge {
  readonly header: string
  private constructor(
    private readonly key: Buffer,
    readonly nonce: string,
  ) {
    this.header = `${nonce}.${mac(key, CHALLENGE_LABEL, nonce)}`
  }

  static of(token: string, nonce: Buffer = randomBytes(16)): Challenge {
    return new Challenge(createHash('sha256').update(token, 'utf8').digest(), nonce.toString('base64url'))
  }

  /** Whether a response, of any status, carries exactly one answer, equal to this nonce's, compared in constant time. */
  answeredBy(reply: IncomingMessage): boolean {
    const answers = reply.headersDistinct[ANSWER_HEADER.toLowerCase()] ?? []
    return answers.length === 1 && this.answers(answers[0]!.trim())
  }

  /** Whether `answer`, one {@link ANSWER_HEADER} value, is this nonce's, compared in constant time. */
  answers(answer: string): boolean {
    const want = Buffer.from(mac(this.key, ANSWER_LABEL, this.nonce), 'ascii')
    const got = Buffer.from(answer, 'ascii')
    return got.length === want.length && timingSafeEqual(got, want)
  }
}

/**
 * Whether a process `pid` is alive, as this process can see it. EPERM is a live process of another user's: alive, and
 * {@link proves} then finds out whether it is the server.
 */
export function alive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM'
  }
}

/**
 * A connection of one call's own: a new agent that keeps its one socket alive between the proof and the request, so
 * the token goes on the connection the proof came on (openai-server.md, "Checking it's your server", step 3), and that
 * the call destroys once it is done. Never the global agent, and never a proxy: http.request with an agent of its own
 * goes straight to the address.
 */
export const agentFor = (): Agent => new Agent({ keepAlive: true, maxSockets: 1 })

/**
 * The connection the server proved on, or undefined when it didn't: the stale check, as {@link proves}, but waiting for
 * the reply's end too (within `timeout`), so that the socket is free for the request a call sends on it next.
 */
export async function provedSocket(server: RunningServer, agent: Agent, timeout: number = HEALTH_TIMEOUT, isAlive: (pid: number) => boolean = alive): Promise<Socket | undefined> {
  if (!isAlive(server.pid)) return undefined
  const challenge = Challenge.of(server.reveal())
  return new Promise<Socket | undefined>(resolved => {
    let settled = false
    const done = (socket: Socket | undefined) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolved(socket)
    }
    const req = request(`${server.url}/health`, { method: 'GET', agent, headers: { [CHALLENGE_HEADER]: challenge.header } }, reply => {
      if (!challenge.answeredBy(reply)) {
        done(undefined)
        reply.resume()
        return
      }
      const socket = reply.socket
      reply.on('end', () => done(socket))
      reply.on('error', () => done(undefined))
      reply.resume()
    })
    // The whole of it, connecting and the body included, within `timeout`: a body that never ends isn't waited on.
    const timer = setTimeout(() => {
      done(undefined)
      req.destroy()
    }, timeout)
    req.on('error', () => done(undefined))
    req.end()
  })
}

/**
 * The stale check: whether the server's process is alive, and then whether the process listening at its url proves it
 * holds the file's token, within `timeout`: `GET /health` with no Authorization and a {@link Challenge}, answered with
 * exactly one good {@link ANSWER_HEADER}, whatever the status (a server with API keys answers 401, and attests anyway).
 */
export async function proves(server: RunningServer, agent: Agent, timeout: number = HEALTH_TIMEOUT, isAlive: (pid: number) => boolean = alive): Promise<boolean> {
  if (!isAlive(server.pid)) return false
  const challenge = Challenge.of(server.reveal())
  return new Promise<boolean>(resolved => {
    let settled = false
    const done = (ok: boolean) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolved(ok)
    }
    const req = request(`${server.url}/health`, { method: 'GET', agent, headers: { [CHALLENGE_HEADER]: challenge.header } }, reply => {
      // Answered once the headers are in: a body that never ends isn't waited on.
      done(challenge.answeredBy(reply))
      reply.resume()
    })
    const timer = setTimeout(() => {
      done(false)
      req.destroy()
    }, timeout)
    req.on('error', () => done(false))
    req.end()
  })
}
