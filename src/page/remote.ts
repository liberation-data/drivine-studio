import { StatementError } from '../server/sqlRun'
import type { PageStore } from './store'

/*
 * The page's graph in a Worker, so that a statement that takes long holds up no window, and one that never ends can be
 * stopped: which ends the Worker, and the graph with it, so the graph starts again as the sample.
 */

/** What the Worker is asked to do, and what it answers. */
export type Asked =
  | { id: number; do: 'run'; statement: string; parameters: Record<string, unknown>; limit: number | undefined; writes: boolean }
  | { id: number; do: 'sql'; text: string }
  | { id: number; do: 'reset' }
  | { id: number; do: 'schema' }
export type Answered = { id: number; value: unknown } | { id: number; error: string; persons: boolean }

/** As much of a Worker as is used. */
export interface WorkerLike {
  postMessage(message: unknown): void
  terminate(): void
  onmessage: ((event: { data: unknown }) => void) | null
  onerror: ((event: { message?: string }) => void) | null
}

/** A page's graph that is elsewhere, so that what it is made of is asked for. */
export interface RemoteStore {
  run(statement: string, parameters?: Record<string, unknown>, options?: { limit?: number; writes?: boolean; signal?: AbortSignal | null }): ReturnType<PageStore['run']>
  sql: PageStore['sql']
  reset: PageStore['reset']
  schema(): Promise<PageStore['schema']>
}

/** How long a statement nobody waits for any more may run on before the Worker it holds up is ended, in milliseconds. */
export const GRACE = 2_000

/** What is said to what was asked of a Worker that was ended or failed. Nothing in it is kept. */
const ENDED = 'The statement was stopped, and the graph is back as it started.'
const FAILED = 'The studio’s database stopped working, and the graph is back as it started.'

type Ask = { [K in Asked['do']]: Omit<Extract<Asked, { do: K }>, 'id'> }[Asked['do']]
interface Waiting {
  ask: Ask
  signal?: AbortSignal | null
  resolve(value: unknown): void
  reject(e: unknown): void
}

/** The graph in a Worker `spawn` starts, and starts again where it is ended. `restarted` hears of the graph's going back. */
export function remoteStore(spawn: () => WorkerLike, restarted: () => void = () => undefined, grace = GRACE): RemoteStore {
  const waiting: Waiting[] = []
  let worker: WorkerLike | undefined
  let now: (Waiting & { id: number }) | undefined
  let ending: ReturnType<typeof setTimeout> | undefined
  let ids = 0

  const done = () => {
    clearTimeout(ending)
    ending = undefined
    const it = now
    now = undefined
    return it
  }
  const end = (why: string) => {
    if (worker) {
      worker.onmessage = null
      worker.onerror = null
      worker.terminate()
    }
    worker = undefined
    done()?.reject(new StatementError(why))
    restarted()
    next()
  }
  const abandoned = () => {
    // It may be about to answer: ended only if it goes on holding up what comes after it.
    ending ??= setTimeout(() => end(ENDED), grace)
  }
  const started = () => {
    if (worker) return worker
    const it = spawn()
    it.onmessage = ({ data }) => {
      const answered = data as Answered
      if (it !== worker || answered.id !== now?.id) return
      now.signal?.removeEventListener('abort', abandoned)
      const asked = done()!
      if ('error' in answered) asked.reject(answered.persons ? new StatementError(answered.error) : new Error(answered.error))
      else asked.resolve(answered.value)
      next()
    }
    it.onerror = () => {
      if (it === worker) end(FAILED)
    }
    return (worker = it)
  }
  function next() {
    if (now) return
    const it = waiting.shift()
    if (!it) return
    // Nobody waits for it any more, and it was not sent: it is not run.
    if (it.signal?.aborted) {
      it.reject(it.signal.reason)
      return next()
    }
    now = { ...it, id: ++ids }
    try {
      started().postMessage({ ...it.ask, id: now.id })
    } catch (e) {
      // A value no message can carry, as a function: it was not sent.
      done()
      it.reject(e)
      return next()
    }
    it.signal?.addEventListener('abort', abandoned, { once: true })
  }
  const ask = (it: Ask, signal?: AbortSignal | null): Promise<unknown> =>
    new Promise((resolve, reject) => {
      waiting.push({ ask: it, signal, resolve, reject })
      next()
    })

  return {
    run: (statement, parameters = {}, { limit, writes = false, signal } = {}) =>
      ask({ do: 'run', statement, parameters, limit, writes }, signal) as ReturnType<PageStore['run']>,
    sql: text => ask({ do: 'sql', text }) as Promise<unknown[]>,
    reset: () => ask({ do: 'reset' }) as Promise<void>,
    schema: () => ask({ do: 'schema' }) as Promise<PageStore['schema']>,
  }
}

/** Does what is asked in the Worker, on its graph once it is made, and answers it. */
export async function perform(graph: Promise<PageStore>, asked: Asked): Promise<Answered> {
  try {
    const store = await graph
    switch (asked.do) {
      case 'run':
        return { id: asked.id, value: await store.run(asked.statement, asked.parameters, { limit: asked.limit, writes: asked.writes }) }
      case 'sql':
        return { id: asked.id, value: await store.sql(asked.text) }
      case 'reset':
        return { id: asked.id, value: await store.reset() }
      case 'schema':
        return { id: asked.id, value: store.schema }
    }
  } catch (e) {
    return { id: asked.id, error: e instanceof Error ? e.message || e.name : String(e), persons: e instanceof StatementError }
  }
}
