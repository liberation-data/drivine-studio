import { request } from 'node:http'
import type { ClientRequest } from 'node:http'
import type { Socket } from 'node:net'
import { agentFor, alive, ANSWER_HEADER, CHALLENGE_HEADER, Challenge, discoveryFile, HEALTH_TIMEOUT, provedSocket, readDiscovery } from './discovery'
import type { RunningServer } from './discovery'
import { ConfigRefused, dataDir, here } from './locations'
import type { Where } from './locations'

/**
 * The studio's client of the shared Fornax4j server (F4J-001), read-only: it joins a server that runs, and never starts,
 * installs, updates or stops one.
 *
 * Every call is openai-server.md's "Checking it's your server", steps 1 to 4, done literally, on a connection of its
 * own that nothing else shares: open a new connection; prove the server on it (GET /health with a challenge and no
 * token); send the request on that same connection, with a new challenge and the token; take the reply only with the
 * server's answer to that challenge; close the connection. A reply without the answer, a 401, or a connection lost once
 * the request was written makes the client forget the server, and fails the call, which may have reached it, so is
 * never sent again; the next call finds the server anew (server.json read again, rule 2.11). A call whose proof
 * failed, or whose connection closed before its request went, never sent the token, so the server is found again and
 * the call made once more.
 *
 * What is shared between calls is the server found (its url, token and version) and nothing on the socket path, so
 * calls running at once can't hand one another a connection, a token or a stale state.
 */

/** The Fornax4j line the studio works with: 0.y before 1.0, as a minor release may break what the one before did. */
export const LINE = '0.4'

/** Why there is no server to use, in words for the studio's log (and later its Settings). */
export type NoServer =
  | { why: 'none'; detail: string }
  /** A server.json is there, but isn't taken: on a path, or with modes, someone else could change (its detail says the fix). */
  | { why: 'refused'; detail: string }
  /** A server.json names a live process that didn't prove itself in time: busy, as with loading a model (rules 2.9, 2.10). */
  | { why: 'busy'; detail: string }
  | { why: 'config'; detail: string }
  | { why: 'version'; detail: string; version: string }

/** No server to use, found now or dropped: its state says why. */
export class FornaxUnavailable extends Error {
  constructor(readonly state: NoServer) {
    super(state.detail)
  }
}

/** A call the server answered with an error of its own (OpenAI's shape: {"error": {"message", ...}}). */
export class FornaxError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message)
  }
}

/** A server found and proved, and its version checked: all a call needs, as it makes its own connection. */
interface Joined {
  server: RunningServer
}

/** What a FornaxClient is told, for tests: by default this process's Where, this machine's host folder, and 2 s. */
export interface Options {
  /** Where to look for the data directory and as whom ({@link here}). */
  where?: () => Where
  /** This machine's host name, normalised into its folder in `hosts` ({@link discoveryFile}); by default os.hostname(). */
  host?: string
  /** How long the proof (GET /health) and the version check (GET /v1/info) may each take, in ms. */
  timeout?: number
  /** How long a server.json naming a live process is asked for its proof again, every {@link RETRY_PROOF} ms, before it is called busy. */
  busyFor?: number
  /** How long an ordinary call may take, in ms: long enough for the server to load a model first. */
  callTimeout?: number
}

/** How long the studio asks a live server that hasn't proved itself again, before it says it's busy (rule 2.9). */
export const BUSY_FOR = 10_000
/** How often a live server that hasn't proved itself is asked again (rule 2.9: "every 100 ms or so"). */
export const RETRY_PROOF = 100
/** How long an ordinary call may take: minutes, as the server may load the model for it first. Lost after, never resent. */
export const CALL_TIMEOUT = 5 * 60_000

/** The line a Fornax4j version is on: `0.y` before 1.0, else the major; undefined for `dev` or one that isn't a version. */
export function lineOf(version: string): string | undefined {
  const m = /^(\d+)\.(\d+)(\.\d+)?/.exec(version)
  if (!m) return undefined
  return m[1] === '0' ? `0.${Number(m[2])}` : String(Number(m[1]))
}

export class FornaxClient {
  #joined: Promise<Joined> | undefined

  constructor(private readonly options: Options = {}) {}

  /** The server, found now if there is none found yet; rejects with a FornaxUnavailable when there is none to use. */
  server(): Promise<RunningServer> {
    return this.join().then(j => j.server)
  }

  /** Forgets the server found, so the next call finds it again. Calls on their way finish on their own connections. */
  forget(): void {
    this.#joined = undefined
  }

  /** {@link forget}, if `joining` is still the server in use: a call that failed late never forgets one found since. */
  private forgetIf(joining: Promise<Joined>): void {
    if (this.#joined === joining) this.forget()
  }

  private join(): Promise<Joined> {
    if (!this.#joined) {
      // A failed find forgets itself only: one forget() replaced meanwhile is left to the newer find.
      const finding: Promise<Joined> = this.find().catch((e: unknown) => {
        if (this.#joined === finding) this.#joined = undefined
        throw e
      })
      this.#joined = finding
    }
    return this.#joined
  }

  private async find(): Promise<Joined> {
    const where = (this.options.where ?? here)()
    if (where.uid < 0) {
      throw new FornaxUnavailable({ why: 'none', detail: "the studio can't check a Fornax4j server.json on this system yet: it takes one by its POSIX owner and modes" })
    }
    let dir: string
    try {
      dir = await dataDir(where)
    } catch (e) {
      if (e instanceof ConfigRefused) throw new FornaxUnavailable({ why: 'config', detail: `Fornax4j's config isn't taken: ${e.message}` })
      throw new FornaxUnavailable({ why: 'none', detail: `Fornax4j's data directory can't be found: ${(e as Error).message}` })
    }
    const file = discoveryFile(dir, this.options.host)
    const read = await readDiscovery(file, where.uid)
    if ('missing' in read) throw new FornaxUnavailable({ why: 'none', detail: `no Fornax4j server is running (none named in ${file})` })
    if ('refused' in read) throw new FornaxUnavailable({ why: 'refused', detail: `Fornax4j's server.json isn't taken: ${read.refused}` })
    const { server } = read
    const busyUntil = Date.now() + (this.options.busyFor ?? BUSY_FOR)
    for (;;) {
      let info: { version: string; line: string | undefined }
      try {
        info = await this.versionOf(server)
      } catch (e) {
        if (e instanceof FornaxUnavailable) throw e
        if (!(e instanceof NotProved)) throw new FornaxUnavailable({ why: 'none', detail: `Fornax4j's version couldn't be read: ${(e as Error).message}` })
        // A dead pid is stale at once; a live one may be a server busy loading a model: asked again, then called busy.
        if (!alive(server.pid)) throw new FornaxUnavailable({ why: 'none', detail: `${file} names a server that isn't running` })
        if (Date.now() + RETRY_PROOF >= busyUntil) {
          throw new FornaxUnavailable({ why: 'busy', detail: `the Fornax4j server ${file} names (pid ${server.pid}) is running but didn't answer: it may be busy, as with loading a model` })
        }
        await new Promise(done => setTimeout(done, RETRY_PROOF))
        continue
      }
      if ((info.line ?? lineOf(info.version)) !== LINE) {
        throw new FornaxUnavailable({ why: 'version', version: info.version, detail: `Fornax4j ${info.version} is running; the studio works with Fornax4j ${LINE}.x` })
      }
      return { server }
    }
  }

  /**
   * The server's own version and line (GET /v1/info). From one older than that route (a 404), server.json's version,
   * its line found by {@link lineOf}; a 200 without a version is no server, as every server with the route says it.
   */
  private async versionOf(server: RunningServer): Promise<{ version: string; line: string | undefined }> {
    const reply = await this.exchange(server, 'GET', '/v1/info', undefined, this.options.timeout ?? HEALTH_TIMEOUT)
    if (reply.status === 404) return { version: server.version, line: undefined }
    if (reply.status !== 200) throw new FornaxUnavailable({ why: 'none', detail: `Fornax4j's /v1/info answered ${reply.status}` })
    const body = reply.body as { version?: unknown; line?: unknown } | undefined
    if (typeof body?.version !== 'string') throw new FornaxUnavailable({ why: 'none', detail: "Fornax4j's /v1/info named no version" })
    return { version: body.version, line: typeof body.line === 'string' ? body.line : undefined }
  }

  /**
   * `body` to `path` on the server, with its answer as JSON, by {@link exchange}. A 401 or a reply without the proof
   * forgets the server and fails the call, never sent again, as does a connection lost once the request was written; a call that never sent the token (the proof failed, or the
   * connection closed first) is made once more, to the server found again.
   */
  async call(method: 'GET' | 'POST', path: string, body?: unknown): Promise<unknown> {
    for (let attempt = 0; ; attempt++) {
      const joining = this.join()
      const { server } = await joining
      try {
        const reply = await this.exchange(server, method, path, body, this.options.callTimeout ?? CALL_TIMEOUT)
        if (reply.status === 401) {
          this.forgetIf(joining)
          throw new FornaxError(401, 'Fornax4j refused the studio: it may have restarted')
        }
        if (reply.status < 200 || reply.status >= 300) throw new FornaxError(reply.status, errorMessage(reply.body) ?? `Fornax4j answered ${reply.status}`)
        return reply.body
      } catch (e) {
        if (e instanceof NotProved && attempt === 0) {
          this.forgetIf(joining)
          continue
        }
        if (e instanceof NotProved || e instanceof Unproven || e instanceof Lost) {
          this.forgetIf(joining)
          throw new FornaxUnavailable({ why: 'none', detail: e.message })
        }
        throw e
      }
    }
  }

  /**
   * The texts' vectors from `model` (POST /v1/embeddings, as floats), in the texts' order: normalised, as Fornax4j
   * gives them, so a dot product is the cosine. One call for all of them, so one proof covers the batch. Rejects with a
   * FornaxError for a model the server can't run.
   */
  async embed(model: string, texts: readonly string[]): Promise<number[][]> {
    if (!texts.length) return []
    const answer = (await this.call('POST', '/v1/embeddings', { model, input: texts, encoding_format: 'float' })) as { data?: unknown }
    const data = Array.isArray(answer?.data) ? (answer.data as ({ index?: unknown; embedding?: unknown } | null)[]) : []
    if (data.length !== texts.length) throw new FornaxError(200, `${model} gave ${data.length} vectors for ${texts.length} texts`)
    const vectors: number[][] = new Array(texts.length)
    data.forEach((d, i) => {
      const at = typeof d?.index === 'number' ? d.index : i
      if (!d || !Number.isInteger(at) || at < 0 || at >= texts.length || vectors[at] || !Array.isArray(d.embedding) || !d.embedding.every(n => typeof n === 'number')) {
        throw new FornaxError(200, `${model} gave a vector the studio couldn't read`)
      }
      vectors[at] = d.embedding as number[]
    })
    return vectors
  }

  /**
   * One request on a connection of its own, proved first: a new agent and its one socket; the proof on it
   * ({@link provedSocket}); the request on that same socket, with a new challenge and the token, its reply taken only
   * with the server's answer; the agent destroyed after, whatever happened. Rejects with {@link NotProved} when the token
   * never went (no proof, or the proved socket closed before the request was written), {@link Unproven} for a reply
   * without the answer, and {@link Lost} for a connection lost once written. The request is given up after `limit` ms,
   * when given.
   */
  private async exchange(server: RunningServer, method: string, path: string, body?: unknown, limit?: number): Promise<{ status: number; body: unknown }> {
    const agent = agentFor()
    try {
      const proved = await provedSocket(server, agent, this.options.timeout)
      if (!proved) throw new NotProved(`Fornax4j at ${server.url} didn't prove it holds the token`)
      return await send(server, agent, proved, method, path, body, limit)
    } finally {
      agent.destroy()
    }
  }
}

/**
 * `path` on `proved`, the socket the server just proved on, through `agent`, whose only socket it is: should the agent
 * give the request any other (the server closed the proved one), it is cut off before a byte is written.
 */
function send(server: RunningServer, agent: ReturnType<typeof agentFor>, proved: Socket, method: string, path: string, body?: unknown, limit?: number): Promise<{ status: number; body: unknown }> {
  const challenge = Challenge.of(server.reveal())
  const payload = body === undefined ? undefined : Buffer.from(JSON.stringify(body), 'utf8')
  return new Promise<{ status: number; body: unknown }>((resolve, reject) => {
    let req: ClientRequest | undefined
    const timer = limit === undefined ? undefined : setTimeout(() => req?.destroy(new Error(`Fornax4j didn't answer ${path} within ${limit} ms`)), limit)
    const settle = <T>(f: (v: T) => void) => (v: T) => {
      clearTimeout(timer)
      f(v)
    }
    const resolved = settle(resolve)
    const rejected = settle(reject)
    req = request(
      `${server.url}${path}`,
      {
        method,
        agent,
        headers: {
          [CHALLENGE_HEADER]: challenge.header,
          Authorization: `Bearer ${server.reveal()}`,
          ...(payload ? { 'Content-Type': 'application/json', 'Content-Length': payload.length } : {}),
        },
      },
      r => {
        if (!challenge.answeredBy(r)) {
          r.resume()
          rejected(new Unproven(`a reply on Fornax4j's port came without its proof (${ANSWER_HEADER})`))
          return
        }
        const chunks: Buffer[] = []
        r.on('data', (c: Buffer) => chunks.push(c))
        r.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8')
          let parsed: unknown
          try {
            parsed = text === '' ? undefined : JSON.parse(text)
          } catch {
            parsed = undefined
          }
          resolved({ status: r.statusCode ?? 0, body: parsed })
        })
        r.on('error', (e: Error) => rejected(new Lost(`the connection to Fornax4j was lost during ${path}'s reply: ${e.message}`)))
      },
    )
    req.on('socket', socket => {
      // 'socket' comes before the request is written: on any but the proved socket, nothing is.
      if (socket !== proved || proved.destroyed) req?.destroy(new NotProved(`Fornax4j closed the connection it proved itself on before ${path} went`))
    })
    req.on('error', (e: unknown) => {
      if (e instanceof NotProved) return rejected(e)
      // Lost once written: it may have reached the server, so it is never sent again.
      rejected(new Lost(`the connection to Fornax4j was lost during ${path}: ${(e as Error).message}`))
    })
    req.end(payload)
  })
}

/** A call that never sent the token: no proof came, or the proved connection closed first. Made once more, found anew. */
class NotProved extends Error {}
/** A reply without the server's proof: from something else on its port. The server is forgotten, the call not resent. */
class Unproven extends Error {}
/** A request lost once written, or its reply cut short (a reset, a time limit): it may have reached the server, so it is never sent again. */
class Lost extends Error {}

function errorMessage(body: unknown): string | undefined {
  const message = (body as { error?: { message?: unknown } } | undefined)?.error?.message
  return typeof message === 'string' ? message : undefined
}
