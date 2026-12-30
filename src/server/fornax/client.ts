import { request } from 'node:http'
import type { Agent, ClientRequest, IncomingMessage } from 'node:http'
import { agentFor, ANSWER_HEADER, CHALLENGE_HEADER, Challenge, discoveryFile, proves, readServer } from './discovery'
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

interface Joined {
  server: RunningServer
  agent: Agent
}

export interface Options {
  where?: () => Where
  host?: string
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

  /** Forgets the server found, so the next call finds it again. */
  forget(): void {
    const was = this.#joined
    this.#joined = undefined
    void was?.then(j => j.agent.destroy(), () => undefined)
  }

  private join(): Promise<Joined> {
    this.#joined ??= this.find().catch((e: unknown) => {
      this.#joined = undefined
      throw e
    })
    return this.#joined
  }

  private async find(): Promise<Joined> {
    const where = (this.options.where ?? here)()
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
    const reply = await this.send(joined, 'GET', '/v1/info')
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
      const joined = await this.join()
      try {
        const reply = await this.send(joined, method, path, body)
        if (reply.status === 401) {
          this.forget()
          throw new FornaxError(401, 'Fornax4j refused the studio: it may have restarted')
        }
        if (reply.status < 200 || reply.status >= 300) throw new FornaxError(reply.status, errorMessage(reply.body) ?? `Fornax4j answered ${reply.status}`)
        return reply.body
      } catch (e) {
        if (e instanceof NeverConnected && attempt === 0) {
          this.forget()
          continue
        }
        if (e instanceof NeverConnected || e instanceof Unproven) this.forget()
        throw e instanceof NeverConnected || e instanceof Unproven ? new FornaxUnavailable({ why: 'none', detail: e.message }) : e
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
    const data = Array.isArray(answer?.data) ? (answer.data as { index?: unknown; embedding?: unknown }[]) : []
    if (data.length !== texts.length) throw new FornaxError(200, `${model} gave ${data.length} vectors for ${texts.length} texts`)
    const vectors: number[][] = new Array(texts.length)
    data.forEach((d, i) => {
      const at = typeof d.index === 'number' ? d.index : i
      if (!Number.isInteger(at) || at < 0 || at >= texts.length || vectors[at] || !Array.isArray(d.embedding) || !d.embedding.every(n => typeof n === 'number')) {
        throw new FornaxError(200, `${model} gave a vector the studio couldn't read`)
      }
      vectors[at] = d.embedding as number[]
    })
    return vectors
  }

  /** One request, with a fresh challenge and the token, its answer checked; its body as JSON, or undefined for none. */
  private send(joined: Joined, method: string, path: string, body?: unknown): Promise<{ status: number; body: unknown }> {
    const challenge = Challenge.of(joined.server.reveal())
    const payload = body === undefined ? undefined : Buffer.from(JSON.stringify(body), 'utf8')
    return new Promise((resolved, rejected) => {
      let req: ClientRequest | undefined
      let reply: IncomingMessage | undefined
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
          r.on('error', rejected)
        },
      )
      req.on('error', (e: NodeJS.ErrnoException) => {
        // Never reached a server: refused, or a kept-alive socket the server had closed before this request went on it.
        const never = e.code === 'ECONNREFUSED' || (req?.reusedSocket === true && e.code === 'ECONNRESET' && reply === undefined)
        rejected(never ? new NeverConnected(`Fornax4j isn't answering at ${joined.server.url}`) : e)
      })
      req.end(payload)
    })
  }
}

class NeverConnected extends Error {}
class Unproven extends Error {}

function errorMessage(body: unknown): string | undefined {
  const message = (body as { error?: { message?: unknown } } | undefined)?.error?.message
  return typeof message === 'string' ? message : undefined
}
