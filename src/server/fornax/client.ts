import { request } from 'node:http'
import type { Agent, ClientRequest, IncomingMessage } from 'node:http'
import { agentFor, ANSWER_HEADER, CHALLENGE_HEADER, Challenge, discoveryFile, HEALTH_TIMEOUT, proves, provedOn, readServer } from './discovery'
import type { RunningServer } from './discovery'
import { ConfigRefused, dataDir, here } from './locations'
import type { Where } from './locations'

/**
 * The studio's client of the shared Fornax4j server (F4J-001), read-only: it joins a server that runs, and never starts,
 * installs, updates or stops one. Each call finds the server when there is none found yet, or after the last one failed
 * (a 401, a refused connection, a response without the server's proof: rule 2.11 and openai-server.md's "Checking it's
 * your server"), and puts a fresh challenge on every request, so a response from anything else is dropped. A request
 * that may have reached a server is never sent again; one that never connected is, once, to the server found again.
 */

/** The Fornax4j line the studio works with: 0.y before 1.0, as a minor release may break what the one before did. */
export const LINE = '0.4'

/** Why there is no server to use, in words for the studio's log (and later its Settings). */
export type NoServer =
  | { why: 'none'; detail: string }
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

/** A server found and proved, with the agent its requests go on; dropped once a call on it fails, or forget() is called. */
interface Joined {
  server: RunningServer
  agent: Agent
  dropped?: boolean
  /** The proof under way on a new connection ({@link FornaxClient.proved}), which every request cut off meanwhile waits on. */
  proving?: Promise<boolean>
}

/** What a FornaxClient is told, for tests: by default this process's Where, this machine's host folder, and 2 s. */
export interface Options {
  /** Where to look for the data directory and as whom ({@link here}). */
  where?: () => Where
  /** This machine's host name, normalised into its folder in `hosts` ({@link discoveryFile}); by default os.hostname(). */
  host?: string
  /** How long the proof (GET /health) and the version check (GET /v1/info) may each take, in ms. */
  timeout?: number
}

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

  /** Forgets the server found, so the next call finds it again; calls on their way to it fail, never sent again. */
  forget(): void {
    const was = this.#joined
    this.#joined = undefined
    void was?.then(drop, () => undefined)
  }

  /** {@link forget}, if `joining` is still the server in use: a call that failed late never drops one found since. */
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
    const server = await readServer(file, where.uid)
    if (!server) throw new FornaxUnavailable({ why: 'none', detail: `no Fornax4j server is running (none named in ${file})` })
    const agent = agentFor()
    if (!(await proves(server, agent, this.options.timeout))) {
      agent.destroy()
      throw new FornaxUnavailable({ why: 'none', detail: `${file} names a server that isn't running, or isn't answering` })
    }
    const joined = { server, agent }
    let version: string
    try {
      version = await this.versionOf(joined)
    } catch (e) {
      agent.destroy()
      if (e instanceof FornaxUnavailable) throw e
      throw new FornaxUnavailable({ why: 'none', detail: `Fornax4j's version couldn't be read: ${(e as Error).message}` })
    }
    if (lineOf(version) !== LINE) {
      agent.destroy()
      throw new FornaxUnavailable({ why: 'version', version, detail: `Fornax4j ${version} is running; the studio works with Fornax4j ${LINE}.x` })
    }
    return joined
  }

  /** The server's own version (GET /v1/info), or server.json's from one older than that route (a 404). */
  private async versionOf(joined: Joined): Promise<string> {
    const reply = await this.proved(joined, 'GET', '/v1/info', undefined, this.options.timeout ?? HEALTH_TIMEOUT)
    if (reply.status === 404) return joined.server.version
    if (reply.status !== 200) throw new FornaxUnavailable({ why: 'none', detail: `Fornax4j's /v1/info answered ${reply.status}` })
    const version = (reply.body as { version?: unknown } | undefined)?.version
    return typeof version === 'string' ? version : joined.server.version
  }

  /**
   * `body` to `path` on the server, with its answer as JSON. A 401 or a response without the proof drops the server
   * (it restarted, or something else took its port), and fails the call; a call that never connected is sent once
   * more, to the server found again.
   */
  async call(method: 'GET' | 'POST', path: string, body?: unknown): Promise<unknown> {
    for (let attempt = 0; ; attempt++) {
      const joining = this.join()
      const joined = await joining
      try {
        const reply = await this.proved(joined, method, path, body)
        if (reply.status === 401) {
          this.forgetIf(joining)
          throw new FornaxError(401, 'Fornax4j refused the studio: it may have restarted')
        }
        if (reply.status < 200 || reply.status >= 300) throw new FornaxError(reply.status, errorMessage(reply.body) ?? `Fornax4j answered ${reply.status}`)
        return reply.body
      } catch (e) {
        if (e instanceof NeverConnected && attempt === 0) {
          this.forgetIf(joining)
          continue
        }
        if (e instanceof NeverConnected || e instanceof Unproven || e instanceof Dropped) this.forgetIf(joining)
        throw e instanceof NeverConnected || e instanceof Unproven || e instanceof Dropped ? new FornaxUnavailable({ why: 'none', detail: e.message }) : e
      }
    }
  }

  /**
   * The texts' vectors from `model` (POST /v1/embeddings, as floats), in the texts' order: normalised, as Fornax4j
   * gives them, so a dot product is the cosine. Rejects with a FornaxError for a model the server can't run.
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
   * {@link send}, on a connection a proof came on (openai-server.md's "Checking it's your server", steps 2 and 3): a
   * request given a new one, as the server closed the one proved, is cut off before the token goes, and one on the one
   * proved that the server closed before answering is given up; the server is proved again on a new connection, and the
   * request sent on it. A server that no longer proves itself is dropped, and the
   * call goes to the server found again, never sent there; one that closes each connection fails the call, as the
   * token can't be pinned to one.
   */
  private async proved(joined: Joined, method: string, path: string, body?: unknown, limit?: number): Promise<{ status: number; body: unknown }> {
    for (let tries = 0; ; tries++) {
      try {
        return await this.send(joined, method, path, body, limit)
      } catch (e) {
        if (!(e instanceof Unpinned)) throw e
        if (tries === 2) throw new Unproven(`Fornax4j at ${joined.server.url} closes each connection, so the token can't go on one it proved`)
        joined.proving ??= proves(joined.server, joined.agent, this.options.timeout).then(ok => {
          // Dropped in the same step as the proof ends, so no request queued behind it takes its socket first.
          if (!ok) drop(joined)
          joined.proving = undefined
          return ok
        })
        // Not sent: the server is found again, once, as for a refused connection (it may have restarted elsewhere).
        if (!(await joined.proving)) throw new NeverConnected(`Fornax4j at ${joined.server.url} no longer proves it holds the token`)
      }
    }
  }

  /**
   * One request, with a fresh challenge and the token, its answer checked; its body as JSON, or undefined for none.
   * Given up after `limit` ms, when given: the version check is, so a server that hangs on it can't hold every call.
   */
  private send(joined: Joined, method: string, path: string, body?: unknown, limit?: number): Promise<{ status: number; body: unknown }> {
    const challenge = Challenge.of(joined.server.reveal())
    const payload = body === undefined ? undefined : Buffer.from(JSON.stringify(body), 'utf8')
    return new Promise<{ status: number; body: unknown }>((resolve, reject) => {
      let req: ClientRequest | undefined
      let reply: IncomingMessage | undefined
      const timer = limit === undefined ? undefined : setTimeout(() => req?.destroy(new Error(`Fornax4j didn't answer ${path} within ${limit} ms`)), limit)
      const resolved = (v: { status: number; body: unknown }) => {
        clearTimeout(timer)
        resolve(v)
      }
      const rejected = (e: unknown) => {
        clearTimeout(timer)
        reject(e)
      }
      req = request(
        `${joined.server.url}${path}`,
        {
          method,
          agent: joined.agent,
          headers: {
            [CHALLENGE_HEADER]: challenge.header,
            Authorization: `Bearer ${joined.server.reveal()}`,
            ...(payload ? { 'Content-Type': 'application/json', 'Content-Length': payload.length } : {}),
          },
        },
        r => {
          reply = r
          const proved = challenge.answeredBy(r)
          // Dropped now, not once the call has failed: a request queued behind this one would take its socket first.
          if (!proved || r.statusCode === 401) joined.dropped = true
          if (!proved) {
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
          r.on('error', e => rejected(joined.dropped ? new Dropped(`Fornax4j was dropped while ${path} was on its way, as another call on it failed`) : e))
        },
      )
      // A request queued for the agent's one connection is given a new one once the agent is destroyed: never sent there.
      req.on('socket', socket => {
        if (joined.dropped) req?.destroy()
        // A connection no proof came on (the one proved was closed): not sent there. One proved is, a proof under way or not.
        else if (!provedOn.has(socket)) req?.destroy(new Unpinned(`${path} had no connection Fornax4j had proved itself on`))
      })
      req.on('error', (e: NodeJS.ErrnoException) => {
        // Cut off before it was sent, its connection unproved: {@link proved} proves the server on a new one first.
        if (e instanceof Unpinned) return rejected(e)
        // Cut off by a drop (another call's failure, or forget()): it may have reached the server, so it isn't sent again.
        if (joined.dropped) return rejected(new Dropped(`Fornax4j was dropped while ${path} was on its way, as another call on it failed`))
        // Never reached a server: refused, or a kept-alive socket the server had closed before this request went on it.
        // As for a new connection, {@link proved} proves the server on another first: the server isn't dropped, so the
        // calls queued behind this one, never sent, aren't failed with it.
        const never = e.code === 'ECONNREFUSED' || (req?.reusedSocket === true && e.code === 'ECONNRESET' && reply === undefined)
        rejected(never ? new Unpinned(`Fornax4j closed the connection ${path} went on`) : e)
      })
      req.end(payload)
    })
  }
}

/** Marks a server dropped, then closes its connections, so the requests on them fail as {@link Dropped}. */
function drop(joined: Joined): void {
  joined.dropped = true
  joined.agent.destroy()
}

/** A request that never reached a server, so may be sent once more, to the server found again. */
class NeverConnected extends Error {}
/** A reply without the server's proof: from something else on its port. */
class Unproven extends Error {}
/** A request not sent, as its connection is new, or the server closed the one proved: the server is proved on a new one first. */
class Unpinned extends Error {}
/** A request cut off as its server was dropped: it may have reached it, so it isn't sent again. */
class Dropped extends Error {}

function errorMessage(body: unknown): string | undefined {
  const message = (body as { error?: { message?: unknown } } | undefined)?.error?.message
  return typeof message === 'string' ? message : undefined
}
